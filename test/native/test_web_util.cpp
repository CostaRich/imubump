// Host-side tests for include/web_util.h:  c++ -std=c++17 -Iinclude test/native/test_web_util.cpp && ./a.out
#include "web_util.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>

// Always evaluated, unlike CHECK() under NDEBUG.
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #x); exit(1); } } while (0)

static bool dec(const char *in, char *out, size_t cap) { return urlDecode(in, strlen(in), out, cap); }

int main() {
  char b[64];
  CHECK(dec("a+b%20c%2Bd", b, sizeof b) && !strcmp(b, "a b c+d"));
  CHECK(dec("", b, sizeof b) && !strcmp(b, ""));
  CHECK(dec("%41", b, sizeof b) && !strcmp(b, "A"));
  CHECK(!dec("%4", b, sizeof b));            // truncated escape
  CHECK(!dec("abc%", b, sizeof b));
  CHECK(!dec("%zz", b, sizeof b));
  CHECK(!dec("a%00b", b, sizeof b));         // embedded NUL rejected
  CHECK(dec("abc", b, 4) && !strcmp(b, "abc"));
  CHECK(!dec("abcd", b, 4));                 // exactly too long
  printf("urlDecode ok\n");

  CHECK(formField("ssid=My+Net&pass=p%26ss", "ssid", b, sizeof b) == FIELD_OK && !strcmp(b, "My Net"));
  CHECK(formField("ssid=My+Net&pass=p%26ss", "pass", b, sizeof b) == FIELD_OK && !strcmp(b, "p&ss"));
  CHECK(formField("xssid=1&ssid=2", "ssid", b, sizeof b) == FIELD_OK && !strcmp(b, "2"));   // no prefix match
  CHECK(formField("ssid=&pass=x", "ssid", b, sizeof b) == FIELD_OK && !strcmp(b, ""));
  CHECK(formField("ssid&pass=x", "ssid", b, sizeof b) == FIELD_ABSENT);
  CHECK(formField("", "ssid", b, sizeof b) == FIELD_ABSENT);
  char s33[33];
  CHECK(formField("ssid=123456789012345678901234567890123", "ssid", s33, sizeof s33) == FIELD_INVALID && !s33[0]);  // 33 chars > 32
  CHECK(formField("ssid=12345678901234567890123456789012", "ssid", s33, sizeof s33) == FIELD_OK);
  // A password that is present but undecodable must be INVALID, never silently empty (open network).
  char p65[65];
  CHECK(formField("ssid=a&pass=%zz", "pass", p65, sizeof p65) == FIELD_INVALID && !p65[0]);
  CHECK(formField("ssid=a&pass=0123456789012345678901234567890123456789012345678901234567890123456789", "pass", p65, sizeof p65) == FIELD_INVALID);
  CHECK(formField("ssid=a", "pass", p65, sizeof p65) == FIELD_ABSENT);
  printf("formField ok\n");

  CHECK(jsonEsc("a\"b\\c\n", b, sizeof b) && !strcmp(b, "a\\\"b\\\\c\\u000a"));
  CHECK(jsonEsc("caf\xc3\xa9", b, sizeof b) && !strcmp(b, "caf\xc3\xa9"));
  char small[5];
  CHECK(jsonEsc("abcd", small, sizeof small));
  CHECK(!jsonEsc("abcde", small, sizeof small));
  CHECK(jsonEsc("ab\"", small, sizeof small) && !strcmp(small, "ab\\\""));
  CHECK(!jsonEsc("abc\"", small, sizeof small));  // escaped form is 5 chars, needs 6 bytes
  printf("jsonEsc ok\n");

  CHECK(validPassphrase(""));
  CHECK(!validPassphrase("short"));
  CHECK(validPassphrase("bumpbump"));
  CHECK(validPassphrase("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
  CHECK(!validPassphrase("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdeg"));
  CHECK(!validPassphrase("1234567"));                                   // 7
  CHECK(validPassphrase("123456789012345678901234567890123456789012345678901234567890123"));    // 63
  CHECK(!validPassphrase("12345678901234567890123456789012345678901234567890123456789012345")); // 65
  CHECK(!validPassphrase("bump\x01bump"));                              // control byte
  printf("validPassphrase ok\n");

  long v = 0;
  CHECK(queryLong("/csv?s=10", "s", &v) && v == 10);
  CHECK(queryLong("/csv?ms=5&s=7", "s", &v) && v == 7);                  // whole keys only
  CHECK(!queryLong("/csv?ms=5", "s", &v));
  CHECK(!queryLong("/csv", "s", &v));
  CHECK(!queryLong("/csv?s=", "s", &v));
  CHECK(!queryLong("/csv?s=1x", "s", &v));
  CHECK(queryLong("/stream?from=-3", "from", &v) && v == -3);
  CHECK(queryLong("/csv?s=99999999999999999999", "s", &v) && v == 1000000000L);   // saturates
  printf("queryLong ok\n");

  CHECK(!urlDecode("", 0, b, 0));                                          // no room even for NUL
  CHECK(dec("%ff%2b", b, sizeof b) && (unsigned char)b[0] == 0xFF && b[1] == '+');
  char j7[7], j6[6];
  CHECK(jsonEsc("\x01", j7, sizeof j7) && !strcmp(j7, "\\u0001"));
  CHECK(!jsonEsc("\x01", j6, sizeof j6));
  CHECK(!jsonEsc("", b, 0));
  printf("edge cases ok\n");
  return 0;
}
