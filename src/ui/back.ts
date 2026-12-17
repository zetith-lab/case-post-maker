import './back.css';
import { icon } from '../icons';

/**
 * 全画面で同じ位置・大きさの「戻る」ボタン（①シンプル・②アシスタント・③カスタム・設定）。
 * 見た目と位置は back.css の一か所だけで決める。x を true にすると「やめる」（✕）になる。
 */
export const backBtn = (o: { label?: string; attrs?: string; x?: boolean } = {}): string =>
  `<button class="bk" ${o.attrs ?? ''} aria-label="${o.label ?? (o.x ? 'やめる' : '戻る')}">${icon(o.x ? 'close' : 'back', 24)}</button>`;
