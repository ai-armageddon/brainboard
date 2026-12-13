// One preview and independent options for each checked format.
import { S } from './state';
import { documentRows } from './pdf-pages';
import { session } from './net';
import { isNode } from './actions';
import { icon } from './icons';
import { toast } from './ui';
import { canPickFile, downloadFile, saveExports } from './export-files';

const FORMATS = [
  { id: 'png', label: 'Image', tag: 'PNG', desc: 'For slides, docs and chat', ext: 'png', mime: 'image/png', accept: '.png' },
  { id: 'pdf', label: 'Document', tag: 'PDF', desc: 'For printing and sharing', ext: 'pdf', mime: 'application/pdf', accept: '.pdf' },
  { id: 'svg', label: 'Vector', tag: 'SVG', desc: 'Sharp at any size', ext: 'svg', mime: 'image/svg+xml', accept: '.svg' },
  { id: 'md', label: 'Markdown', tag: 'MD', desc: 'An outline of text and flows', ext: 'md', mime: 'text/markdown', accept: '.md' },
  { id: 'json', label: 'Brainboard file', tag: 'JSON', desc: 'An editable copy to import', ext: 'brainboard.json', mime: 'application/json', accept: '.json' },
] as const;

type Format = typeof FORMATS[number]['id'];
type Options = { theme: 'light' | 'dark'; bg: boolean; scale: 1 | 2 | 3; layout?: 'canvas' | 'pages' };
type Delivery = 'zip' | 'files';
type Prefs = {
  formats: Format[];
  delivery: Delivery;
  options: Partial<Record<Format, Options>>;
};
const PREFS = 'bb-export';
const cleanName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim() || 'brainboard';
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function loadState(hasSelection: boolean) {
  // Older versions saved just one format and a common theme, background and scale.
  let saved: Partial<Prefs & Options & { format: Format }> = {};
  try { saved = JSON.parse(localStorage.getItem(PREFS) ?? '{}') ?? {}; } catch { /* use defaults */ }
  const theme = getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light';
  const selected = Array.isArray(saved.formats) ? saved.formats : [saved.format ?? 'png'];
  const formats = FORMATS.map(f => {
    const opts = saved.options?.[f.id] ?? saved;
    const options: Options = {
      theme: opts.theme === 'light' || opts.theme === 'dark' ? opts.theme : theme,
      bg: opts.bg !== false,
      layout: f.id === 'pdf' && opts.layout === 'canvas' ? 'canvas' : undefined,
      scale: opts.scale === 1 || opts.scale === 3 ? opts.scale : 2,
    };
    return { ...f, options, checked: selected.includes(f.id), selection: hasSelection };
  });
  if (!formats.some(f => f.checked)) formats[0].checked = true;
  return { formats, delivery: saved.delivery === 'files' ? 'files' : 'zip' } as const;
}
type OutputFormat = ReturnType<typeof loadState>['formats'][number];

function persist(formats: OutputFormat[], delivery: Delivery) {
  const prefs: Prefs = {
    formats: formats.filter(f => f.checked).map(f => f.id), delivery,
    options: Object.fromEntries(formats.map(f => [f.id, f.options])),
  };
  try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* optional */ }
}

const visual = (id: Format) => id === 'png' || id === 'pdf' || id === 'svg';
const canBeTransparent = (id: Format) => id === 'png' || id === 'svg';
function summary(f: OutputFormat, hasSelection: boolean) {
  if (!f.checked) return f.desc;
  const parts: string[] = [];
  if (hasSelection) parts.push(f.selection ? 'Selection' : 'Whole board');
  if (f.id === 'png') parts.push(f.options.scale + '×');
  if (visual(f.id)) parts.push(f.options.theme === 'light' ? 'Light' : 'Dark');
  if (canBeTransparent(f.id)) parts.push(f.options.bg ? 'Solid' : 'Transparent');
  return parts.join(' · ') || f.desc;
}

function choice(key: string, label: string, current: string, values: [string, string][]) {
  return `<div class="xopt"><span>${label}</span><div class="xseg" role="radiogroup" aria-label="${label}">
    ${values.map(([value, text]) => `<label><input type="radio" name="${key}" value="${value}" ${value === current ? 'checked' : ''}><span>${text}</span></label>`).join('')}
  </div></div>`;
}

export function openExport() {
  if (session.play) return toast('Export is available on saved boards.');
  if (session.scratch) return toast('Save your scratch board to export it.');
  if (!session.boardId || document.querySelector('.export-card[open]')) return;
  const board = encodeURIComponent(session.boardId), invite = session.invite;
  const selIds = S.items.filter(i => isNode(i) && S.selected.has(i.id)).map(i => i.id);
  const { formats, delivery: initialDelivery } = loadState(selIds.length > 0);
  let delivery: Delivery = initialDelivery;
  let active = formats.find(f => f.checked);
  let saving: AbortController | undefined;
  let page = 1;
  const countPages = (items: typeof S.items) => documentRows(items).reduce((n, row) => n + row.pages.length, 0);
  const selectedIds = new Set(selIds);
  const allPages = countPages(S.items);
  const selectedPages = selIds.length ? countPages(S.items.filter(it => selectedIds.has(it.id))) : 0;
  const pageCount = (f: OutputFormat) => f.id === 'pdf' ? (f.selection ? selectedPages : allPages) : 0;
  const paged = (f: OutputFormat) => pageCount(f) === 1 || (pageCount(f) > 1 && f.options.layout !== 'canvas');

  const sheet = document.createElement('dialog');
  sheet.className = 'auth-card export-card';
  sheet.setAttribute('aria-labelledby', 'export-title');
  sheet.innerHTML = `
    <button class="auth-x" data-close aria-label="Close">${icon('close', 16)}</button>
    <div class="auth-eyebrow">Export</div>
    <h2 id="export-title">${esc(session.boardName || 'Board')}</h2>
    <fieldset class="export-fields">
      <div class="export-body">
        <section class="export-formats" aria-label="Export formats">
          <header><strong>Formats</strong><button class="xall"></button></header>
          ${formats.map(f => `<div class="xfmt" data-format="${f.id}">
            <label><input type="checkbox" aria-label="Include ${f.tag}" ${f.checked ? 'checked' : ''}></label>
            <button aria-label="Preview and configure ${f.tag}" aria-controls="export-settings">
              <b>${f.tag}</b><span>${f.label}</span><em></em>${icon('chevronRight', 16)}
            </button>
          </div>`).join('')}
        </section>
        <section id="export-settings" class="${selIds.length ? 'has-selection' : ''}">
          <header><strong></strong>
            <div class="xpages" hidden>
              <button data-step="-1" aria-label="Previous PDF page">${icon('chevronLeft', 16)}</button>
              <span aria-live="polite"></span>
              <button data-step="1" aria-label="Next PDF page">${icon('chevronRight', 16)}</button>
            </div>
            <span class="xext"></span>
          </header>
          <div class="export-preview" aria-live="polite"><div class="export-stage"></div></div>
          <div class="export-opts"></div>
        </section>
      </div>
      <div class="export-output">
        <label class="auth-field"><span>File name</span><span class="xname"><input name="name" spellcheck="false"><i></i></span></label>
        <div class="xdelivery">${choice('delivery', 'Save as', delivery, [['zip', 'ZIP archive'], ['files', 'Separate files']])}</div>
        <button class="auth-passkey xsave">${icon('download', 18)}<span></span></button>
      </div>
      <p class="xfine" role="status"></p>
      <p class="auth-error" role="alert"></p>
    </fieldset>`;

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => sheet.querySelector<T>(sel)!;
  const nameInput = $<HTMLInputElement>('input[name="name"]');
  const stage = $('.export-stage');
  const saveButton = $<HTMLButtonElement>('.xsave');
  const fields = $<HTMLFieldSetElement>('.export-fields');
  nameInput.value = cleanName(session.boardName);

  const url = (f: OutputFormat, preview = false) => {
    const q = new URLSearchParams({ format: preview && visual(f.id) ? 'png' : f.id });
    if (visual(f.id)) q.set('theme', f.options.theme);
    if (canBeTransparent(f.id)) q.set('bg', f.options.bg ? '1' : '0');
    if (f.id === 'png') q.set('scale', String(f.options.scale));
    if (preview && visual(f.id)) q.set('max', '900');
    if (preview && paged(f)) q.set('pdfPage', String(page));
    if (f.id === 'pdf' && !paged(f)) q.set('layout', 'canvas');
    if (f.selection) q.set('ids', selIds.join(','));
    if (invite) q.set('invite', invite);
    return `/api/boards/${board}/export?${q}`;
  };

  let previewTimer = 0;
  let previewRequest: AbortController | undefined;
  async function preview(f: OutputFormat, signal: AbortSignal) {
    try {
      const res = await fetch(url(f, true), { signal });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Preview unavailable');
      if (f.id === 'md') {
        const text = await res.text();
        if (!signal.aborted) stage.innerHTML = `<pre class="xmd">${esc(text.slice(0, 4000))}</pre>`;
      } else if (f.id === 'json') {
        const data = await res.json();
        const size = Number(res.headers.get('content-length'));
        if (!signal.aborted) stage.innerHTML = `<div class="xjson">${icon('save', 28)}<b>${data.items.length} items · ${Object.keys(data.blobs).length} images${size ? ' · ' + (size / 1048576).toFixed(1) + ' MB' : ''}</b>
          <span>Open this copy with <em>Import board…</em> in the menu.</span></div>`;
      } else {
        const img = new Image();
        img.alt = f.tag + ' preview';
        img.src = URL.createObjectURL(await res.blob());
        try {
          await img.decode();
          if (!signal.aborted) stage.replaceChildren(img);
        } finally { URL.revokeObjectURL(img.src); }
      }
    } catch (e) {
      if (!signal.aborted) stage.innerHTML = `<p class="xempty">${esc((e as Error).message || 'Preview unavailable')}</p>`;
    } finally {
      if (!signal.aborted) stage.classList.remove('loading');
    }
  }

  function refreshPreview() {
    clearTimeout(previewTimer);
    previewRequest?.abort();
    const f = active;
    $('#export-settings strong').textContent = f ? f.tag + ' preview' : 'Preview';
    const count = f && paged(f) ? pageCount(f) : 0;
    page = Math.max(1, Math.min(page, count));
    $('.xpages').hidden = count < 2;
    $('.xpages span').textContent = `${page} / ${count}`;
    $<HTMLButtonElement>('[data-step="-1"]').disabled = page === 1;
    $<HTMLButtonElement>('[data-step="1"]').disabled = page >= count;
    $('.xext').textContent = f && count < 2 ? '.' + f.ext : '';
    stage.dataset.theme = f?.options.theme ?? '';
    stage.classList.toggle('checker', !!f && canBeTransparent(f.id) && !f.options.bg);
    stage.classList.toggle('loading', !!f);
    if (!f) {
      stage.innerHTML = '<p class="xempty">Select a format to preview it.</p>';
      return;
    }
    previewRequest = new AbortController();
    const { signal } = previewRequest;
    previewTimer = window.setTimeout(() => preview(f, signal), 120);
  }

  function updateOutput() {
    const selected = formats.filter(f => f.checked);
    const multi = selected.length > 1;
    const zip = multi && delivery === 'zip';
    $('.xdelivery').hidden = !multi;
    $('.xname i').textContent = zip ? '.zip' : selected.length === 1 ? '.' + selected[0].ext : '';
    saveButton.disabled = !selected.length;
    $('.xsave span').textContent = multi ? (zip ? `Export ZIP (${selected.length})` : `Download ${selected.length} files`)
      : canPickFile ? 'Save as…' : 'Download';
    $('.xfine').textContent = multi && !zip ? 'Your browser may ask you to allow multiple downloads.' : '';
    $('.auth-error').classList.remove('show');
    $('.xall').textContent = selected.length === formats.length ? 'Clear all' : 'Select all';
    for (const f of formats) {
      const row = $(`[data-format="${f.id}"]`);
      row.querySelector('input')!.checked = f.checked;
      row.querySelector('button')!.setAttribute('aria-pressed', String(f === active));
      const layout = f.checked && pageCount(f) > 1 ? (paged(f) ? pageCount(f) + ' pages' : 'One canvas') + ' · ' : '';
      row.querySelector('em')!.textContent = layout + summary(f, selIds.length > 0);
    }
    if (sheet.open && selected.length) persist(formats, delivery);
  }

  function configure(f?: OutputFormat) {
    active = f;
    if (f) f.checked = true;
    $('.export-opts').innerHTML = !f ? '' :
      (selIds.length ? choice('scope', 'Include', f.selection ? 'sel' : 'all', [['all', 'Whole board'], ['sel', `Selection · ${selIds.length}`]]) : '') +
      (pageCount(f) > 1 ? choice('layout', 'Layout', f.options.layout ?? 'pages', [['pages', `${pageCount(f)} pages`], ['canvas', 'One canvas']]) : '') +
      (visual(f.id) ? choice('theme', 'Theme', f.options.theme, [['light', 'Light'], ['dark', 'Dark']]) : '') +
      (canBeTransparent(f.id) ? choice('bg', 'Background', f.options.bg ? 'solid' : 'transparent', [['solid', 'Solid'], ['transparent', 'Transparent']]) : '') +
      (f.id === 'png' ? choice('scale', 'Size', String(f.options.scale), [['1', '1×'], ['2', '2×'], ['3', '3×']]) : '');
    updateOutput();
    refreshPreview();
  }

  async function save() {
    const selected = formats.filter(f => f.checked);
    if (saving || !selected.length) return;
    const zipped = selected.length > 1 && delivery === 'zip';
    const files = selected.map(f => ({ ...f, url: url(f) }));
    saving = new AbortController();
    const label = $('.xsave span').textContent;
    fields.disabled = true;
    $('.auth-error').classList.remove('show');
    $('.xfine').textContent = '';
    $('.xsave span').textContent = 'Exporting…';
    try {
      const { results, saved } = await saveExports(files, cleanName(nameInput.value), zipped, saving.signal);
      if (results.length === 1) {
        toast(saved ? `Saved “${saved}”` : `Downloading “${results[0].name}”`);
        sheet.close();
      } else {
        // Some browsers block all but the first download. Keep each file available without refetching.
        const status = $('.xfine');
        status.textContent = 'Downloads requested. If a file was blocked, download it here.';
        for (const file of results) {
          const button = document.createElement('button');
          button.textContent = file.name;
          button.onclick = () => downloadFile(file);
          status.append(button);
        }
      }
    } catch (e) {
      saving.abort();
      if ((e as Error).name !== 'AbortError') {
        $('.auth-error').textContent = (e as Error).message;
        $('.auth-error').classList.add('show');
      }
    } finally {
      saving = undefined;
      fields.disabled = false;
      $('.xsave span').textContent = label;
    }
  }

  nameInput.addEventListener('input', () => {
    if ($('.xfine').childElementCount) $('.xfine').textContent = '';
    $('.auth-error').classList.remove('show');
  });
  sheet.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    const row = input.closest<HTMLElement>('[data-format]');
    if (row) {
      const f = formats.find(f => f.id === row.dataset.format)!;
      f.checked = input.checked;
      if (f.checked) return configure(f);
      if (active === f) return configure(formats.find(other => other.checked));
      return updateOutput();
    }
    if (input.name === 'delivery') delivery = input.value === 'files' ? 'files' : 'zip';
    else if (active) {
      switch (input.name) {
        case 'scope':
          active.selection = input.value === 'sel';
          if (active.id === 'pdf') {
            page = 1;
            configure(active);
            $<HTMLInputElement>('[name="scope"]:checked').focus({ preventScroll: true });
            return;
          }
          break;
        case 'layout': active.options.layout = input.value === 'canvas' ? 'canvas' : 'pages'; break;
        case 'theme': active.options.theme = input.value === 'dark' ? 'dark' : 'light'; break;
        case 'bg': active.options.bg = input.value === 'solid'; break;
        case 'scale': active.options.scale = Number(input.value) as Options['scale']; break;
        default: return;
      }
      refreshPreview();
    }
    updateOutput();
  });
  sheet.addEventListener('click', e => {
    const button = (e.target as Element).closest('button');
    if (!button) return;
    if (button.hasAttribute('data-close')) return sheet.close();
    if (button === saveButton) return void save();
    if (button.dataset.step) {
      page += Number(button.dataset.step);
      return refreshPreview();
    }
    if (button.matches('.xall')) {
      const check = !formats.every(f => f.checked);
      formats.forEach(f => f.checked = check);
      return configure(check ? active ?? formats[0] : undefined);
    }
    const row = button.closest<HTMLElement>('[data-format]');
    if (row) configure(formats.find(f => f.id === row.dataset.format));
  });
  sheet.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' && e.target === nameInput) { e.preventDefault(); void save(); }
  });
  sheet.addEventListener('pointerdown', e => {
    if (e.target !== sheet) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
  });
  sheet.addEventListener('close', () => {
    clearTimeout(previewTimer);
    previewRequest?.abort();
    saving?.abort();
    sheet.remove();
  });
  document.body.append(sheet);
  configure(active);
  sheet.showModal();
  if (active) $(`[data-format="${active.id}"] button`).focus({ preventScroll: true });
}
