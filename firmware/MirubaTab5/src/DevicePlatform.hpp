#pragma once

#include <M5Unified.h>
#include <WiFi.h>
#include "PlatformTypes.hpp"

#if MIRUBA_HAS_KEYBOARD
#include <Wire.h>
#include <M5UnitUnified.h>
#include <M5UnitUnifiedKEYBOARD.h>
#include <M5Utility.h>
#include <M5HAL.hpp>
#endif

namespace miruba {
class DevicePlatform {
 public:
  bool begin() {
    auto cfg = M5.config();
    M5.begin(cfg);
    M5.setTouchButtonHeightByRatio(100);
    Serial.begin(115200);
    auto& d = display();
    if (d.height() > d.width()) d.setRotation(3);
    return d.width() == 1280 && d.height() == 720;
  }
  auto& serial() { return Serial; }
  lgfx::LovyanGFX& display() { return M5.Display; }
  lgfx::LovyanGFX& displayRegion(int, int, int, int) { return display(); }
  // Tab5 draws directly to the panel through LovyanGFX; DMA copy statistics
  // are only available on the D1001 framebuffer adapter.
  uint64_t renderTransferCount() const { return 0; }
  uint64_t renderTransferPixels() const { return 0; }
  uint64_t renderTransferMicros() const { return 0; }
  void update() {
    M5.update();
#if MIRUBA_HAS_KEYBOARD
    if (hasKeyboard_) units_.update();
#endif
  }
  bool touchEnabled() const { return M5.Touch.isEnabled(); }
  TouchSample touch() const {
    const auto detail = M5.Touch.getDetail();
    const auto raw = M5.Touch.getTouchPointRaw();
    return {detail.x, detail.y, raw.x, raw.y, M5.Touch.getCount(), detail.isPressed(), detail.wasReleased()};
  }
  BatteryState battery() const {
    const float voltageMv = M5.Power.getBatteryVoltage();
    return {voltageMv >= 5500.0f && voltageMv <= 9000.0f ? M5.Power.getBatteryLevel() : -1,
            bool(M5.Power.isCharging())};
  }
  void setBrightness(int value) { M5.Display.setBrightness(value); }
  void beginWireless() {
    WiFi.setPins(GPIO_NUM_12, GPIO_NUM_13, GPIO_NUM_11, GPIO_NUM_10, GPIO_NUM_9, GPIO_NUM_8, GPIO_NUM_15);
  }
  bool beginKeyboard() {
#if MIRUBA_HAS_KEYBOARD
    auto cfg = keyboard_.config();
    cfg.mode = m5::unit::tab5_keyboard::Mode::HID;
    cfg.start_periodic = true;
    cfg.irq_pin = -1;
    cfg.interval_ms = 20;
    keyboard_.config(cfg);
    Wire.end();
    if (!Wire.begin(0, 1, keyboard_.component_config().clock)) return false;
    if (!units_.add(keyboard_, Wire) || !units_.begin()) return false;
    keyboard_.writeRgbMode(m5::unit::tab5_keyboard::RgbMode::Bind);
    hasKeyboard_ = true;
    return true;
#else
    return false;
#endif
  }
  KeyboardStatus keyboardStatus() {
    KeyboardStatus status{};
#if MIRUBA_HAS_KEYBOARD
    status.ready = hasKeyboard_;
    m5::unit::tab5_keyboard::Mode mode{};
    m5::unit::tab5_keyboard::RgbMode rgbMode{};
    uint8_t depth = 0;
    if (hasKeyboard_ && keyboard_.readMode(mode)) status.mode = int(mode);
    if (hasKeyboard_ && keyboard_.readRgbMode(rgbMode)) status.ledMode = int(rgbMode);
    if (hasKeyboard_ && keyboard_.readEventCount(depth)) status.pending = int(depth);
#endif
    return status;
  }
  bool nextKey(KeyEvent& key) {
#if MIRUBA_HAS_KEYBOARD
    if (hasKeyboard_ && !keyboard_.empty()) {
      const auto event = keyboard_.oldest();
      keyboard_.discard();
      key = {};
      if (event.type == m5::unit::tab5_keyboard::EventType::Hid)
        key = {event.hid.keycode, event.modifier};
      return true;
    }
#else
    (void)key;
#endif
    return false;
  }
 private:
#if MIRUBA_HAS_KEYBOARD
  m5::unit::UnitUnified units_;
  m5::unit::UnitTab5Keyboard keyboard_;
  bool hasKeyboard_ = false;
#endif
};
}  // namespace miruba
