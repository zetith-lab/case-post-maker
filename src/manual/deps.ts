/**
 * ③ の画面が使う「描画」と「作品の操作」の入り口。**差し替えるのはこのファイルだけ**。
 *
 * 本物（src/doc/render.ts・src/doc/model.ts）ができたら、下の行を次のように書き換える:
 *   export { renderPage } from '../doc/render';
 *   export { newDoc, newPage, newLayer } from '../doc/model';
 *   export { measureText } from '../doc/text';   // 無ければ stub のままでも動く
 *
 * 画面が期待している形:
 *   renderPage(page, ctx, opt?): HTMLCanvasElement          … bg: null は透明
 *   measureText(layer: TextLayer): { w: number; h: number } … 文字が実際に使う大きさ（帯の余白込み）
 *   newDoc(page?: Page): Doc
 *   newPage(w?: number, h?: number): Page
 *   newLayer(kind, 上書きする値?): Layer                     … id は毎回新しい
 */
export { renderPage, measureText, newDoc, newPage, newLayer } from './stub';
