// The app opens a page on the configured board origin with a single-use ticket.
// Redeem it directly on loopback. Neither ticket nor pairing key goes to the site server.
export const pairingKey = 'bb-local-chrome';
export function localEndpoint(code: string) {
  return code.startsWith('v2-') ? 'ws://127.0.0.1:45318/' : 'ws://127.0.0.1:5318/';
}

export function storedKey() {
  try { return localStorage.getItem(pairingKey) ?? ''; } catch { return ''; }
}

export function appRequest(a: 'claim' | 'status' | 'quit', code: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(localEndpoint(code));
    const timer = window.setTimeout(() => socket.close(), 8000);
    socket.onopen = () => socket.send(JSON.stringify({ a, code }));
    socket.onmessage = event => {
      try {
        const reply = JSON.parse(event.data);
        if (a === 'claim' && reply.t === 'installed' && typeof reply.code === 'string' && /^(?:v2-)?[0-9a-f]{32}$/.test(reply.code)) resolve(reply.code);
        if (a === 'status' && reply.t === 'installed' || a === 'quit' && reply.t === 'bye') resolve('');
      } catch { reject(new Error('Unexpected app response.')); } finally { socket.close(); }
    };
    socket.onclose = () => { clearTimeout(timer); reject(new Error('Open Brainboard Browser on this computer, then try again.')); };
  });
}
