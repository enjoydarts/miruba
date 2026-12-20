idf_component_register(SRCS "main.c" INCLUDE_DIRS "." REQUIRES esp32_p4_re_terminal_d1001 PRIV_REQUIRES espressif__esp_lcd_touch esp_lcd spi_flash nvs_flash esp_wifi esp_netif esp_event esp_timer)
