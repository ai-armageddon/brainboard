import { httpUrl } from './browser-address';
import './browser-results.css';

interface Picture {
  id: string;
  title?: string;
  creator?: string;
  source?: string;
  license?: string;
  license_version?: string;
  foreign_landing_url?: string;
  url?: string;
}

function action(label: string, run: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', run);
  return button;
}

/** Search providers are contacted by the visitor's browser. No page relay or account cookies. */
export async function showResults(
  host: HTMLElement, mode: 'images' | 'wiki', terms: string,
  visit: (url: string) => void, signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  host.classList.add('bw-results');
  // Keep result navigation and form submission out of the board's tool shortcuts.
  host.addEventListener('keydown', e => {
    if (!e.ctrlKey && !e.metaKey && e.key !== 'Escape') e.stopPropagation();
  }, { signal });
  const images = mode === 'images';
  const provider = images ? 'Openverse' : 'Wikipedia';
  const query = terms.trim();
  const title = document.createElement('h2');
  title.textContent = query ? `${provider} · ${query}` : `Search ${provider}`;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const results = document.createElement('div');
  results.className = images ? 'bw-pictures' : 'bw-articles';
  host.replaceChildren(title, status, results);
  host.scrollTop = 0;
  const current = () => !signal.aborted && host.isConnected && host.contains(results);

  if (!query) {
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = images ? 'Find images' : 'Find an article';
    input.setAttribute('aria-label', input.placeholder);
    input.required = true;
    input.maxLength = 250;
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Search';
    form.append(input, submit);
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || !current()) return;
      const base = images ? 'https://openverse.org/search/image?q=' : 'https://en.wikipedia.org/w/index.php?search=';
      visit(base + encodeURIComponent(text));
    });
    host.append(form);
    return;
  }

  function picture(item: Picture) {
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(item.id)) return;
    const name = item.title?.trim() || 'Untitled image';
    const source = httpUrl(item.foreign_landing_url ?? '');
    const original = httpUrl(item.url ?? '');
    const thumbnail = `https://api.openverse.org/v1/images/${item.id}/thumb/`;
    const credit = [item.creator, item.source, item.license?.toUpperCase(), item.license_version].filter(Boolean).join(' · ');
    function loadImage(image: HTMLImageElement) {
      image.referrerPolicy = 'no-referrer';
      image.alt = name;
      const backup = () => {
        image.crossOrigin = 'anonymous';
        image.src = thumbnail;
      };
      image.addEventListener('error', () => {
        if (!current() || !image.isConnected) return;
        if (image.src === thumbnail) image.alt = 'Preview unavailable';
        else backup();
      });
      if (original?.protocol === 'https:' && original.href !== thumbnail) image.src = original.href;
      else backup();
    }
    const image = document.createElement('img');
    image.loading = 'lazy';
    loadImage(image);
    const author = document.createElement('small');
    author.textContent = credit || 'Openverse';
    const tile = action('', () => {
      if (!current()) return;
      const scroll = host.scrollTop;
      const preview = document.createElement('div');
      preview.className = 'bw-picture-view';
      const back = action('Back to images', () => {
        preview.remove();
        results.hidden = title.hidden = status.hidden = false;
        host.scrollTop = scroll;
        tile.focus({ preventScroll: true });
      });
      const full = document.createElement('img');
      loadImage(full);
      const caption = document.createElement('p');
      caption.textContent = [name, credit].filter(Boolean).join(' · ');
      preview.append(back, full, caption);
      if (source) preview.append(action('View source', () => { if (current()) visit(source.href); }));
      preview.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back.click(); }
      });
      results.hidden = title.hidden = status.hidden = true;
      host.append(preview);
      host.scrollTop = 0;
      back.focus({ preventScroll: true });
    });
    tile.append(image, author);
    tile.title = name;
    results.append(tile);
  }

  const endpoint = new URL(images ? 'https://api.openverse.org/v1/images/' : 'https://en.wikipedia.org/w/api.php');
  endpoint.search = new URLSearchParams(images
    ? { q: query, page_size: '20' }
    : { action: 'opensearch', search: query, format: 'json', origin: '*' }).toString();
  status.textContent = `Searching ${provider}…`;
  try {
    const response = await fetch(endpoint, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!current()) return;
    if (response.status === 429) { status.textContent = `${provider} is limiting searches. Try again later.`; return; }
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!current()) return;
    if (images) {
      if (!Array.isArray(data?.results)) throw new Error();
      for (const item of data.results) picture(item);
    } else {
      if (!Array.isArray(data?.[1]) || !Array.isArray(data[3])) throw new Error();
      for (const [index, label] of data[1].entries()) {
        const target = httpUrl(data[3][index]);
        if (typeof label !== 'string' || target?.origin !== 'https://en.wikipedia.org') continue;
        results.append(action(label, () => { if (current()) visit(target.href); }));
      }
    }
    if (!results.childElementCount) status.textContent = 'No matches. Try a different search.';
    else status.textContent = images ? 'Choose a picture to enlarge it. Right-click to copy it.' : '';
  } catch {
    if (current()) {
      results.replaceChildren();
      status.textContent = `Couldn’t load results from ${provider}. Try again or enter a different address.`;
    }
  }
}
