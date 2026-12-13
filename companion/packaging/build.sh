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
app="$tmp/dmg/Brainboard Browser.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$tmp/Browser.iconset"
cp packaging/Info.plist "$app/Contents/"
cp "$tmp/Notices.txt" "$app/Contents/Resources/"
for n in 16 32 128 256 512; do
  magick "$icon" -resize "${n}x${n}" "$tmp/Browser.iconset/icon_${n}x${n}.png"
  magick "$icon" -resize "$((n*2))x$((n*2))" "$tmp/Browser.iconset/icon_${n}x${n}@2x.png"
done
iconutil -c icns "$tmp/Browser.iconset" -o "$app/Contents/Resources/Browser.icns"
# The source installation works independently of our Developer ID credentials.
# Package dependencies as source so no package registry is needed during install.
sourceDir="$tmp/Brainboard-Browser-source"
mkdir "$sourceDir"
go mod vendor -o "$sourceDir/vendor"
cp main.go tab.go go.mod go.sum packaging/Info.plist packaging/install-mac.sh "$tmp/Notices.txt" "$app/Contents/Resources/Browser.icns" "$sourceDir/"
echo "$origin" > "$sourceDir/origin.txt"
tar -czf "$tmp/Brainboard-Browser-source.tar.gz" -C "$tmp" Brainboard-Browser-source

# Never release a disk image with a local-only signature. Do not replace the
# previous release on a missing credential, rejected submission or failed check.
if [[ -n "${MAC_IDENTITY:-}" || -n "${MAC_NOTARY_PROFILE:-}" ]]; then
  : "${MAC_IDENTITY:?Set a Developer ID Application identity}"
  : "${MAC_NOTARY_PROFILE:?Set the notarytool keychain profile}"
  build darwin arm64 arm
  build darwin amd64 intel
  lipo -create "$tmp/arm" "$tmp/intel" -output "$app/Contents/MacOS/brainboard-browser"
  codesign --force --timestamp --options runtime --sign "$MAC_IDENTITY" "$app"
  codesign --verify --strict "$app"
  ln -s /Applications "$tmp/dmg/Applications"
  dmg="$tmp/Brainboard-Browser.dmg"
  hdiutil create -quiet -ov -fs HFS+ -format UDZO -volname "Brainboard Browser" -srcfolder "$tmp/dmg" "$dmg"
  codesign --timestamp --sign "$MAC_IDENTITY" "$dmg"
  xcrun notarytool submit "$dmg" --keychain-profile "$MAC_NOTARY_PROFILE" --wait --output-format json > "$tmp/submission.json"
  python3 -c 'import json,sys;sys.exit(0 if json.load(sys.stdin)["status"]=="Accepted" else "Notarization rejected")' < "$tmp/submission.json"
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose "$dmg"
  spctl --assess --type execute --verbose "$app"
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
if [[ -f "$tmp/Brainboard-Browser.dmg" ]]; then
  cp "$tmp/Brainboard-Browser.dmg" "$out/"
elif [[ -f "$out/Brainboard-Browser.dmg" ]]; then
  echo "Refusing to publish over an existing DMG without signing credentials." >&2
  exit 1
fi
cp "$tmp/Brainboard-Browser-source.tar.gz" "$tmp/Brainboard-Browser-Setup.exe" "$tmp"/*.deb "$out/"
python3 - "$out" "$origin" <<'PYTHON'
import hashlib, json, os, sys
from pathlib import Path
release = {
    "origin": sys.argv[2],
    "mac": (Path(sys.argv[1]) / "Brainboard-Browser.dmg").is_file(),
    "sha256": {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(Path(sys.argv[1]).glob("Brainboard-Browser*"))},
    "win": bool(os.getenv("WINDOWS_SIGNER")),
}
(Path(sys.argv[1]) / "release.json").write_text(json.dumps(release) + "\n")
PYTHON
(cd "$out" && shasum -a 256 Brainboard-Browser* > SHA256SUMS)
if [[ "$origin" == https://brainboard.ink && -z "${OUTPUT:-}" ]]; then
  python3 packaging/update-formula.py
fi
