#!/bin/sh
# Builds bin/darwin/theos-ble (arm64 + x86_64) from driver/worker/theos-ble.swift.
# Needs the Xcode command line tools.
set -e
cd "$(dirname "$0")/.."
SRC=driver/worker/theos-ble.swift
PLIST=driver/worker/Info.plist
OUT=bin/darwin
TMP=$(mktemp -d)
mkdir -p "$OUT"
for ARCH in arm64 x86_64; do
  swiftc -O -target "$ARCH-apple-macos13.0" "$SRC" -o "$TMP/theos-ble-$ARCH" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PLIST"
done
lipo -create "$TMP/theos-ble-arm64" "$TMP/theos-ble-x86_64" -output "$OUT/theos-ble"
codesign --force --sign - "$OUT/theos-ble"
rm -rf "$TMP"
file "$OUT/theos-ble"
