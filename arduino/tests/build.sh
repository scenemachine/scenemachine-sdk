#!/bin/sh
# build.sh: compiles every sketch, examples and test tools, for every hub
# family.
#
# Needs arduino-cli with the esp32 core (arduino-cli core install esp32:esp32).
# Run from anywhere:
#
#   sh arduino/tests/build.sh                  everything
#   sh arduino/tests/build.sh HelloLeds        one sketch, on every board
#   sh arduino/tests/build.sh HelloLeds c3     one sketch, on one board
#
# Words narrow it down: a sketch's name, or a board's short name (s3, c3,
# c6, esp32 for the original, or esp8266). With none, it builds
# everything, as before a commit. The ESP8266 builds only
# SceneMachineKaufBulb, which builds only there, and CryptoTest.
#
# Why is it slow, and what helps? Each build compiles the library and the
# sketch for one chip, and there are 4 chips. The boards build at the same
# time, each one's sketches in turn, and each keeps its build folder, so a
# second run only recompiles what changed. While experimenting, build just
# the sketch and board in hand; build everything before a commit.
#
# Prints each build's result, and exits with 1 if any failed.

set -u
here=$(cd "$(dirname "$0")" && pwd)
library=$(dirname "$here")
out=${TMPDIR:-/tmp}/scenemachine-build

# One board per family (docs/HUB.md, "Hub boards"), with the USB settings
# each needs, each after its short name. s3otg is the S3 as the published
# hub runs it: its USB-OTG port, started by the sketch (XIAO's menu calls
# CDC On Boot "Disabled" cdc).
boards="
s3=esp32:esp32:XIAO_ESP32S3:USBMode=hwcdc
s3otg=esp32:esp32:XIAO_ESP32S3:USBMode=default,CDCOnBoot=cdc
c3=esp32:esp32:esp32c3:CDCOnBoot=cdc
c6=esp32:esp32:XIAO_ESP32C6
esp32=esp32:esp32:esp32
esp8266=esp8266:esp8266:generic:eesz=1M64
"

# Every sketch: a folder with a .ino of its own name.
sketches=""
for sketch in "$library"/examples/*/ "$library"/tests/*/; do
  name=$(basename "$sketch")
  [ -f "$sketch$name.ino" ] && sketches="$sketches $name"
done

# Sort the words into sketches and boards.
want_sketches=""
want_boards=""
for word in "$@"; do
  found=0
  for name in $sketches; do
    if [ "$word" = "$name" ]; then
      want_sketches="$want_sketches $name"
      found=1
    fi
  done
  for board in $boards; do
    if [ "$word" = "${board%%=*}" ]; then
      want_boards="$want_boards $board"
      found=1
    fi
  done
  if [ $found = 0 ]; then
    echo "No sketch or board called $word. Sketches:$sketches;" \
      "boards: s3 s3otg c3 c6 esp32 esp8266"
    exit 1
  fi
done
[ -n "$want_sketches" ] || want_sketches=$sketches
[ -n "$want_boards" ] || want_boards=$boards

# Builds one board's sketches in turn, writing each result to a file.
build_board() {
  fqbn=${1#*=}
  for name in $want_sketches; do
    # The bulb's sketch is for the ESP8266 (a KAUF bulb), and the ESP8266
    # only for it and CryptoTest, which builds everywhere.
    case "$fqbn" in esp8266:*) on8266=1 ;; *) on8266=0 ;; esac
    if [ "$name" = SceneMachineKaufBulb ]; then
      [ $on8266 = 1 ] || continue
    elif [ "$name" != CryptoTest ]; then
      [ $on8266 = 0 ] || continue
    fi
    sketch="$library/examples/$name/"
    [ -d "$sketch" ] || sketch="$library/tests/$name/"
    dir="$out/$name/$(echo "$fqbn" | tr ':=,' '___')"
    mkdir -p "$dir"
    if arduino-cli compile --fqbn "$fqbn" --library "$library" \
        --warnings all --build-path "$dir" "$sketch" > "$dir.log" 2>&1; then
      echo "ok    $name  $fqbn"
    else
      echo "FAIL  $name  $fqbn  (see $dir.log)"
    fi
  done > "$out/$(echo "$fqbn" | tr ':=,' '___').result"
}

mkdir -p "$out"
for board in $want_boards; do
  build_board "$board" &
done
wait

failed=0
for board in $want_boards; do
  result="$out/$(echo "${board#*=}" | tr ':=,' '___').result"
  cat "$result"
  grep -q '^FAIL' "$result" && failed=1
done
exit $failed
