#!/bin/bash
# Installs a local build. The source archive includes the locked module sources.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -s)" == Darwin ]] || { echo "This package is for macOS." >&2; exit 1; }
base="${HOME}/Applications"
if [[ "$#" == 2 && "$1" == --prefix ]]; then
  base="$2"  # Homebrew stages its own isolated application bundle here.
elif [[ "$#" != 0 ]]; then
  exit 2
fi
mkdir -p "$base"
dest="$base/Brainboard Browser.app"
if [[ -e "$dest" || -L "$dest" ]]; then
  echo "An app already exists at $dest. Move it to Trash before reinstalling." >&2
  exit 1
fi
work=$(mktemp -d "$base/.brainboard-build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
if [[ "$#" == 0 ]]; then
  # Use a private, checksum-pinned toolchain. Nothing is installed system-wide.
  case "$(uname -m)" in
    arm64) arch=arm64; hash=8b4ad658d0e26c675a8ea1577dd19720e0abaa71d1b74745fb780e271889674d ;;
    x86_64) arch=amd64; hash=2fe7122cfcb50fd1e41e804402900c9ff142bd00aa9e4ffaa0de4f0340b0b5e6 ;;
    *) echo "Unsupported Mac processor." >&2; exit 1 ;;
  esac
  echo "Getting the temporary Go compiler from go.dev…"
  curl -q --proto '=https' --proto-redir '=https' -fLsS --retry 2 \
    "https://go.dev/dl/go1.26.12.darwin-${arch}.tar.gz" -o "$work/go.tar.gz"
  (cd "$work" && echo "$hash  go.tar.gz" | shasum -a 256 -c - && tar -xzf go.tar.gz)
  export GOROOT="$work/go" GOCACHE="$work/cache" GOPATH="$work/gopath" GOENV=off
  export PATH="$GOROOT/bin:/usr/bin:/bin:/usr/sbin:/sbin"
fi
echo "Building Brainboard Browser on this Mac…"
app="$work/Brainboard Browser.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp Info.plist "$app/Contents/"
cp Browser.icns Notices.txt "$app/Contents/Resources/"
origin=$(cat origin.txt)
CGO_ENABLED=0 GOTOOLCHAIN=local GOPROXY=off go build -mod=vendor -buildvcs=false -trimpath \
  -ldflags="-s -w -X main.origin=$origin" -o "$app/Contents/MacOS/brainboard-browser" .
# Sign only the bundle we just compiled, never a downloaded executable.
codesign --force --sign - "$app"
codesign --verify --strict "$app"
mv "$app" "$dest"
echo "Installed $dest"
if [[ "$#" == 0 ]]; then /usr/bin/open "$dest"; fi
