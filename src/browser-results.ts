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

interface Article {
  title: string;
  fullurl: string;
  extract?: string;
  index: number;
}

function action(label: string, run: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', run);
  return button;
}

async function queryAPI(endpoint: string, values: Record<string, string>, signal: AbortSignal) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(values).toString();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

// Search article text as well as titles, with a lighter title-only request if extracts are unavailable.
async function articles(query: string, signal: AbortSignal): Promise<Article[]> {
  const api = 'https://en.wikipedia.org/w/api.php';
  const base = { format: 'json', origin: '*' };
  try {
    const data = await queryAPI(api, {
      ...base, action: 'query', generator: 'search', gsrsearch: query, gsrlimit: '10', formatversion: '2',
      prop: 'extracts|info', inprop: 'url', exintro: '1', explaintext: '1', exchars: '200', exlimit: '10',
    }, signal);
    const pages: Article[] = data?.query?.pages;
    if (Array.isArray(pages) && pages.length) return pages.sort((a, b) => a.index - b.index);
  } catch (error) {
    if (signal.aborted || (error as Error).message === '429') throw error;
  }
  const data = await queryAPI(api, { ...base, action: 'opensearch', search: query }, signal);
  if (!Array.isArray(data?.[1]) || !Array.isArray(data[3])) throw new Error('Invalid search response');
  return data[1].map((title: string, index: number) => ({ title, index, fullurl: data[3][index] }));
}

const fraction = (n: number) => Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;

/** Search providers are contacted by the visitor's browser. No page relay or account cookies. */
export async function showResults(
  host: HTMLElement, mode: 'images' | 'wiki', terms: string,
  visit: (url: string) => void, signal: AbortSignal,
  resume?: { position: number; image?: string }, onChange?: (position: number, image?: string) => void,
): Promise<void> {
  if (signal.aborted) return;
  host.classList.add('bw-results');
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

  function searchForm() {
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = images ? 'Find images' : 'Find an article';
    input.setAttribute('aria-label', input.placeholder);
    input.value = query;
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
  }
  if (!query) return searchForm();

  // Preserve the grid's position while inspecting a picture, even if the next device is a different size.
  let position = fraction(resume?.position ?? 0);
  const readPosition = () => fraction(host.scrollTop / (host.scrollHeight - host.clientHeight));
  function restore() {
    host.scrollTop = position * (host.scrollHeight - host.clientHeight);
    position = readPosition();
  }

  const pendingImages = new Map<Element, () => void>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) pendingImages.get(entry.target)?.();
  }, { root: host, rootMargin: '200px' });
  let scrollTimer = 0;
  signal.addEventListener('abort', () => {
    observer.disconnect();
    pendingImages.clear();
    clearTimeout(scrollTimer);
  }, { once: true });

  let resumeImage: (() => void) | undefined;
  function picture(item: Picture) {
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(item.id)) return;
    const name = item.title?.trim() || 'Untitled image';
    const source = httpUrl(item.foreign_landing_url ?? '');
    const original = httpUrl(item.url ?? '');
    const thumbnail = `https://api.openverse.org/v1/images/${item.id}/thumb/`;
    const credit = [item.creator, item.source, item.license?.toUpperCase(), item.license_version].filter(Boolean).join(' · ');
    const media = document.createElement('span');
    media.className = 'bw-picture-media';
    const image = document.createElement('img');
    image.referrerPolicy = 'no-referrer';
    image.alt = name;
    const message = document.createElement('span');
    message.textContent = 'Loading image…';
    media.append(image, message);
    function load() {
      if (!current()) return;
      observer.unobserve(media);
      pendingImages.delete(media);
      let timer = 0;
      const stop = () => {
        clearTimeout(timer);
        image.onerror = image.onload = null;
        signal.removeEventListener('abort', stop);
      };
      const backup = () => {
        clearTimeout(timer);
        if (!current()) return;
        if (image.src === thumbnail) {
          stop();
          image.removeAttribute('src');
          message.textContent = 'Preview unavailable';
          return;
        }
        image.crossOrigin = 'anonymous';
        image.src = thumbnail;
        timer = window.setTimeout(backup, 10000);
      };
      signal.addEventListener('abort', stop, { once: true });
      image.onload = () => { stop(); message.hidden = true; };
      image.onerror = backup;
      if (original?.protocol === 'https:' && original.href !== thumbnail) {
        image.src = original.href;
        timer = window.setTimeout(backup, 8000);
      } else backup();
    }
    const author = document.createElement('small');
    author.textContent = credit || 'Openverse';
    const tile = action('', () => enlarge(false));
    tile.title = name;
    tile.setAttribute('aria-label', [name, credit].filter(Boolean).join(' · '));
    tile.append(media, author);
    results.append(tile);
    pendingImages.set(media, load);
    observer.observe(media);

    function enlarge(restoring: boolean) {
      if (!current() || results.hidden) return;
      if (!restoring) position = readPosition();
      const preview = document.createElement('div');
      preview.className = 'bw-picture-view';
      const back = action('Back to images', () => {
        if (!current()) return;
        tile.prepend(media);
        preview.remove();
        results.hidden = title.hidden = status.hidden = false;
        restore();
        tile.focus({ preventScroll: true });
        onChange?.(position);
      });
      const caption = document.createElement('p');
      caption.textContent = [name, credit].filter(Boolean).join(' · ');
      preview.append(back, media, caption);
      if (source) preview.append(action('View source', () => { if (current()) visit(source.href); }));
      preview.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back.click(); }
      });
      results.hidden = title.hidden = status.hidden = true;
      host.append(preview);
      host.scrollTop = 0;
      pendingImages.get(media)?.();
      if (!restoring) {
        back.focus({ preventScroll: true });
        onChange?.(position, item.id);
      }
    }
    if (item.id === resume?.image) resumeImage = () => enlarge(true);
  }

  status.textContent = `Searching ${provider}…`;
  try {
    if (images) {
      const data = await queryAPI('https://api.openverse.org/v1/images/', { q: query, page_size: '20' }, signal);
      if (!current()) return;
      if (!Array.isArray(data?.results)) throw new Error('Invalid image response');
      for (const item of data.results) picture(item);
    } else {
      const entries = await articles(query, signal);
      if (!current()) return;
      for (const article of entries) {
        const target = httpUrl(article.fullurl);
        if (!article.title || target?.origin !== 'https://en.wikipedia.org') continue;
        const button = action(article.title, () => { if (current()) visit(target.href); });
        if (article.extract) {
          const about = document.createElement('span');
          about.textContent = article.extract;
          button.append(about);
        }
        results.append(button);
      }
    }
    if (!results.childElementCount) {
      status.textContent = 'No matches. Try a different search.';
      return searchForm();
    }
    status.textContent = images ? 'Choose a picture to enlarge it. Right-click to copy it.' : '';
    if (resumeImage) resumeImage();
    else restore();
    host.addEventListener('scroll', () => {
      if (results.hidden || scrollTimer || !onChange) return;
      scrollTimer = window.setTimeout(() => {
        scrollTimer = 0;
        if (!current() || results.hidden || position === readPosition()) return;
        position = readPosition();
        onChange(position);
      }, 120);
    }, { signal, passive: true });
  } catch (error) {
    if (!current()) return;
    results.replaceChildren();
    status.textContent = (error as Error).message === '429'
      ? `${provider} is limiting searches. Try again later.`
      : `Couldn’t load results from ${provider}. Try again or enter a different address.`;
    searchForm();
  }
}
