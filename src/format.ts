import { FONTS, TEXT_HIGHLIGHT, type FontKey, type TextRun } from './types';
import { linkUrl, textSpans } from './text-runs';

export type TextStyle = Omit<TextRun, 'at'>;
export const sameStyle = (a: TextStyle, b: TextStyle) =>
  a.bold === b.bold && a.underline === b.underline && a.highlight === b.highlight && a.font === b.font && a.href === b.href;

export function appendStyle(runs: TextRun[], at: number, style: TextStyle) {
  if (!sameStyle(runs.at(-1) ?? {}, style)) runs.push({ at, ...style });
}

const fontName = (name: string) => name.split(',')[0].trim().replace(/["']/g, '').toLowerCase();
const fontKeys = new Map(Object.entries(FONTS).map(([id, [, stack]]) => [fontName(stack), id as FontKey]));

/** Read only the inline styles and links Brainboard supports. No editor HTML is stored. */
export function readEditor(root: HTMLElement) {
  const runs: TextRun[] = [];
  if (!root.childElementCount) return { text: root.textContent.replace(/\n+$/, ''), runs };
  let text = '';
  function walk(node: Node, style: TextStyle) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) {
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
    if (node.tagName === 'A') next.href = linkUrl(node.getAttribute('href'));
    const background = node.style.backgroundColor;
    if (background) next.highlight = background === TEXT_HIGHLIGHT || undefined;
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
    if (run.bold) wrap('b');
    if (run.underline) wrap('u');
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

/** A selection can cross several linked or bold spans with the same highlight. */
export function selectionHighlighted() {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return document.queryCommandValue('backColor') === TEXT_HIGHLIGHT;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
  let found = false;
  for (let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent || !range.intersectsNode(node) ||
        (node === range.startContainer && range.startOffset === node.textContent.length) ||
        (node === range.endContainer && range.endOffset === 0)) continue;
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
