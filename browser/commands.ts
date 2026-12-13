// Each command works in a fresh directory and verifies its exact payload before installing.
// Keep package names fixed and never interpolate text from the URL or a release manifest as code.
export type Platform = 'mac' | 'win' | 'linux';
export interface Release { mac: boolean; win: boolean; origin: string; sha256: Record<string, string> }

export function installCommand(os: Platform, arm: boolean, release: Release, origin: string) {
  if (!/^https?:\/\/[a-zA-Z0-9.\[\]:-]+$/.test(origin)) return '';
  const file = os === 'mac' ? 'Brainboard-Browser-source.tar.gz' : os === 'win' ? 'Brainboard-Browser-Setup.exe'
    : arm ? 'Brainboard-Browser-arm64.deb' : 'Brainboard-Browser-amd64.deb';
  const hash = release.sha256?.[file];
  if (!/^[a-f0-9]{64}$/.test(hash)) return '';
  const url = origin + '/downloads/' + file;
  if (os === 'win') {
    return `& { $ErrorActionPreference = 'Stop'; $f = Join-Path $env:TEMP ([guid]::NewGuid().ToString() + '.exe'); try { curl.exe -q -fLsS "${url}" -o $f; if ($LASTEXITCODE -ne 0 -or (Get-FileHash $f -Algorithm SHA256).Hash -ne '${hash}') { throw 'Installer verification failed' }; $p = Start-Process -FilePath $f -Wait -PassThru; if ($p.ExitCode -ne 0) { throw 'Installation did not finish' } } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue } }`;
  }
  const verify = os === 'mac' ? 'shasum -a 256' : 'sha256sum';
  const install = os === 'mac' ? `tar -xzf ${file} && /bin/bash Brainboard-Browser-source/install-mac.sh` : `sudo apt install ./${file}`;
  return `(d=$(mktemp -d) && cd "$d" && trap 'rm -rf "$d"' EXIT && curl -q -fLsS "${url}" -o ${file} && echo '${hash}  ${file}' | ${verify} -c - && ${install})`;
}
