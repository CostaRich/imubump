# imubump design goals

What this project is for, how we'd know it works, and what it deliberately isn't.
Started 2026-11-26. **[I]** marks judgment rather than fact.

## Why

Most cheap accelerometer projects stop at printing numbers to serial. The interesting questions,
like how hard something hit, whether a motion ran smoothly, or what frequency is ringing, need a
fast sample rate, no lost samples, and analysis you can see while it happens. imubump is a
small wireless sensor plus a browser page that answers them.

## Goals

Each goal has a test. A goal without a test is a wish.

| # | Goal | Met when |
|---|---|---|
| G1 | **No silent data loss.** Every lost sample is counted and shown | FIFO overflow, I2C error, stream gap and board-reboot counters are all visible on the page, and a 1 h soak with two viewers shows zero unexplained gaps |
| G2 | **Impacts measured, not just detected.** Each bump reports peak, energy, Δv, duration and dominant frequency | Δv within 5% of analytic on a synthetic half-sine pulse; energy scales with amplitude squared (both in `test/pure.test.js`) |
| G3 | **Self-contained.** One board and a browser; no internet, cloud, app install or external libraries | The page works on the board's own access point with no other network; the firmware builds with only the Arduino core |
| G4 | **Long sessions you can go back through.** History, zoom, save, replay, re-analyse | 2 h kept in a tab under 200 MB; a saved session replays with identical samples and re-runs detection with new settings |
| G5 | **Learns what normal looks like.** A baseline built from good runs flags anything outside it | Envelope built from N recorded runs; CUSUM/EWMA alarms with a measured false-alarm rate on held-out good runs (TD-1) |
| G6 | **Buildable by someone else.** Off-the-shelf parts and a README that's enough | A second unit built from the README alone streams on first boot |

### Not goals

- **A secured or multi-user device.** It's a bench instrument on a local network (see Operational concerns).
- **Cloud upload, accounts, phone apps.**
- **Metrology-grade accuracy.** Numbers are consistent and comparable between runs on the same unit.
  They are not calibrated or traceable.
- **Orientation or sensor fusion.** The magnetometer and the DMP are unused. Vibration and impacts don't need them.
- **Rates above the IMU's filtered 1.125 kHz over I2C.** SPI and higher rates are a TODO, not a promise.

## Operational concerns

Triage of the system-design checklist, 2026-11-26. Trigger: the first network listener, and WiFi
credentials stored on the device.

**Applies now**
- Watchdog / hang recovery (109): a large CSV export under load already tripped the task watchdog. Fixed with yields.
  Only the idle task is watched. Mitigation: subscribe the IMU and HTTP tasks to the task watchdog,
  so a hung task reboots the board instead of going quiet. TD-2.
- Input validation at the trust boundary (105): anyone on the AP or a joined network can send requests.
  There's now a 3 s deadline, fixed buffers and strict field decoding. The parse logic lives in `main.cpp` and can't
  be tested on the host. Mitigation: move it to `web_util.h` and fuzz it there. TD-3.
- Secrets at rest / weak shared secret (67, 72): the AP password is a constant in public source, and the saved WiFi
  password sits unencrypted in NVS. Mitigation: a per-device AP password derived from the MAC and printed on serial.
  NVS encryption deferred (below). TD-4.
- CSRF / CORS (76, 77): the WiFi endpoints require a custom header; CORS was removed from `/status`. Done; keep it that way.
  New mutating endpoints must use one shared token check. TD-5.
- Retries / backoff (12, 13): the page reconnects every 500 ms forever. Harmless with one viewer, noisy on a dead link.
  Mitigation: back off to 5 s. TD-6.
- Clock skew (96): bump wall times come from one anchor per connection and drift a few s/h. That matters as soon as
  bumps are matched against another system's logs. Mitigation: re-anchor from `/status` every 30 s. TD-7.
- Observability (58, 59, 61): counters are in `/status`; the reset reason is only on serial. Mitigation: add the reset reason
  and the stream-skip count to `/status` and the page. TD-8.
- Schema versioning (82): `.imub` files have a version; stream frames don't. Mitigation: reserve a flags bit and a
  version byte before the first format change. TD-9.
- Testing strategy (102): host tests cover the page and helpers. The firmware runs untested except by hand.
  Mitigation: a scripted soak test (1 h, two streams, CSV pulls) that asserts no reset and no gaps. TD-10.
- CI (6): it's a public repo, so contributors need a gate. Mitigation: a GitHub Action that runs both test suites and `pio run`. TD-11.
- Dependency pinning (107): `platform = espressif32` is unpinned. Mitigation: pin the platform version that's known to work. TD-12.
- Privacy (106): a 1 kHz accelerometer picks up voice (humming is visible on the spectrogram), so a saved session
  may contain speech-band vibration. Mitigation: a README note. TD-13.

**Deferred**
- OTA update and rollback (111): flashing over USB is fine on the bench. Revisit when a unit is mounted somewhere USB can't reach.
- NVS encryption (72): needs flash encryption and secure boot, which brick a careless reflash. Revisit when units leave the owner's hands.
- Calibration and drift (113): Δv and energy use baseline-relative accel. Revisit when numbers are compared across units.
- Thermal and environmental limits (114): indoor use. Revisit before mounting near motors, outdoors, or in an enclosure in the sun.
- Rate limiting (1): two streams maximum, one request at a time. Revisit if a second kind of client (scripts, dashboards) appears.

**Not applicable**
- Load balancing, proxies, gateways, containers, service discovery, circuit breakers, queues, pub/sub, sagas, cron (2-5, 7-10, 14-21):
  a single device serving one or two browsers on a LAN.
- Databases, replication, consistency and locking (25-38, 81): no database. One writer per buffer, using atomics.
- Scaling, CDN, deployment strategies, fleet health, SLOs and tracing (45-57, 60, 62-66): one device, no fleet, no service.
- IAM, OAuth, JWT, WAF, DDoS, SQLi, SSRF (68-70, 74, 75, 78, 80): no accounts, no SQL, the device makes no outbound requests.
  XSS (79): untrusted strings such as SSIDs are only inserted as text.
- TLS / encryption in transit (71, 73): WPA2 on the link; certificates on an AP-only device aren't worth it. Revisit with TD-4 if units leave the owner's hands.
- DR, backups, multi-region, cold starts (83-90): sessions are user-saved files; the device holds only 120 s of RAM.
- HTTP/2, gRPC, webhooks, DNS beyond mDNS, CLI/script items (97-101, 116-121): plain HTTP/1.1 stream; no CLI.
