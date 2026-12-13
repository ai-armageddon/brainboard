import type { Mark } from './room';

export function face(mark: Mark) {
  return `<img alt="${mark}" draggable="false" src="/tictactoe/${mark.toLowerCase()}.svg">`;
}

export function ink(mark: Mark) {
  const lines =
    mark === 'X'
      ? '<path pathLength="1" d="M16 12Q43 43 84 87M16 15Q51 55 81 87"/><path pathLength="1" d="M82 13Q40 50 14 87M85 14Q37 59 17 88"/>'
      : '<path pathLength="1" d="M66 14C27-6 -9 82 42 87C100 94 103 1 52 12C13 18 0 79 43 87"/>';
  return `<svg class="ttt-ink" viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="9" stroke-linecap="round" aria-hidden="true">${lines}</svg>`;
}

// All of these paths sit in world coordinates. There is no page or board frame around the drawing.
export const gridLines = `<svg class="ttt-lines" viewBox="0 0 300 300" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true">
  <g stroke-width="4.5">
    <path d="M99 5C101 108 97 186 100 296M201 6Q198 178 202 293"/>
    <path d="M4 101C87 98 190 102 297 99M5 199Q164 203 294 200"/>
  </g>
  <path stroke-width="1.7" opacity=".68" d="M102 4Q97 78 102 172M199 291Q203 212 202 166M6 103Q69 97 123 101M291 203Q172 197 49 200"/>
  <path class="ttt-strike" pathLength="1" stroke-width="8"/>
</svg>`;

export const doodles = `<svg class="ttt-doodles" viewBox="0 0 1000 580" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <defs>
    <path id="ttt-star" d="M0-19L6-6 20-4 8 5 11 18 0 11 -12 17 -9 4 -19-6 -6-7Z" fill="#ffda48" stroke="#20213e" stroke-width="3"/>
    <path id="ttt-spark" d="M0 -13Q2-2 11 0Q2 2 0 13Q-2 2-11 0Q-2-2 0-13Z" fill="#fffefa" stroke="#20213e" stroke-width="2.8"/>
  </defs>
  <use href="#ttt-star" transform="translate(63 95) rotate(-16)"/>
  <use href="#ttt-star" transform="translate(935 492) rotate(18)"/>
  <use href="#ttt-spark" x="96" y="105"/>
  <use href="#ttt-spark" x="896" y="477"/>
  <path stroke="#20213e" stroke-width="3" fill="#ffce32" d="M888 73L862 105 878 102 868 132 906 90 888 93 902 73Z"/>
  <g stroke="#ff6145" stroke-width="4">
    <path d="M235 103l11-23M250 117l22-10M254 132l17 1"/>
    <path d="M72 489q32 21 80 11l47-13 -21 17 44-9"/>
    <path d="M348 26l-14-9M342 39l-23 3"/>
  </g>
  <g stroke="#447afa" stroke-width="4">
    <path d="M727 110l-6-21M740 106l4-18M715 118l-17-12"/>
    <path d="M939 156q31-42 34-12q1 25-15 18t21-43M961 121l19-4 -1 18"/>
    <path d="M655 25l13-12M661 37l23 1"/>
  </g>
</svg>`;
