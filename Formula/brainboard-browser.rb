class BrainboardBrowser < Formula
  desc "Browse websites in an isolated session on a Brainboard whiteboard"
  homepage "https://brainboard.ink/browser/"
  url "https://brainboard.ink/downloads/Brainboard-Browser-source.tar.gz"
  version "1.0.1"
  sha256 "3e1d7039ebe8318b2218aeeab1ac0cfbd7505f26a5ce4d549533c8f99328ae16"

  depends_on "go" => :build
  depends_on :macos

  def install
    system "/bin/bash", "install-mac.sh", "--prefix", libexec
    (bin/"brainboard-browser").write <<~SH
      #!/bin/sh
      exec /usr/bin/open "#{opt_libexec}/Brainboard Browser.app"
    SH
    chmod 0755, bin/"brainboard-browser"
  end

  test do
    system "/usr/bin/codesign", "--verify", "--strict", "#{libexec}/Brainboard Browser.app"
  end
end
