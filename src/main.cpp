// imubump: ICM-20948 at 1125 Hz (accel + gyro, plus its AK09916 magnetometer at 100 Hz) on an ESP32-S3, buffered in PSRAM and streamed
// over plain HTTP to a self-contained web page that graphs it and flags bumps.
//
// Endpoints:  /                page (web/index.html, embedded at build time)
//             /stream?from=SEQ endless binary frames, see FRAME FORMAT below
//             /csv?s=N         last N seconds as CSV (g, dps)
//             /status          JSON (IMU, ring, access point and station link)
//             /scan[?start=1]  WiFi scan: start=1 starts one (needs X-Imubump header), then poll for results
//             POST /wifi       ssid=..&pass=.. saves a network to NVS and joins it; empty ssid forgets it
//
// WiFi: the "imubump" access point is always up (192.168.4.1). If a network is saved, the board also
// joins it as a station. Note the AP then moves to that network's channel.
//
// FRAME FORMAT (one frame = 16-byte little-endian header + count records):
//   u16 magic 0x4249 | u16 count | u32 seq of first record | u16 fifo overflows |
//   u16 i2c errors | i8 rssi | u8 flags | u16 measured rate Hz
//   flags: bit0 = IMU running, bit1 = magnetometer running, bits 4-7 = frame version (FRAME_VERSION)
//   version 0 (before TD-36): record = 12 bytes, BIG-endian int16 ax ay az gx gy gz
//   version 1: record = 18 bytes, BIG-endian int16 ax ay az gx gy gz mx my mz. m* is the latest
//              magnetometer reading (raw sensor axes, 0.15 uT/LSB), held between its 100 Hz updates;
//              0 0 0 means no valid reading.
//   count == 0 is a keepalive carrying only status. A page must refuse versions it does not know.
#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <atomic>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <lwip/sockets.h>
#include <errno.h>

// The watchdog subscriptions below assume the core starts the task watchdog with a timeout of at
// least 5 s (Arduino-ESP32 3.x default). Fail the build if a different sdkconfig changes that.
#if !CONFIG_ESP_TASK_WDT_INIT || CONFIG_ESP_TASK_WDT_TIMEOUT_S < 5
#error "imubump expects the task watchdog enabled with a timeout of 5 s or more"
#endif
#if __has_include("secrets.h")              // optional compile-time default network (gitignored)
#include "secrets.h"
#else
#define WIFI_SSID ""                        // none: access point only until a network is saved from the page
#define WIFI_PASS ""
#endif
#include "index_html.h"
#include "web_util.h"

// ---------- configuration ----------
static const int PIN_SDA = 8;               // S3 default I2C pins
static const int PIN_SCL = 9;
static const uint32_t I2C_HZ = 400000;      // drop to 100000 for long or noisy I2C wiring
static const char *AP_SSID = "imubump";
static const char *AP_PASS = "bumpbump";    // 8 chars minimum for WPA2
static const char *HOSTNAME = "imubump";
static const int MAX_STREAMS = 2;
static const size_t SSID_BUF = 33;          // 32-byte SSID + NUL
static const size_t PASS_BUF = 65;          // 64-char passphrase / hex PSK + NUL

// ---------- ICM-20948 registers (bank << 8 | address) ----------
enum : uint16_t {
  B0_WHO_AM_I = 0x000, B0_USER_CTRL = 0x003, B0_PWR_MGMT_1 = 0x006, B0_PWR_MGMT_2 = 0x007,
  B0_INT_PIN_CFG = 0x00F, B0_INT_STATUS_2 = 0x01B, B0_FIFO_EN_1 = 0x066, B0_FIFO_EN_2 = 0x067, B0_FIFO_RST = 0x068, B0_FIFO_MODE = 0x069,
  B0_FIFO_COUNTH = 0x070, B0_FIFO_R_W = 0x072,
  B2_GYRO_SMPLRT_DIV = 0x200, B2_GYRO_CONFIG_1 = 0x201, B2_ODR_ALIGN_EN = 0x209,
  B2_ACCEL_SMPLRT_DIV_1 = 0x210, B2_ACCEL_SMPLRT_DIV_2 = 0x211, B2_ACCEL_CONFIG = 0x214,
};
static const uint8_t REG_BANK_SEL = 0x7F;   // present in every bank
static const uint8_t ICM20948_ID = 0xEA;
static const int REC = 12;                  // bytes per FIFO record: accel xyz + gyro xyz, big-endian
static const int RING_REC = 18;             // ring and stream record: the FIFO record + magnetometer xyz, big-endian
static const uint8_t FRAME_VERSION = 1;     // see FRAME FORMAT
// AK09916 magnetometer, reached directly on our I2C bus once the ICM is in bypass mode (datasheet AK09916C).
static const uint8_t MAG_ADDR = 0x0C, MAG_WIA2 = 0x01, MAG_WIA2_ID = 0x09, MAG_ST1 = 0x10, MAG_CNTL2 = 0x31, MAG_CNTL3 = 0x32;
static const uint8_t MAG_MODE_100HZ = 0x08;   // CNTL2 continuous measurement mode 4
static const float RATE_HZ = 1125.0f;       // 1.125 kHz / (1 + 0)
static const float ACC_LSB_PER_G = 2048.0f; // +-16 g
static const float GYR_LSB_PER_DPS = 32.8f; // +-1000 dps
static const float MAG_UT_PER_LSB = 0.15f;  // AK09916

// ---------- ring buffer (PSRAM) ----------
static uint8_t *g_ring = nullptr;
static uint32_t g_cap = 0;                  // records
static std::atomic<uint32_t> g_head{0};     // total records ever written
static const uint32_t SAFE = 2000;          // readers stay this far behind the overwrite point
static const uint32_t RING_SECONDS = 120;    // PSRAM ring; 6 s fallback in internal RAM
static const uint32_t BACKFILL = (uint32_t)(2 * RATE_HZ);   // what a new stream gets if it does not ask
static const size_t FRAME_HDR = 16;
static const uint16_t FRAME_MAGIC = 0x4249;

// ---------- status ----------
static uint8_t g_addr = 0;
static uint8_t g_who = 0;
static volatile bool g_imu_ok = false;
static std::atomic<bool> g_mag_ok{false};   // written by the IMU task, read by the HTTP tasks
static std::atomic<uint16_t> g_mag_err{0};
static uint8_t g_magBE[6];                  // latest magnetometer reading, big-endian (IMU task only)
static std::atomic<uint16_t> g_overflows{0}, g_i2c_err{0}, g_rate{0};   // written by the IMU task only
static std::atomic<int> g_streams{0};
static std::atomic<uint32_t> g_skipped{0};   // records stream readers skipped because the ring overwrote them
static const char *g_resetReason = "unknown";
static bool g_resetFault = false;              // last reset was a crash, watchdog or power problem

// ---------- I2C helpers ----------
static uint8_t g_bank = 0xFF;

static bool devWr(uint8_t addr, uint8_t reg, uint8_t v) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write(v);
  return Wire.endTransmission() == 0;
}

static bool devRd(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(addr, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) buf[i] = Wire.read();
  return true;
}

static bool rawWr(uint8_t reg, uint8_t v) { return devWr(g_addr, reg, v); }

static bool bank(uint8_t b) {
  if (b == g_bank) return true;
  if (!rawWr(REG_BANK_SEL, b << 4)) { g_bank = 0xFF; return false; }
  g_bank = b;
  return true;
}

static bool wr(uint16_t reg, uint8_t v) { return bank(reg >> 8) && rawWr(reg & 0xFF, v); }

static bool rd(uint16_t reg, uint8_t *buf, uint8_t n) { return bank(reg >> 8) && devRd(g_addr, reg & 0xFF, buf, n); }

static bool fifoReset() {
  return wr(B0_FIFO_RST, 0x1F) && wr(B0_FIFO_RST, 0x00);
}

static bool findImu() {
  const uint8_t addrs[] = {0x69, 0x68};     // SparkFun Qwiic board defaults to 0x69
  for (uint8_t a : addrs) {
    g_addr = a;
    g_bank = 0xFF;
    uint8_t who = 0;
    if (rawWr(REG_BANK_SEL, 0) && (g_bank = 0, rd(B0_WHO_AM_I, &who, 1))) {
      g_who = who;
      Serial.printf("IMU at 0x%02X, WHO_AM_I=0x%02X%s\n", a, who, who == ICM20948_ID ? " (ICM-20948)" : "  (expected 0xEA, trying anyway)");
      return true;
    }
  }
  return false;
}

static bool imuInit() {
  if (!findImu()) return false;
  bool ok = wr(B0_PWR_MGMT_1, 0x80);        // reset
  delay(100);
  g_bank = 0xFF;                            // reset returns the chip to bank 0
  ok = ok && wr(B0_PWR_MGMT_1, 0x01);       // wake, auto clock
  delay(50);
  ok = ok && wr(B0_PWR_MGMT_2, 0x00)        // all axes on
          && wr(B0_USER_CTRL, 0x00)
          && wr(B2_ODR_ALIGN_EN, 0x01)      // accel and gyro sample together
          && wr(B2_GYRO_SMPLRT_DIV, 0x00)   // 1125 Hz
          && wr(B2_GYRO_CONFIG_1, 0x05)     // DLPF on, cfg 0 (197 Hz), +-1000 dps
          && wr(B2_ACCEL_SMPLRT_DIV_1, 0x00) && wr(B2_ACCEL_SMPLRT_DIV_2, 0x00)  // 1125 Hz
          && wr(B2_ACCEL_CONFIG, 0x3F)      // DLPF on, cfg 7 (473 Hz), +-16 g
          && wr(B0_FIFO_MODE, 0x01)         // snapshot: stop when full instead of silently misaligning
          && wr(B0_FIFO_EN_1, 0x00)
          && wr(B0_FIFO_EN_2, 0x1E)         // accel + gyro x y z into the FIFO
          && fifoReset()
          && wr(B0_USER_CTRL, 0x40);        // FIFO on
  return ok;
}

// Bypass mode joins the ICM's auxiliary bus (where the AK09916 sits) to ours; the ICM's own I2C master
// must be off, which imuInit leaves it (USER_CTRL bit 5 clear). An IMU reset turns bypass off again,
// so this runs after every imuInit.
static void magClear() { memset(g_magBE, 0, sizeof g_magBE); }   // streams "no valid reading"

static bool magInit() {
  magClear();
  uint8_t id = 0;
  if (!wr(B0_INT_PIN_CFG, 0x02)) return false;
  delay(2);
  if (!devRd(MAG_ADDR, MAG_WIA2, &id, 1) || id != MAG_WIA2_ID) {
    Serial.printf("Magnetometer: no AK09916 at 0x%02X (id 0x%02X)\n", MAG_ADDR, id);
    return false;
  }
  if (!devWr(MAG_ADDR, MAG_CNTL3, 0x01)) return false;   // soft reset
  delay(10);
  return devWr(MAG_ADDR, MAG_CNTL2, MAG_MODE_100HZ);
}

// Magnetometer state, owned by the IMU task (it shares the I2C bus with the FIFO reads).
static const uint32_t MAG_PERIOD_MS = 10;       // the AK09916 measures at 100 Hz
static const uint32_t MAG_RETRY_MS = 5000;      // retry a missing magnetometer this often
static const uint32_t MAG_MAX_CONSEC_ERR = 20;  // more failed reads in a row than this: treat it as gone and retry
static const uint32_t MAG_STALE_MS = 200;       // no new measurement for this long: stream "no reading", not an old one
static const uint32_t MAG_DEAD_MS = 1000;       // ... and after this long, restart it (re-arms continuous mode)
static uint32_t g_magT = 0, g_magRetryT = 0, g_magConsecErr = 0, g_magNewT = 0;

static void magStart() {
  g_mag_ok = magInit();
  g_magConsecErr = 0;
  g_magRetryT = g_magNewT = millis();
}

// One step of the magnetometer: a read every MAG_PERIOD_MS while it runs, a retry every MAG_RETRY_MS while it
// does not. Unsigned millis() differences stay correct across the 49-day wrap.
static void magPoll(uint32_t now) {
  if (g_mag_ok) {
    if (now - g_magT < MAG_PERIOD_MS) return;
    g_magT = now;
    uint8_t r[9];                           // ST1..ST2 in one read; reading ST2 releases the data lock
    if (devRd(MAG_ADDR, MAG_ST1, r, sizeof r)) {
      g_magConsecErr = 0;
      MagRead got = magDecode(r, g_magBE);
      if (got == MAG_NEW) g_magNewT = now;
      else if (got == MAG_OVERFLOW) magClear();   // a strong magnet: no valid reading
      else if (now - g_magNewT > MAG_DEAD_MS) {                            // answering, but not measuring
        g_mag_ok = false; magClear(); g_magRetryT = now - MAG_RETRY_MS;   // restart at once
        Serial.println("Magnetometer: no new data, restarting it");
      } else if (now - g_magNewT > MAG_STALE_MS) magClear();
    } else {
      g_mag_err++;
      if (++g_magConsecErr > MAG_MAX_CONSEC_ERR) {
        g_mag_ok = false; magClear(); g_magRetryT = now;
        Serial.println("Magnetometer: too many errors");
      }
    }
  } else if (now - g_magRetryT >= MAG_RETRY_MS) {
    magStart();
    if (g_mag_ok) Serial.println("Magnetometer running: 100 Hz");
  }
}

// ---------- IMU task: drain FIFO into the ring, core 1 ----------
static void imuTask(void *) {
  esp_task_wdt_add(nullptr);                // a hung IMU loop reboots the board (5 s) instead of going quiet
  uint8_t chunk[10 * REC];
  uint32_t consecErr = 0, rateCount = 0, rateT0 = millis();
  for (;;) {
    esp_task_wdt_reset();
    if (!g_imu_ok) {
      Wire.end();
      Wire.begin(PIN_SDA, PIN_SCL, I2C_HZ);
      if (imuInit()) {
        g_imu_ok = true;
        consecErr = 0;
        Serial.println("IMU running: 1125 Hz accel+gyro");
        magStart();
        Serial.println(g_mag_ok ? "Magnetometer running: 100 Hz" : "Magnetometer not running; retrying every 5 s");
      } else {
        // Wire test: with only the S3's weak pull-down, a pin reads HIGH only if the IMU board's
        // pull-up resistor (powered from its 3V3) is actually connected to it.
        Wire.end();
        pinMode(PIN_SDA, INPUT_PULLDOWN);
        pinMode(PIN_SCL, INPUT_PULLDOWN);
        delay(5);
        int sdaUp = digitalRead(PIN_SDA), sclUp = digitalRead(PIN_SCL);
        Serial.printf("Wire test: SDA(GPIO%d) %s, SCL(GPIO%d) %s\n",
                      PIN_SDA, sdaUp ? "reaches IMU" : "NOT CONNECTED (or IMU unpowered)",
                      PIN_SCL, sclUp ? "reaches IMU" : "NOT CONNECTED (or IMU unpowered)");
        Wire.begin(PIN_SDA, PIN_SCL, I2C_HZ);
        Serial.printf("No IMU at 0x68/0x69 on SDA=GPIO%d SCL=GPIO%d. I2C scan:", PIN_SDA, PIN_SCL);
        int found = 0;
        for (uint8_t a = 1; a < 127; a++) {
          esp_task_wdt_reset();             // each missing address can take a bus timeout
          Wire.beginTransmission(a);
          if (Wire.endTransmission() == 0) { Serial.printf(" 0x%02X", a); found++; }
        }
        Serial.println(found ? "" : " nothing answers (check 3V3, GND, and that SDA/SCL are not swapped)");
        for (int i = 0; i < 4; i++) { esp_task_wdt_reset(); vTaskDelay(pdMS_TO_TICKS(500)); }
        continue;
      }
    }
    magPoll(millis());
    uint8_t cnt[2];
    if (!rd(B0_FIFO_COUNTH, cnt, 2)) {
      g_i2c_err++;
      if (++consecErr > 50) { g_imu_ok = false; Serial.println("Too many I2C errors, re-initialising IMU"); }
      vTaskDelay(1);
      continue;
    }
    uint16_t count = ((cnt[0] & 0x1F) << 8) | cnt[1];
    // A count that is not a multiple of REC is normal: the chip writes a record byte by byte,
    // so read only the complete records. Real overflow is reported by INT_STATUS_2.
    uint8_t ovf = 0;
    if (!rd(B0_INT_STATUS_2, &ovf, 1)) { g_i2c_err++; vTaskDelay(1); continue; }
    if (ovf & 0x1F) {                       // FIFO filled up: data lost, start clean
      g_overflows++;
      fifoReset();
      continue;
    }
    uint16_t n = count / REC;
    if (n > 40) n = 40;                     // bounded work per poll; the rest comes next time
    bool failed = false;
    while (n > 0) {
      uint8_t take = n > 10 ? 10 : n;
      if (!rd(B0_FIFO_R_W, chunk, take * REC)) { failed = true; break; }
      uint32_t h = g_head.load(std::memory_order_relaxed);
      for (uint8_t i = 0; i < take; i++) {
        uint8_t *d = g_ring + ((h + i) % g_cap) * RING_REC;
        memcpy(d, chunk + i * REC, REC);
        memcpy(d + REC, g_magBE, sizeof g_magBE);
      }
      g_head.store(h + take, std::memory_order_release);
      n -= take;
      rateCount += take;
    }
    if (failed) {                           // a partial burst leaves the FIFO misaligned
      g_i2c_err++;
      if (++consecErr > 50) { g_imu_ok = false; Serial.println("Too many I2C errors, re-initialising IMU"); }
      fifoReset();
      continue;
    }
    consecErr = 0;
    uint32_t now = millis();
    if (now - rateT0 >= 1000) { g_rate = (uint16_t)(rateCount * 1000 / (now - rateT0)); rateCount = 0; rateT0 = now; }
    vTaskDelay(pdMS_TO_TICKS(2));           // ~2 records per poll; the FIFO absorbs longer stalls
  }
}

// ---------- tiny HTTP server, core 0 ----------
static WiFiServer server(80);

// Sends all of b without ever blocking long: waits for the socket in 200 ms slices, sends with
// MSG_DONTWAIT, and gives up if the client accepts nothing for 3 s. WiFiClient::write() itself can
// block ~10 s on a stalled client (10 x 1 s select retries), which would trip the 5 s task watchdog.
// feedWdt: true only on tasks subscribed to the watchdog (the server task).
static bool writeAll(WiFiClient &c, const uint8_t *b, size_t n, bool feedWdt = true) {
  uint32_t lastProgress = millis();
  while (n) {
    if (feedWdt) esp_task_wdt_reset();
    int fd = c.fd();
    if (fd < 0) return false;
    fd_set ws;
    FD_ZERO(&ws);
    FD_SET(fd, &ws);
    struct timeval tv = {0, 200000};
    int r = select(fd + 1, nullptr, &ws, nullptr, &tv);
    if (r < 0) return false;
    if (r > 0) {
      int sent = send(fd, b, n > 1436 ? 1436 : n, MSG_DONTWAIT);
      if (sent > 0) { b += sent; n -= sent; lastProgress = millis(); continue; }
      if (sent < 0 && errno != EAGAIN && errno != EWOULDBLOCK) return false;
    }
    if (millis() - lastProgress > 3000) return false;   // client stopped reading
  }
  return true;
}

static void sendText(WiFiClient &c, const char *status, const char *type, const char *body, const char *extra = "") {
  c.printf("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %u\r\nCache-Control: no-store\r\n%sConnection: close\r\n\r\n",
           status, type, (unsigned)strlen(body), extra);
  writeAll(c, (const uint8_t *)body, strlen(body));
}

static void fillHeader(uint8_t *b, uint16_t count, uint32_t seq) {
  int8_t rssi = WiFi.status() == WL_CONNECTED ? (int8_t)WiFi.RSSI() : 0;   // station link only
  uint16_t magic = FRAME_MAGIC, ovf = g_overflows, ie = g_i2c_err, rate = g_rate;
  uint8_t flags = (g_imu_ok ? 1 : 0) | (g_mag_ok ? 2 : 0) | (FRAME_VERSION << 4);
  memcpy(b + 0, &magic, 2); memcpy(b + 2, &count, 2); memcpy(b + 4, &seq, 4);
  memcpy(b + 8, &ovf, 2); memcpy(b + 10, &ie, 2); b[12] = (uint8_t)rssi; b[13] = flags; memcpy(b + 14, &rate, 2);
}

// Oldest record a reader may still take for a given head: the ring minus the SAFE margin.
static inline uint32_t oldestRetained(uint32_t head) { return head > g_cap - SAFE ? head - (g_cap - SAFE) : 0; }

struct StreamArgs { WiFiClient client; uint32_t from; bool hasFrom; };

static void streamTask(void *arg) {
  StreamArgs *a = (StreamArgs *)arg;
  WiFiClient &c = a->client;
  c.setNoDelay(true);
  c.print("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
  const int MAXF = 250;
  uint8_t *buf = (uint8_t *)malloc(FRAME_HDR + MAXF * RING_REC);
  uint32_t head = g_head.load(std::memory_order_acquire);
  uint32_t r = a->hasFrom ? a->from : (head > BACKFILL ? head - BACKFILL : 0);
  uint32_t lastSend = 0;
  {   // a resume point that is already overwritten is normal after a long disconnect; the client sees the gap
    uint32_t oldest = oldestRetained(head);
    if ((int32_t)(r - oldest) < 0) r = oldest;
  }
  while (buf && c.connected()) {
    head = g_head.load(std::memory_order_acquire);
    uint32_t oldest = oldestRetained(head);
    if ((int32_t)(r - oldest) < 0) { g_skipped += oldest - r; r = oldest; }   // this reader fell behind mid-stream
    if ((int32_t)(head - r) < 0) r = head;                       // asked for the future (device rebooted)
    uint32_t avail = head - r;
    uint32_t now = millis();
    if (avail == 0 || (avail < 20 && now - lastSend < 20)) {
      if (now - lastSend > 500) {                                // keepalive with status
        fillHeader(buf, 0, r);
        if (!writeAll(c, buf, FRAME_HDR, false)) break;
        lastSend = now;
      }
      vTaskDelay(pdMS_TO_TICKS(5));
      continue;
    }
    uint16_t n = avail > MAXF ? MAXF : avail;
    fillHeader(buf, n, r);
    for (uint16_t i = 0; i < n; i++) memcpy(buf + FRAME_HDR + i * RING_REC, g_ring + ((r + i) % g_cap) * RING_REC, RING_REC);
    if (!writeAll(c, buf, FRAME_HDR + n * RING_REC, false)) break;
    r += n;
    lastSend = now;
    vTaskDelay(1);                          // a backfill sends frames back to back; yield so the task watchdog stays fed
  }
  free(buf);
  c.stop();
  delete a;
  g_streams--;
  vTaskDelete(nullptr);
}

static void serveCsv(WiFiClient &c, long secs) {
  // Export at most ring length minus 30 s, so the IMU task has that long to lap a slow download.
  long maxSecs = (long)(g_cap / RATE_HZ) - 30;
  if (maxSecs < 1) maxSecs = 1;
  if (secs < 1) secs = 1;
  if (secs > maxSecs) secs = maxSecs;
  uint32_t head = g_head.load(std::memory_order_acquire);
  uint32_t maxRec = head < g_cap - SAFE ? head : g_cap - SAFE;
  uint32_t want = (uint32_t)(secs * RATE_HZ);
  if (want > maxRec) want = maxRec;
  uint32_t start = head - want;
  c.printf("HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename=\"imubump-%lu.csv\"\r\n"
           "Cache-Control: no-store\r\nConnection: close\r\n\r\nseq,t_s,ax_g,ay_g,az_g,gx_dps,gy_dps,gz_dps,mx_uT,my_uT,mz_uT\n",
           (unsigned long)start);
  char out[2048];
  const size_t CSV_ROW_MAX = 200;           // longest row (and the truncation note) with room to spare: flush before this
  size_t len = 0;
  for (uint32_t s = start; s < head; s++) {
    if ((s & 255) == 0) {                   // still ahead of the overwrite point?
      uint32_t h = g_head.load(std::memory_order_acquire);
      uint32_t oldest = oldestRetained(h);
      if ((int32_t)(s - oldest) < 0) {
        len += snprintf(out + len, sizeof(out) - len, "# truncated: download too slow, ring buffer overwrote the rest\n");
        break;
      }
    }
    const uint8_t *p = g_ring + (s % g_cap) * RING_REC;
    int16_t v[9];
    for (int k = 0; k < 9; k++) v[k] = (int16_t)((p[2 * k] << 8) | p[2 * k + 1]);
    len += snprintf(out + len, sizeof(out) - len, "%lu,%.3f,%.4f,%.4f,%.4f,%.2f,%.2f,%.2f", (unsigned long)s, s / RATE_HZ,
                    v[0] / ACC_LSB_PER_G, v[1] / ACC_LSB_PER_G, v[2] / ACC_LSB_PER_G,
                    v[3] / GYR_LSB_PER_DPS, v[4] / GYR_LSB_PER_DPS, v[5] / GYR_LSB_PER_DPS);
    if (v[6] || v[7] || v[8])               // all zero: no valid magnetometer reading, leave the fields empty
      len += snprintf(out + len, sizeof(out) - len, ",%.2f,%.2f,%.2f\n", v[6] * MAG_UT_PER_LSB, v[7] * MAG_UT_PER_LSB, v[8] * MAG_UT_PER_LSB);
    else len += snprintf(out + len, sizeof(out) - len, ",,,\n");
    if (len >= sizeof(out)) len = sizeof(out) - 1;   // snprintf returns the full length even when it truncated
    if (len > sizeof(out) - CSV_ROW_MAX) {
      if (!writeAll(c, (uint8_t *)out, len)) return;
      len = 0;
      vTaskDelay(1);                        // formatting 100k rows is seconds of CPU: let core 0's idle task run
      esp_task_wdt_reset();                 // and an export legitimately outlasts the 5 s watchdog
    }
  }
  writeAll(c, (uint8_t *)out, len);
}

// ---------- WiFi: soft AP always up, optional station link to a saved network ----------
// The station side is driven only from loop() (Arduino task); the HTTP task posts requests to it.
enum StaState : uint8_t { STA_OFF, STA_CONNECTING, STA_CONNECTED, STA_FAILED, STA_LOST };
static const char *STA_NAMES[] = {"off", "connecting", "connected", "failed", "lost"};
static const uint32_t STA_TIMEOUT_MS = 30000;   // give up on a network that never answers, so retries stop disturbing the AP
static volatile StaState g_sta = STA_OFF;
static volatile int g_staDetail = 0;            // wl_status_t at the time of failure
static uint32_t g_staT0 = 0;
static char g_staSsid[SSID_BUF] = "";                 // network being joined / joined (guarded by g_wifiMux)
static char g_joinSsid[SSID_BUF], g_joinPass[PASS_BUF];     // pending request from the HTTP task (guarded by g_wifiMux)
static volatile bool g_joinReq = false;
static portMUX_TYPE g_wifiMux = portMUX_INITIALIZER_UNLOCKED;
static Preferences g_prefs;

static void wipe(void *p, size_t n) {          // volatile so the compiler cannot drop it as a dead store
  volatile uint8_t *v = (volatile uint8_t *)p;
  while (n--) *v++ = 0;
}

static void requestJoin(const char *ssid, const char *pass) {   // HTTP task
  taskENTER_CRITICAL(&g_wifiMux);
  strlcpy(g_joinSsid, ssid, sizeof g_joinSsid);
  strlcpy(g_joinPass, pass, sizeof g_joinPass);
  g_joinReq = true;
  taskEXIT_CRITICAL(&g_wifiMux);
}

static void staApply(const char *ssid, const char *pass, bool save) {   // loop() / setup() only
  if (save) {
    g_prefs.begin("wifi", false);
    g_prefs.putString("ssid", ssid);       // an empty ssid is kept, so "forget" also overrides secrets.h
    g_prefs.putString("pass", pass);
    g_prefs.end();
  }
  WiFi.disconnect();
  taskENTER_CRITICAL(&g_wifiMux);
  strlcpy(g_staSsid, ssid, sizeof g_staSsid);
  taskEXIT_CRITICAL(&g_wifiMux);
  g_staDetail = 0;
  if (!*ssid) {
    g_sta = STA_OFF;
    Serial.println("WiFi: no saved network, access point only");
    return;
  }
  WiFi.begin(ssid, *pass ? pass : nullptr);
  g_sta = STA_CONNECTING;
  g_staT0 = millis();
  Serial.printf("WiFi: joining \"%s\"\n", ssid);
}

static void staPoll() {                          // loop()
  if (g_joinReq) {
    char s[SSID_BUF], p[PASS_BUF];
    taskENTER_CRITICAL(&g_wifiMux);
    memcpy(s, g_joinSsid, sizeof s);
    memcpy(p, g_joinPass, sizeof p);
    g_joinReq = false;
    taskEXIT_CRITICAL(&g_wifiMux);
    staApply(s, p, true);
    wipe(p, sizeof p);
  }
  wl_status_t s = WiFi.status();
  switch (g_sta) {
    case STA_CONNECTING:
      if (s == WL_CONNECTED) {
        g_sta = STA_CONNECTED;
        Serial.printf("WiFi: connected, RSSI %d dBm, channel %d  ->  http://%s/  or  http://%s.local/\n", WiFi.RSSI(),
                      WiFi.channel(), WiFi.localIP().toString().c_str(), HOSTNAME);
      } else if (millis() - g_staT0 > STA_TIMEOUT_MS) {
        g_staDetail = s;
        WiFi.disconnect();
        g_sta = STA_FAILED;
        Serial.printf("WiFi: gave up after %lu s (status %d). Access point still up.\n", (unsigned long)(STA_TIMEOUT_MS / 1000), s);
      }
      break;
    case STA_CONNECTED:
      if (s != WL_CONNECTED) { g_sta = STA_LOST; Serial.println("WiFi: lost the network, retrying"); }
      break;
    case STA_LOST:
      if (s == WL_CONNECTED) { g_sta = STA_CONNECTED; Serial.printf("WiFi: reconnected  ->  http://%s/\n", WiFi.localIP().toString().c_str()); }
      break;
    default:
      break;
  }
}

static void startWifi() {
  WiFi.persistent(false);                   // credentials live in our own "wifi" NVS namespace
  WiFi.setHostname(HOSTNAME);
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(AP_SSID, AP_PASS);
  WiFi.setSleep(false);                     // modem sleep adds 100+ ms latency spikes
  WiFi.setTxPower(WIFI_POWER_19_5dBm);
  Serial.printf("Access point \"%s\" password \"%s\"  ->  http://%s/\n", AP_SSID, AP_PASS, WiFi.softAPIP().toString().c_str());
  g_prefs.begin("wifi", false);
  bool saved = g_prefs.isKey("ssid");
  String ssid = g_prefs.getString("ssid", ""), pass = g_prefs.getString("pass", "");
  g_prefs.end();
  if (!saved) { ssid = WIFI_SSID; pass = WIFI_PASS; }   // compile-time default until the page saves or forgets one
  if (ssid.length()) staApply(ssid.c_str(), pass.c_str(), false);
  if (MDNS.begin(HOSTNAME)) MDNS.addService("http", "tcp", 80);
}

// ---------- HTTP handlers: scan, status, wifi; request loop ----------
// Reads one LF-terminated line (CR stripped) into buf. Returns its length, or -1 on deadline,
// disconnect, or a line that does not fit.
static int readLine(WiFiClient &c, char *buf, size_t cap, uint32_t deadline) {
  size_t n = 0;
  for (;;) {
    while (c.available()) {
      int ch = c.read();
      if (ch < 0) break;
      if (ch == '\n') {
        if (n && buf[n - 1] == '\r') n--;
        buf[n] = 0;
        return (int)n;
      }
      if (n + 1 >= cap) return -1;
      buf[n++] = (char)ch;
    }
    if (!c.connected() || (int32_t)(millis() - deadline) > 0) return -1;
    vTaskDelay(1);
  }
}

static size_t readExact(WiFiClient &c, char *buf, size_t n, uint32_t deadline) {
  size_t got = 0;
  while (got < n && c.connected() && (int32_t)(millis() - deadline) <= 0) {
    int a = c.available();
    if (a <= 0) { vTaskDelay(1); continue; }
    got += c.read((uint8_t *)buf + got, (size_t)a < n - got ? (size_t)a : n - got);
  }
  return got;
}

static const char *authName(wifi_auth_mode_t a) {
  switch (a) {
    case WIFI_AUTH_OPEN: case WIFI_AUTH_OWE: return "open";
    case WIFI_AUTH_WPA2_ENTERPRISE: case WIFI_AUTH_WPA3_ENTERPRISE: case WIFI_AUTH_WPA2_WPA3_ENTERPRISE:
    case WIFI_AUTH_WPA3_ENT_192: case WIFI_AUTH_WPA_ENTERPRISE: return "enterprise";
    case WIFI_AUTH_WEP: return "wep";
    default: return "psk";
  }
}

static void serveScan(WiFiClient &c, bool start) {
  int16_t n = WiFi.scanComplete();
  if (start && n != WIFI_SCAN_RUNNING) {
    WiFi.scanDelete();
    WiFi.scanNetworks(true);                // async; AP clients may see a 1-2 s stall while it hops channels
    n = WIFI_SCAN_RUNNING;
  }
  if (n == WIFI_SCAN_RUNNING) { sendText(c, "200 OK", "application/json", "{\"state\":\"scanning\"}"); return; }
  if (n < 0) { sendText(c, "200 OK", "application/json", "{\"state\":\"idle\",\"nets\":[]}"); return; }
  String js = "{\"state\":\"done\",\"nets\":[";
  char esc[200];
  bool first = true;
  for (int i = 0; i < n; i++) {
    String s = WiFi.SSID(i);
    if (s.length() == 0 || !jsonEsc(s.c_str(), esc, sizeof esc)) continue;   // hidden network
    char item[300];
    snprintf(item, sizeof item, "%s{\"ssid\":\"%s\",\"rssi\":%ld,\"ch\":%ld,\"auth\":\"%s\"}", first ? "" : ",", esc,
             (long)WiFi.RSSI(i), (long)WiFi.channel(i), authName(WiFi.encryptionType(i)));
    js += item;
    first = false;
  }
  js += "]}";
  sendText(c, "200 OK", "application/json", js.c_str());
}

static void serveStatus(WiFiClient &c) {
  char ssid[SSID_BUF], esc[200];
  taskENTER_CRITICAL(&g_wifiMux);
  memcpy(ssid, g_staSsid, sizeof ssid);
  taskEXIT_CRITICAL(&g_wifiMux);
  if (!jsonEsc(ssid, esc, sizeof esc)) esc[0] = 0;
  bool up = WiFi.status() == WL_CONNECTED;
  char js[900];
  snprintf(js, sizeof js,
           "{\"imu_ok\":%s,\"addr\":%u,\"who_am_i\":%u,\"rate_hz\":%u,\"head\":%lu,\"ring_s\":%lu,\"fifo_overflows\":%u,"
           "\"i2c_errors\":%u,\"streams\":%d,\"rssi\":%d,\"psram\":%s,\"uptime_s\":%lu,"
           "\"ap_ssid\":\"%s\",\"ap_ip\":\"%s\",\"ap_clients\":%u,"
           "\"sta_state\":\"%s\",\"sta_ssid\":\"%s\",\"sta_ip\":\"%s\",\"sta_detail\":%d,\"hostname\":\"%s\","
           "\"reset_reason\":\"%s\",\"reset_fault\":%s,\"stream_skipped\":%lu,\"mag_ok\":%s,\"mag_errors\":%u}",
           g_imu_ok ? "true" : "false", g_addr, g_who, (unsigned)g_rate.load(), (unsigned long)g_head.load(), (unsigned long)(g_cap / RATE_HZ),
           (unsigned)g_overflows.load(), (unsigned)g_i2c_err.load(), g_streams.load(), up ? WiFi.RSSI() : 0, psramFound() ? "true" : "false",
           (unsigned long)(millis() / 1000), AP_SSID, WiFi.softAPIP().toString().c_str(), WiFi.softAPgetStationNum(),
           STA_NAMES[g_sta], esc, up ? WiFi.localIP().toString().c_str() : "", g_staDetail, HOSTNAME,
           g_resetReason, g_resetFault ? "true" : "false", (unsigned long)g_skipped.load(), g_mag_ok ? "true" : "false", (unsigned)g_mag_err.load());
  sendText(c, "200 OK", "application/json", js);
}

// POST /wifi  body ssid=..&pass=..  (empty ssid = forget). Requires the X-Imubump header: browsers will
// not send a custom header cross-origin without a CORS preflight, which this server never approves, so an
// unrelated web page cannot reconfigure the device.
static void serveWifiPost(WiFiClient &c, const char *body, bool hasToken) {
  char ssid[SSID_BUF], pass[PASS_BUF];
  if (!hasToken) { sendText(c, "403 Forbidden", "application/json", "{\"ok\":false,\"error\":\"missing X-Imubump header\"}"); return; }
  if (formField(body, "ssid", ssid, sizeof ssid) != FIELD_OK) { sendText(c, "400 Bad Request", "application/json", "{\"ok\":false,\"error\":\"ssid missing or longer than 32 bytes\"}"); return; }
  FieldResult pr = formField(body, "pass", pass, sizeof pass);   // absent = open network; malformed = reject
  if (pr == FIELD_INVALID) { sendText(c, "400 Bad Request", "application/json", "{\"ok\":false,\"error\":\"password is malformed or longer than 64 bytes\"}"); return; }
  if (!validPassphrase(pass)) { sendText(c, "400 Bad Request", "application/json", "{\"ok\":false,\"error\":\"password must be empty, 8-63 characters, or 64 hex digits\"}"); return; }
  requestJoin(ssid, pass);
  wipe(pass, sizeof pass);
  sendText(c, "200 OK", "application/json", "{\"ok\":true}");
}

static void serverTask(void *) {
  esp_task_wdt_add(nullptr);                // a hung request loop reboots the board instead of silently refusing every client
  server.begin();
  for (;;) {
    esp_task_wdt_reset();
    WiFiClient c = server.accept();
    if (!c) { vTaskDelay(pdMS_TO_TICKS(5)); continue; }
    // Whole request (line, headers, body) must arrive within 3 s and fit fixed buffers, so a slow or
    // hostile client cannot hold this single task or exhaust the heap.
    uint32_t deadline = millis() + 3000;
    char lineBuf[512], hdr[512];
    if (readLine(c, lineBuf, sizeof lineBuf, deadline) < 0) { c.stop(); continue; }
    long contentLength = 0;
    bool hasToken = false, bad = false;
    for (int i = 0;; i++) {
      int hl = readLine(c, hdr, sizeof hdr, deadline);
      if (hl < 0 || i >= 40) { bad = true; break; }
      if (hl == 0) break;
      for (int k = 0; k < hl; k++) hdr[k] = tolower((unsigned char)hdr[k]);
      if (!strncmp(hdr, "content-length:", 15)) contentLength = atol(hdr + 15);
      else if (!strncmp(hdr, "x-imubump:", 10)) hasToken = true;
    }
    if (bad) { sendText(c, "400 Bad Request", "text/plain", "bad request\n"); c.stop(); continue; }
    String line(lineBuf);
    int sp1 = line.indexOf(' '), sp2 = line.indexOf(' ', sp1 + 1);
    String method = sp1 > 0 ? line.substring(0, sp1) : "GET";
    String path = (sp1 > 0 && sp2 > sp1) ? line.substring(sp1 + 1, sp2) : "/";
    if (method == "POST") {
      char body[512];
      size_t n = 0;
      if (contentLength > 0 && contentLength < (long)sizeof body) n = readExact(c, body, contentLength, deadline);
      body[n] = 0;
      if (contentLength >= (long)sizeof body) sendText(c, "413 Payload Too Large", "text/plain", "too large\n");
      else if (path == "/wifi") serveWifiPost(c, body, hasToken);
      else sendText(c, "404 Not Found", "text/plain", "not found\n");
      wipe(body, sizeof body);
    } else if (path == "/" || path.startsWith("/?")) {
      c.printf("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: %u\r\nConnection: close\r\n\r\n",
               (unsigned)strlen(INDEX_HTML));
      writeAll(c, (const uint8_t *)INDEX_HTML, strlen(INDEX_HTML));
    } else if (path.startsWith("/stream")) {
      if (g_streams.load() >= MAX_STREAMS) {
        sendText(c, "503 Service Unavailable", "text/plain", "too many streams\n");
      } else {
        StreamArgs *a = new StreamArgs{c, 0, false};
        long from = -1;
        if (queryLong(path.c_str(), "from", &from) && from >= 0) { a->from = (uint32_t)from; a->hasFrom = true; }
        g_streams++;
        if (xTaskCreatePinnedToCore(streamTask, "stream", 6144, a, 2, nullptr, 0) != pdPASS) {
          g_streams--;
          delete a;
        }
        continue;                           // the stream task owns the connection now
      }
    } else if (path.startsWith("/csv")) {
      long secs = 10;
      queryLong(path.c_str(), "s", &secs);
      serveCsv(c, secs);
    } else if (path.startsWith("/status")) {
      serveStatus(c);
#ifdef IMUBUMP_WDT_TEST
    } else if (path == "/hang") {           // test build only: prove the watchdog catches a stuck server task
      sendText(c, "200 OK", "text/plain", "hanging\n");
      c.stop();
      for (;;) { }
#endif
    } else if (path.startsWith("/scan")) {
      long st = 0;
      bool start = queryLong(path.c_str(), "start", &st) && st == 1;
      if (start && !hasToken) sendText(c, "403 Forbidden", "application/json", "{\"state\":\"forbidden\"}");
      else serveScan(c, start);
    } else {
      sendText(c, "404 Not Found", "text/plain", "not found\n");
    }
    c.stop();
  }
}

void setup() {
  Serial.begin(115200);
  delay(1500);                              // give the USB CDC port time to enumerate
  static const char *RST[] = {"unknown", "power-on", "external pin", "software", "panic", "interrupt watchdog",
                              "task watchdog", "other watchdog", "deep sleep", "brownout", "SDIO", "USB",
                              "JTAG", "efuse error", "power glitch", "CPU lockup"};   // esp_reset_reason_t order
  static_assert(sizeof RST / sizeof *RST == ESP_RST_CPU_LOCKUP + 1, "RST[] must match esp_reset_reason_t");
  esp_reset_reason_t why = esp_reset_reason();
  g_resetReason = (unsigned)why < sizeof RST / sizeof *RST ? RST[why] : "?";
  g_resetFault = why == ESP_RST_PANIC || why == ESP_RST_INT_WDT || why == ESP_RST_TASK_WDT || why == ESP_RST_WDT ||
                 why == ESP_RST_BROWNOUT || why == ESP_RST_EFUSE || why == ESP_RST_PWR_GLITCH || why == ESP_RST_CPU_LOCKUP;
  Serial.printf("\nimubump starting (last reset: %s)\n", g_resetReason);
  if (psramFound()) {
    g_cap = (uint32_t)(RING_SECONDS * RATE_HZ);   // 2.4 MB
    g_ring = (uint8_t *)ps_malloc((size_t)g_cap * RING_REC);
  }
  if (!g_ring) {
    g_cap = (uint32_t)(6 * RATE_HZ);        // fallback in internal RAM (121 kB)
    g_ring = (uint8_t *)malloc((size_t)g_cap * RING_REC);
    Serial.println("WARNING: no PSRAM, ring buffer is only 6 s. Check the board profile is N16R8.");
  }
  Serial.printf("Ring buffer: %lu s\n", (unsigned long)(g_cap / RATE_HZ));
  startWifi();
  xTaskCreatePinnedToCore(imuTask, "imu", 4096, nullptr, 5, nullptr, 1);
  xTaskCreatePinnedToCore(serverTask, "http", 8192, nullptr, 3, nullptr, 0);
}

void loop() {
  staPoll();
  static uint32_t t = 0;
  if (millis() - t > 5000) {
    t = millis();
    Serial.printf("imu=%s rate=%u Hz head=%lu overflows=%u i2c_err=%u mag=%s mag_err=%u streams=%d wifi=%s\n", g_imu_ok ? "ok" : "MISSING", (unsigned)g_rate.load(),
                  (unsigned long)g_head.load(), (unsigned)g_overflows.load(), (unsigned)g_i2c_err.load(), g_mag_ok ? "ok" : "off", (unsigned)g_mag_err.load(),
                  g_streams.load(), STA_NAMES[g_sta]);
  }
  delay(50);
}
