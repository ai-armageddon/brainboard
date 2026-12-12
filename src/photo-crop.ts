import { clamp } from './geometry';
import { icon } from './icons';
import './photo-crop.css';

// The center and side length are in original image pixels, independent of screen size.
export interface Crop { x: number; y: number; size: number }

export function cropPhoto(image: ImageBitmap, previous?: Crop): Promise<Crop | null> {
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-crop';
  dialog.setAttribute('aria-labelledby', 'crop-title');
  dialog.innerHTML = `
    <form method="dialog">
      <header>
        <canvas width="96" height="96" aria-hidden="true"></canvas>
        <h2 id="crop-title">Adjust photo</h2>
        <button type="button" data-reset>${icon('reload', 16)} Reset</button>
      </header>
      <div class="crop-stage" tabindex="0" autofocus role="group" aria-label="Photo position"
           aria-describedby="crop-help" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight">
        <canvas width="1000" height="1000" aria-hidden="true"></canvas>
      </div>
      <p id="crop-help">Drag to move. ${matchMedia('(pointer: coarse)').matches ? 'Pinch' : 'Scroll'} to zoom.</p>
      <div class="crop-zoom">
        <button type="button" data-less aria-label="Zoom out">${icon('minus')}</button>
        <input type="range" min="100" max="500" step="1" aria-label="Photo zoom">
        <button type="button" data-more aria-label="Zoom in">${icon('plus')}</button>
        <span></span>
      </div>
      <footer>
        <button type="button" data-cancel>Cancel</button>
        <button type="submit" value="apply">Use photo</button>
      </footer>
    </form>`;
  const stage = dialog.querySelector<HTMLElement>('.crop-stage')!;
  const [thumb, canvas] = dialog.querySelectorAll('canvas');
  const ctx = canvas.getContext('2d')!;
  const small = thumb.getContext('2d')!;
  const slider = dialog.querySelector('input')!;
  const percent = dialog.querySelector('span')!;
  const less = dialog.querySelector<HTMLButtonElement>('[data-less]')!;
  const more = dialog.querySelector<HTMLButtonElement>('[data-more]')!;
  const { width, height } = image;
  const fit = Math.min(width, height);
  const initial = { x: width / 2, y: height / 2, size: fit };
  const crop = { ...(previous ?? initial) };
  // Leave some of the photo visible outside the circular mask for positioning.
  const fraction = 0.84;
  stage.style.setProperty('--crop-size', `${fraction * 100}%`);
  const zoom = () => fit / crop.size;
  function paint() {
    const r = crop.size / 2;
    crop.x = clamp(crop.x, r, width - r);
    crop.y = clamp(crop.y, r, height - r);
    const side = crop.size / fraction;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, crop.x - side / 2, crop.y - side / 2, side, side, 0, 0, canvas.width, canvas.height);
    small.fillStyle = '#fff';
    small.fillRect(0, 0, thumb.width, thumb.height);
    small.imageSmoothingQuality = 'high';
    small.drawImage(image, crop.x - r, crop.y - r, crop.size, crop.size, 0, 0, thumb.width, thumb.height);
    slider.value = String(Math.round(zoom() * 100));
    percent.textContent = slider.value + '%';
    slider.setAttribute('aria-valuetext', percent.textContent);
    less.disabled = zoom() <= 1;
    more.disabled = zoom() >= 5;
  }

  // Keep the same point of the photo under the pointer or the midpoint of a pinch.
  function move(scale: number, dx = 0, dy = 0, focusX = 0, focusY = 0) {
    const next = fit / clamp(scale, 1, 5);
    const diameter = stage.getBoundingClientRect().width * fraction;
    crop.x += (focusX * (crop.size - next) - dx * next) / diameter;
    crop.y += (focusY * (crop.size - next) - dy * next) / diameter;
    crop.size = next;
    paint();
  }
  const pointers = new Map<number, PointerEvent>();
  function gesture() {
    const [a, b = a] = pointers.values();
    return {
      x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    };
  }
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || pointers.size >= 2) return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
  });
  stage.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    const before = gesture();
    pointers.set(e.pointerId, e);
    const after = gesture();
    const box = stage.getBoundingClientRect();
    move(zoom() * after.distance / before.distance, after.x - before.x, after.y - before.y,
      before.x - box.left - box.width / 2, before.y - box.top - box.height / 2);
  });
  stage.addEventListener('lostpointercapture', e => pointers.delete(e.pointerId));
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const box = stage.getBoundingClientRect();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    move(zoom() * Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.002)), 0, 0,
      e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2);
  }, { passive: false });
  stage.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? 20 : 4;
    switch (e.key) {
      case 'ArrowLeft': move(zoom(), -step); break;
      case 'ArrowRight': move(zoom(), step); break;
      case 'ArrowUp': move(zoom(), 0, -step); break;
      case 'ArrowDown': move(zoom(), 0, step); break;
      case '+': case '=': move(zoom() + 0.1); break;
      case '-': move(zoom() - 0.1); break;
      default: return;
    }
    e.preventDefault();
  });

  slider.addEventListener('input', () => move(slider.valueAsNumber / 100));
  less.addEventListener('click', () => move(zoom() - 0.1));
  more.addEventListener('click', () => move(zoom() + 0.1));
  dialog.querySelector('[data-reset]')!.addEventListener('click', () => {
    Object.assign(crop, initial);
    paint();
  });
  dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
  // Keep the profile popover open and prevent board shortcuts while adjusting.
  for (const type of ['pointerdown', 'keydown', 'keyup', 'copy', 'cut', 'paste']) {
    dialog.addEventListener(type, e => e.stopPropagation());
  }
  paint();
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'apply' ? crop : null);
    }, { once: true });
  });
}
