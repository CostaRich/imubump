#!/bin/bash
# Runs every host-side test: the page's pure logic (node) and the firmware helpers (native C++).
# Usage: tools/test.sh [--build]    --build also compiles the firmware with PlatformIO.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== page logic (node)"
node test/pure.test.js
echo "== firmware helpers (native C++, asserts always on)"
out="${TMPDIR:-/tmp}/imubump_test_web_util"
c++ -std=c++17 -Wall -Wextra -Werror -DNDEBUG -Iinclude test/native/test_web_util.cpp -o "$out"
"$out"
if [ "${1:-}" = "--build" ]; then
  PIO=pio
  command -v pio >/dev/null 2>&1 || PIO="$HOME/.platformio/penv/bin/pio"   # PlatformIO's default install
  echo "== firmware build ($PIO run -e s3)"
  "$PIO" run -e s3
fi
echo "== all tests passed"
