import { videoPlayer } from './video-player';
import { icon } from './icons';
import { version as packageVersion } from '../package.json';
import { releases, releaseChanges } from './releases';
import { startTour, tourSeen } from './tour';

// The build can advance between authored releases. Only new notes trigger the dialog.
const version: string = import.meta.env.BRAINBOARD_VERSION || packageVersion;
const latest = releases[0];
const seenKey = 'bb-release-seen';

/** Existing installations used the onboarding flag before versions were recorded. */
export function showReleaseOnUpgrade() {
  try {
    const seen = localStorage.getItem(seenKey);
    if (seen === latest.version) return;
    if (seen || tourSeen()) {
      if (document.querySelector('dialog[open], #tour, #overlay:not([hidden]), .auth-backdrop')) return;
      openReleaseNotes();
    }
    localStorage.setItem(seenKey, latest.version);
  } catch { /* The badge still opens release notes when browser storage is unavailable. */ }
}

// Fetch each film only when its tab is first viewed.
function openReleaseNotes() {
  const dialog = document.querySelector<HTMLDialogElement>('#release-notes')!;
  const details = dialog.querySelector<HTMLElement>('[data-release-details]')!;
  if (!details.childElementCount) {
    const { title, changes, guides = [] } = latest;
    if (guides.length) {
      addGuideTabs(details, guides);
    } else {
      const heading = document.createElement('h3');
      heading.textContent = title;
      details.append(heading);
    }
    const other = changes.filter((_, i) => !guides.some(entry => entry.highlight === i));
    if (other.length) details.append(releaseChanges(other));
  }
  dialog.showModal();
}

type Guides = NonNullable<(typeof releases)[number]['guides']>;

function addGuideTabs(details: HTMLElement, guides: Guides) {
  const tabs = document.createElement('div');
  tabs.className = 'release-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', latest.title);
  details.append(tabs);
  const panels = guides.map((entry, i) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `guide-tab-${i}`;
    tab.setAttribute('role', 'tab');
    tab.innerHTML = icon(entry.icon, 18);
    tab.append(entry.label);
    tabs.append(tab);

    const panel = document.createElement('div');
    panel.className = 'release-guide';
    panel.id = `guide-${i}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);
    const caption = document.createElement('p');
    caption.textContent = latest.changes[entry.highlight];
    const article = document.createElement('a');
    article.href = entry.href;
    article.target = '_blank';
    article.rel = 'noopener noreferrer';
    article.innerHTML = 'Read guide' + icon('newTab', 16);
    article.setAttribute('aria-label', 'Read the full guide: ' + entry.label);
    panel.append(caption, article);
    details.append(panel);

    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', e => {
      let next: number;
      switch (e.key) {
        case 'ArrowLeft': next = (i + guides.length - 1) % guides.length; break;
        case 'ArrowRight': next = (i + 1) % guides.length; break;
        case 'Home': next = 0; break;
        case 'End': next = guides.length - 1; break;
        default: return;
      }
      e.preventDefault();
      select(next);
      panels[next].tab.focus();
    });
    return { tab, panel, entry };
  });

  function select(index: number) {
    panels.forEach(({ tab, panel, entry }, i) => {
      const active = i === index;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      panel.hidden = !active;
      const current = panel.querySelector('video');
      if (!active) current?.pause();
      else if (!current) {
        const video = document.createElement('video');
        video.playsInline = true;
        video.poster = entry.image;
        video.src = entry.video;
        video.setAttribute('aria-label', entry.alt);
        panel.prepend(video);
        videoPlayer(video);
      }
    });
  }
  select(0);
}

export function initReleaseNotes() {
  const dialog = document.querySelector<HTMLDialogElement>('#release-notes')!;
  const link = dialog.querySelector<HTMLAnchorElement>('.release-actions a')!;
  link.href = import.meta.env.VITE_CHANGELOG_URL?.trim() || '/changelog/';
  for (const label of document.querySelectorAll('[data-version]')) {
    label.textContent = `v${label.classList.contains('version-badge') ? version : latest.version}`;
  }
  let opener: HTMLButtonElement | undefined;
  dialog.addEventListener('close', () => {
    dialog.querySelectorAll('video').forEach(video => video.pause());
    if (opener?.closest('#menu')) document.getElementById('menu-btn')?.focus();
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-release-notes]')) {
    const build = button.classList.contains('version-badge') && version !== latest.version ? `Brainboard v${version}. ` : '';
    button.setAttribute('aria-label', `${build}What's new in Brainboard v${latest.version}`);
    button.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation();
    });
    button.addEventListener('click', () => {
      opener = button;
      openReleaseNotes();
      try { localStorage.setItem(seenKey, latest.version); } catch { /* storage unavailable */ }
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
