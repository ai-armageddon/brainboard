import { version } from '../package.json';
import { releases, releaseChanges } from './releases';

import { startTour, tourSeen } from './tour';

const seenKey = 'bb-release-seen';

/** Existing installations used the onboarding flag before versions were recorded. */
export function showReleaseOnUpgrade() {
  try {
    const seen = localStorage.getItem(seenKey);
    if (seen === version) return;
    if (seen || tourSeen()) {
      if (document.querySelector('dialog[open], #tour, #overlay:not([hidden]), .auth-backdrop')) return;
      document.querySelector<HTMLDialogElement>('#release-notes')!.showModal();
    }
    localStorage.setItem(seenKey, version);
  } catch { /* The badge still opens release notes when browser storage is unavailable. */ }
}

export function initReleaseNotes() {
  const dialog = document.querySelector<HTMLDialogElement>('#release-notes')!;
  const latest = releases[0];
  dialog.querySelector('h3')!.textContent = latest.title;
  dialog.querySelector('[data-release-details]')!.append(releaseChanges(latest.changes));
  const link = dialog.querySelector<HTMLAnchorElement>('a')!;
  link.href = import.meta.env.VITE_CHANGELOG_URL?.trim() || '/changelog/';
  const previews = document.createElement('div');
  previews.className = 'release-guides';
  for (const entry of latest.guides ?? []) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const thumb = new Image();
    thumb.src = entry.image;
    thumb.alt = '';
    summary.append(thumb, entry.label);
    const figure = document.createElement('figure');
    if (entry.video) {
      const video = document.createElement('video');
      video.controls = video.playsInline = true;
      video.preload = 'none';
      video.poster = entry.image;
      video.src = entry.video;
      video.setAttribute('aria-label', entry.label + ' demonstration');
      figure.append(video);
      details.addEventListener('toggle', () => { if (!details.open) video.pause(); });
      dialog.addEventListener('close', () => video.pause());
    } else {
      const image = new Image();
      image.src = entry.image;
      image.alt = entry.alt;
      figure.append(image);
    }
    const caption = document.createElement('figcaption');
    caption.textContent = entry.caption;
    figure.append(caption);
    const article = document.createElement('a');
    article.href = entry.href;
    article.target = '_blank';
    article.rel = 'noopener noreferrer';
    article.textContent = 'Read the full guide ↗';
    article.setAttribute('aria-label', 'Read the full guide: ' + entry.label);
    details.append(summary, figure, article);
    previews.append(details);
  }
  dialog.querySelector('[data-release-details]')!.after(previews);
  for (const label of document.querySelectorAll('[data-version]')) label.textContent = `v${version}`;
  let opener: HTMLButtonElement | undefined;
  dialog.addEventListener('close', () => {
    if (opener?.closest('#menu')) document.getElementById('menu-btn')?.focus();
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-release-notes]')) {
    button.setAttribute('aria-label', `What's new in Brainboard v${version}`);
    button.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
    });
    button.addEventListener('click', () => {
      opener = button;
      dialog.showModal();
      try { localStorage.setItem(seenKey, version); } catch { /* storage unavailable */ }
    });
  }
  document.getElementById('release-tour')!.addEventListener('click', () => {
    dialog.addEventListener('close', () => startTour('latest'), { once: true });
    dialog.close();
  });
  // Keep board keyboard and clipboard shortcuts out of the open dialog.
  for (const type of ['keydown', 'copy', 'cut', 'paste']) dialog.addEventListener(type, (e) => e.stopPropagation());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close();
    }
  });
}
