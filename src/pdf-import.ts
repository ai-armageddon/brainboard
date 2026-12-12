import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { addImages, placeImages, uid } from './actions';
import { icon } from './icons';
import { addBoardImage, canEdit, events, session } from './net';
import { S } from './state';
import type { ImageItem, Pt } from './types';

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

export async function insertFiles(files: File[], at: Pt) {
  if (!canEdit()) return;
  const images = files.filter(file => file.type.startsWith('image/'));
  if (images.length) await addImages(images, at);
  for (const file of files.filter(isPdf)) {
    if (!await openPdfImport(at, file)) break;
  }
}

function pageNumbers(range: string, total: number): number[] {
  const numbers = new Set<number>();
  for (const part of range.split(',')) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
    const first = Number(match?.[1]), last = Number(match?.[2] ?? first);
    if (!match || first < 1 || last > total || first > last) {
      throw new Error(`Enter page numbers or ascending ranges from 1 to ${total}.`);
    }
    for (let n = first; n <= last; n++) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b);
}

/** Preserve rotation and aspect ratio, while bounding the canvas used for each scan. */
async function drawPage(page: PDFPageProxy, canvas: HTMLCanvasElement, maxSide: number) {
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(3, maxSide / Math.max(size.width, size.height)) });
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  await page.render({ canvas, viewport, background: 'white' }).promise;
  page.cleanup();
  return size;
}

function positionPages(items: ImageItem[], layout: string, at: Pt, zoom: number) {
  const columns = layout === 'row' ? items.length : layout === 'grid' ? Math.ceil(Math.sqrt(items.length)) : 1;
  const first = items[0];
  const scale = Math.min(1, innerWidth * 0.78 / first.w, innerHeight * 0.74 / first.h) / zoom;
  const gap = 24 / zoom;
  const widths = Array<number>(columns).fill(0);
  for (const [i, item] of items.entries()) {
    item.w *= scale;
    item.h *= scale;
    widths[i % columns] = Math.max(widths[i % columns], item.w);
  }
  const left = at.x - first.w / 2;
  let x = left, y = at.y - first.h / 2, rowHeight = 0;
  for (const [i, item] of items.entries()) {
    const column = i % columns;
    item.x = x;
    item.y = y;
    rowHeight = Math.max(rowHeight, item.h);
    x += widths[column] + gap;
    if (column === columns - 1) {
      x = left;
      y += rowHeight + gap;
      rowHeight = 0;
    }
  }
}

/** Resolve after the dialog closes so multiple dropped documents can be configured in turn. */
export function openPdfImport(at: Pt, initial?: File | string): Promise<boolean> {
  if (!canEdit() || (!session.boardId && !session.draft) || document.querySelector('#pdf-import')) return Promise.resolve(false);
  const dialog = document.createElement('dialog');
  dialog.id = 'pdf-import';
  dialog.className = 'auth-card';
  dialog.setAttribute('aria-labelledby', 'pdf-title');
  dialog.innerHTML = `
    <button type="button" class="auth-x" aria-label="Cancel import">${icon('close', 16)}</button>
    <h2 id="pdf-title">Import PDF</h2>
    <form class="auth-form" data-source>
      <button type="button" class="auth-submit" data-browse autofocus>Choose PDF file…</button>
      <input type="file" accept=".pdf,application/pdf" hidden>
      <label class="auth-field">PDF URL<input type="url" required placeholder="https://example.com/worksheet.pdf"></label>
      <button class="auth-passkey">Load PDF</button>
    </form>
    <form class="auth-form" data-options hidden>
      <div class="pdf-summary"><canvas aria-label="First page preview"></canvas><div><strong></strong><small></small></div></div>
      <label class="auth-field">Pages<input name="pages" required aria-describedby="pdf-range-help"></label>
      <small id="pdf-range-help">Use page numbers or ranges, such as 1, 3-5.</small>
      <label class="auth-field">Board layout<select name="layout"><option value="column">Vertical column</option><option value="row">Horizontal row</option><option value="grid">Grid</option></select></label>
      <small>Each page becomes an image you can draw or type over.</small>
      <button class="auth-passkey">Add to board</button>
    </form>
    <p role="status" aria-live="polite"></p>`;
  const source = dialog.querySelector<HTMLFormElement>('[data-source]')!;
  const options = dialog.querySelector<HTMLFormElement>('[data-options]')!;
  const fileInput = source.querySelector<HTMLInputElement>('[type=file]')!;
  const urlInput = source.querySelector<HTMLInputElement>('[type=url]')!;
  const pages = options.querySelector<HTMLInputElement>('[name=pages]')!;
  const layout = options.querySelector<HTMLSelectElement>('select')!;
  const status = dialog.querySelector<HTMLElement>('[role=status]')!;
  const cancel = () => dialog.close();
  const roleChanged = () => { if (!canEdit()) cancel(); };
  let loading: PDFDocumentLoadingTask | undefined;
  let pdf: PDFDocumentProxy | undefined;
  const zoom = S.cam.z;

  async function load(input: File | string) {
    source.hidden = true;
    status.textContent = 'Opening PDF…';
    try {
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      GlobalWorkerOptions.workerSrc = workerUrl;
      const base = new URL(`${import.meta.env.BASE_URL}pdfjs/`, location.origin).href;
      const url = typeof input === 'string' ? new URL(input) : null;
      if (url && !['https:', 'http:'].includes(url.protocol)) throw new Error('Enter an HTTP or HTTPS PDF URL.');
      const data = input instanceof File ? await input.arrayBuffer() : undefined;
      if (!dialog.open) return;
      loading = getDocument({
        ...(url ? { url: url.href } : { data }), cMapUrl: base + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: base + 'standard_fonts/', iccUrl: base + 'iccs/', wasmUrl: base + 'wasm/',
      });
      pdf = await loading.promise;
      await drawPage(await pdf.getPage(1), options.querySelector('canvas')!, 260);
      if (!dialog.open) return;
      options.querySelector('strong')!.textContent = input instanceof File ? input.name : url!.pathname.split('/').pop() || 'PDF document';
      options.querySelector('small')!.textContent = pdf.numPages === 1 ? '1 page' : `Page 1 of ${pdf.numPages}`;
      pages.value = pdf.numPages === 1 ? '1' : `1-${pdf.numPages}`;
      layout.disabled = pdf.numPages === 1;
      status.textContent = '';
      options.hidden = false;
      pages.focus();
      pages.select();
    } catch (error) {
      if (!dialog.open) return;
      await loading?.destroy();
      loading = undefined;
      pdf = undefined;
      if (!dialog.open) return;
      const err = error as Error;
      status.textContent = err.name === 'PasswordException' ? 'This PDF needs a password. Choose an unlocked copy.'
        : typeof input === 'string' ? 'Couldn’t open this URL. Use a direct HTTP(S) PDF link, or upload the file if the site blocks access.'
        : 'Couldn’t read this PDF. Choose another file.';
      source.hidden = false;
    }
  }

  async function place() {
    if (!pdf) return;
    try {
      const numbers = pageNumbers(pages.value, pdf.numPages);
      options.hidden = true;
      const items: ImageItem[] = [];
      for (const n of numbers) {
        if (!dialog.open || !canEdit()) return;
        status.textContent = `Adding page ${n} (${items.length + 1} of ${numbers.length})…`;
        const canvas = document.createElement('canvas');
        const size = await drawPage(await pdf.getPage(n), canvas, 2400);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error(`Couldn’t render page ${n}.`);
        if (!dialog.open || !canEdit()) return;
        const id = await addBoardImage(blob);
        items.push({ id: uid(), type: 'image', blob: id, pdfPage: { width: size.width }, w: size.width, h: size.height, x: 0, y: 0 });
      }
      if (!dialog.open || !canEdit()) return;
      positionPages(items, layout.value, at, zoom);
      placeImages(items);
      dialog.close('placed');
    } catch (error) {
      if (!dialog.open) return;
      status.textContent = (error as Error).message || 'Couldn’t add these pages. Try again.';
      options.hidden = false;
      pages.focus();
    }
  }

  dialog.querySelector('.auth-x')!.addEventListener('click', cancel);
  source.querySelector('[data-browse]')!.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void load(file);
  });
  source.addEventListener('submit', e => { e.preventDefault(); void load(urlInput.value.trim()); });
  options.addEventListener('submit', e => { e.preventDefault(); void place(); });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  document.body.append(dialog);
  events.addEventListener('board-leaving', cancel);
  events.addEventListener('fatal', cancel);
  events.addEventListener('role', roleChanged);
  dialog.showModal();
  if (initial) void load(initial);
  return new Promise(resolve => dialog.addEventListener('close', () => {
    events.removeEventListener('board-leaving', cancel);
    events.removeEventListener('fatal', cancel);
    events.removeEventListener('role', roleChanged);
    void loading?.destroy();
    dialog.remove();
    resolve(dialog.returnValue === 'placed');
  }, { once: true }));
}
