import { downloadFile } from './export-files';

type MediaFile = { name: string; url: string; bytes: number };
type Picker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

const archiveName = 'Brainboard Media.zip';
const mime = 'application/zip';
const encoder = new TextEncoder();

/** Flat, unique paths even on case-insensitive filesystems. Leave space for a suffix and extension. */
function entryNames(files: MediaFile[]) {
  const used = new Map<string, number>();
  return files.map(({ name }) => {
    const ext = name.match(/\.(png|mp4|webm)$/i)?.[0] ?? '';
    let stem = name.slice(0, name.length - ext.length).normalize('NFC')
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]+/g, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '') || 'Capture';
    if (/^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(\.|$)/i.test(stem)) stem = '_' + stem;
    if (encoder.encode(stem).length > 230) stem = Array.from(stem).slice(0, 57).join('');
    let candidate = stem + ext;
    const key = candidate.toLowerCase();
    let n = used.get(key) ?? 1;
    while (used.has(candidate.toLowerCase())) candidate = `${stem} (${++n})${ext}`;
    used.set(candidate.toLowerCase(), 1);
    used.set(key, n);
    return candidate;
  });
}

/** Store original PNGs and videos without recompressing. Keep at most one fetch in flight. */
export async function exportMediaZip(files: MediaFile[], signal: AbortSignal, progress: (completed: number) => void): Promise<void> {
  signal.throwIfAborted();
  if (!files.length) throw new Error('Select media to export.');
  if (files.length >= 65535) throw new Error('Select fewer than 65,535 items for one ZIP.');
  const names = entryNames(files);
  // fflate writes classic ZIP. Include local headers, descriptors and the central directory.
  const bytes = files.reduce((total, f, i) => total + f.bytes + 92 + 2 * encoder.encode(names[i]).length, 22);
  if (bytes >= 2 ** 32) throw new Error('Select fewer items to keep the ZIP under 4 GB.');

  const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
  let handle: FileSystemFileHandle | undefined;
  if (picker) {
    try {
      handle = await picker.call(window, { suggestedName: archiveName, types: [{ description: 'ZIP archive', accept: { [mime]: ['.zip'] } }] });
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      // Browsers can expose the picker but disallow it in the current context.
    }
  }

  const { Zip, ZipPassThrough } = await import('fflate');
  signal.throwIfAborted();
  const writable = await handle?.createWritable();
  const parts: Blob[] = [];
  const chunks: BlobPart[] = [];
  let buffered = 0;
  // ZipPassThrough emits synchronously. Flush in batches so slow disks throttle the fetch.
  const zip = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(data.slice());
    buffered += data.length;
  });
  async function flush() {
    signal.throwIfAborted();
    const blob = new Blob(chunks);
    chunks.length = buffered = 0;
    if (writable) await writable.write(blob);
    else parts.push(blob);
  }

  try {
    for (const [i, file] of files.entries()) {
      signal.throwIfAborted();
      const res = await fetch(file.url, { signal });
      if (!res.ok || !res.body) throw new Error(`Couldn’t load ${names[i]}.`);
      const entry = new ZipPassThrough(names[i]);
      zip.add(entry);
      await res.body.pipeTo(new WritableStream({
        write(chunk) {
          entry.push(chunk);
          if (buffered >= 1024 * 1024) return flush();
        },
      }), { signal });
      if (entry.size !== file.bytes) throw new Error(`Incomplete download of ${names[i]}.`);
      entry.push(new Uint8Array(), true);
      progress(i + 1);
    }
    zip.end();
    await flush();
    signal.throwIfAborted();
    if (writable) await writable.close();
    else downloadFile({ name: archiveName, blob: new Blob(parts, { type: mime }) });
  } catch (err) {
    zip.terminate();
    await writable?.abort().catch(() => {});
    throw err;
  }
}
