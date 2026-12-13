# Brainboard Browser

The desktop app serves only the configured board origin on loopback. Opening the app hands the default browser a single-use ticket via a URL fragment. The browser redeems it locally and stores the resulting key on that origin. If setup never finishes, the app exits after three minutes. It runs no login job, polling service or automatic updater.

Only a paired driver can navigate. The first navigation launches an isolated temporary browser profile. The app closes that profile when the board disconnects, or after 75 seconds without messages from a frozen or lost tab. The board closes the connection earlier on inactivity. A return address and scroll fraction are stored locally per board for up to eight hours, using the same URL filtering as handoff. Explicitly closing the panel clears them. Resuming does not publish a stream.

## Release

From a Mac with Go 1.24.2 or later, ImageMagick and makensis, run `companion/packaging/build.sh` from the repository. It packages the universal Mac app, the Windows x64 installer and the Linux amd64 and arm64 Debian packages. The files under `public/downloads/` ship with the website. Nothing is downloaded by a board until someone clicks a download link. Verify with `(cd public/downloads && shasum -a 256 -c SHA256SUMS)`.

The download page offers curl for each package. On Mac, the optional Homebrew command uses this repository as a tap and installs the cask in `Casks/brainboard-browser.rb`. Bump the bundle version in `packaging/Info.plist` when making a new release. Public builds refresh the cask version and checksum after packaging. Commit the cask alongside the matching disk image and deploy both together.

For release builds, set `MAC_IDENTITY` to a Developer ID Application identity, `MAC_NOTARY_PROFILE` to the notarytool profile and `WINDOWS_SIGNER` to an executable that signs and timestamps its file argument. Without these, the packages are local previews with an ad-hoc Mac signature and an unsigned Windows installer. Test signed packages on clean machines before public distribution. Keep the release domain and the site serving the download identical.

## Testing and self-hosting

- `cd companion && go test -race ./...` checks origin and key validation, ticket replay, rendering, input, popup links and teardown. Browser tests require Chrome, Edge or Chromium.
- `node --test tools/test-browser-rest.mjs` checks lifecycle deadlines without waiting for five minutes. `npm run test:browser` exercises the shared board protocol using the original development helper.
- Set `BOARD_ORIGIN` when building for a different HTTPS site. Loopback HTTP is available for development. Set `OUTPUT` to a separate absolute folder when testing a new package. The default release origin is https://brainboard.ink.
- The legacy developer command `npm run browser -- --origin=http://127.0.0.1:5317` still works through **Connect another browser**.
