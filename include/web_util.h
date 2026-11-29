// Small text helpers for the HTTP server. Plain C++ with no Arduino dependency, so
// test/native/test_web_util.cpp can compile and test them on the host.
#pragma once
#include <stddef.h>
#include <string.h>
#include <stdio.h>
#include <stdint.h>

static inline int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Decodes n bytes of application/x-www-form-urlencoded text ('+' and %XX) into out (NUL-terminated).
// Returns false if out is too small, an escape is malformed, or the result would contain a NUL byte.
static inline bool urlDecode(const char *s, size_t n, char *out, size_t cap) {
  if (cap == 0) return false;
  size_t o = 0;
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    if (c == '+') {
      c = ' ';
    } else if (c == '%') {
      if (i + 2 >= n) return false;          // needs two more bytes
      int h = hexVal(s[i + 1]), l = hexVal(s[i + 2]);
      if (h < 0 || l < 0) return false;
      c = (char)(h * 16 + l);
      i += 2;
    }
    if (c == 0 || o + 1 >= cap) return false;
    out[o++] = c;
  }
  out[o] = 0;
  return true;
}

enum FieldResult { FIELD_ABSENT, FIELD_OK, FIELD_INVALID };

// Finds `key` in a form body like "a=1&b=x%20y" and decodes its value into out (out is "" unless FIELD_OK).
// FIELD_INVALID means the key is present but its value is malformed or does not fit in cap bytes,
// which callers must reject rather than treat as empty.
static inline FieldResult formField(const char *body, const char *key, char *out, size_t cap) {
  size_t kl = strlen(key);
  if (cap) out[0] = 0;
  const char *p = body;
  for (;;) {
    const char *amp = strchr(p, '&');
    size_t len = amp ? (size_t)(amp - p) : strlen(p);
    if (len > kl && p[kl] == '=' && strncmp(p, key, kl) == 0) {
      if (urlDecode(p + kl + 1, len - kl - 1, out, cap)) return FIELD_OK;
      if (cap) out[0] = 0;
      return FIELD_INVALID;
    }
    if (!amp) return FIELD_ABSENT;
    p = amp + 1;
  }
}

// Reads integer query parameter `key` from a request path like "/csv?s=10&x=2". Matches whole keys
// only (not "xs=" for "s"). Returns false if absent or not a plain integer; values saturate at +-1e9.
static inline bool queryLong(const char *path, const char *key, long *out) {
  const char *q = strchr(path, '?');
  if (!q) return false;
  size_t kl = strlen(key);
  for (const char *p = q + 1; *p;) {
    const char *amp = strchr(p, '&');
    size_t len = amp ? (size_t)(amp - p) : strlen(p);
    if (len > kl && p[kl] == '=' && strncmp(p, key, kl) == 0) {
      const char *v = p + kl + 1, *end = p + len;
      bool neg = false;
      if (v < end && *v == '-') { neg = true; v++; }
      if (v == end) return false;
      long n = 0;
      for (; v < end; v++) {
        if (*v < '0' || *v > '9') return false;
        if (n < 1000000000L) n = n * 10 + (*v - '0');
      }
      if (n > 1000000000L) n = 1000000000L;
      *out = neg ? -n : n;
      return true;
    }
    if (!amp) break;
    p = amp + 1;
  }
  return false;
}

// Writes s as the inside of a JSON string (no quotes): escapes " and \ and control bytes.
// Bytes >= 0x80 pass through unchanged. Returns false if out is too small.
static inline bool jsonEsc(const char *s, char *out, size_t cap) {
  size_t o = 0;
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s;
    char tmp[7];
    const char *rep = tmp;
    if (c == '"') rep = "\\\"";
    else if (c == '\\') rep = "\\\\";
    else if (c < 0x20) snprintf(tmp, sizeof tmp, "\\u%04x", c);
    else { tmp[0] = (char)c; tmp[1] = 0; }
    size_t rl = strlen(rep);
    if (o + rl + 1 > cap) return false;
    memcpy(out + o, rep, rl);
    o += rl;
  }
  if (o + 1 > cap) return false;
  out[o] = 0;
  return true;
}

// WPA2/WPA3 personal: empty (open network), 8-63 printable ASCII chars (32..126), or exactly 64 hex digits.
static inline bool validPassphrase(const char *p) {
  size_t n = strlen(p);
  if (n == 0) return true;
  if (n == 64) {
    for (size_t i = 0; i < n; i++) if (hexVal(p[i]) < 0) return false;
    return true;
  }
  if (n < 8 || n > 63) return false;
  for (size_t i = 0; i < n; i++) if ((unsigned char)p[i] < 32 || (unsigned char)p[i] > 126) return false;
  return true;
}

// AK09916 magnetometer (inside the ICM-20948): one read of ST1..ST2, registers 0x10-0x18 (9 bytes).
// MAG_NEW: out[6] gets the X, Y, Z readings (two's complement, 0.15 uT/LSB) as big-endian int16, the byte
// order of the IMU's FIFO records. MAG_NONE: no new measurement (ST1 DRDY clear); out is unchanged.
// MAG_OVERFLOW: ST2 HOFL set, the reading is not valid (datasheet 9.4.3.6); out is unchanged.
enum MagRead { MAG_NEW, MAG_NONE, MAG_OVERFLOW };
static inline MagRead magDecode(const uint8_t r[9], uint8_t out[6]) {
  if (!(r[0] & 0x01)) return MAG_NONE;
  if (r[8] & 0x08) return MAG_OVERFLOW;
  for (int k = 0; k < 3; k++) { out[2 * k] = r[2 + 2 * k]; out[2 * k + 1] = r[1 + 2 * k]; }   // little- to big-endian
  return MAG_NEW;
}
