/**
 * ③ の画面が使う「描画」と「作品の操作」の入り口。**差し替えるのはこのファイルだけ**。
 *
 * 本物（src/doc）とつなぐときは、一番下の export を消して、次をそのまま貼る（stub.ts は消してよい）:
 *
 *   import { newDoc as makeDoc, newLayer as makeLayer, newPage as makePage } from '../doc/model';
 *   import type { LayerOf } from '../doc/model';
 *   import type { LayerKind, Page } from '../doc/types';
 *   export { renderPage } from '../doc/render';
 *   export { measureText } from '../doc/text';
 *   export const newPage = (w?: number, h?: number): Page => makePage(w, h);
 *   export const newDoc = (page: Page = makePage()) => makeDoc('manual', '', { pages: [page] });
 *   export const newLayer = <K extends LayerKind>(kind: K, over: Partial<LayerOf<K>> = {}): LayerOf<K> => makeLayer(kind, { w: 1080, h: 1350 }, over);
 *
 * 画面が期待している形:
 *   renderPage(page, ctx, { scale, pages }): HTMLCanvasElement … bg: null は透明。pages は前後ペアの相手を探す範囲
 *   measureText(layer: TextLayer): { w: number; h: number }    … 文字が実際に使う大きさ（帯の余白込み）
 *   newDoc(page?) / newPage(w?, h?) / newLayer(kind, 上書きする値?) … id は毎回新しい
 */
export { renderPage, measureText, newDoc, newPage, newLayer } from './stub';
