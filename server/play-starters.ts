import type { Item } from '../src/types.ts';

// Real board items, created once per room. Players can edit, move or erase them.
export function playStarters(name: string): Item[] {
  if (name === 'Kittens MAXX') return [
    { type: 'note', id: 'crown', x: -490, y: -316, w: 188, h: 82, color: 'yellow', fs: 16, text: 'Draw a crown for your favorite!' },
    { type: 'image', id: 'party-kitten', x: 365, y: -316, w: 102, h: 102, blob: 'kitten-5' },
    { type: 'text', id: 'drag', x: 275, y: -288, w: 82, h: 24, text: 'Drag me', color: 'purple', fs: 19, runs: [{ at: 0, font: 'handwritten' }] },
    { type: 'stroke', id: 'arrow', x: 300, y: -270, w: 67, h: 35, size: 3, color: 'purple',
      points: [3,10, 18,23, 37,29, 60,19, 52,16, 60,19, 58,27] },
  ];
  return [
    { type: 'note', id: 'challenge', x: -480, y: -306, w: 202, h: 80, color: 'yellow', fs: 16, text: 'Winner draws the trophy 🏆' },
    { type: 'text', id: 'cheers', x: 285, y: 228, w: 200, h: 30, text: 'Go team O!', fs: 24, color: 'blue', runs: [{ at: 0, font: 'handwritten' }] },
    { type: 'stroke', id: 'cheer-line', x: 279, y: 259, w: 158, h: 20, size: 4, color: 'blue',
      points: [3,14, 43,8, 108,4, 149,7, 131,10, 76,15] },
  ];
}
