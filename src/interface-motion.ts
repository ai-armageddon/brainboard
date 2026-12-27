// Keep movement on the interface. Board item geometry and the camera have their own transforms.
export function initInterfaceMotion() {
  const hint = document.getElementById('hint')!;
  const mark = hint.querySelector<HTMLElement>('.welcome-mark')!;
  const motion = matchMedia('(prefers-reduced-motion: no-preference) and (hover: hover)');
  const share = document.getElementById('share-btn')!;
  const tools = document.getElementById('toolbar')!;
  const tabs = document.querySelector<HTMLElement>('#home .home-nav')!;

  // The same indicator follows mouse, keyboard, Vim, and programmatic selections.
  function track(bar: HTMLElement, current: string, attribute: string) {
    let active: HTMLElement | null = null;
    function position() {
      const target = bar.querySelector<HTMLElement>(current);
      if (!target?.offsetWidth) {
        bar.classList.remove('has-track');
        active = null;
        return;
      }
      bar.style.setProperty('--track-x', target.offsetLeft + 'px');
      bar.style.setProperty('--track-w', target.offsetWidth + 'px');
      bar.classList.toggle('slide-track', !!active && target !== active);
      bar.classList.add('has-track');
      active = target;
    }
    new ResizeObserver(position).observe(bar);
    const selection = new MutationObserver(position);
    for (const button of bar.querySelectorAll('button')) {
      selection.observe(button, { attributeFilter: [attribute] });
    }
    position();
  }
  track(tools, '[data-tool].active', 'class');
  track(tabs, '[aria-current="page"]', 'aria-current');

  function reflect(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    const box = el.getBoundingClientRect();
    el.style.setProperty('--light-x', `${(e.clientX - box.left) / box.width * 100}%`);
  }
  function lean(e: PointerEvent) {
    if (!hint.classList.contains('show') || e.buttons || e.pointerType !== 'mouse') return;
    const x = e.clientX / innerWidth - .5;
    const y = e.clientY / innerHeight - .5;
    mark.style.setProperty('--tilt-x', `${x * 22}deg`);
    mark.style.setProperty('--tilt-y', `${-y * 22}deg`);
    mark.style.setProperty('--light-x', `${50 + x * 110}%`);
  }
  function bind() {
    for (const el of [share, tools]) {
      if (motion.matches) el.addEventListener('pointermove', reflect);
      else el.removeEventListener('pointermove', reflect);
    }
    if (motion.matches) window.addEventListener('pointermove', lean, { passive: true });
    else window.removeEventListener('pointermove', lean);
  }
  bind();
  motion.addEventListener('change', bind);
}
