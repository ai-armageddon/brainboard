"""Pin the public Homebrew cask to the final disk image, after signing and stapling."""
import hashlib
import plistlib
import re
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parents[1]
cask = root / 'Casks/brainboard-browser.rb'
image = root / 'public/downloads/Brainboard-Browser.dmg'
version = plistlib.loads((here / 'Info.plist').read_bytes())['CFBundleShortVersionString']
digest = hashlib.sha256(image.read_bytes()).hexdigest()
body = re.sub(r'(?m)^  version ".*"$', f'  version "{version}"', cask.read_text())
cask.write_text(re.sub(r'(?m)^  sha256 ".*"$', f'  sha256 "{digest}"', body))
