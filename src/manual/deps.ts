/** ③ の画面が使う「描画」と「作品の操作」の入り口（本物は src/doc） */
import { newDoc as makeDoc, newLayer as makeLayer, newPage as makePage } from '../doc/model';
import type { LayerOf } from '../doc/model';
import type { LayerKind, Page } from '../doc/types';

export { clearRenderCache, renderPage } from '../doc/render';
export { measureText } from '../doc/text';
export const newPage = (w?: number, h?: number): Page => makePage(w, h);
export const newDoc = (page: Page = makePage()) => makeDoc('manual', '', { pages: [page] });
export const newLayer = <K extends LayerKind>(kind: K, over: Partial<LayerOf<K>> = {}): LayerOf<K> => makeLayer(kind, { w: 1080, h: 1350 }, over);
