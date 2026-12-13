"""Pin the public Homebrew formula to the vendored source archive."""
import hashlib
import plistlib
import re
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parents[1]
formula = root / 'Formula/brainboard-browser.rb'
image = root / 'public/downloads/Brainboard-Browser-source.tar.gz'
version = plistlib.loads((here / 'Info.plist').read_bytes())['CFBundleShortVersionString']
digest = hashlib.sha256(image.read_bytes()).hexdigest()
body = re.sub(r'(?m)^  version ".*"$', f'  version "{version}"', formula.read_text())
formula.write_text(re.sub(r'(?m)^  sha256 ".*"$', f'  sha256 "{digest}"', body))
