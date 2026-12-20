# Build dependencies

Miruba's [MIT license](../LICENSE) covers its own source and documentation. Builds use third-party components under their respective licenses. The Worker tooling is pinned in [package-lock.json](../server/package-lock.json). The ESP32-P4 toolchain and libraries are specified by the [Tab5 lock](../firmware/toolchain.lock.json) and the [D1001 V1.0 lock](../firmware/d1001.lock.json).

| Component | Source and license information |
| --- | --- |
| Cloudflare CLI and Workers runtime | [Cloudflare Workers SDK](https://github.com/cloudflare/workers-sdk), [workerd](https://github.com/cloudflare/workerd) |
| Legacy Go comparison server | [Go source and license](https://github.com/golang/go/blob/master/LICENSE), [modernc.org/sqlite](https://gitlab.com/cznic/sqlite) |
| M5Stack board package | [Official board package index](https://static-cdn.m5stack.com/resource/arduino/package_m5stack_index.json) |
| Arduino ESP32 core | [Espressif Arduino core source and license](https://github.com/espressif/arduino-esp32) |
| ESP-IDF | [Espressif ESP-IDF source and component notices](https://github.com/espressif/esp-idf) |
| M5Stack display and device libraries | [M5Unified](https://github.com/m5stack/M5Unified), [M5GFX](https://github.com/m5stack/M5GFX) |
| Japanese fonts in M5GFX | [IPA Font License Agreement in the pinned M5GFX source](https://github.com/m5stack/M5GFX/tree/0.3.1/src/lgfx/Fonts/IPA) |
| Noto Sans JP native-size coverage atlas | [Bundled SIL Open Font License 1.1](licenses/NotoSansJP-OFL.txt), [font generation guide](firmware.md#rendering-quality-and-diagnostics) |
| Optional keyboard and dependencies | [M5Unit-KEYBOARD](https://github.com/m5stack/M5Unit-KEYBOARD), [M5UnitUnified](https://github.com/m5stack/M5UnitUnified), [M5HAL](https://github.com/m5stack/M5HAL), [M5Utility](https://github.com/m5stack/M5Utility) |
| Seeed D1001 BSP | [Pinned source and notices](https://github.com/Seeed-Studio/reTerminal-D1001/tree/5074d3b2f45626b261298e305aaf792036febc5a) |
| D1001 wireless components | [ESP-Hosted MCU](https://github.com/espressif/esp-hosted-mcu), [ESP Wi-Fi Remote](https://github.com/espressif/esp-wifi-remote) |
| D1001 probe display | [LVGL and font notices](https://github.com/lvgl/lvgl) |
| ArduinoJson | [ArduinoJson source and license](https://github.com/bblanchon/ArduinoJson) |

To rebuild firmware with the same toolchain, check out the revision listed in the bundle's `COMMIT` file and follow the [firmware build guide](firmware.md). The Arduino configuration under `.board/` is workspace-local. You can build there with modified libraries as well.

The upstream projects carry notices for their components, including fonts and SDK libraries. Use the revisions in [the firmware toolchain lock](../firmware/toolchain.lock.json) to check the notices and any source redistribution requirements before redistributing compiled firmware. The [data credits](operations.md#weather-data-credits) and live provider terms cover the content displayed by the firmware separately from these software licenses.
