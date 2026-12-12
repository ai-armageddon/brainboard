// The companion can display the same gallery inside Chrome without changing the live video source.
import { httpUrl } from './browser-address';
import { showResults } from './browser-results';

const host = document.querySelector('main')!;
let search: AbortController | undefined;

function show() {
  search?.abort();
  search = new AbortController();
  const params = new URLSearchParams(location.hash.slice(1));
  const query = params.get('q') ?? '';
  void showResults(host, 'images', query, address => {
    const url = httpUrl(address);
    if (!url) return;
    if (url.origin === 'https://openverse.org' && url.pathname === '/search/image') {
      const next = new URLSearchParams({ q: url.searchParams.get('q') ?? '' }).toString();
      if (next === location.hash.slice(1)) show();
      else location.hash = next;
    } else location.assign(url.href);
  }, search.signal, {
    position: Number(params.get('position')), image: params.get('image') ?? undefined,
  }, (position, image) => {
    const state = new URLSearchParams({ q: query, position: String(position) });
    if (image) state.set('image', image);
    history.replaceState(null, '', '#' + state);
  });
}

window.addEventListener('hashchange', show);
show();
