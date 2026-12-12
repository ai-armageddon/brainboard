export const MAX_URL = 2000;
export const DEFAULT_BROWSER_SEARCH = 'https://search.brave.com/search?q=%s';

export function httpUrl(text: string): URL | null {
  try {
    const u = new URL(text);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/** Older frames could resolve our relay path against a third-party host. Recover the intended page. */
export function upstream(u: URL): URL | null {
  if (u.pathname !== '/api/browse' || !u.searchParams.has('b') || !u.searchParams.has('k')) return u;
  const page = httpUrl(u.searchParams.get('u') || '');
  return page && page.pathname !== '/api/browse' ? page : null;
}

/** Some search engines link results through a redirect page that only works with their own script; go straight to the result. */
export function unwrap(u: URL): URL {
  if (/(^|\.)duckduckgo\.com$/.test(u.hostname) && u.pathname === '/l/') return httpUrl(u.searchParams.get('uddg') ?? '') ?? u;
  if (/(^|\.)bing\.com$/.test(u.hostname) && u.pathname === '/ck/a') {
    const packed = /^a1(.+)$/.exec(u.searchParams.get('u') ?? '')?.[1];
    if (packed) {
      try {
        const bytes = Uint8Array.from(atob(packed.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        return httpUrl(new TextDecoder().decode(bytes)) ?? u;
      } catch { /* keep the original results link */ }
    }
  }
  return u;
}

/** What someone typed in the address bar (or a link a page asked for) as an address to load; null if it can't be one. */
export function browseAddress(input: unknown, searchTemplate: string): string | null {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text || text.length > MAX_URL) return null;
  let u: URL | null = null;
  if (/^https?:\/\//i.test(text)) { u = httpUrl(text); if (!u) return null; }
  else if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null; // some other scheme (javascript:, file:, …)
  else if (!/\s/.test(text) && /^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#].*)?$/i.test(text)) u = httpUrl(`https://${text}`);
  u ??= httpUrl(searchTemplate.replace('%s', encodeURIComponent(text)));
  if (!u) return null;
  const target = upstream(unwrap(u));
  return target && target.href.length <= MAX_URL ? target.href : null;
}
