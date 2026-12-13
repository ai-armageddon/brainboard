import { icon } from '../icons';
import { H, INK, KITTENS, STAMPS, W, type Action, type Mark, type Point } from './room';

const el = (id: string) => document.getElementById(id)!;
const pct = (n: number, max: number) => (n * 100) / max + '%';
export function locate(el: HTMLElement, p: Point, edge?: 'bot' | 'yarn') {
  el.style.left = pct(p.x, W);
  el.style.top = pct(p.y, H);
  if (edge) {
    // The free space is above and below the match on tall phone screens.
    const left = p.x < W / 2;
    const rightHalf = left === (edge === 'yarn');
    el.style.setProperty('--edge-x', (rightHalf ? 50 : 8) + (p.y / H) * 42 + '%');
    el.style.setProperty('--edge-y', (left ? 5 : 82) + ((p.x - (left ? 65 : 975)) / 160) * 6 + '%');
  }
}

function stroke(color: number, points: number[]) {
  const wrapper = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wrapper.setAttribute('viewBox', `0 0 ${W} ${H}`);
  wrapper.setAttribute('preserveAspectRatio', 'none');
  const line = document.createElementNS(wrapper.namespaceURI, 'polyline');
  line.setAttribute('stroke', INK[color]);
  line.setAttribute('points', points.join(' '));
  wrapper.append(line);
  return wrapper;
}

function sticker(index: number) {
  return index < KITTENS.length ? `<i class="km-cat" data-cat="${index}"></i>` : STAMPS[index - KITTENS.length];
}

export function initDraw(send: (msg: Action) => void, hint: (message: string) => void) {
  const board = el('board'),
    paint = el('paint'),
    marks = el('marks'),
    palette = el('palette');
  const undo = el('undo') as HTMLButtonElement;
  const nodes = new Map<string, Element>();
  // A short-lived pen trail follows each cursor until the completed stroke arrives.
  const trails = new Map<string, { svg: SVGSVGElement; points: number[]; timer: number }>();
  function clearTrail(id: string) {
    const trail = trails.get(id);
    if (!trail) return;
    clearTimeout(trail.timer);
    trail.svg.remove();
    trails.delete(id);
  }
  function trace(id: string, point: Point, color?: number) {
    if (color === undefined) return clearTrail(id);
    let trail = trails.get(id);
    if (!trail) {
      trail = { svg: stroke(color, []), points: [], timer: 0 };
      trails.set(id, trail);
      marks.append(trail.svg);
    }
    clearTimeout(trail.timer);
    trail.timer = window.setTimeout(() => clearTrail(id), 2200);
    trail.points.push(point.x, point.y);
    if (trail.points.length > 512) trail.points.splice(0, 2);
    trail.svg.firstElementChild!.setAttribute('points', trail.points.join(' '));
  }
  let mode = 'vote',
    stamp = 0,
    ink = 0,
    lastMove = 0,
    self = '';
  let pending: { pointer: number; color: number; points: number[]; svg: SVGSVGElement } | undefined;

  function remove(id: string) {
    nodes.get(id)?.remove();
    nodes.delete(id);
    undo.disabled = !marks.querySelector('[data-mine]');
  }
  function add(mark: Mark) {
    if (nodes.has(mark.id)) return;
    clearTrail(mark.owner);
    let node;
    if (mark.kind === 'ink') node = stroke(mark.color, mark.points);
    else {
      node = document.createElement('span');
      node.className = 'sticker';
      node.innerHTML = sticker(mark.stamp);
      locate(node, mark, mark.owner.startsWith('bot-') ? 'bot' : undefined);
      node.style.setProperty('--tilt', mark.angle + 'deg');
      if (mark.owner.startsWith('bot-')) node.classList.add('bot-mark');
    }
    if (mark.owner === self) {
      node.setAttribute('data-mine', '');
      undo.disabled = false;
    }
    nodes.set(mark.id, node);
    marks.append(node);
  }
  function visible(show: boolean) {
    marks.hidden = !show;
    el('hide').setAttribute('aria-pressed', String(!show));
    el('hide').innerHTML = icon('eye');
    const label = show ? 'Hide doodles' : 'Show doodles';
    el('hide').title = label;
    el('hide').setAttribute('aria-label', label);
  }
  function select(tool: string, menu = true) {
    if (tool !== 'vote') visible(true);
    paint.hidden = tool === 'vote';
    paint.style.cursor = tool === 'stamp' ? 'copy' : 'crosshair';
    palette.hidden = tool === 'vote' || !menu || (tool === mode && !palette.hidden);
    mode = tool;
    for (const id of ['draw', 'stamp', 'vote']) el(id).setAttribute('aria-pressed', String(id === tool));
    hint(
      tool === 'draw'
        ? 'Draw anywhere · Switch to Vote to pick a kitten'
        : tool === 'stamp'
          ? 'Tap the board to place your sticker'
          : '',
    );
    if (palette.hidden) return;
    palette.classList.toggle('stickers', tool === 'stamp');
    if (tool === 'draw') {
      const colors = ['Pink', 'Honey', 'Mint', 'Sky', 'Lilac', 'Cream'];
      palette.innerHTML = INK.map(
        (c, i) => `<button aria-label="${colors[i]} pen" aria-pressed="${i === ink}" style="--ink:${c}"></button>`,
      ).join('');
    } else {
      palette.innerHTML = [...KITTENS, ...STAMPS]
        .map((name, i) => `<button aria-label="${name} sticker" aria-pressed="${i === stamp}">${sticker(i)}</button>`)
        .join('');
    }
    palette.querySelectorAll('button').forEach((b, i) => {
      b.onclick = () => {
        if (mode === 'draw') ink = i;
        else stamp = i;
        palette.hidden = true;
      };
    });
  }

  function position(ev: PointerEvent) {
    const rect = board.getBoundingClientRect();
    return {
      x: Math.round(Math.min(W, Math.max(0, ((ev.clientX - rect.left) * W) / rect.width))),
      y: Math.round(Math.min(H, Math.max(0, ((ev.clientY - rect.top) * H) / rect.height))),
    };
  }
  function finish(ev: PointerEvent) {
    if (!pending || pending.pointer !== ev.pointerId) return;
    const { color, points, svg } = pending;
    pending = undefined;
    svg.remove();
    if (ev.type === 'pointercancel') return;
    if (points.length === 2) points.push(...points);
    // Sample across the whole path instead of dropping the tail of a long drawing.
    const sampled: number[] = [];
    const n = Math.min(points.length / 2, 256);
    for (let k = 0; k < n; k++) {
      const j = 2 * Math.round((k * (points.length / 2 - 1)) / (n - 1));
      sampled.push(points[j], points[j + 1]);
    }
    send({ t: 'ink', color, points: sampled });
  }
  board.addEventListener('pointermove', ev => {
    if (performance.now() - lastMove > 58) {
      lastMove = performance.now();
      send({ t: 'cursor', ...position(ev), pen: pending?.color });
    }
  });
  paint.onpointerdown = ev => {
    if (ev.button || !ev.isPrimary || pending) return;
    palette.hidden = true;
    const { x, y } = position(ev);
    if (mode === 'stamp') {
      send({ t: 'stamp', x, y, stamp });
      select('vote');
    } else {
      paint.setPointerCapture(ev.pointerId);
      const svg = stroke(ink, [x, y]);
      pending = { pointer: ev.pointerId, color: ink, points: [x, y], svg };
      paint.append(svg);
    }
  };
  paint.onpointermove = ev => {
    if (pending?.pointer !== ev.pointerId) return;
    const { x, y } = position(ev);
    const { points, svg } = pending;
    if (Math.hypot(points[points.length - 2] - x, points[points.length - 1] - y) < 2) return;
    points.push(x, y);
    if (points.length > 4096) pending.points = points.filter((_, i) => i % 4 < 2);
    svg.firstElementChild!.setAttribute('points', pending.points.join(' '));
  };
  paint.onpointerup = paint.onpointercancel = paint.onlostpointercapture = finish;
  el('vote').onclick = () => select('vote');
  el('draw').onclick = () => select('draw');
  el('stamp').onclick = () => select('stamp');
  undo.onclick = () => send({ t: 'undo' });
  el('hide').onclick = () => {
    select('vote');
    visible(marks.hidden);
  };
  visible(true);
  return {
    add,
    remove,
    select,
    trace,
    reset(you: string, entries: Mark[]) {
      self = you;
      for (const id of trails.keys()) clearTrail(id);
      nodes.clear();
      marks.replaceChildren();
      pending = undefined;
      paint.replaceChildren();
      undo.disabled = true;
      entries.forEach(add);
      select('vote');
    },
  };
}
