#!/bin/sh
# build.sh: bundles the SDK's JavaScript into single files, in dist/.
#
#   sh js/build.sh            builds dist/
#   sh js/build.sh --check    fails if dist/ or js/version.mjs is out of date
#
# It makes three files:
# - dist/scenemachine-sdk.mjs: the whole SDK (js/index.mjs and everything
#   it imports) in one readable file.
# - dist/scenemachine-sdk.min.mjs: the same, minified, for a CDN.
# - dist/scenemachine-sdk-fakes.mjs: the pretend hub, devices, USB and
#   clock (js/tests/fakes/index.mjs), for testing a page with no hardware.
#
# Why a bundle, when the source runs in the browser as it is? A page that
# copies the SDK into its own site (vendoring it) copies one file instead
# of thirty, and a page loading it from a CDN makes one request instead of
# thirty. The source stays the real thing: the examples and tests use it,
# and dist/ is only ever made from it. Never edit dist/ by hand; change
# js/ and build again before a release commit.
#
# It first writes the version from arduino/library.properties into
# js/version.mjs (one version for the whole SDK). Rollup and terser are
# fetched by npx at fixed versions, so nothing needs installing beyond
# Node.

set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

ROLLUP=rollup@4.24.0
TERSER=terser@5.36.0

VERSION=$(sed -n 's/^version=//p' arduino/library.properties)
BANNER="/*! Scene Machine SDK $VERSION | MIT License | https://github.com/scottlininger/scenemachine-sdk */"

# version.mjs, with the version from library.properties.
write_version () {
  sed "s/^export const VERSION = '.*';/export const VERSION = '$VERSION';/" \
    js/version.mjs > "$1"
}

# The three bundles, into folder $1.
bundle () {
  npx --yes $ROLLUP js/index.mjs --format es --silent \
    --banner "$BANNER" --file "$1/scenemachine-sdk.mjs"
  npx --yes $ROLLUP js/tests/fakes/index.mjs --format es --silent \
    --banner "$BANNER" --file "$1/scenemachine-sdk-fakes.mjs"
  npx --yes $TERSER "$1/scenemachine-sdk.mjs" --module --compress --mangle \
    --comments '/^!/' --output "$1/scenemachine-sdk.min.mjs"
}

if [ "${1:-}" = "--check" ]; then
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  write_version "$TMP/version.mjs"
  if ! cmp -s "$TMP/version.mjs" js/version.mjs; then
    echo "js/version.mjs doesn't say $VERSION: run sh js/build.sh"
    exit 1
  fi
  bundle "$TMP"
  for f in scenemachine-sdk.mjs scenemachine-sdk.min.mjs \
      scenemachine-sdk-fakes.mjs; do
    if ! cmp -s "$TMP/$f" "dist/$f"; then
      echo "dist/$f is out of date: run sh js/build.sh"
      exit 1
    fi
  done
  echo "dist/ is up to date ($VERSION)"
  exit 0
fi

write_version js/version.mjs.tmp
mv js/version.mjs.tmp js/version.mjs
mkdir -p dist
bundle dist
ls -l dist | awk 'NR > 1 { print $5, $9 }'
echo "Built Scene Machine SDK $VERSION into dist/"
