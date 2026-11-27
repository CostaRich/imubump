# TODO — backlog

## Learned baseline and anomaly alarms (design goal G5)

- [ ] TD-1 Learn "normal" from good runs and flag anything outside it
  - [ ] TD-1.1 Features per 50 ms window: vibration RMS, low-passed accel, power in about 12 log-spaced bands from the spectrogram. Pure function with tests.
  - [ ] TD-1.2 Run segmentation: a run starts at a mark or an external trigger (TD-21). Optionally split phases from the low-passed accel (speeding up, constant speed, slowing down, stopped).
  - [ ] TD-1.3 Envelope: for each phase or time bin, the mean and sd (or p5/p50/p95) of each feature over N selected runs. Saved as JSON and loadable in the page.
  - [ ] TD-1.4 Score a run: z per feature per window, with CUSUM and EWMA on top. Show the alarm on the page and in the bump list.
  - [ ] TD-1.5 "Excess" spectrogram: per-band power above the envelope mean, in sd units, so only abnormal energy lights up.
  - [ ] TD-1.6 Calibrate k and h (CUSUM) and lambda and L (EWMA) from held-out good runs to a target false-alarm rate. Report that rate on the page.
- [ ] TD-14 Roughness score: average vibration energy per second over a selection or the current view, for comparing surfaces or runs with one number.
- [ ] TD-21 External trigger input: a spare GPIO edge becomes a mark carrying the board's own timestamp, for lining runs up with another machine.

## Firmware

- [ ] TD-3 Move request-line, header and body parsing into `web_util.h` as a pure state machine. Host tests, plus a small fuzz loop over random bytes.
- [ ] TD-4 Per-device AP password derived from the MAC, printed on serial at boot and shown in the README as how to find it. The constant is kept only as a build flag override.
- [ ] TD-5 Split `serverTask` into parse, route and handlers, with one `requireToken()` used by every endpoint that changes state.
- [ ] TD-9 Version the stream frame: a flags bit or version byte, and the page refuses frames it doesn't understand, with a clear message.
- [ ] TD-16 SPI at 7 MHz, with the option of the filters off for higher rates (accel up to 4.5 kHz). Compare noise and aliasing against the 1.125 kHz I2C setup.
- [ ] TD-17 Run `/csv` on its own task (counted like streams) so an export doesn't stall the page or `/status`.
- [ ] TD-18 One `sendHeaders()` helper for all HTTP responses (four hand-written copies today).

## Project

- [ ] TD-11 GitHub Action: `node test/pure.test.js`, the native helper test, and `pio run` on every push and PR.
- [ ] TD-19 Wire both test suites into one command (`tools/test.sh` or a `pio test` native env), and use it from TD-11 and the README.
- [ ] TD-20 README hardware notes for battery power (USB power bank, expected current, run time) and mounting on mobile robots.
