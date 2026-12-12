// Draw the same 1200 × 630 card for the homepage, owner preview and shared links.
// All artwork, fonts and optional JPEGs are local. No browser or network request is involved.
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { Resvg } from '@resvg/resvg-js';
import { readFileSync } from 'node:fs';
import { introArt, markGlyph } from '../src/intro.ts';
import { JPEG_PREFIX, PICTURE_PRESETS } from '../src/profile-picture.ts';

export interface Card {
  title: string;
  dark: boolean;
  cover: string;
  name: string;
  picture: string;
}

const FONT = 'BrainboardGeist';
const file = new URL('../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', import.meta.url);
GlobalFonts.register(readFileSync(file), FONT);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function font(ctx: SKRSContext2D, size: number, weight: number, spacing: number) {
  ctx.font = `${weight} ${size}px ${FONT}, sans-serif`;
  ctx.letterSpacing = spacing + 'px';
}

const assets = new Map<string, ReturnType<typeof loadImage>>();
function artwork(key: string, svg: string, width: number) {
  if (!assets.has(key)) {
    const image = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
    assets.set(key, loadImage(image.asPng()));
  }
  return assets.get(key)!;
}

async function background(ctx: SKRSContext2D, dark: boolean) {
  const ink = dark ? '#fafafa' : '#12121a';
  const paper = dark ? '#101015' : '#fafafa';
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 1200, 630);
  ctx.fillStyle = ink;
  for (let x = 0; x < 1200; x += 32) for (let y = 0; y < 630; y += 32) {
    const radius = Math.hypot((x - 600) / 580, (y - 315) / 375);
    ctx.globalAlpha = Math.max(0, Math.min(1, (radius - .5) * 2)) * (dark ? .21 : .14);
    ctx.beginPath();
    ctx.arc(x + 8, y + 10, 1.55, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  const logo = await artwork('logo' + dark, `<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
    <rect width="32" height="32" rx="2" fill="${ink}"/>${markGlyph(paper)}</svg>`, 90);
  ctx.drawImage(logo, 480, 43, 44, 44);
  font(ctx, 36, 660, -1.7);
  ctx.fillText('brain', 537, 78);
  const split = 537 + ctx.measureText('brain').width;
  font(ctx, 36, 380, -1.7);
  ctx.fillText('board', split, 78);
  ctx.textAlign = 'center';
  return ink;
}

// Prefer whole words. For long unbroken titles, wrap only at a grapheme boundary.
function heading(ctx: SKRSContext2D, text: string) {
  const parts = Array.from(graphemes.segment(text), p => p.segment);
  const width = (s: string) => ctx.measureText(s).width;
  for (let size = 78; size >= 26; size -= 2) {
    font(ctx, size, 620, -size * .05);
    if (width(text) <= 1060) return ctx.fillText(text, 600, 462);
    if (size > 60) continue;
    const middle = Math.floor(parts.length / 2);
    const fits = (index: number) => {
      const a = parts.slice(0, index).join('').trim(), b = parts.slice(index).join('').trim();
      if (!a || !b || width(a) > 1060 || width(b) > 1060) return false;
      ctx.fillText(a, 600, 438 - size * .22);
      ctx.fillText(b, 600, 438 + size * .85);
      return true;
    };
    for (let i = 0; i <= middle; i++) {
      for (const j of [middle - i, middle + i]) if (parts[j] === ' ' && fits(j)) return;
    }
    if (fits(middle)) return;
  }
  ctx.fillText(text, 600, 447, 1050);
}

async function jpeg(data: string) {
  if (!data.startsWith(JPEG_PREFIX)) return null;
  return loadImage(Buffer.from(data.slice(JPEG_PREFIX.length), 'base64')).catch(() => null);
}

async function author(ctx: SKRSContext2D, name: string, picture: string) {
  font(ctx, 30, 480, -.75);
  const label = 'Shared by ' + name;
  const width = Math.min(ctx.measureText(label).width, 920);
  const x = 600 - width / 2 - 22, y = 544;
  ctx.fillText(label, 637, y + 10, 920);
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 29, 0, 2 * Math.PI);
  ctx.clip();
  const photo = await jpeg(picture);
  if (photo) ctx.drawImage(photo, x - 29, y - 29, 58, 58);
  else {
    const preset = PICTURE_PRESETS.find(p => p.id === picture);
    const initials = name.split(/\s+/).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase();
    ctx.fillStyle = preset ? '#e6e5ff' : '#6056db';
    ctx.fillRect(x - 30, y - 30, 60, 60);
    ctx.fillStyle = 'white';
    font(ctx, preset ? 36 : 22, 620, -.4);
    ctx.fillText(preset?.face ?? initials, x, y + (preset ? 12 : 8), 48);
  }
  ctx.restore();
}

export async function previewImage(card?: Card): Promise<Buffer> {
  const ctx = createCanvas(1200, 630).getContext('2d');
  const dark = card?.dark ?? false;
  const ink = await background(ctx, dark);
  const cover = await jpeg(card?.cover ?? '');
  ctx.save();
  ctx.shadowColor = dark ? '#0006' : '#332c8426';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 14;
  if (cover) {
    const scale = Math.min(900 / cover.width, 254 / cover.height);
    const w = cover.width * scale, h = cover.height * scale;
    ctx.drawImage(cover, 600 - w / 2, 243 - h / 2, w, h);
  } else {
    const gradient = ctx.createRadialGradient(600, 255, 10, 600, 255, 315);
    gradient.addColorStop(0, dark ? '#7f72ff50' : '#8683ff2a');
    gradient.addColorStop(1, '#7f72ff00');
    ctx.fillStyle = gradient;
    ctx.fillRect(270, 0, 660, 540);
    const art = await artwork('intro' + dark, introArt().replaceAll('currentColor', ink), 1380);
    ctx.drawImage(art, 255, 91, 690, 297);
  }
  ctx.restore();
  ctx.fillStyle = ink;
  heading(ctx, card?.title ?? 'Start anywhere');
  ctx.fillStyle = dark ? '#c6c6d0' : '#50505a';
  if (card?.name) await author(ctx, card.name, card.picture);
  else {
    font(ctx, 32, 430, -.75);
    ctx.fillText(card ? 'Shared whiteboard' : 'An infinite whiteboard for thinking together.', 600, 548);
  }
  return ctx.canvas.encode('png');
}
