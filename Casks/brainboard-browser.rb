cask "brainboard-browser" do
  version "1.0.0"
  sha256 "672972f3415da0b4a3b4dded76a39630a07e11678b6e8a02b8b4bc0a003c226c"

  url "https://brainboard.ink/downloads/Brainboard-Browser.dmg"
  name "Brainboard Browser"
  desc "Browse websites in an isolated session on a Brainboard whiteboard"
  homepage "https://brainboard.ink/browser/"

  depends_on macos: :monterey

  app "Brainboard Browser.app"

  caveats <<~EOS
    Open Brainboard Browser from Applications to connect your board.
    Chrome, Edge or Chromium must be installed on this Mac.
  EOS
end
