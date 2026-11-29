# Done

- Initial build: commit 282e85e.

## 2026-11-26

- [x] TD-2 Subscribe the IMU and HTTP tasks to the task watchdog (`esp_task_wdt_add`), and feed it in their loops, so a hung task reboots the board instead of going quiet. Check by blocking a task on purpose in a test build.
- [x] TD-8 Show health in `/status` and on the page: last reset reason, and a count of samples a stream skipped because its reader fell behind the ring.
- [x] TD-6 Page reconnect backs off from 0.5 s to 5 s while the board is unreachable, and resets once it's live.
- [x] TD-7 Re-anchor the page's wall clock from `/status` every 30 s instead of once per connection, so bump times stay within 0.1 s over hours.
- [x] TD-12 Pin the PlatformIO platform to the version known to build and run (currently unpinned `espressif32`).
- [x] TD-13 README privacy note: the sensor picks up voice-band vibration, so saved sessions can contain it.

- [x] TD-11 GitHub Action: `node test/pure.test.js`, the native helper test, and `pio run` on every push and PR.
- [x] TD-19 Wire both test suites into one command (`tools/test.sh` or a `pio test` native env), and use it from TD-11 and the README.

Notes:
- TD-2: tested with the `s3-wdt-test` build. `GET /hang` led to a reboot with "last reset: task watchdog".
- TD-8: the review also moved the "which resets are faults" decision into the firmware (`reset_fault` in `/status`).
  An overwritten resume point no longer counts as skipped; only lag that builds up mid-stream does.
- TD-12: an unpinned `espressif32` resolves to the official Arduino 2.x platform, which can't build this code.
  Pinned to pioarduino 55.03.37.
- TD-11/TD-19: `tools/test.sh [--build]` runs everything; `.github/workflows/ci.yml` runs it with the firmware build on push and PR.

## 2026-11-28

- [x] TD-35 Orientation view: a 3D buggy or plane on the page that turns as the board does, so anyone can see what the sensor is reporting.
  - [x] TD-35.1 Complementary (Mahony-style) attitude filter in the PURE block: gyro integration, accel correction low-passed at 5 Hz and trusted less as |a| leaves 1 g, gyro bias learned while still. Runs on every sample in the processor, with a quaternion kept every HOP so playback can be scrubbed. Tests: conventions, tilt convergence, gyro/accel agreement, bias learning, no false bias from a steady turn, 1.5 g vibration, heading kept over a gap.
  - [x] TD-35.2 "level here" and "turn 90°" reference (mounting saved in localStorage), with tests for a crooked mount and a turned front.
  - [x] TD-35.3 Hand-written flat-shaded renderer (convex parts, back-face culling, far-to-near parts, ground grid, shadow), no libraries since the access point has no internet. Tests: planar outward faces, culling, on screen.
  - [x] TD-35.4 "visualize" toggle (key v) with the panel at the top of the side column; live it shows the latest sample, otherwise the view centre, marked by a white line on the charts. The demo's roll now matches its gyro x.
  - [ ] TD-35.5 Hardware check: moved to `TODO_SCRAPS.md`.

Notes:
- TD-35: replay costs about 0.7 s more per hour of data (0.9 s to 1.6 s per hour in node).

## 2026-11-29

- [x] TD-9 Version the stream frame: bits 4-7 of the header flags carry the frame version (1 since TD-36, 0 before). The page refuses a version it does not know, stops reconnecting and says to reload.
- [x] TD-36 Compass heading from the ICM-20948's AK09916 magnetometer.
  - [x] TD-36.1 Firmware: bypass mode, AK09916 at 100 Hz (continuous mode 4), read ST1..ST2 in one go, overflow (HOFL) gives no reading; retries every 5 s if missing. Ring and stream records are 18 bytes (the latest reading held between updates); `/csv` gains mx/my/mz in µT; `/status` gains `mag_ok` and `mag_errors`. `magDecode` in `web_util.h` with a host test. Register facts checked against the AK09916C datasheet.
  - [x] TD-36.2 Page: frame versions 0 and 1; the magnetometer kept every HOP; heading pulled to magnetic north (about the vertical only) while the field strength is within 25% of the calibrated one and tilt is trusted; the first good reading sets it outright.
  - [x] TD-36.3 Calibration: axis-aligned ellipsoid fit (hard-iron offset, per-axis scale) with coverage, field-strength and scatter checks, then the one of 24 axis rotations under which the field turns as the gyro says (dm/dt = m x w), so the magnetometer's mounting inside the package is measured, not assumed. Saved in the browser.
  - [x] TD-36.4 View: with the compass, heading is a bearing (N into the screen); without, relative to level here as before.
  - [x] TD-36.5 Session files carry the magnetometer per HOP and the calibration in a trailing block (older pages ignore it); replay reproduces the live orientation exactly. The demo has a matching synthetic magnetometer.
  - [ ] TD-36.6 Hardware check: moved to `TODO_SCRAPS.md`.

Notes:
- TD-36: the ring grows from 12 to 18 bytes a sample (2.4 MB of PSRAM for 120 s); the internal-RAM fallback drops from 10 s to 6 s.
- [x] Page fix (no TD): a canvas grew by the screen's pixel ratio each time its width changed (`setup()` re-read the height attribute it had just overwritten). On a phone at 2.8x the orientation canvas reached 38 737 px and hid the panel. Design height is now read once; the orientation text wraps. Found by reading the live page on the phone over adb.
- [x] Page fix (no TD): an exception in any part of the draw loop no longer stops it (it used to freeze the page until reload); the error is shown in the header. The attitude filter resets itself if its state ever turns non-finite.
- [x] Flashing (no TD): uploads need no BOOT/RESET presses. `ARDUINO_USB_MODE=1` (hardware USB-Serial/JTAG instead of TinyUSB, which re-enumerated on reset) and a watchdog reset after upload; the monitor leaves RTS/DTR low. Checked with repeated uploads from running firmware.

Notes:
- TD-36 calibration: the first version took the field's rate of change over one HOP (28 ms); on a real hand tumble the noise hid the axis rotation. Over 0.15 s it is clear. The real tumble is now a test fixture (`test/fixtures/tumble-cal.json`); the board's magnetometer reads the board's (x, -y, -z), inclination +32 deg, 29.5 uT (Costa Rica, about +30 to +35 deg expected).
