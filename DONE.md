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
