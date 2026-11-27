#!/bin/sh
# build.sh: compiles every sketch, examples and test tools, for every hub
# family.
#
# Needs arduino-cli with the esp32 core (arduino-cli core install esp32:esp32).
# Run from anywhere: sh arduino/tests/build.sh
# Prints each build's result, and exits with 1 if any failed.

set -u
here=$(cd "$(dirname "$0")" && pwd)
library=$(dirname "$here")
out=${TMPDIR:-/tmp}/scenemachine-build

# One board per family (docs/HUB.md, "Hub boards"), with the USB settings
# each needs.
boards="
esp32:esp32:XIAO_ESP32S3:USBMode=hwcdc
esp32:esp32:esp32c3:CDCOnBoot=cdc
esp32:esp32:XIAO_ESP32C6
esp32:esp32:esp32
"

failed=0
for sketch in "$library"/examples/*/ "$library"/tests/*/; do
  name=$(basename "$sketch")
  [ -f "$sketch$name.ino" ] || continue   # a folder that isn't a sketch
  for fqbn in $boards; do
    dir="$out/$name/$(echo "$fqbn" | tr ':=' '__')"
    mkdir -p "$dir"
    if arduino-cli compile --fqbn "$fqbn" --library "$library" \
        --warnings all --build-path "$dir" "$sketch" > "$dir.log" 2>&1; then
      echo "ok    $name  $fqbn"
    else
      echo "FAIL  $name  $fqbn  (see $dir.log)"
      failed=1
    fi
  done
done
exit $failed
