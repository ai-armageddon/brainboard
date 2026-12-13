# Brainboard Browser

The desktop app serves only the configured board origin on loopback. Opening the app hands the default browser a single-use ticket via a URL fragment. The browser redeems it locally and stores the resulting key on that origin. If setup never finishes, the app exits after three minutes. It runs no login job, polling service or automatic updater.

Only a paired driver can navigate. The first navigation launches an isolated temporary browser profile. The app closes that profile when the board disconnects, or after 75 seconds without messages from a frozen or lost tab. The board closes the connection earlier on inactivity. A return address and scroll fraction are stored locally per board for up to eight hours, using the same URL filtering as handoff. Explicitly closing the panel clears them. Resuming does not publish a stream.

## Release

From a Mac with Go 1.24.2 or later, ImageMagick and makensis, run `companion/packaging/build.sh`. The release includes the Mac source archive, Windows x64 installer and Linux amd64 and arm64 Debian packages. The site uses the hashes in `public/downloads/release.json` to verify packages before installing. Check the files with `(cd public/downloads && shasum -a 256 -c SHA256SUMS)`.

The Mac terminal command checks the archive, builds the included sources with a temporary checksum-pinned Go toolchain and installs the app into `~/Applications`. It requires no administrator access, package manager or existing developer tools. Homebrew users can install the source formula instead. The formula builds an isolated app in its own prefix and provides the command `brainboard-browser`. Bump the version in `packaging/Info.plist` before releasing. The packaging script refreshes the public formula and checksums. Publish the formula and matching files together.

For a downloadable Mac DMG, set `MAC_IDENTITY` to a Developer ID Application identity and `MAC_NOTARY_PROFILE` to a notarytool keychain profile. The build requires an accepted submission, stapled ticket and passing Gatekeeper checks before copying the disk image to the site. Without signing credentials the build produces only the Mac source option. Set `WINDOWS_SIGNER` to a signing and timestamping executable for the Windows installer. Test release builds on clean machines.

The new desktop app uses loopback port 45318. The website routes older unprefixed pairing keys to 5318 so existing installations continue working. A key is sent to just one endpoint.

## Testing and self-hosting

- `cd companion && go test -race ./...` checks origin and key validation, ticket replay, rendering, input, popup links and teardown. Browser tests require Chrome, Edge or Chromium.
- `node --test tools/test-browser-rest.mjs` checks lifecycle deadlines without waiting for five minutes. `npm run test:browser` exercises the shared board protocol using the original development helper.
- Set `BOARD_ORIGIN` when building for a different HTTPS site. Loopback HTTP is available for development. Set `OUTPUT` to a separate absolute folder when testing a new package. The default release origin is https://brainboard.ink.
- The legacy developer command `npm run browser -- --origin=http://127.0.0.1:5317` still works through **Connect another browser**.
