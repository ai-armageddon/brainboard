#!/bin/bash
# Release workstation: macOS, Go, ImageMagick and makensis. No toolchain on the end user's device.
set -euo pipefail
cd "$(dirname "$0")/.."
src=$PWD
out=${OUTPUT:-"$src/../public/downloads"}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"
origin=${BOARD_ORIGIN:-https://brainboard.ink}
[[ "$origin" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?$ || "$origin" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+$ ]] || exit 1
export CGO_ENABLED=0 COPYFILE_DISABLE=1
build() {
  GOOS="$1" GOARCH="$2" go build -trimpath -ldflags="-s -w -X main.origin=$origin ${4:-}" -o "$tmp/$3" .
}
go mod download
go mod verify
for dir in "$(go env GOROOT)" $(go list -m -f '{{if not .Main}}{{.Dir}}{{end}}' all); do
  for file in "$dir"/LICENSE*; do
    if test -f "$file"; then echo "---- $(basename "$dir") ----"; cat "$file"; echo; fi
  done
done > "$tmp/Notices.txt"
icon="$src/../public/icon-512.png"
build darwin arm64 arm
build darwin amd64 intel
app="$tmp/dmg/Brainboard Browser.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$tmp/Browser.iconset"
cp packaging/Info.plist "$app/Contents/"
cp "$tmp/Notices.txt" "$app/Contents/Resources/"
for n in 16 32 128 256 512; do
  magick "$icon" -resize "${n}x${n}" "$tmp/Browser.iconset/icon_${n}x${n}.png"
  magick "$icon" -resize "$((n*2))x$((n*2))" "$tmp/Browser.iconset/icon_${n}x${n}@2x.png"
done
iconutil -c icns "$tmp/Browser.iconset" -o "$app/Contents/Resources/Browser.icns"
lipo -create "$tmp/arm" "$tmp/intel" -output "$app/Contents/MacOS/brainboard-browser"
codesign --force --options runtime --sign "${MAC_IDENTITY:--}" "$app"
codesign --verify --strict "$app"
ln -s /Applications "$tmp/dmg/Applications"
hdiutil create -quiet -ov -fs HFS+ -format UDZO -volname "Brainboard Browser" -srcfolder "$tmp/dmg" "$tmp/Brainboard-Browser.dmg"
if [[ -n "${MAC_NOTARY_PROFILE:-}" ]]; then
  xcrun notarytool submit "$tmp/Brainboard-Browser.dmg" --keychain-profile "$MAC_NOTARY_PROFILE" --wait
  xcrun stapler staple "$tmp/Brainboard-Browser.dmg"
fi
build windows amd64 "Brainboard Browser.exe" -H=windowsgui
magick "$icon" -define icon:auto-resize=256,128,64,48,32,16 "$tmp/browser.ico"
cp packaging/windows.nsi "$tmp/"
if [[ -n "${WINDOWS_SIGNER:-}" ]]; then "$WINDOWS_SIGNER" "$tmp/Brainboard Browser.exe"; fi
(cd "$tmp" && makensis -V2 windows.nsi)
if [[ -n "${WINDOWS_SIGNER:-}" ]]; then "$WINDOWS_SIGNER" "$tmp/Brainboard-Browser-Setup.exe"; fi
for arch in amd64 arm64; do
  build linux "$arch" brainboard-browser
  python3 packaging/deb.py "$tmp" "$arch" "$icon"
done
cp "$tmp/Brainboard-Browser.dmg" "$tmp/Brainboard-Browser-Setup.exe" "$tmp"/*.deb "$out/"
python3 - "$out" "$origin" <<'PYTHON'
import json, os, sys
from pathlib import Path
release = {
    "origin": sys.argv[2],
    "mac": bool(os.getenv("MAC_IDENTITY") and os.getenv("MAC_NOTARY_PROFILE")),
    "win": bool(os.getenv("WINDOWS_SIGNER")),
}
(Path(sys.argv[1]) / "release.json").write_text(json.dumps(release) + "\n")
PYTHON
(cd "$out" && shasum -a 256 Brainboard-Browser* > SHA256SUMS)
if [[ "$origin" == https://brainboard.ink && -z "${OUTPUT:-}" ]]; then
  python3 packaging/update-cask.py
fi
