/** Keep the mark and illustration DOM-free so app icons and link previews use the same geometry. */
export function markGlyph(ink: string) {
  return `<path d="M9 6.5V18" stroke="${ink}" stroke-width="3.2"/>
  <circle cx="15" cy="18.5" r="6" fill="none" stroke="${ink}" stroke-width="3.2"/>
  <rect x="20.2" y="6.5" width="4.3" height="4.3" fill="${ink}"/>`;
}

/** The blank canvas illustration. Keep the mark on the same projection as the glass sheets. */
export function introArt() {
  return `<svg viewBox="0 0 520 224" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bb-edge">
        <stop stop-color="#7beaff"/><stop offset=".17" stop-color="#398bff"/>
        <stop offset=".46" stop-color="#6252fb"/><stop offset=".5" stop-color="#a596ff"/>
        <stop offset=".56" stop-color="#6847ff"/><stop offset=".9" stop-color="#a977ff"/>
        <stop offset="1" stop-color="#f9bbff"/>
      </linearGradient>
      <linearGradient id="bb-glass" x2=".85" y2="1">
        <stop stop-color="#96faff"/><stop offset=".35" stop-color="#2cbaff"/>
        <stop offset=".72" stop-color="#7568ff"/><stop offset="1" stop-color="#ecadff"/>
      </linearGradient>
      <linearGradient id="bb-surface" x2=".7" y2="1">
        <stop stop-color="#ebfaff"/><stop offset=".52" stop-color="#fff"/>
        <stop offset=".87" stop-color="#e5eaff"/><stop offset="1" stop-color="#fff"/>
      </linearGradient>
      <linearGradient id="bb-paper" x2=".35" y2="1">
        <stop stop-color="#fff4a2"/><stop offset=".65" stop-color="#ffde5f"/><stop offset="1" stop-color="#ffcf42"/>
      </linearGradient>
      <linearGradient id="bb-dusk" x2=".22" y2="1">
        <stop stop-color="#609aff"/><stop offset=".48" stop-color="#cdaaff"/>
        <stop offset=".81" stop-color="#ffb695"/><stop offset="1" stop-color="#ffdf9e"/>
      </linearGradient>
      <linearGradient id="bb-ridge" x2="1" y2=".2">
        <stop stop-color="#3846b8"/><stop offset="1" stop-color="#9575df"/>
      </linearGradient>
      <path id="bb-sheet" d="M-86-9 -15-50Q0-59 15-50L86-9Q102 0 86 9L15 50Q0 59-15 50L-86 9Q-102 0-86-9Z"/>
      <path id="bb-rim" d="M-94 0V5Q-94 10-86 14L-15 55Q0 64 15 55L86 14Q94 10 94 5V0Z"/>
      <g id="bb-layer">
        <use href="#bb-rim" fill="url(#bb-edge)"/>
        <use href="#bb-sheet" fill="url(#bb-glass)" stroke="white" stroke-opacity=".85"/>
      </g>
      <path id="bb-pointer" d="M0 0 9 27Q10 30 12 27L16 16 27 12Q30 10 27 9Z" stroke="white" stroke-width="2.5" stroke-linejoin="round"/>
      <path id="bb-star" d="M0-9Q.8-.8 8 0 .8.8 0 9-.8.8-8 0-.8-.8 0-9"/>
      <rect id="bb-grip" width="6" height="6" x="-3" y="-3" rx="1" fill="white"/>
      <clipPath id="bb-frame"><rect width="104" height="78" rx="5"/></clipPath>
    </defs>

    <!-- A few registration marks and a looping ink stroke -->
    <g stroke="currentColor" stroke-linecap="round">
      <path opacity=".32" d="M26 106h8m-4-4v8M150 26h8m-4-4v8M408 202h8m-4-4v8M488 78h8m-4-4v8"/>
      <path stroke-width="2.2" d="M116 162C127 189 173 195 176 174C178 157 140 170 167 191Q180 201 213 190M202 186Q207 189 214 190L206 199"/>
      <path opacity=".44" stroke-width="1.5" stroke-dasharray="2 5" d="M318 45Q375 4 413 76"/>
    </g>
    <use href="#bb-star" x="50" y="50" fill="#579dff"/>
    <use href="#bb-star" x="365" y="170" fill="#9971ff"/>
    <use href="#bb-star" fill="currentColor" transform="translate(317 24) scale(.5)"/>
    <circle cx="187" cy="56" r="3.5" fill="#59cbef"/>
    <circle cx="472" cy="181" r="3" fill="#ac84fc"/>

    <!-- Suspended sheets -->
    <g transform="translate(260 86)">
      <use href="#bb-layer" y="50" class="intro-base"/>
      <use href="#bb-layer" y="25" opacity=".82" class="intro-middle"/>
      <g class="intro-top">
        <use href="#bb-rim" fill="url(#bb-edge)"/>
        <use href="#bb-rim" fill="white" opacity=".7"/>
        <use href="#bb-sheet" fill="url(#bb-surface)" stroke="white" stroke-width="2"/>
        <g transform="matrix(3.35 1.94 -3.35 1.94 0 -62)" fill="#16172a">
          ${markGlyph('#16172a')}
        </g>
      </g>
    </g>

    <!-- A hand-drawn idea on a sticky note -->
    <g transform="translate(51 55) rotate(-11 44 44)">
      <g class="intro-note">
        <path d="M3 0H86Q89 0 89 3V71L73 88H3Q0 88 0 85V3Q0 0 3 0" fill="url(#bb-paper)"/>
        <path d="M73 88Q75 83 74 75Q74 72 77 72Q85 73 89 71Z" fill="#fff3a6"/>
        <g stroke="#30270d" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M40 60C40 52 31 50 31 39C31 21 58 18 60 37C61 46 52 50 51 58L39 60M40 65 51 63M43 69Q46 72 49 68"/>
          <path d="M45 58Q45 48 40 42Q45 47 51 40Q47 46 47 54M23 42 17 43M26 28 20 23M39 18 38 11M55 19 59 12M66 29 73 26M67 43 74 45"/>
        </g>
      </g>
    </g>

    <!-- A selected landscape -->
    <g transform="translate(385 71) rotate(9 52 39)">
      <g class="intro-photo">
        <rect x="-5" y="-5" width="114" height="88" rx="9" fill="white"/>
        <g clip-path="url(#bb-frame)">
          <rect width="104" height="78" fill="url(#bb-dusk)"/>
          <circle cx="66" cy="33" r="13" fill="#fff8db"/>
          <path fill="#be88cd" d="M0 38 10 35 26 46 41 39 57 48 73 39 88 45 104 33V78H0Z"/>
          <path fill="url(#bb-ridge)" d="M0 44 13 37 21 40 31 29 35 32 38 31 52 45 60 48 70 57 104 52V78H0Z"/>
          <path fill="#ffe1df" d="M15 44 31 29 35 32 38 31 52 45 38 36 40 41 30 34 24 41 26 36Z"/>
          <path fill="#5845ad" d="M0 65 17 54 35 61 49 58 61 53 72 51 95 34 104 37V78H0Z"/>
          <path fill="#302d83" d="M0 42 14 49 23 51 31 57 49 63 62 68 104 58V78H0Z"/>
          <path fill="#181a54" d="M0 57 8 62 21 64 35 71 53 69 66 62 82 58 87 51 89 55 93 46 96 51 100 41 104 45V78H0Z"/>
        </g>
        <g stroke="#9253ff" stroke-width="1.6">
          <rect x="-10" y="-10" width="124" height="98"/>
          <use href="#bb-grip" x="-10" y="-10"/><use href="#bb-grip" x="114" y="-10"/>
          <use href="#bb-grip" x="-10" y="88"/><use href="#bb-grip" x="114" y="88"/>
        </g>
      </g>
    </g>
    <g class="intro-cursors">
      <g><use href="#bb-pointer" transform="translate(71 130) scale(-1 1) rotate(6)" fill="#297bff"/></g>
      <g><use href="#bb-pointer" transform="translate(455 149) rotate(4)" fill="#9045fa"/></g>
    </g>
  </svg>`;
}
