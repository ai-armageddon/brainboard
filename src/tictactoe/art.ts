import type { Mark } from './room';

export const customIcons: Record<string, string> = {
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2"/>',
  sticker:
    '<path d="M3 13V9a6 6 0 0 1 6-6h6a6 6 0 0 1 6 6v4l-8 8H9a6 6 0 0 1-6-6z"/><path d="M13 21v-4a4 4 0 0 1 4-4h4M8 9v1m6-1v1M8 13q1 2 3 1"/>',
};

export function face(mark: Mark) {
  return `<img alt="${mark}" draggable="false" src="/tictactoe/${mark.toLowerCase()}.svg">`;
}

export function ink(mark: Mark) {
  const lines =
    mark === 'X'
      ? '<path pathLength="1" d="M15 14Q38 35 83 85 M15 17Q58 60 80 85"/><path pathLength="1" d="M83 13Q37 53 16 86 M82 18Q44 45 18 85"/>'
      : '<path pathLength="1" d="M65 14C10-4-8 93 49 88C99 85 98 2 50 13C6 21 4 93 54 87"/>';
  return `<svg class="ink" viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" aria-hidden="true">${lines}</svg>`;
}

// A handful of pencil marks in the margins.
export const flourishes = `<svg class="squiggles" viewBox="0 0 1200 610" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <path id="star" d="M0-23L6-7 23-5 9 6 14 22 0 13 -16 22 -11 5 -23 -8 -6 -8Z" fill="#ffda48" stroke="#20213e" stroke-width="3"/>
    <path id="twinkle" d="M0 -17Q2-2 14 0Q2 2 0 17Q-2 2-14 0Q-2-2 0-17Z" fill="#fffefa" stroke="#20213e" stroke-width="3"/>
    <path id="zap" d="M24 0L0 28 16 26 10 51 42 14 23 17Z" fill="#ffce32" stroke="#20213e" stroke-width="3.4"/>
  </defs>
  <use href="#star" transform="translate(143 88) rotate(-16)"/>
  <use href="#star" transform="translate(1066 514) rotate(24) scale(.75)"/>
  <use href="#zap" transform="translate(1037 78) rotate(13)"/>
  <use href="#twinkle" transform="translate(191 112) scale(.63)"/>
  <use href="#twinkle" transform="translate(972 534) scale(.85)"/>
  <use href="#twinkle" transform="translate(120 465)"/>
  <g stroke-width="4" stroke="#ff6145">
   <path d="M260 112l9-22M278 124l20-13M285 141l24 1"/>
   <path d="M155 524l9-10 13 12 14-16 15 14 13-12"/>
  </g>
  <g stroke-width="4" stroke="#447afa">
   <path d="M925 119l-11-16M911 132l-20-7M904 151l-16 1"/>
   <path d="M1139 370C1195 389 1140 445 1138 417C1136 394 1180 418 1147 466M1144 449L1147 467L1167 457"/>
  </g>
</svg>`;
