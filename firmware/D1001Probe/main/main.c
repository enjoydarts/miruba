#include "esp32_p4_re_terminal_d1001.h"
#include "display.h"
#include "esp_chip_info.h"
#include "esp_log.h"
#include "esp_heap_caps.h"
#include "esp_flash.h"
#include "esp_system.h"
#include "esp_lcd_touch.h"
#include "esp_lcd_panel_ops.h"
#include "touch.h"
#include "esp_wifi.h"
#include "esp_netif.h"
#include "esp_event.h"
#include <stdlib.h>
#include <stdio.h>
#include <stdbool.h>
#include "nvs_flash.h"
#include "esp_err.h"

static const char *TAG = "miruba-d1001-probe";

void app_main(void)
{
    esp_chip_info_t chip;
    uint32_t flash_size = 0;
    esp_chip_info(&chip);
    ESP_ERROR_CHECK(esp_flash_get_size(NULL, &flash_size));
    ESP_LOGI(TAG, "target=reTerminal-D1001 idf=%s cores=%d revision=%d flash=%u",
             esp_get_idf_version(), chip.cores, chip.revision,
             (unsigned)(flash_size / (1024 * 1024)));
    ESP_LOGI(TAG, "resolution=%dx%d psram_free=%u",
             BSP_LCD_H_RES, BSP_LCD_V_RES,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));

    ESP_ERROR_CHECK(bsp_power_init());
    lv_display_t *display = bsp_display_start();
    if (!display) {
        ESP_LOGE(TAG, "display initialization failed");
        return;
    }
    bsp_display_backlight_on();
    bsp_display_lock(0);
    bsp_display_rotate(display, LV_DISPLAY_ROTATION_270);
    lv_indev_t *touch = bsp_display_get_input_dev();
    lv_obj_t *screen = lv_screen_active();
    lv_obj_set_style_bg_color(screen, lv_color_hex(0x101820), LV_PART_MAIN);
    lv_obj_t *title = lv_label_create(screen);
    lv_label_set_text(title, "D1001 PROBE 1280 x 800 / 日本語 123 + - %");
#if LV_FONT_SOURCE_HAN_SANS_SC_16_CJK
    lv_obj_set_style_text_font(title, &lv_font_source_han_sans_sc_16_cjk, LV_PART_MAIN);
#endif
    lv_obj_set_style_text_color(title, lv_color_hex(0xffffff), LV_PART_MAIN);
    lv_obj_align(title, LV_ALIGN_TOP_MID, 0, 30);
    const lv_color_t colors[] = {lv_color_hex(0xf44336), lv_color_hex(0x4caf50), lv_color_hex(0x2196f3), lv_color_hex(0xffeb3b)};
    for (int i = 0; i < 4; ++i) {
        lv_obj_t *box = lv_obj_create(screen);
        lv_obj_set_size(box, 90, 90);
        lv_obj_set_style_bg_color(box, colors[i], LV_PART_MAIN);
        lv_obj_align(box, (i == 0) ? LV_ALIGN_TOP_LEFT : (i == 1) ? LV_ALIGN_TOP_RIGHT : (i == 2) ? LV_ALIGN_BOTTOM_LEFT : LV_ALIGN_BOTTOM_RIGHT, 12, 12);
    }
    lv_obj_t *cross = lv_obj_create(screen);
    lv_obj_remove_style_all(cross);
    lv_obj_set_size(cross, 21, 21);
    lv_obj_set_style_border_width(cross, 2, LV_PART_MAIN);
    lv_obj_set_style_border_color(cross, lv_color_hex(0xffffff), LV_PART_MAIN);
    lv_obj_center(cross);
    lv_obj_t *hint = lv_label_create(screen);
    lv_label_set_text(hint, "Touch screen to verify input");
    lv_obj_align(hint, LV_ALIGN_BOTTOM_MID, 0, -30);
    bsp_display_unlock();
    ESP_ERROR_CHECK(bsp_display_brightness_set(30));
    vTaskDelay(pdMS_TO_TICKS(350));
    ESP_ERROR_CHECK(bsp_display_brightness_set(80));
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t wifi_config = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wifi_config));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_LOGI(TAG, "display and touch initialized; starting Wi-Fi scan");
    ESP_ERROR_CHECK(esp_wifi_scan_start(NULL, true));

    uint16_t count = 0;
    ESP_ERROR_CHECK(esp_wifi_scan_get_ap_num(&count));
    ESP_LOGI(TAG, "Wi-Fi scan networks=%u", count);
    ESP_ERROR_CHECK(esp_wifi_clear_ap_list());
    while (true) {
        bsp_display_lock(0);
        if (touch && lv_indev_get_state(touch) == LV_INDEV_STATE_PRESSED) {
            lv_point_t position;
            lv_indev_get_point(touch, &position);
            ESP_LOGI(TAG, "touch x=%ld y=%ld", (long)position.x, (long)position.y);
            lv_obj_align(cross, LV_ALIGN_TOP_LEFT, position.x - 10, position.y - 10);
            char label[64];
            snprintf(label, sizeof(label), "Touch x=%ld y=%ld", (long)position.x, (long)position.y);
            lv_label_set_text(hint, label);
        }
        bsp_display_unlock();
        vTaskDelay(pdMS_TO_TICKS(250));
    }
}
