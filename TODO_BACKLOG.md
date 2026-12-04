# TODO — backlog

## Learned baseline and anomaly alarms (design goal G5)

- [ ] TD-1 Learn "normal" from good runs and flag anything outside it
  - [x] TD-1.1 Features per 50 ms window: vibration RMS, low-passed accel, power in about 12 log-spaced bands from the spectrogram. Pure function with tests.
  - [ ] TD-1.2 Run segmentation: a run starts at a mark or an external trigger (TD-21). Optionally split phases from the low-passed accel (speeding up, constant speed, slowing down, stopped).
    - Decided 2026-11-28: a run is `[mark, next mark)`, or `[mark, end of data)` for the last mark. Runs that contain a recorded gap are excluded. No phase splitting in this version: time bins from the run start stand in for phases. Pure function `runsFromMarks(P)` returning `[{start, end}]`, with tests. Does not wait for TD-21.
  - [ ] TD-1.3 Envelope: for each phase or time bin, the mean and sd (or p5/p50/p95) of each feature over N selected runs. Saved as JSON and loadable in the page.
    - Decided 2026-11-28: time bins of 250 ms (5 feature windows) from the run start; mean and sd per feature per bin (not percentiles); a bin needs at least 3 runs covering it, and sd is floored at 5% of the feature's overall sd so a quiet bin cannot give infinite z. The envelope is as long as the shortest selected run.
    - Selection: a "baseline from view" button uses every run whose start mark is inside the current view. "save baseline" and "load baseline" buttons sit next to save and open.
    - File: JSON `{format: "imubump baseline", version: 1, fs, fc, win, binWindows, bandHz, features: [names], runs: N, bins: [{n, mean: [...], sd: [...]}]}`. Loading refuses a baseline whose `fs` (beyond 1%), `fc`, `win` or band edges differ from the current processor, with a message saying which.
    - Pure functions `buildEnvelope(P, runs)`, `encodeBaseline`, `decodeBaseline`, with tests.
  - [ ] TD-1.4 Score a run: z per feature per window, with CUSUM and EWMA on top. Show the alarm on the page and in the bump list.
    - Decided 2026-11-28: `z = (x - mean) / sd` against the window's bin. Per feature, a one-sided upper CUSUM `S = max(0, S + z - k)` alarming at `S > h`, and a two-sided EWMA `E = lambda * z + (1 - lambda) * E` alarming at `|E| > L * sqrt(lambda / (2 - lambda))`. Defaults k 0.5, h 5, lambda 0.2, L 3. Both reset at each run start. Windows past the end of the envelope are not scored.
    - Pure function `scoreRun(P, run, envelope, params)` returning per-window z and the alarms `[{seq, feature, kind, value}]`, with tests on a synthetic run that has an injected band-power step.
    - Page: one list row per alarm (first alarm per feature per run, a third colour), and a tinted overlay on the vibration chart from the alarm to the end of the run. Scoring runs when a baseline is loaded and when a run ends (the next mark, or playback load).
  - [ ] TD-1.5 "Excess" spectrogram: per-band power above the envelope mean, in sd units, so only abnormal energy lights up.
  - [ ] TD-1.6 Calibrate k and h (CUSUM) and lambda and L (EWMA) from held-out good runs to a target false-alarm rate. Report that rate on the page.
    - Decided 2026-11-28: k and lambda stay at their defaults; h and L are searched (bisection) so that at most the target fraction of held-out runs alarm. Target defaults to 5% of runs. Hold-out: every third selected run is left out of the envelope. The page reports the achieved rate and the number of held-out runs it rests on.
    - The pure function and its seeded synthetic test can be done without hardware. The item stays open until it has been run on real recordings (at least 20 good runs supplied by the owner); a rate measured on synthetic data does not meet G5.
- [ ] TD-14 Roughness score: average vibration energy per second over a selection or the current view, for comparing surfaces or runs with one number.
- [ ] TD-21 External trigger input: a spare GPIO edge becomes a mark carrying the board's own timestamp, for lining runs up with another machine.

## Firmware

- [ ] TD-3 Move request-line, header and body parsing into `web_util.h` as a pure state machine. Host tests, plus a small fuzz loop over random bytes.
- [ ] TD-31 Per-device access point password, replacing TD-4 (moved to `TODO_DEFERRED.md`). Generated once from `esp_random()` after WiFi is started (10 characters from an unambiguous alphabet, no 0/O/1/l/I), stored in the `wifi` NVS namespace, printed on serial at every boot, and never included in `/status`. `-DIMUBUMP_AP_PASS="..."` overrides it at build time. The README says how to read it from serial and how to reset it (erase flash). Formatting random bytes into the alphabet is a pure helper in `web_util.h` with a host test.
- [ ] TD-5 Split `serverTask` into parse, route and handlers, with one `requireToken()` used by every endpoint that changes state.
- [ ] TD-16 SPI at 7 MHz, with the option of the filters off for higher rates (accel up to 4.5 kHz). Compare noise and aliasing against the 1.125 kHz I2C setup.
- [ ] TD-17 Run `/csv` on its own task (counted like streams) so an export doesn't stall the page or `/status`.
- [ ] TD-37 Move the magnetometer's poll state machine (`magPoll` in `src/main.cpp`: read cadence, stale after 200 ms, restart after 1 s without new data, give up after 21 failed reads, retry every 5 s) into `web_util.h` as a pure struct with `now` and the read result passed in, and host-test it with a scripted sequence of reads. It is checked on hardware only today, and it is the least obvious firmware logic from TD-36.
- [ ] TD-18 One `sendHeaders()` helper for all HTTP responses (four hand-written copies today).
- [ ] TD-32 `/csv` timestamps: `t_s` is computed in single-precision float from the nominal 1125 Hz, so after about 4 h of uptime adjacent rows share a timestamp, and the times disagree with the page (which uses the measured rate). Use double arithmetic and the measured rate (`g_rate`, falling back to nominal when it is 0), and state the rate used in a `# rate_hz=` comment line after the header. Row formatting moves to a pure helper in `web_util.h` with a host test at seq 20 000 000, including the magnetometer columns (TD-36): µT conversion, empty fields for an all-zero reading, and the snprintf truncation clamp.

## Low-frequency structural sway (Rich, 2026-12-03, from the hrt Cube column-sway TD)

Use case: units strapped to the top, middle and bottom of a library column and on the transporter it carries, to measure how a column sways after a horizontal move and how long it takes to settle. Column sway is likely a few Hz. The current processing removes it: the lowest high-pass is 5 Hz (default 10) and spectrogram bins are about 9 Hz wide. The raw accel is recorded, so nothing is lost; it is the analysis that cannot see it.

- [ ] TD-38 Low-frequency mode: a high-pass option at or below 0.5 Hz (with a matching vibration trace), and a dominant-frequency and damping estimate for 0.5 to 20 Hz. Use either a long FFT (at least 4 s windows, under 0.25 Hz resolution) or a fit of a decaying sinusoid to the raw accel after a mark. Report frequency, damping ratio and peak amplitude in mm as well as g (double-integrated over the decay only). Test: synthetic 2.0 Hz, 2 % damping decay plus noise recovers the frequency within 0.05 Hz and the damping within 20 %.
- [ ] TD-39 Settle-time metric: from a "motion stopped" mark (manual, or TD-21 trigger), the time until the low-frequency envelope stays below a set threshold (g, or mm after TD-38) for a hold time. Show it in the bump list and in the CSV. Test: a synthetic decay with a known time constant gives the expected settle time for the threshold.
- [ ] TD-40 Time-align several units on one move. Either a shared clock (one unit as time master over WiFi, offset and drift estimated from exchanged timestamps), or a common event: a sharp tap felt by every unit, located to one sample in each recording and used to shift them. Open several recordings in one page with their traces overlaid. Depends on TD-21 if a wired trigger is used. Test: two synthetic recordings with a known offset and a shared tap align to within 2 samples.

## Page

- [ ] TD-33 Warn before discarding unsaved history: a `beforeunload` prompt, and a confirm on the "keep" selector, when the live processor holds more than 60 s that has not been saved since it arrived. The "unsaved" decision is a pure function with a test. No prompt in demo mode or when nothing has been recorded.

## Project

- [ ] TD-34 Pin the four GitHub Actions in `.github/workflows/ci.yml` to full commit SHAs, each with a trailing `# vN` comment naming the tag it was taken from. Resolve each SHA from the action's own repository at the tag currently used; do not change major versions.
- [ ] TD-20 README hardware notes for battery power (USB power bank, expected current, run time) and mounting on mobile robots.
