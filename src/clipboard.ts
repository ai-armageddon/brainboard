import { drawText } from './format';
import { validOp } from './ops';
import type { ColorKey, Item, TextRun } from './types';

const BOARD_TYPE = 'application/x-brainboard+json';
const LEGACY_MARK = 'brainboard/v1:';

export interface BoardClip { items: Item[]; id: string }

function blocks(items: Item[]) {
  const result: { text: string; runs?: TextRun[]; color?: ColorKey }[] = [];
  for (const item of items) {
    if (item.type === 'image' || item.type === 'stroke') continue;
    const text = item.type === 'edge' ? item.label : item.text;
    if (text) result.push({ text, runs: item.runs, color: item.type === 'text' ? item.color : undefined });
  }
  return result;
}

function plainText(parts: ReturnType<typeof blocks>) {
  return parts.map(b => b.text).join('\n');
}

/** Keep the old representation for selections with no text, such as drawings. */
export function clipboardText(items: Item[]) {
  return plainText(blocks(items)) || LEGACY_MARK + JSON.stringify(items);
}

export function writeSelection(data: DataTransfer, { items, id }: BoardClip) {
  const parts = blocks(items);
  const json = JSON.stringify(items);
  data.setData('text/plain', plainText(parts) || LEGACY_MARK + json);
  if (!parts.length) return;

  const palette = getComputedStyle(document.documentElement);
  const content = document.createElement('div');
  content.style.whiteSpace = 'pre-wrap';
  content.dataset.brainboardCopy = id;
  for (const part of parts) {
    const line = document.createElement('div');
    if (part.color && part.color !== 'ink') line.style.color = palette.getPropertyValue('--s-' + part.color);
    drawText(line, part.text, part.runs);
    content.append(line);
  }
  // Other apps don't have the board's color variables. Let their default ink follow their theme.
  for (const span of content.querySelectorAll<HTMLElement>('[data-text-color]')) {
    const color = span.dataset.textColor;
    span.style.color = color === 'ink' ? '' : palette.getPropertyValue('--s-' + color);
    delete span.dataset.textColor;
  }
  data.setData('text/html', content.outerHTML);
  try { data.setData(BOARD_TYPE, json); } catch { /* Some browsers only allow standard formats. */ }
}

export function readSelection(data: DataTransfer, local: BoardClip | null): Item[] | undefined {
  const text = data.getData('text/plain');
  const json = data.getData(BOARD_TYPE) || (text.startsWith(LEGACY_MARK) && text.slice(LEGACY_MARK.length));
  if (json) {
    try {
      const items = JSON.parse(json);
      if (Array.isArray(items) && items.length && items.every(item => validOp({ k: 'put', item }))) return items;
    } catch { /* A literal prefix or a damaged custom format can still be pasted as text. */ }
  }

  // The async clipboard API used by the Paste menu can strip custom types. Identify this
  // tab's exact copy without stashing board data in HTML or guessing from matching text.
  if (local && data.getData('text/html').includes(`data-brainboard-copy="${local.id}"`) &&
      text.replace(/\r\n/g, '\n') === clipboardText(local.items)) return local.items;
}
