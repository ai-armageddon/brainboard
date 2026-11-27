import boardURL from '../assets/flow-finish.webp?url';

// Only the canvas area of the example is in the camera frame; the pictured app chrome stays outside it.
export function panBoard(canvas: HTMLCanvasElement) {
  const image = new Image();
  image.src = boardURL;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const bounds = { left: 34, top: 75, right: 975, bottom: 498 };
  let x = 134, y = 118;
  let drag: { id: number; x: number; y: number } | undefined;

  function viewWidth() {
    return Math.max(300, Math.min(540, canvas.clientWidth / 1.2));
  }

  function paint(dx = 0, dy = 0) {
    if (!image.naturalWidth || canvas.hidden) return;
    const w = viewWidth(), h = w * canvas.height / canvas.width;
    x = Math.max(bounds.left, Math.min(bounds.right - w, x + dx));
    y = Math.max(bounds.top, Math.min(bounds.bottom - h, y + dy));
    ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
  }

  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const scale = viewWidth() / canvas.clientWidth;
    paint((drag.x - event.clientX) * scale, (drag.y - event.clientY) * scale);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = undefined;
    canvas.classList.remove('dragging');
  });
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [-40, 0], ArrowRight: [40, 0], ArrowUp: [0, -40], ArrowDown: [0, 40],
  };
  canvas.addEventListener('keydown', event => {
    const delta = directions[event.key];
    if (!delta || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    paint(...delta);
  });
  new ResizeObserver(() => paint()).observe(canvas);
  return { ready: image.decode().then(() => paint()), paint };
}
