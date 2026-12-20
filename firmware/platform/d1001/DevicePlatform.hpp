#pragma once

#include <Arduino.h>
#include <WiFi.h>
#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <esp_timer.h>
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_log.h"
#include "esp_io_expander.h"

#include <M5GFX.h>
#include "driver/gpio.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_touch.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "esp_lcd_mipi_dsi.h"
#include "freertos/semphr.h"
#include "esp32_p4_re_terminal_d1001.h"
#include "display.h"
#include "touch.h"
#include "PlatformTypes.hpp"
#include "RenderRegion.hpp"
#include "generated/Layout.hpp"

// The pinned Seeed BSP owns this I/O expander handle after bsp_power_init.
extern "C" esp_io_expander_handle_t io_expander;

namespace miruba {

// Use the same USB Serial/JTAG driver for provisioning and ESP-IDF boot logs.
class UsbProvisioningConsole {
 public:
  bool begin() {
    usb_serial_jtag_driver_config_t config = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    config.rx_buffer_size = 2048;
    config.tx_buffer_size = 2048;
    if (usb_serial_jtag_driver_install(&config) != ESP_OK) return false;
    usb_serial_jtag_vfs_use_driver();
    return true;
  }
  int available() {
    if (pending_ >= 0) return 1;
    uint8_t byte;
    if (usb_serial_jtag_read_bytes(&byte, 1, 0) != 1) return 0;
    pending_ = byte;
    return 1;
  }
  int read() {
    if (!available()) return -1;
    const int byte = pending_;
    pending_ = -1;
    return byte;
  }
  int printf(const char* format, ...) {
    va_list args;
    va_start(args, format);
    char buffer[768];
    const int result = vsnprintf(buffer, sizeof(buffer), format, args);
    va_end(args);
    if (result <= 0 || result >= int(sizeof(buffer))) return -1;
    return usb_serial_jtag_write_bytes(buffer, result, pdMS_TO_TICKS(100));
  }
  void println(const char* value) { printf("%s\n", value); }
 private:
  int pending_ = -1;
};

class DevicePlatform {
 public:
  bool begin() {
    if (!serial_.begin()) return false;
    ESP_LOGI("miruba-d1001", "power initialization");
    if (bsp_power_init() != ESP_OK) return false;
    ESP_LOGI("miruba-d1001", "display initialization");
    esp_lcd_panel_io_handle_t panel_io = nullptr;
    if (bsp_display_new(nullptr, &panel_, &panel_io) != ESP_OK || panel_ == nullptr) return false;
    ESP_LOGI("miruba-d1001", "touch initialization");
    // The touch controller retains RAM firmware across P4 warm resets.
    // Pulse its dedicated reset line before the BSP loads firmware again.
    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_io_expander_set_level(io_expander, BSP_LCD_TOUCH_RST, 0));
    delay(30);
    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_io_expander_set_level(io_expander, BSP_LCD_TOUCH_RST, 1));
    delay(120);
    const esp_err_t touchResult = bsp_touch_new(nullptr, &touch_);
    if (touchResult != ESP_OK) {
      touch_ = nullptr;
      ESP_LOGW("miruba-d1001", "Touch initialization failed: %s", esp_err_to_name(touchResult));
    }
    transferDone_ = xSemaphoreCreateBinary();
    if (!transferDone_) return false;
    esp_lcd_dpi_panel_event_callbacks_t callbacks{};
    callbacks.on_color_trans_done = transferComplete;
    if (esp_lcd_dpi_panel_register_event_callbacks(panel_, &callbacks, transferDone_) != ESP_OK) return false;

    ESP_LOGI("miruba-d1001", "framebuffer allocation");
    sprite_.setPsram(true);
    sprite_.setColorDepth(lgfx::color_depth_t::rgb565_nonswapped);
    if (sprite_.createSprite(800, 1280) == nullptr) return false;
    sprite_.setRotation(3);
    sprite_.fillScreen(TFT_BLACK);
    sprite_.setSwapBytes(false);
    partial_ = static_cast<uint16_t*>(heap_caps_aligned_alloc(64, partialBytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (esp_lcd_panel_disp_on_off(panel_, true) != ESP_OK) return false;
    ESP_LOGI("miruba-d1001", "display ready, %dx%d", int(sprite_.width()), int(sprite_.height()));
    return setBrightness(255);
  }

  UsbProvisioningConsole& serial() { return serial_; }
  lgfx::LovyanGFX& display() {
    dirty_.full();
    return sprite_;
  }

  lgfx::LovyanGFX& displayRegion(int x, int y, int w, int h) {
    dirty_.include(x, y, w, h);
    return sprite_;
  }

  uint64_t renderTransferCount() const { return transferCount_; }
  uint64_t renderTransferPixels() const { return transferPixels_; }
  uint64_t renderTransferMicros() const { return transferMicros_; }

  void update() {
    if (dirty_.empty() || panel_ == nullptr || sprite_.getBuffer() == nullptr) return;
    auto region = dirty_;
    const auto started = esp_timer_get_time();
    const auto* pixels = static_cast<const uint16_t*>(sprite_.getBuffer());
    // The DPI interface requires packed rows. Reuse one bounded aligned
    // PSRAM scratch buffer for narrow updates; larger updates use contiguous
    // full-width physical rows directly from the sprite.
    if (region.width() < 800 && partial_ && size_t(region.width()) * region.height() * 2 <= partialBytes) {
      for (int row = 0; row < region.height(); ++row)
        std::memcpy(partial_ + size_t(row) * region.width(),
                    pixels + size_t(region.top + row) * 800 + region.left,
                    size_t(region.width()) * sizeof(uint16_t));
      pixels = partial_;
    } else {
      region.left = 0;
      region.right = 800;
      pixels += size_t(region.top) * 800;
    }
    // Wait until the driver copies our pixels into its scanout buffer before
    // either the sprite or the scratch buffer can be mutated again.
    ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(panel_, region.left, region.top, region.right, region.bottom, pixels));
    if (xSemaphoreTake(transferDone_, pdMS_TO_TICKS(1000)) != pdTRUE) {
      ESP_LOGE("miruba-d1001", "LCD transfer timed out");
      xSemaphoreTake(transferDone_, portMAX_DELAY);
    }
    dirty_ = {};
    ++transferCount_;
    transferPixels_ += uint64_t(region.width()) * region.height();
    transferMicros_ += uint64_t(esp_timer_get_time() - started);
  }

  TouchSample touch() {
    TouchSample sample{};
    if (!touch_ || esp_lcd_touch_read_data(touch_) != ESP_OK) return sample;
    esp_lcd_touch_point_data_t points[5]{};
    uint8_t count = 0;
    if (esp_lcd_touch_get_data(touch_, points, &count, 5) != ESP_OK) return sample;
    if (count == 0) {
      sample.released = previousPressed_;
      sample.x = lastX_;
      sample.y = lastY_;
      previousPressed_ = false;
      return sample;
    }
    sample.rawX = points[0].x;
    sample.rawY = points[0].y;
    const auto point = tab5::landscapeFromPortrait(sample.rawX, sample.rawY, 800, 1280);
    sample.x = point.x;
    sample.y = point.y;
    sample.count = count;
    sample.pressed = true;
    lastX_ = sample.x;
    lastY_ = sample.y;
    previousPressed_ = true;
    return sample;
  }

  bool touchEnabled() const { return touch_ != nullptr; }
  BatteryState battery() const {
    const int millivolts = bsp_battery_voltage_read();
    const int percent = bsp_battery_percent_read();
    // The BSP's static voltage begins at zero before the first task sample.
    // Report unknown until a plausible cell voltage is available.
    return {millivolts >= 2500 && millivolts <= 5000 && percent >= 0 && percent <= 100
                ? percent
                : -1,
            bsp_battery_charge_status_read()};
  }
  bool setBrightness(int value) {
    const int percent = (std::clamp(value, 0, 255) * 100 + 127) / 255;
    return bsp_display_brightness_set(percent) == ESP_OK;
  }

  // Override the generic Arduino P4 variant with the D1001 BSP pins. The
  // Hosted constructor already uses these same sdkconfig values.
  void beginWireless() {
    WiFi.setPins(BSP_WIFI_SDIO_CLK, BSP_WIFI_SDIO_CMD, BSP_WIFI_SDIO_D0,
                 BSP_WIFI_SDIO_D1, BSP_WIFI_SDIO_D2, BSP_WIFI_SDIO_D3, BSP_WIFI_CHIP_PU);
    // Miruba stores its own network configuration. Avoid the C6's saved
    // station configuration and use RAM storage for this session.
    WiFi.persistent(false);
    WiFi.setAutoReconnect(false);
    if (WiFi.STA.begin(false)) {
      esp_wifi_disconnect();
      WiFi.disconnect(false, true);
    }
  }

  bool beginKeyboard() { return false; }
  KeyboardStatus keyboardStatus() const { return {}; }
  bool nextKey(KeyEvent&) { return false; }

 private:
  UsbProvisioningConsole serial_;
  lgfx::LGFX_Sprite sprite_;
  esp_lcd_panel_handle_t panel_ = nullptr;
  esp_lcd_touch_handle_t touch_ = nullptr;
  bool previousPressed_ = false;
  int lastX_ = -1;
  int lastY_ = -1;
  render::PortraitRegion dirty_{0, 0, 800, 1280};
  static constexpr size_t partialBytes = 64 * 1024;
  uint16_t* partial_ = nullptr;
  uint64_t transferCount_ = 0;
  uint64_t transferPixels_ = 0;
  uint64_t transferMicros_ = 0;
  SemaphoreHandle_t transferDone_ = nullptr;
  static bool transferComplete(esp_lcd_panel_handle_t, esp_lcd_dpi_panel_event_data_t*, void* context) {
    BaseType_t wake = pdFALSE;
    xSemaphoreGiveFromISR(static_cast<SemaphoreHandle_t>(context), &wake);
    return wake == pdTRUE;
  }
};

}  // namespace miruba
