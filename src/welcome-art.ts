import { markGlyph } from './intro';

// Two folds of the same surface. Interpolate the paths so that the fine lines
// follow the material, including through the twist under the mark.
function strands(start: number[], end: number[], count: number) {
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    const points = start.map((v, j) => (v + t * (end[j] - v)).toFixed(1));
    return `M${points.slice(0, 2).join(' ')}C${points.slice(2).join(' ')}`;
  }).join('');
}

// Move successive control points out of phase, so a crest travels through
// the strands. Generate the poses once and let CSS interpolate between them.
function ribbon(upper: number[], lower: number[], count: number) {
  const poses = Array.from({ length: 8 }, (_, step) => {
    function bend(points: number[]) {
      const moved = points.slice();
      // Each cubic anchor has a handle on either side. Move both along the
      // tangent of the same wave so bends stay smooth at the joins.
      const rate = 2 * Math.PI / 560;
      for (let anchor = 0; anchor < points.length; anchor += 6) {
        const phase = step * Math.PI / 4 - points[anchor] * rate;
        const sin = Math.sin(phase), cos = Math.cos(phase);
        for (let i = Math.max(0, anchor - 2); i <= anchor + 2 && i < points.length; i += 2) {
          const offset = (points[i] - points[anchor]) * rate;
          moved[i] += 17 * (cos + offset * sin);
          moved[i + 1] += 19 * (sin - offset * cos);
        }
      }
      return moved;
    }
    return `--wave-${step}:path('${strands(bend(upper), bend(lower), count)}')`;
  });
  return `d="${strands(upper, lower, count)}" style="${poses.join(';')}"`;
}

export function welcomeArt() {
  const upper = [4, 137, 111, 137, 123, -35, 252, 63, 341, 132, 403, 188, 505, 103, 565, 53, 599, 49, 676, 76];
  const lower = [4, 165, 96, 132, 170, 98, 252, 100, 390, 104, 403, 4, 505, 51, 593, 92, 613, 164, 676, 123];
  return `<svg class="welcome-flow" viewBox="0 0 680 192" fill="none" focusable="false">
  <defs>
    <linearGradient id="flow-color" x1="0" x2="1">
      <stop stop-color="#779cfc" stop-opacity="0"/><stop offset=".13" stop-color="#315fff"/>
      <stop offset=".32" stop-color="#1f4bff"/><stop offset=".5" stop-color="#786eef"/>
      <stop offset=".64" stop-color="#f84934"/><stop offset=".81" stop-color="#ff8f2b"/>
      <stop offset="1" stop-color="#ffae70" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="flow-fold" x1="0" x2=".98" y1=".45" y2=".55">
      <stop stop-color="#b2d9ff" stop-opacity="0"/><stop offset=".21" stop-color="#789bff"/>
      <stop offset=".34" stop-color="#2147ff"/><stop offset=".47" stop-color="#10133f"/>
      <stop offset=".59" stop-color="#ef3a2c"/><stop offset=".73" stop-color="#ff982f"/>
      <stop offset=".9" stop-color="#fff0dc" stop-opacity=".18"/><stop offset="1" stop-color="#fff0dc" stop-opacity="0"/>
    </linearGradient>
    <filter id="flow-grain" x="-20%" y="-45%" width="140%" height="190%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="11" result="soft"/>
      <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="2" stitchTiles="stitch" result="noise"/>
      <feColorMatrix in="noise" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  2.7 0 0 0 -0.4" result="grain"/>
      <feComposite in="soft" in2="grain" operator="in"/>
    </filter>
  </defs>
  <g class="flow-wash" filter="url(#flow-grain)">
    <path stroke="url(#flow-fold)" stroke-width="65" d="M10 143C132 143 133 18 246 79S405 153 488 90S612 66 676 115"/>
    <path stroke="url(#flow-color)" stroke-width="29" d="M30 134C145 134 148 5 252 63S403 205 505 103S609 70 675 84"/>
  </g>
  <path class="flow-lines" stroke="url(#flow-color)" stroke-width=".95" ${ribbon(upper, lower, 31)}/>
  <path class="flow-thread" stroke="url(#flow-fold)" stroke-width=".75"
    ${ribbon([4,66,102,34,120,179,227,146,343,112,413,25,502,113,573,184,605,98,676,85],
             [4,104,98,93,124,186,227,131,352,64,414,61,502,135,574,195,620,119,676,111], 11)}/>
  </svg>
  <div class="welcome-mark"><div><svg viewBox="0 0 32 32" focusable="false">${markGlyph('currentColor')}</svg></div></div>`;
}
