# imubump

A small wireless impact and vibration sensor. You attach it to anything that moves, gets knocked
or vibrates, and it measures each collision live in your browser: how hard it hit, how much
energy it carried, how long it rang, and at what frequency.

An ESP32-S3 reads a 9-axis IMU about 1144 times a second and streams the raw data over WiFi to a
single self-contained web page. The page does the analysis and shows it several ways at once:
- raw acceleration and rotation
- a vibration trace with gravity and slow motion removed
- a live spectrogram
- a list of detected impacts with their measurements
- up to two hours of history to scroll, zoom, save and replay

## What it's good for

- **Measuring impacts.** Each detected collision is reported several ways:
  - **peak** vibration (g)
  - **energy** (the integral of squared high-passed acceleration, g²·ms)
  - **Δv**, the velocity change the impact caused (mm/s). This is the closest to "how hard
    did it hit", since kinetic energy goes with Δv².
  - **duration**, and the **dominant frequency** of the ringing that followed

  A soft shove and a sharp tap can have the same peak but very different energy and Δv, so
  having all of them helps tell kinds of contact apart. Change the threshold afterwards on a
  saved recording and the detection re-runs over the whole file.
- **Seeing vibration as a spectrum.** The spectrogram covers 0-560 Hz with about 9 Hz
  resolution, updated 35 times a second:
  - A tap shows as a bright vertical streak, because a short impulse excites every frequency.
  - A motor, fan or pump shows as horizontal lines at its rotation rate and harmonics.
  - Hum near the board and your voice shows up as a line that follows your pitch.
  - Tapping a structure shows its resonant frequencies as the bands that keep ringing after
    the streak.
- **Mapping terrain from a robot or rover.** Strap it to a small wheeled robot, a
  robot-vacuum-style base or an RC car, and drive around:
  - The vibration trace becomes a live roughness reading: near zero on smooth floor, higher
    on tile grout, carpet edges, gravel or grass.
  - Kerbs, thresholds and collisions with furniture show up as bumps, with their energy
    and Δv.
  - Wheel and motor speeds show as lines on the spectrogram, so you can tell vibration
    the chassis makes itself from vibration that comes from the ground.
  - Save a run and replay it to compare surfaces or routes.
- **Telling smooth from rough.** Mount it on anything that moves, such as a drawer, a door, a
  sliding stage or a machine part. A smooth motion leaves the vibration trace near zero, while
  a snag, chatter or collision stands out right away. Record a good run, press **auto** to set
  the threshold from it, and anything rougher gets flagged.

## Parts, and why these

**These are not recommendations.** Both boards came out of a drawer of spare parts and were used
because they were on hand, not because they were selected for the job. imubump is a toy for learning
what an IMU can hear and how to work with one. The sections below explain why they turned out to be
good enough for that; a real product would choose its parts from its own requirements.

The exact parts this firmware and page were built and tested on:

| Part | Exact model / part number | Notes |
|---|---|---|
| Microcontroller | Lonely Binary **LB-ESP32S3-N16R8**, IPEX (external antenna) variant | ESP32-S3, 16 MB flash, 8 MB octal PSRAM, native USB-C. Sold on [lonelybinary.com](https://lonelybinary.com/products/s3) and on Amazon by Lonely Binary, where the current listing is the "Gold Edition" (part LB-ESP32S3-GOLD-N16R8, ASIN B0FFLXM9KL). Get the IPEX version, not the PCB-antenna one, and attach the u.FL antenna before powering it. |
| IMU | TDK InvenSense **ICM-20948** on the SparkFun 9DoF IMU Breakout, **SEN-15335** (Qwiic) | SparkFun has retired this board. Resellers (The Pi Hut, Core Electronics, RobotShop, RS) may still have stock. The Adafruit ICM-20948 breakout uses the same chip and the same default I2C address (0x69), so it should work unchanged, though it has not been tested here. |
| Antenna | 2.4 GHz WiFi antenna with a u.FL / IPEX connector | Any short stub or cable antenna works; the board has no PCB antenna. |


### Microcontroller: ESP32-S3 with 16 MB flash, 8 MB PSRAM and an external antenna (LB-ESP32S3-N16R8, IPEX variant)

- **WiFi built in.** The board has to stream data off a moving part with no cable to the
  laptop. The ESP32 family has 2.4 GHz WiFi on chip, and the Arduino core runs an access
  point and a station at the same time. That lets the board run its own network anywhere
  and also join an existing one.
- **External antenna (IPEX/u.FL).** A PCB antenna on a board strapped to a machine is
  shielded by whatever metal is around it. With a cable-connected antenna, the antenna can
  sit where it has a clear path out, outside a metal enclosure for example. The IPEX
  variant has **no PCB antenna**, so attach the antenna before powering it.
- **8 MB PSRAM.** The firmware keeps a 120 s ring buffer of raw samples (1.6 MB) on the
  board. When WiFi drops, the page reconnects and asks for everything since the last sample
  it has, so a dropout of up to two minutes loses no data. Boards without PSRAM could only
  hold a few seconds.
- **Two cores.** Core 1 does nothing but drain the IMU's FIFO. Core 0 runs WiFi and the web
  server. A slow browser or a WiFi stall can't make the sampling loop miss its deadline.
- **Native USB.** The S3 enumerates as a USB serial port by itself, so there's no USB-UART
  bridge chip and no driver to install. Flashing and the serial log go over the same cable.

### IMU: TDK InvenSense ICM-20948 on the SparkFun 9DoF breakout (SEN-15335)

- **Accelerometer range up to ±16 g.** Hard contacts between metal parts produce short,
  high peaks that would clip a ±2 g or ±4 g sensor. At ±16 g the resolution is still
  2048 counts per g (about 0.5 mg), well below the ~4 mg noise of a smooth move.
- **Gyro range up to ±2000 deg/s** (±1000 used here). Many impacts twist the thing they hit as well as
  shaking it, and the gyro shows that.
- **Hardware FIFO.** The chip queues samples itself, so the ESP32 reads them in bursts
  every 2 ms. Timing then comes from the sensor's own clock rather than from
  software polling, and no samples are dropped when the processor is busy.
- **On-chip low-pass filters.** The accel filter is set to 473 Hz and the gyro filter to
  197 Hz, both below the 562 Hz Nyquist limit of the 1125 Hz sample rate. That keeps
  high-frequency ringing from folding back as fake low-frequency content.
- **Current part.** The ICM-20948 is TDK's successor to the MPU-9250, which TDK has
  discontinued. It also has a magnetometer (AK09916), read at 100 Hz for the compass heading.
- **SparkFun breakout.** It runs at 3.3 V like the ESP32, so there's no level shifting. It
  has I2C pull-ups on board, and its default address is 0x69. The Qwiic connectors
  allow a solderless connection; here it is soldered to headers for a rigid joint that
  won't rattle (see Mounting).

### Why I2C at 1125 Hz

The sample rate is set by the IMU, not the bus. With the anti-aliasing filters on, the
ICM-20948's fastest output rate is 1.125 kHz; this chip's clock measures about 1.7% fast,
so 1144 Hz in practice. Twelve bytes per sample at that rate uses about a third of a 400 kHz
I2C bus, which leaves margin for register reads and retries. Going faster would mean turning
the filters off (aliasing) and moving to SPI. That's possible on this chip, but bumps
show up clearly at 1 kHz.

## What we learned about the ICM-20948

Hard-won facts about this particular sensor, so nobody has to rediscover them. Register
details are in `src/main.cpp`; the attitude and compass maths are in `web/index.html`.

### Accelerometer and gyro

- **The hardware FIFO is what makes the design work.** The chip queues 12-byte records
  (accel xyz + gyro xyz, big-endian) and core 1 drains them every 2 ms, up to 40 records a
  pass. Timing comes from the sensor's clock, so a WiFi stall never costs a sample.
- **The FIFO byte count is often not a multiple of 12.** The chip writes a record byte by
  byte, so a partial record at the tail is normal. Read only whole records; take real
  overflow from `INT_STATUS_2`, not from the count. The FIFO runs in snapshot mode so a
  full FIFO stops instead of silently misaligning. Any failed burst read leaves the FIFO
  misaligned, so the firmware resets it.
- **Its clock runs about 1.7% fast.** Nominal top rate with the anti-aliasing filters on is
  1125 Hz; this chip delivers about 1144 Hz. The firmware measures the real rate every
  second and sends it in every frame, and the page uses the measured rate for time.
- **Registers live in four banks** behind `REG_BANK_SEL` (0x7F, present in every bank). The
  firmware caches the current bank and forgets it on every reset or I2C error, because a
  reset silently drops the chip back to bank 0.
- **`ODR_ALIGN_EN` must be set** so accel and gyro sample on the same tick, otherwise the
  FIFO records pair samples taken at slightly different times.
- **Ranges that held up:** ±16 g accel (2048 counts per g, 0.5 mg resolution against about
  4 mg of noise on a smooth move) and ±1000 dps gyro. Accel low-pass 473 Hz, gyro 197 Hz,
  both below the 562 Hz Nyquist limit.

### Gyro: drift is the lesson

- Heading from the gyro alone wanders within a minute. The page learns gyro bias only
  while the board is still: gyro steady within 1 dps and |a| within 5% of 1 g for a full
  second.
- A slow steady turn looks exactly like bias, so biases above 10 dps are never learned.
- The accel correction of roll and pitch is low-passed at 5 Hz and trusted less the further
  |a| is from 1 g; raw vibration passes through 1 g while pointing nowhere near gravity.

### Magnetometer (AK09916): the adventure

- **It is a separate chip** on the ICM's auxiliary I2C bus. The firmware uses bypass mode
  (`INT_PIN_CFG` bit 1) to join that bus to ours, with the ICM's own I2C master off. Bypass
  turns itself off on every IMU reset, so it is re-enabled after every re-init.
- **Its axes do not match the board's.** On this hardware it reads the board's (x, -y, -z).
  Rather than hard-code that, compass calibration tries all 24 axis rotations and keeps the
  one under which the field turns the way the gyro says it should (dm/dt = m × ω). The
  mounting is measured, not assumed.
- **Calibration needs a long enough derivative window.** The first version differentiated
  the field over one 28 ms hop and noise swamped the rotation; 0.15 s works. The real hand
  tumble is a test fixture (`test/fixtures/tumble-cal.json`).
- **It can stop measuring while still answering I2C.** Read ST1 through ST2 in one go
  (reading ST2 releases the data lock). No new data for 200 ms streams "no reading"; 1 s
  restarts continuous mode. A strong magnet sets HOFL (overflow) and also yields no reading.
- **It needs hard-iron calibration like any compass.** The page fits an axis-aligned
  ellipsoid (offset and per-axis scale) with coverage, field-strength and scatter checks,
  and only pulls the heading to north while the field strength is within 25% of the
  calibrated value and tilt is trusted.
- **Sanity numbers from Costa Rica:** inclination +32°, 29.5 µT (about +30 to +35° expected).
  Heading matched a phone compass at north; the E/S/W comparison is still an open item.
- **It costs memory.** Three more axes grew the ring record from 12 to 18 bytes, so the
  120 s buffer needs 2.4 MB of PSRAM.

### Not used, by choice

- The chip's on-board motion processor (DMP) is untouched. All fusion runs in the browser,
  which keeps the firmware small and every result replayable from raw data.
- SPI at 7 MHz with the filters off would allow accel up to 4.5 kHz (TD-16). Bumps show
  clearly at 1 kHz over I2C, so it has not been needed.

## Wiring

| ICM-20948 breakout | ESP32-S3 |
|---|---|
| 3V3 | 3V3 |
| GND | GND |
| SDA | GPIO 8 |
| SCL | GPIO 9 |

GPIO 8/9 are the S3's default I2C pins. Avoid GPIO 35-37 on N16R8 boards (used by the
octal PSRAM). Pins and the I2C clock are at the top of `src/main.cpp`. If nothing answers
at boot, the serial log runs a per-wire test that says which line isn't reaching the IMU.

## Mounting

The board can only report what reaches it. Bolt or zip-tie the S3 and the IMU into one rigid
package and fix that to the moving part. Anything loose, such as the board on a foam pad
or a dangling cable, adds its own rattles and resonances, which show up as bumps or as a
constant horizontal band on the spectrogram. Do one smooth run first and learn what normal
looks like. Power it from a USB battery on the moving part.

## Security

This is a bench instrument, not a secured device. Anyone who can reach it over WiFi can view
the data and change its WiFi settings. That means anyone on its own access point (whose
password is a constant in the source) or on a network it has joined.
- The WiFi endpoints require a custom header. That stops other web pages in your browser from
  reconfiguring it, but it does nothing against someone who deliberately sends requests to it.
- The saved WiFi password is stored unencrypted in flash.
- The sensor picks up voice-band vibration: humming or talking near it shows on the spectrogram.
  A saved session can therefore hold a rough recording of nearby sound. Bear that in mind
  before sharing session files.
- Before leaving it on a shared network, change `AP_PASS` in `src/main.cpp`, and
  don't save credentials you care about.

## Build and flash

Needs PlatformIO. `platformio.ini` pins the pioarduino espressif32 platform release 55.03.37
(Arduino-ESP32 3.3.7); the first build downloads it. The official registry `espressif32` platform
is Arduino 2.x and will not build this. Board profile `esp32-s3-devkitc1-n16r8`.

    pio run -t upload
    pio device monitor

Uploads need no buttons. The firmware uses the S3's hardware USB-Serial/JTAG (`ARDUINO_USB_MODE=1`),
so esptool can reset it into the bootloader and the port keeps its name, and a watchdog reset
afterwards starts the new firmware (an RTS reset leaves this board in the bootloader). On that port
RTS and DTR drive the chip's reset and boot pins: a serial program that raises them when it opens
the port holds the board in reset or restarts it into the bootloader ("waiting for download" in
the log). `pio device monitor` is set to leave them low. Even so, opening the port restarts the
board into its firmware (as on a classic Arduino), which clears its 120 s buffer. If a board running older firmware
(before 2026-11-29) will not take an upload, hold BOOT, tap RESET, release BOOT, then upload.

## Use

The board always runs its own access point: SSID `imubump`, password `bumpbump`,
http://192.168.4.1/ . To also put it on an existing network, press **wifi** on the page,
scan, pick a network and type its password. It is saved in flash and joined on every boot;
the page then shows the board's address on that network (also http://imubump.local/ where
mDNS works). WPA2/WPA3 personal only: no WPA2-Enterprise, no captive-portal guest networks.
If the network is unreachable for 30 s the board stops trying (the access point keeps working).
`include/secrets.h` can set a compile-time default network; one saved from the page wins.

Open `web/index.html` straight from disk (or add `?demo` to the URL) for synthetic data,
so you can check the page without the board.

- **accel / gyro**: raw, drawn min/max per pixel so a one-sample spike is never hidden.
- **vibration**: accel with gravity and slow motion removed (high-pass, 10 Hz
  default), RMS over 25 samples (~22 ms). Smooth motion sits near zero; a knock spikes.
  **log vibration** shows small and large bumps on one scale.
- **spectrogram**: 0-560 Hz, all three axes, dB. Impacts show as broadband vertical streaks.
  Zoomed out, each pixel is the max over the columns it covers.
- **bumps**: vibration crossing the threshold. Record one smooth, normal run and press **auto**
  to set the threshold to 4x the 99th percentile of what is in view. Each bump lists:
  peak RMS (g); **E**, the summed squared high-passed accel over the bump (g²·ms, a relative
  energy measure); **Δv**, the integrated accel minus the pre-bump baseline (mm/s, the
  velocity change, i.e. how hard it hit); duration; dominant frequency. Click one to zoom to it.
- **history**: the tab keeps the last 60 minutes (**keep** selects 10-120; about 75 MB per
  hour). The strip on top shows all of it; drag its box or click to jump. On the charts: drag
  to pan, scroll/pinch to zoom, **live** (space) to follow new data again. Keys: arrows, + / -.
- **save** downloads everything in memory as a `.imub` session (raw samples, about 50 MB per
  hour). **open** plays one back; in playback, changing threshold or high-pass re-runs
  detection on the whole file. Live collection continues meanwhile.
- **visualize** (v) shows which way the board is pointing as a small 3D buggy or plane. The gyro
  carries the motion and gravity corrects the tilt, so roll and pitch hold steady; heading drifts
  slowly unless the compass is calibrated (below). Hold the board in its normal pose and press **level here**: that pose
  becomes level and facing forward. If tipping the board's front down rolls the model instead of
  dipping its nose, press **turn 90°** until it dips. Both are remembered by the browser. Gyro bias
  is learned whenever the board sits still for a second or two. Sustained acceleration (braking,
  cornering) leans the model, as it does any tilt estimate referenced to gravity. When the view is
  not following live (and in playback), the model shows the moment under the white line on the charts.
- **compass**: press **calibrate compass** and spend 30 s turning the board through every
  direction (roll it over, stand it on each end, spin it), away from magnets, steel and motors.
  The page learns the magnetometer's offsets and how its axes sit against the gyro's, and from then
  on heading is magnetic (not true) north, shown as a bearing, with north into the screen. While the field
  strength is off by more than 25% (a magnet, a motor, a steel desk) the compass is ignored
  and the gyro carries the heading. Calibrate again after mounting the board somewhere new:
  nearby steel moves the offsets. Saved sessions keep the magnetometer readings and the calibration.
- **csv view** exports the samples in view (up to 15 min), **csv bumps** the bump list.
  The board's own `/csv?s=N` gives the last N s of its 120 s buffer, magnetometer included (µT, raw sensor axes).
- **mark** (or `m`) drops a blue line and a blue entry in the side list, e.g. when a test starts. Click the entry to jump back to it.

Wall-clock times on bumps are estimated from when the page connected (±0.1 s, drifting a few
seconds per hour); elapsed times are exact.

## How it works

**Firmware** (`src/main.cpp`, no libraries beyond the Arduino core):
- A task on core 1 drains the IMU FIFO every ~2 ms, reading only complete 12-byte records.
  It uses the chip's overflow flag to detect lost data, and re-initialises the IMU after
  repeated I2C errors.
- Records go into a 120 s ring buffer in PSRAM, indexed by a sequence number.
- A small hand-written HTTP server on core 0 serves:
  - `/`, the page, embedded at build time by `tools/embed_html.py`
  - `/stream?from=SEQ`, endless binary frames: a 16-byte header with sequence number,
    health counters and a format version, then raw samples (accel, gyro and the latest
    magnetometer reading; the format is described at the top of `src/main.cpp`). The page
    refuses a format version it does not know and says to reload.
  - `/status`, JSON
  - `/csv?s=N`
  - `/scan`
  - `POST /wifi`
- The page reconnects with `from=` after a drop, so nothing still in the ring is lost.
  WiFi settings are kept in NVS flash. The WiFi endpoints require a custom header, which
  stops other web pages from changing the settings behind your back.

**Page** (`web/index.html`, one file, no CDN, so it works on the board's own network with
no internet):
- The board ships only raw samples; all the analysis runs in the browser. That keeps the
  firmware simple and lets a saved session be re-analysed with different settings.
- Vibration is a first-order high-pass (10 Hz default) followed by a 25-sample RMS of the
  three-axis magnitude.
- The spectrogram is a 128-point Hann-windowed FFT every 32 samples, with power summed
  over the axes.
- Bump energy is the sum of the squared high-passed magnitude over the bump.
- Δv integrates acceleration minus a 2 Hz low-pass baseline taken from before the trigger.
- History is stored compactly (about 18 bytes per sample), with min/max summaries every
  256 samples so hour-wide views draw quickly.

## Tests

    tools/test.sh            # page logic (node) + firmware helpers (native C++)
    tools/test.sh --build    # ... and the firmware build; this is what CI runs on every push

- `test/pure.test.js` covers the page's data code: the frame parser, the FFT, bump detection
  and metrics (Δv checked against an analytic pulse), the history summaries against brute
  force, the session save/load round trip, board-reboot handling, and the list of bumps and
  marks.
- `test/native/test_web_util.cpp` covers the firmware's form, JSON and password helpers.
- The IMU and WiFi code run only on the board. They are checked with the serial log, `/status`,
  and a soak test against a running board:

      node tools/soak.js --minutes 60          # close other viewers first, or add --streams 1

  It runs two streams plus a 90 s CSV pull every 5 minutes. It fails on a board reset, a
  sequence gap, a stalled stream, or rising overflow, I2C error or skip counters.
- `pio run -e s3-wdt-test` builds a test firmware with `GET /hang`, which proves the task
  watchdog reboots a stuck server. Never leave a board running it.
