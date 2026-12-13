"""Build a minimal Debian package using portable archives on the release Mac."""
import io
import sys
import tarfile
from pathlib import Path

root, arch, icon = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
control = f"""Package: brainboard-browser
Version: 1.0.1
Section: web
Priority: optional
Architecture: {arch}
Maintainer: Brainboard
Depends: xdg-utils
Description: Use an isolated local browser in Brainboard
"""
desktop = """[Desktop Entry]
Type=Application
Name=Brainboard Browser
Exec=/usr/bin/brainboard-browser
Icon=brainboard-browser
Terminal=false
Categories=Network;Office;
"""

def archive(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz', format=tarfile.GNU_FORMAT) as tar:
        for path, data, mode in files:
            info = tarfile.TarInfo('./' + path)
            info.mode, info.size = mode, len(data)
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()

payload = archive([
    ('usr/bin/brainboard-browser', (root / 'brainboard-browser').read_bytes(), 0o755),
    ('usr/share/applications/brainboard-browser.desktop', desktop.encode(), 0o644),
    ('usr/share/icons/hicolor/512x512/apps/brainboard-browser.png', icon.read_bytes(), 0o644),
    ('usr/share/doc/brainboard-browser/copyright', (root / 'Notices.txt').read_bytes(), 0o644),
])
with (root / f'Brainboard-Browser-{arch}.deb').open('wb') as deb:
    deb.write(b'!<arch>\n')
    for name, data in [('debian-binary', b'2.0\n'), ('control.tar.gz', archive([('control', control.encode(), 0o644)])), ('data.tar.gz', payload)]:
        deb.write(f'{name:<16}{0:<12}{0:<6}{0:<6}100644  {len(data):<10}`\n'.encode())
        deb.write(data)
        if len(data) % 2:
            deb.write(b'\n')
