import { COLORS, FONTS, TEXT_HIGHLIGHT, type ColorKey, type FontKey, type TextRun } from './types';
import { linkUrl, textSpans } from './text-runs';

export type TextStyle = Omit<TextRun, 'at'>;
export const sameStyle = (a: TextStyle, b: TextStyle) =>
  a.color === b.color && a.bold === b.bold && a.underline === b.underline && a.highlight === b.highlight && a.sizeScale === b.sizeScale && a.font === b.font && a.href === b.href;

export function appendStyle(runs: TextRun[], at: number, style: TextStyle) {
  if (!sameStyle(runs.at(-1) ?? {}, style)) runs.push({ at, ...style });
}

const fontName = (name: string) => name.split(',')[0].trim().replace(/["']/g, '').toLowerCase();
const fontKeys = new Map(Object.entries(FONTS).map(([id, [, stack]]) => [fontName(stack), id as FontKey]));

/** Read only the inline styles and links Brainboard supports. No editor HTML is stored. */
export function readEditor(root: HTMLElement, visitText?: (node: Text, offset: number) => void) {
  const runs: TextRun[] = [];
  if (!visitText && !root.childElementCount) return { text: root.textContent.replace(/\n+$/, ''), runs };
  let text = '', baseSize = 0;
  function walk(node: Node, style: TextStyle) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) {
        visitText?.(node as Text, text.length);
        appendStyle(runs, text.length, style);
        text += node.nodeValue;
      }
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === 'BR') {
      if (node.nextSibling || node.previousSibling) text += '\n';
      return;
    }
    const next = { ...style };
    const color = node.dataset.textColor as ColorKey | undefined;
    if (color && COLORS.includes(color)) next.color = color;
    if (node.tagName === 'A') next.href = linkUrl(node.getAttribute('href'));
    const background = node.style.backgroundColor;
    if (background) next.highlight = background === TEXT_HIGHLIGHT || undefined;
    if (node !== root && (node.style.fontSize || node.matches('font[size]'))) {
      baseSize ||= parseFloat(getComputedStyle(root).fontSize);
      const scale = Number((parseFloat(getComputedStyle(node).fontSize) / baseSize).toFixed(6));
      next.sizeScale = Number.isFinite(scale) && scale > 0 && scale !== 1 ? scale : undefined;
    }
    const weight = node.style.fontWeight;
    if (weight) next.bold = weight === 'bold' || Number(weight) >= 600 || undefined;
    else if (node.matches('b,strong')) next.bold = true;
    if (node.matches('u') || node.style.textDecoration.includes('underline')) next.underline = true;
    const face = node.getAttribute('face') || node.style.fontFamily;
    if (face) next.font = fontKeys.get(fontName(face));
    let afterBlock = false;
    for (const child of node.childNodes) {
      const block = child instanceof HTMLElement && child.matches('div,p');
      if (child.previousSibling && (block || afterBlock)) text += '\n';
      walk(child, next);
      afterBlock = block;
    }
  }
  walk(root, {});
  text = text.replace(/\n+$/, '');
  while (runs.length && runs.at(-1)!.at >= text.length) runs.pop();
  return { text, runs };
}

const drawn = new WeakMap<HTMLElement, { text: string; runs?: TextRun[] }>();

export function textLink(href: string) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

export function drawText(root: HTMLElement, text: string, runs?: TextRun[]) {
  const prev = drawn.get(root);
  if (prev?.text === text && prev.runs === runs) return;
  drawn.set(root, { text, runs });
  if (!Array.isArray(runs) || !runs.length) {
    root.textContent = text;
    return;
  }
  const fragment = document.createDocumentFragment();
  let anchor: HTMLAnchorElement | undefined;
  for (const { style: run, start, end } of textSpans(text, runs)) {
    let node: Node = document.createTextNode(text.slice(start, end));
    const wrap = (tag: string) => { const el = document.createElement(tag); el.append(node); node = el; return el; };
    if (run.color && COLORS.includes(run.color)) {
      const span = wrap('span');
      span.dataset.textColor = run.color;
      span.style.color = run.color === 'ink' ? 'var(--text-ink)' : `var(--s-${run.color})`;
    }
    if (run.bold) wrap('b');
    if (run.underline) wrap('u');
    if (run.sizeScale && Number.isFinite(run.sizeScale) && run.sizeScale > 0) wrap('span').style.fontSize = `${run.sizeScale}em`;
    if (run.highlight) wrap('span').style.backgroundColor = TEXT_HIGHLIGHT;
    if (run.font && Object.hasOwn(FONTS, run.font)) wrap('font').setAttribute('face', FONTS[run.font][1]);
    const href = linkUrl(run.href);
    if (href) {
      if (anchor?.href !== href) {
        anchor = textLink(href);
        fragment.append(anchor);
      }
      anchor.append(node);
    } else {
      anchor = undefined;
      fragment.append(node);
    }
  }
  root.replaceChildren(fragment);
}

/** Preserve the selected characters, even when the range crosses links, styles or paragraph breaks. */
export function formatEditorRange(root: HTMLElement, changeStyle: (style: TextStyle) => TextStyle) {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return false;
  let first = Infinity, last = -1;
  const { text, runs } = readEditor(root, (node, at) => {
    if (!range.intersectsNode(node)) return;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    if (to > from) { first = Math.min(first, at + from); last = Math.max(last, at + to); }
  });
  if (first >= last) return true;
  const formatted: TextRun[] = [];
  for (const { style: { at, ...style }, start, end } of textSpans(text, runs)) {
    const from = Math.max(first, start), to = Math.min(last, end);
    if (from >= to) { appendStyle(formatted, start, style); continue; }
    if (start < from) appendStyle(formatted, start, style);
    appendStyle(formatted, from, changeStyle(style));
    if (to < end) appendStyle(formatted, to, style);
  }
  const replacement = document.createElement('div');
  drawText(replacement, text, formatted);
  const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  const original = range.cloneRange();
  range.selectNodeContents(root);
  selection.removeAllRanges();
  selection.addRange(range);
  // A single native edit keeps Cmd/Ctrl+Z working inside the editor.
  if (!document.execCommand('insertHTML', false, replacement.innerHTML)) {
    selection.removeAllRanges();
    selection.addRange(original);
    return true;
  }
  const restored = document.createRange();
  readEditor(root, (node, at) => {
    if (first >= at && first < at + node.length) restored.setStart(node, first - at);
    if (last > at && last <= at + node.length) restored.setEnd(node, last - at);
  });
  if (root.contains(restored.commonAncestorContainer)) {
    selection.setBaseAndExtent(
      backward ? restored.endContainer : restored.startContainer, backward ? restored.endOffset : restored.startOffset,
      backward ? restored.startContainer : restored.endContainer, backward ? restored.startOffset : restored.endOffset,
    );
  }
  return true;
}

function* selectedTextNodes(range: Range) {
  const common = range.commonAncestorContainer;
  const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
  for (let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent && range.intersectsNode(node) &&
        !(node === range.startContainer && range.startOffset === node.textContent.length) &&
        !(node === range.endContainer && range.endOffset === 0)) yield node;
  }
}

/** Mixed foreground colors have no single active swatch. */
export function selectedTextColor(root: HTMLElement, fallback: ColorKey): ColorKey | null {
  const sel = getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  let common: ColorKey | undefined;
  for (const node of selectedTextNodes(range)) {
    const el = node.parentElement;
    const run = el?.closest<HTMLElement>('[data-text-color]');
    const color = (run?.dataset.textColor as ColorKey | undefined) ?? (el?.closest('a[href]') ? 'blue' : fallback);
    if (common !== undefined && common !== color) return null;
    common = color;
  }
  return common ?? null;
}

export function selectionHighlighted() {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return document.queryCommandValue('backColor') === TEXT_HIGHLIGHT;
  let found = false;
  for (const node of selectedTextNodes(selection.getRangeAt(0))) {
    let el = node.parentElement;
    while (el && !el.classList.contains('txt') && !el.style.backgroundColor) el = el.parentElement;
    if (el?.style.backgroundColor !== TEXT_HIGHLIGHT) return false;
    found = true;
  }
  return found;
}

export function editorFont(): FontKey {
  return fontKeys.get(fontName(document.queryCommandValue('fontName') || '')) ?? 'geist';
}

export function forgetDrawnText(root: HTMLElement) { drawn.delete(root); }
