/** 写真の上に置く説明（白い帯の文字）と、指し示す線の組。カスタムの「説明と線」と守屋先生モードで使う */
import { newLayer } from './model';
import { measureText } from './text';
import type { Page, ShapeLayer, TextLayer } from './types';

/** 文字の箱を中身の高さに合わせる */
export const tight = (l: TextLayer): TextLayer => ({ ...l, h: Math.max(l.size, measureText(l).h) });

/** (x, y) は文字の箱の左上。s はページの大きさの倍率、up は線を上へ伸ばす */
export function noteLayers(p: Pick<Page, 'w' | 'h'>, text: string, x: number, y: number, s = 1, line = '#ffffff', up = false): [TextLayer, ShapeLayer] {
  const t = tight(newLayer('text', p, { text, x, y, w: 280 * s, h: 50 * s, size: 28 * s, weight: 500, align: 'center', color: '#111111', lineHeight: 1.3, band: { color: '#ffffff', padding: 8 * s, radius: 4 * s } }));
  const w = 110 * s, h = 24 * s;
  const cy = up ? t.y - w * 0.42 : t.y + t.h + w * 0.42;
  return [t, newLayer('shape', p, { shape: 'line', fill: null, stroke: { width: Math.max(2, 4 * s), color: line }, w, h, x: t.x + t.w / 2 - w / 2, y: cy - h / 2, rot: up ? -55 : 55 })];
}
