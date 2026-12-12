// Fetch every output before starting any downloads, so a failed format can be retried as a batch.
export interface ExportFile {
  tag: string;
  ext: string;
  mime: string;
  accept: string;
  url: string;
}

type Picker = (o: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
const picker = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
export const canPickFile = !!picker;

interface Output { name: string; blob: Blob }

async function archive(outputs: Output[]) {
  const { zip } = await import('fflate');
  const entries: Record<string, Uint8Array> = {};
  for (const file of outputs) entries[file.name] = new Uint8Array(await file.blob.arrayBuffer());
  return new Promise<Blob>((resolve, reject) => {
    zip(entries, { level: 4 }, (err, data) => {
      if (err) reject(err);
      else resolve(new Blob([new Uint8Array(data)], { type: 'application/zip' }));
    });
  });
}

export function downloadFile({ name, blob }: Output) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export async function saveExports(files: ExportFile[], name: string, zipped: boolean, signal: AbortSignal) {
  const target = zipped ? { tag: 'ZIP', ext: 'zip', accept: '.zip', mime: 'application/zip' } : files[0];
  const filename = name + '.' + target.ext;
  let handle: FileSystemFileHandle | undefined;
  // Open the picker during the click's user gesture. Separate downloads use the browser's own
  // naming and conflict handling rather than requesting write access to an entire directory.
  if (picker && (zipped || files.length === 1)) {
    try {
      handle = await picker.call(window, { suggestedName: filename, types: [{ description: target.tag, accept: { [target.mime]: [target.accept] } }] });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      // Fall back to a regular download if this context disallows the picker.
    }
  }
  const outputs = await Promise.all(files.map(async f => {
    const res = await fetch(f.url, { signal });
    if (!res.ok) throw new Error(`${f.tag} · ${(await res.json().catch(() => null))?.error ?? 'Export failed (' + res.status + ')'}`);
    return { name: name + '.' + f.ext, blob: await res.blob() };
  }));
  const results = zipped ? [{ name: filename, blob: await archive(outputs) }] : outputs;
  signal.throwIfAborted();
  if (handle) {
    const writable = await handle.createWritable();
    try {
      await writable.write(results[0].blob);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
  } else {
    for (const file of results) downloadFile(file);
  }
  return { results, saved: handle?.name };
}
