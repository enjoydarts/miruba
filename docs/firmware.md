# Miruba firmware

Miruba targets the Tab5 ESP32-P4 application processor. The standard build supports touch. The A164 build adds the optional M5Stack Unit Keyboard.

## Build

Install [Arduino CLI 1.4.1](https://github.com/arduino/arduino-cli/releases/tag/v1.4.1) and the development dependencies from [CONTRIBUTING.md](../CONTRIBUTING.md). From the repository root:

```sh
python3 tools/arduino.py setup --locked --keyboard
make probe probe-a164 fw fw-a164
```

The outputs are under `build/Tab5Probe`, `build/Tab5Probe-a164`, `build/MirubaTab5`, and `build/MirubaTab5-a164`. Each contains the board identifier used for that build.

The locked build uses the M5Stack Tab5 board definition with the `prev3` chip setting, 16 MB flash, and PSRAM enabled. Check the detected target and its revision before uploading. Review the board package's menu settings when building for a different silicon revision.

The product uses the board core's public CA bundle by default. For a private HTTPS test endpoint, place the test CA's **public certificate** in `firmware/MirubaTab5/src/TrustAnchor.local.hpp`, then rebuild. The file is ignored by Git. The test endpoint's certificate must match the provisioned DNS hostname.

```cpp
#define MIRUBA_LOCAL_TRUST_ANCHOR
inline constexpr char MirubaTestRootCA[] = R"PEM(-----BEGIN CERTIFICATE-----
REPLACE_WITH_THE_PUBLIC_CA_PEM_BODY
-----END CERTIFICATE-----
)PEM";
```

## reTerminal D1001 (development)

A separate ESP-IDF 5.4.2 project builds the Seeed BSP and the shared application. The current configuration targets V1.0 with ESP32-P4 revision v1.3 and 32 MB flash. The connected board reported that silicon revision and flash size with esptool. V2.0 needs a separate ESP-IDF 5.5.5 or later profile, and runtime behavior remains pending hardware verification. Identify the physical board revision before selecting firmware. The independent dependency lock is [d1001.lock.json](../firmware/d1001.lock.json); the BSP stays at commit `5074d3b2f45626b261298e305aaf792036febc5a`.

Install ESP-IDF v5.4.2 using Espressif's documented installation procedure, enable the ESP32-P4 target and source its export script. Then run from the repository root:

```sh
python -m pip install idf-component-manager==2.4.11
make setup-fw-d1001
make probe-d1001
make fw-d1001
```

On a machine with Docker and the Tab5 toolchain, set `MIRUBA_D1001_DOCKER=1` before the commands to use the official pinned ESP-IDF image. For example, `MIRUBA_D1001_DOCKER=1 make verify-all` runs the full verification suite using separate build environments. The probe and product write to `build/D1001Probe` and `build/MirubaD1001` respectively. Successful builds include `build.log`, `manifest.json` and the IDF flash argument metadata. Use `D1001_REV=v1` for the detected board. V2.0 is rejected by this profile. The product uses the same application and generated protocol headers as Tab5, with a D1001-specific display and input platform. The battery level remains unknown until the board's battery hardware is supported.

Use `make fw-tab5` and `make fw-tab5-a164` for the original firmware layouts. `make fw-all` builds every product, and `make verify-all` additionally runs the existing host and probe checks. A missing dependency or incomplete D1001 build returns a failure. The release process continues to package the established Tab5 variants.

The D1001 is a development target. After a successful probe build and confirmation of the hardware revision, identify the USB serial port by comparing the connected-device lists. Preserve a verified factory restoration image for the actual hardware revision. For an authorized hardware test, use the same exported ESP-IDF environment and its generated flash layout:

```sh
idf.py -C firmware/D1001Probe -B build/D1001Probe -D SDKCONFIG="$PWD/build/D1001Probe/sdkconfig" -p "$PORT" flash monitor
```

For the product substitute `firmware/D1001` and `build/MirubaD1001` in the command. Keep the generated partition and bootloader files with the application. Existing NVS data and credentials need a device-specific backup before changing the flash layout. Use distinct device IDs and tokens for the two boards even when both use the same API endpoint. For shared live weather, authorize both device IDs with the documented `WEATHER_DEVICE_IDS` binding. For shared live traffic, keep `TRAFFIC_DEVICE_ID` as the legacy entry and add the other authorized device in `TRAFFIC_DEVICE_IDS`; all authorized devices share the same license settings, global provider budget and request intervals. The Tab5 USB provisioning protocol is retained. All D1001 hardware checks, including C6 wireless firmware compatibility, must be completed before distribution.

Official references: [Seeed D1001 hardware guide](https://wiki.seeedstudio.com/getting_started_with_reterminal_d1001/), [BSP](https://github.com/Seeed-Studio/reTerminal-D1001/tree/5074d3b2f45626b261298e305aaf792036febc5a), [Arduino as an ESP-IDF component](https://docs.espressif.com/projects/arduino-esp32/en/latest/esp-idf_component.html).

## Back up the device

Use a data-capable USB-C cable. Compare `python3 tools/arduino.py list` before and after attaching the device. Place the Tab5 in download mode using its documented button sequence, then confirm the re-enumerated port. Substitute that specific port in the following commands.

```sh
export PORT=/dev/cu.usbmodemREPLACE_ME
python3 -m pip install 'esptool>=5,<6'
python3 -m esptool --chip esp32p4 -p "$PORT" flash-id
umask 077
mkdir -p backups
BACKUP="backups/tab5-p4-$(date +%Y%m%d-%H%M%S).bin"
python3 -m esptool --chip esp32p4 -p "$PORT" read-flash 0 ALL "$BACKUP"
wc -c "$BACKUP"
shasum -a 256 "$BACKUP" > "$BACKUP.sha256"
```

Confirm the backup size against the device's detected flash size. Flash protection can affect whether a backup can be read or restored. Keep copies and serial logs private. See the [Tab5 hardware guide](https://docs.m5stack.com/en/core/Tab5) and [esptool commands](https://docs.espressif.com/projects/esptool/en/latest/esp32p4/esptool/basic-commands.html).

## Upload and diagnose

Close serial monitors, confirm the selected port, and start with the probe.

```sh
SKETCH=Tab5Probe
OUT="$PWD/build/$SKETCH"
arduino-cli --config-file .board/arduino-cli.yaml upload \
  --fqbn "$(cat "$OUT/selected-fqbn.txt")" --port "$PORT" \
  --build-path "$OUT" "firmware/$SKETCH"
python3 tools/arduino.py list
python3 tools/arduino.py monitor --port "$PORT"
```

Adjust `OUT` to the corresponding `-a164` directory for a keyboard build. Verify the display, touch at all four corners, flash and PSRAM values, and cold boot with no attached monitor. Close the monitor before using `python3 tools/probe_wifi.py --port "$PORT"` on a temporary 2.4 GHz test network.

After the probe checks, repeat the upload command with `SKETCH=MirubaTab5` and its matching output. To recover, return the P4 to download mode and upload a known-good build for that unit. For the factory firmware use the official image for the hardware revision. Keep the matching app, bootloader, partition binaries, and board identifier together.

## Favorites

Open **Favorites** (お気に入り), then **Ticker search** (銘柄検索) from the market board. Enter a US ticker or company name in Latin characters, such as `AAPL.US` or `Apple`. For Tokyo listings, enter the exchange's security code, such as `7203`. The on-screen keyboard works on both editions, and the A164 edition also accepts text from the physical keyboard. Select **Add** (追加) to save a result. Each registered device can save up to 32 favorites. Use the previous and next page controls to browse up to eight entries at a time.

Open a saved ticker to view its latest available price, change from the previous close, and 5-, 20-, and 60-day closing-price charts. Tokyo listings use J-Quants daily closes. US listings use EODHD daily closes and, in active mode, delayed quotes when available. A newly added ticker may show placeholders while the server collects its first data. Use **Refresh** to reload the latest stored quote. Remove a ticker from the favorites screen.

On the market board, **Comparison** (比較) cycles through index pages and then saved ticker pages. Both use the same row layout for price, change from the previous close, and quote time. The saved ticker list also shows price and change. Tap a right-hand row to open its quote in the main panel. When a different favorite is selected, the new ticker is shown while its price and chart load. Long names are shortened with an ellipsis to preserve the text size.

## Weather

Use the **Weather** (天気) control to switch from the market board. Choose **Now** (現在) for the temperature, humidity, and Japan Meteorological Agency regional forecast, **Hourly** (時間別) for the next eight hours, or **Weekly** (週間) for the five-day outlook. Weather icons accompany the Open-Meteo conditions in these views. The Japanese locality name comes from HeartRails Geo API. Select **Market** (相場) to return to the market board.

The current view also shows feels-like temperature, sea-level pressure, wind direction and speed, gusts, precipitation amount, and the current hour's precipitation probability where available. Below the regional forecast, up to three hourly forecasts show local time, a weather icon, temperature, and precipitation probability. The hourly view lists up to eight slots with humidity and wind speed where available. The weekly view includes daily precipitation probability and maximum wind speed.

Open **Overview** (概況) to read the JMA forecast report for the current forecast office. Use the previous and next controls to page through long reports. Open **Weather chart** (天気図) to view the latest observed surface chart for Japan and nearby waters, with its observation time in JST. Tap the chart or **Enlarge** (拡大) to use the full display height. Tap **Back** (戻る) to return to the chart tab. Both tabs fetch their content when opened. [JMA regional forecasts](https://www.jma.go.jp/bosai/forecast/) · [JMA weather charts](https://www.jma.go.jp/bosai/weather_map/)

The page refreshes every 15 minutes while it is open. Use **Refresh weather** (天気を更新) to request the latest snapshot from the Worker. The Worker uses a recent location shared by the deployment operator. [Live weather configuration](operations.md#live-weather-configuration) · [Weather data credits](operations.md#weather-data-credits)

## Battery

The status bar shows the estimated battery percentage. A lightning mark indicates that the Tab5 reports active battery charging. The percentage is shown as `--%` when the device lacks a valid battery reading. [Tab5 power management](https://docs.m5stack.com/en/arduino/m5tab5/power)

## Provision over USB

The device needs a reachable HTTPS origin, a trusted TLS certificate, an issued device token, and a 2.4 GHz Wi-Fi network. Register the hostname and optional port, for example `https://miruba.example.com:8443`. The firmware appends `/v1/board`.

On first boot, the Tab5 opens its touchscreen Wi-Fi setup. Select a network and connect. The Tab5 saves the network and synchronizes its clock to Japan Standard Time via NTP. Then connect the Tab5 to USB and provision the server origin and device token while keeping the saved Wi-Fi profile:

```sh
python3 tools/provision.py --port "$PORT" --keep-wifi
```

The command prompts for the HTTPS origin and device token (the token is not echoed). This requires firmware with `SET_API` USB setup support. To provision Wi-Fi and API credentials together in one USB operation, use the full flow below instead.

For an already provisioned device, use **Device info → USB setup** before running either USB provisioning command.

```sh
python3 tools/provision.py --port "$PORT"
```

The first-boot screen accepts USB setup automatically. The tool prompts for the token and Wi-Fi passphrases without echoing them. Automation can pass `--file` with a local JSON file owned by the current user and saved with mode `0600`. Use [the example](../config/device.example.json) as a template and replace all sample credentials. Run provisioning over a trusted local USB connection.

### Change Wi-Fi on the device

After initial provisioning, open **Device info → Wi-Fi settings** on the Tab5. The screen lists visible Wi-Fi networks found by a scan. Choose a network, or select **Rescan** to refresh the list. Previously saved networks can reuse their stored passphrase. For a new network, enter its passphrase with the touchscreen keyboard. Characters are masked while typing.

The A164 keyboard is also supported in the keyboard-enabled firmware build. On the network list, use **Up/Down** to move through supported networks, **Enter** to select, **R** to rescan, and **Esc** to return. Unsupported networks are dimmed and marked **非対応**; they cannot be selected. The firmware supports visible personal WPA2 and WPA3 networks. On the password screen, type the passphrase directly on the A164; use **Backspace** to delete, **Enter** to connect, and **Esc** to return to the list. Passphrases must contain 8–63 characters. The touchscreen keyboard remains available as well.

For local input diagnostics, connect USB and open the serial monitor at 115200 baud. Send the ASCII command `INPUT_STATUS` followed by a newline. The `TAB5 INPUT` response reports touch and keyboard availability and event counts, the current Wi-Fi page, and the scanned and supported network counts. It includes the last touch coordinates from the Wi-Fi list and the keyboard's mode and queue depth. The query omits touch coordinates from the password screen, key values, SSIDs, passphrases, and tokens. Close the monitor before running another USB serial tool.

Send `NETWORK_STATUS` over the same serial connection to read the uptime, ESP32 reset reason, whether the current boot followed an automatic network restart, Wi-Fi reconnect count, API status, selected symbol, firmware version, minimum remaining loop task stack, and free and largest contiguous internal heap. The command works while the market board is open and omits Wi-Fi and API credentials.

`TRAFFIC_STATUS` reports the selected traffic tab, whether it is visible or loading, its response state, and remaining times until the next request and display expiry. It omits traffic values, locations and credentials.

On-device setup supports visible personal WPA2 and WPA3 networks. The Tab5 verifies the Wi-Fi connection before saving the change. The selected network becomes the first of up to three saved profiles. Adding a fourth network replaces the last profile. If the connection or save fails, the previous saved profiles remain active. Open and enterprise networks cannot be selected. Use the USB provisioning method above to configure a hidden personal network or update profiles directly.

To clear settings, open the USB provisioning window and run `python3 tools/provision.py --port "$PORT" --clear`. When prompted, hold the device's USB setup control for five seconds and release it. Revoke the old token on the server before handing the device to a new owner.

For final validation on hardware, use the replay scenes to check manual selection, pinning, historical chart ranges, Wi-Fi recovery, TLS rejection, revoked credentials, and overnight brightness. Record results by hardware revision and repeat on the optional keyboard variant if used.

## Rendering quality and diagnostics

Miruba uses its existing LovyanGFX renderer on all three firmware builds. The
market chart uses linear-light interpolation before RGB565 quantization, a
screen-position-fixed 4×4 dither, antialiased lines and markers, and a reusable
PSRAM plot cache (180 KiB on Tab5, 280 KiB on D1001). The cache key is the visible
series length and exact close prices. Dates are drawn independently. If the
plot cache cannot be allocated, the plot is drawn directly.

Noto Sans JP grayscale coverage is rasterized offline at native sizes and
stored in a checked-in compressed atlas. The atlas covers the numeric symbols
at even sizes from 12 to 104 px, and the application's common Japanese and
ASCII characters at 16, 20 and 24 px. Text uses the existing layout bounds,
datum, clip and colors. Strings or sizes outside the atlas continue to use the
existing IPA Gothic fonts, including arbitrary company names and locations.
Small decoded glyphs and glyph lookups use fixed-capacity caches. The atlas is
licensed under the [SIL Open Font License](licenses/NotoSansJP-OFL.txt).
Ordinary builds require no font generation tools. To regenerate it with Pillow
and the original variable Noto Sans JP TTF, use
`python3 tools/generate-smooth-font.py --font /path/to/NotoSansJP.ttf`.

The D1001 keeps its RGB565 scanout. Clock, loading spinner, battery and
button updates can mark a dirty rectangle. The rotation-aware adapter aligns
and packs those updates into a single reusable 64 KiB PSRAM buffer, falling
back to contiguous full-width physical rows for larger updates. Full screen
updates take precedence. Unchanged clock text avoids a redraw during replay
and while waiting for NTP. Tab5 continues to draw directly through LovyanGFX.

Open **端末情報** to compare the RGB565 gradient with its dithered version,
alpha levels, an antialiased line, a circle and a board icon, and small Japanese
and numeric text. The screen also reports the latest and peak redraw durations
and chart cache hits. Send `RENDER_STATUS` over USB at 115200 baud to record
cumulative rendering counts and durations in microseconds, chart cache bytes
and hits/misses, glyph and decoded-mask cache hits/misses, and current/minimum
internal heap and PSRAM. D1001 additionally reports copied pixels, transfers,
and their cumulative duration, including rectangle packing. The transfer
fields are zero on Tab5, where the direct panel adapter does not expose copy
statistics. The response contains no provisioning data.

Run the rendering regression checks as part of `make check-kit` and compile
all three products with `make fw-all`. A repeatable host color-generation
benchmark compares the optimized four-phase row generation against identical
per-pixel interpolation and quantization. It excludes LCD I/O:

```sh
c++ -O2 -std=c++17 -Wall -Wextra -Werror tools/render-benchmark.cpp -o build/render-benchmark
build/render-benchmark
```

For hardware validation, use the same replay scenes on Tab5 standard, Tab5
A164 and D1001. Inspect the diagnostic patterns and prices at normal viewing
distance, exercise 5/20/60-day charts and compare the information density,
check touch and A164 key response, and record `RENDER_STATUS` before and after
repeated redraws and extended operation. Verify that D1001 clock-only updates
copy less than a full frame, that unchanged series produce cache hits, and
that free memory remains stable. Visual quality and sustained runtime
performance require measurements on the devices themselves.

## Traffic

Use the same **Market** (相場), **Weather** (天気), and **Traffic** (交通) buttons in the header to switch screens. The market screen shows the chart, index rows and existing selection controls. The weather overview shows the current conditions and forthcoming hourly values; tap a weather panel for the full detail. Tap the selected header button to return to its overview.

Traffic opens on an overview with large congestion, accident and restriction counts. Tap a count to open its incident list, or open **Nearby highways** (周辺高速) for a full-width, single-column road list. Tap a road to open its associated incidents. Use the page controls and back button to navigate the lists. All traffic pages use one complete snapshot of matched traffic events around the latest saved Vistink location, including every incident behind the displayed counts. Tapping a count, a road or a list page reads the snapshot in RAM without issuing a network request. The highway view groups the reports by road number and shows congestion, accident and restriction counts plus maximum reported delay and affected distance. The values refer to individual reported events and do not estimate unreported roads or whole-route travel times. A closure is reported only from an explicit closure incident. The data is reference information; check road operators for current restrictions before travel.

Traffic updates only on its visible screen. The server controls the next permitted request time. With the operator-authorized last-display policy, the last successful snapshot remains in volatile RAM until a successful replacement, with its original acquisition timestamp, even if the next acquisition fails or is throttled. Credentials or configuration changes clear it. It is cleared on reboot and is never saved to flash. **REPLAY** marks synthetic traffic data. Both standard and A164 firmware use the nearby dashboard.
