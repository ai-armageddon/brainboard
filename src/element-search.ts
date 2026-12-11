import type { Item } from './types.ts';

export function matchElement(item: Item, words: string[]): string | null {
  const kind = item.type === 'shape' ? item.shape + ' shape' : item.type;
  const text = item.type === 'edge' ? item.label : 'text' in item ? item.text : '';
  const line = text.replace(/\s+/g, ' ').trim();
  const lower = line.toLowerCase();
  const searchable = kind + ' ' + lower;
  if (!words.every(word => searchable.includes(word))) return null;
  const first = words.find(word => lower.includes(word));
  const start = first ? Math.max(0, lower.indexOf(first) - 30) : 0;
  return line ? (start ? '…' : '') + line.slice(start, start + 120) + (line.length > start + 120 ? '…' : '') : kind;
}
