# Build dependencies

Miruba's [MIT license](../LICENSE) covers its own source and documentation. Builds use third-party components under their respective licenses. The module versions for the server are in [go.mod](../server/go.mod). The ESP32-P4 toolchain and libraries are specified by the firmware lock file.

| Component | Source and license information |
| --- | --- |
| Go | [Go source and license](https://github.com/golang/go/blob/master/LICENSE) |
| SQLite driver | [modernc.org/sqlite source and license](https://gitlab.com/cznic/sqlite) |
| M5Stack board package | [Official board package index](https://static-cdn.m5stack.com/resource/arduino/package_m5stack_index.json) |
| Arduino ESP32 core | [Espressif Arduino core source and license](https://github.com/espressif/arduino-esp32) |
| ESP-IDF | [Espressif ESP-IDF source and component notices](https://github.com/espressif/esp-idf) |
| M5Stack display and device libraries | [M5Unified](https://github.com/m5stack/M5Unified), [M5GFX](https://github.com/m5stack/M5GFX) |
| Optional keyboard and dependencies | [M5Unit-KEYBOARD](https://github.com/m5stack/M5Unit-KEYBOARD), [M5UnitUnified](https://github.com/m5stack/M5UnitUnified), [M5HAL](https://github.com/m5stack/M5HAL), [M5Utility](https://github.com/m5stack/M5Utility) |
| ArduinoJson | [ArduinoJson source and license](https://github.com/bblanchon/ArduinoJson) |

To rebuild firmware with the same toolchain, check out the revision listed in the bundle's `COMMIT` file and follow the [firmware build guide](firmware.md). The Arduino configuration under `.board/` is workspace-local. You can build there with modified libraries as well.
