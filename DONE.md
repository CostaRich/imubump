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
