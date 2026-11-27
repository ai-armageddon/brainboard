// Without JavaScript the guide shows every step in reading order.
for (const demo of document.querySelectorAll<HTMLElement>('.demo')) {
  const steps = [...demo.querySelectorAll<HTMLElement>('.demo-slide')];
  const controls = demo.querySelector<HTMLElement>('.demo-controls')!;
  const previous = controls.querySelector<HTMLButtonElement>('[data-previous]')!;
  const next = controls.querySelector<HTMLButtonElement>('[data-next]')!;
  const position = controls.querySelector<HTMLElement>('.position')!;
  const fullSize = controls.querySelector<HTMLAnchorElement>('.full-size')!;
  let index = 0;

  function show(step: number) {
    index = step;
    steps.forEach((slide, i) => { slide.hidden = i !== index; });
    previous.disabled = index === 0;
    next.disabled = index === steps.length - 1;
    position.textContent = `Step ${index + 1} of ${steps.length}`;
    position.setAttribute('aria-label', `${position.textContent}. ${steps[index].querySelector('h2')!.textContent}`);
    fullSize.href = steps[index].querySelector('img')!.src;
  }

  previous.addEventListener('click', () => show(index - 1));
  next.addEventListener('click', () => show(index + 1));
  show(0);
  demo.classList.add('enhanced');
  controls.hidden = false;
}
