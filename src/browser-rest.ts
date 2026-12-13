// Event-driven, with one deadline only while a panel is actually in use. A suspended tab
// might not run timers at all, so the native side also expires a missing heartbeat.
const IDLE = 5 * 60_000;
const HIDDEN = 15_000;

export function browserRest(sleep: () => void, wake: () => void) {
  let running = false, paused = false, timer = 0;
  let lastInput = 0;
  let listeners: AbortController | undefined;
  function suspend() {
    clearTimeout(timer);
    if (!running || paused) return;
    paused = true;
    sleep();
  }
  function activity() {
    if (!running || document.hidden) return;
    const now = performance.now();
    if (!paused && timer && now - lastInput < 500) return;
    lastInput = now;
    clearTimeout(timer);
    timer = window.setTimeout(suspend, IDLE);
    if (paused) {
      paused = false;
      wake();
    }
  }
  function visibility() {
    if (!running) return;
    clearTimeout(timer);
    timer = 0;
    if (!document.hidden) activity();
    else if (!paused) timer = window.setTimeout(suspend, HIDDEN);
  }
  return {
    get paused() { return paused; },
    start() {
      if (running) return;
      running = true;
      listeners = new AbortController();
      const { signal } = listeners;
      for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) {
        document.addEventListener(type, activity, { capture: true, passive: true, signal });
      }
      document.addEventListener('visibilitychange', visibility, { signal });
      document.addEventListener('freeze', suspend, { signal });
      document.addEventListener('resume', visibility, { signal });
      window.addEventListener('pagehide', suspend, { signal });
      window.addEventListener('pageshow', visibility, { signal });
      visibility();
    },
    stop() {
      listeners?.abort();
      listeners = undefined;
      running = paused = false;
      clearTimeout(timer);
      timer = 0;
    },
  };
}
