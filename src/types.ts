export type ColorKey = 'ink' | 'black' | 'white' | 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple';
export const COLORS: ColorKey[] = ['ink', 'black', 'white', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];

export type ShapeKind = 'ellipse' | 'pill' | 'rect' | 'diamond';
export const SHAPES: ShapeKind[] = ['ellipse', 'pill', 'rect', 'diamond'];

export type Tool =
  | 'select' | 'hand' | 'zoom' | 'zoom-box' | 'pen' | 'eraser'
  | 'note' | 'text' | 'ellipse' | 'rect' | 'diamond' | 'connect';

export const isCameraTool = (tool: Tool) => tool === 'hand' || tool === 'zoom' || tool === 'zoom-box';

export interface Box { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }
export interface Camera { x: number; y: number; z: number }

interface Base extends Box { id: string; groupId?: string }

export const TEXT_HIGHLIGHT = 'rgba(255, 214, 0, 0.44)';

/** Sparse formatting changes at UTF-16 offsets in the item's plain text. */
export interface TextRun { at: number; color?: ColorKey; bold?: true; underline?: true; highlight?: true; sizeScale?: number; font?: FontKey; href?: string }
export interface FormattedText { runs?: TextRun[] }
export const FONTS = {
  geist: ['Geist', '"Geist Variable", "Helvetica Neue", Arial, sans-serif'],
  mono: ['Geist Mono', '"Geist Mono Variable", Menlo, Consolas, monospace'],
  georgia: ['Georgia', 'Georgia, "DejaVu Serif", serif'],
  palatino: ['Palatino', 'Palatino, "Palatino Linotype", "Book Antiqua", serif'],
  times: ['Times', '"Times New Roman", Times, serif'],
  trebuchet: ['Trebuchet', '"Trebuchet MS", "Lucida Sans", sans-serif'],
  verdana: ['Verdana', 'Verdana, Geneva, sans-serif'],
  gill: ['Gill Sans', '"Gill Sans", Candara, sans-serif'],
  courier: ['Courier', '"Courier New", Courier, monospace'],
  handwritten: ['Handwritten', '"Bradley Hand", "Segoe Print", "Comic Sans MS", cursive'],
} as const;
export type FontKey = keyof typeof FONTS;

export interface NoteItem extends Base, FormattedText { type: 'note'; text: string; color: ColorKey; fs: number }
export interface TextItem extends Base, FormattedText { type: 'text'; text: string; color: ColorKey; fs: number; boxed?: true }
export interface ShapeItem extends Base, FormattedText { type: 'shape'; shape: ShapeKind; text: string; color: ColorKey; fs: number }
/** `round` is the corner radius as a share of the shorter side: 0 square, 0.5 fully rounded. */
export interface ImageItem extends Base {
  type: 'image'; blob: string; round?: number;
  /** Original page width in PDF points, before fitting the sheet onto the board. */
  pdfPage?: { width: number };
}
export const CORNERS = { square: 0, soft: 0.06, round: 0.16, full: 0.5 } as const;
export type CornerKey = keyof typeof CORNERS;
export const cornerRadius = (it: ImageItem) => Math.max(0, Math.min(0.5, it.round ?? 0)) * Math.min(it.w, it.h);
/** Local x/y pairs. Drawn ink has a centerline; clipped ink has closed outline rings (including holes). */
export interface StrokeItem extends Base { type: 'stroke'; points: number[]; color: ColorKey; size: number; outline?: number[][] }

export const ARROW_SIZES = ['small', 'medium', 'large'] as const;
export type ArrowSize = typeof ARROW_SIZES[number];

export interface EdgeItem extends FormattedText {
  id: string; type: 'edge';
  from: string; to: string;
  label: string; color: ColorKey;
  fs: number; sw: number;
  arrowSize?: ArrowSize;
  bothEnds?: true;
  glow?: true;
}

export type TextualItem = NoteItem | TextItem | ShapeItem;
export type NodeItem = TextualItem | ImageItem | StrokeItem;
export type Item = NodeItem | EdgeItem;

export function edgeConnects(it: Item, from: string, to: string): it is EdgeItem {
  return it.type === 'edge' && ((it.from === from && it.to === to) ||
    (it.bothEnds === true && it.from === to && it.to === from));
}
