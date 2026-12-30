/** 時期ラベルの言葉・文字の種類・ロゴ・写真を枠に置く計算（シンプル・カスタム・調整画面で使う） */
import type { Angle } from './classify';
import {
  colorPlan,
  sideMatrix,
  mul,
  type Layout,
  type Mat,
  type Part,
  type PairState,
  type Side,
  POST_FIT,
  type Fit,
} from './render';

export type Place = 'tl' | 'tr' | 'bl' | 'br' | 'c' | 'bc' | 'seam' | 'tile';
/** 表記の言葉づかい */
export type LabelWord = string;
/** 自分で足した時期ラベルの言葉（端末ごとに保存）。after は期間なし、afterP は {p}（6ヶ月など）入り */
export interface CustomWord {
  id: string;
  name: string;
  before: string;
  after: string;
  afterP: string;
}
const CWKEY = 'aligne-label-words-v1';
export const customWords: CustomWord[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(CWKEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
})();

export const FONTS = [
  { id: 'serif', label: '明朝', css: '"Times New Roman", "Hiragino Mincho ProN", serif' },
  { id: 'sans', label: 'ゴシック', css: '"Helvetica Neue", "Hiragino Sans", sans-serif' },
];
export const COLORS = ['#ffffff', '#e5b567', '#111111', '#c9a77c', '#8a8f98'];

// ---------- 表記の言葉 ----------
/** 経過の略号（6M・2W・1week・JustAfter など）→ 日本語（6ヶ月・2週間・直後）。分からなければ null */
function periodJa(code: string): string | null {
  const t = code.replace(/[\s_]/g, '').toUpperCase();
  if (!t) return null;
  if (/^JUSTAFTER$|^直後$|^\(直下\)$/.test(t)) return '直後';
  const m = t.match(/^(\d+(?:\.\d+)?)(D|DAY|DAYS|W|WK|WEEK|WEEKS|M|MO|MONTH|MONTHS|Y|YEAR|YEARS)$/);
  if (!m) return null;
  const u = m[2][0];
  return `${m[1]}${u === 'D' ? '日' : u === 'W' ? '週間' : u === 'M' ? 'ヶ月' : '年'}`;
}
/** 表記（BEFORE・AFTER 6M・JUST AFTER・3M など）を、選んだ言葉づかいに直す。自由に書いた文字はそのまま */
export function wordOf(w: LabelWord, label: string): string {
  if (w === 'en' || !label) return label;
  const t = label.trim();
  const cw = customWords.find((x) => x.id === w);
  if (cw) {
    if (/^before$/i.test(t)) return cw.before;
    const m = t.match(/^after\s*(.*)$/i);
    const ja = periodJa(m ? m[1] : t);
    if (!m && ja === null) return label;
    return ja ? cw.afterP.replace('{p}', ja) : cw.after;
  }
  if (/^before$/i.test(t)) return w === 'enja' ? 'BEFORE' : w === 'sejutsu' ? '施術前' : '術前';
  const m = t.match(/^after\s*(.*)$/i);
  const ja = periodJa(m ? m[1] : t);
  if (!m && ja === null) return label;
  if (w === 'sejutsu') return '施術後';
  if (!ja) return w === 'enja' ? 'AFTER' : '術後';
  if (ja === '直後') return w === 'enja' ? 'AFTER（術直後）' : '術直後';
  return w === 'enja' ? `AFTER（術後${ja}）` : w === 'ja' ? `術後${ja}` : ja;
}

// ---------- ロゴ（アプリに同梱。色はここで塗る） ----------
export interface LogoShape {
  id: string;
  label: string;
  file: string;
  tint: boolean;
  /** 自分で入れたロゴ（PNG の data URL。この端末にだけ保存） */
  data?: string;
}
export const LOGO_SHAPES: LogoShape[] = [
  { id: 'yoko', label: '横組み', file: 'logo-yoko.png', tint: true },
  { id: 'tate1', label: '縦組み 1行', file: 'logo-tate1.png', tint: true },
  { id: 'tate3', label: '縦組み 3行', file: 'logo-tate3.png', tint: true },
  { id: 'text', label: '文字だけ', file: 'logo-text.png', tint: true },
  { id: 'mark', label: 'マークだけ', file: 'logo-mark.png', tint: true },
  { id: 'brand', label: 'ブランド色', file: 'logo-brand.png', tint: false },
];
const ULKEY = 'aligne-custom-logos-v1';
const saveUserLogos = () => {
  try {
    localStorage.setItem(ULKEY, JSON.stringify(LOGO_SHAPES.filter((s) => s.data)));
    return true;
  } catch {
    return false;
  }
};
try {
  const v = JSON.parse(localStorage.getItem(ULKEY) || '[]');
  if (Array.isArray(v)) for (const s of v) if (s?.id && s.data && !LOGO_SHAPES.some((x) => x.id === s.id)) LOGO_SHAPES.push(s);
} catch {
  /* 読めなければ組み込みだけ */
}
/** 端末の画像（PNG/SVG など）を、長辺 600px の PNG にしてロゴに加える。保存できなければ null */
export async function addUserLogo(file: File, label: string, tint: boolean): Promise<LogoShape | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('画像を読めません'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 600;
    const h0 = img.naturalHeight || 600;
    const k = /svg/i.test(file.type) ? 600 / Math.max(w0, h0) : Math.min(1, 600 / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * k));
    c.height = Math.max(1, Math.round(h0 * k));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const s: LogoShape = { id: 'u' + Math.random().toString(36).slice(2, 8), label: label || file.name.replace(/\.[^.]+$/, ''), file: '', tint, data: c.toDataURL('image/png') };
    LOGO_SHAPES.push(s);
    if (!saveUserLogos()) {
      LOGO_SHAPES.pop();
      return null;
    }
    return s;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export function removeUserLogo(id: string) {
  const i = LOGO_SHAPES.findIndex((s) => s.id === id && s.data);
  if (i < 0) return;
  LOGO_SHAPES.splice(i, 1);
  logoCache.delete(id);
  saveUserLogos();
}
const logoCache = new Map<string, Promise<HTMLImageElement | null>>();
/** ロゴ画像を読む。まだアプリに入っていなければ null */
export function loadLogo(base: string, id: string): Promise<HTMLImageElement | null> {
  let p = logoCache.get(id);
  if (!p) {
    const s = LOGO_SHAPES.find((x) => x.id === id);
    p = !s
      ? Promise.resolve(null)
      : new Promise((res) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = () => res(null);
          img.src = s.data ?? `${base}logos/${s.file}`;
        });
    logoCache.set(id, p);
  }
  return p;
}

// ---------- 合成 ----------

/** 顔を置く範囲と大きさ（y = 上端、h = 高さ。写真の範囲の高さに対する比） */
export type Win = { y: number; h: number; fit?: Fit };
/** 縦長の枠は表紙の配置ルール（lr）、横長・正方形は上下並びのルール（tb） */
export const ruleOf = (w: number, h: number): Layout => (w / h < 0.9 ? 'lr' : 'tb');

/**
 * cells[0] の顔に重ねる形で、i 番目の写真の変換（手での調整は写真ごとに独立）。part があればその部位に寄る。
 * win があれば、マスの中のその範囲（高さに対する比）を 1 マスとみなして顔を置く（帯に隠れない所に収める）
 */
export function cellMatrix(cells: Side[], i: number, angle: Angle, rule: Layout, CW: number, CH: number, part?: Part | null, win?: Win | null): Mat {
  const p: PairState = { angle, before: cells[0], after: cells[i], part };
  const which = i === 0 ? 'before' : 'after';
  if (!win) return sideMatrix(p, which, rule, CW, CH, undefined, cells);
  return mul([1, 0, 0, 1, 0, win.y * CH], sideMatrix(p, which, rule, CW, win.h * CH, undefined, cells, win.fit ?? POST_FIT));
}
/** cells[0] を基準にした色合わせ（2枚のときは暗い方を、3枚以上は基準以外を基準へ） */
export function cellXfer(cells: Side[], i: number, strength: number) {
  if (cells.length < 2) return null;
  if (i === 0) return cells.length === 2 ? colorPlan(cells[0].shot.a, cells[1].shot.a, strength).before : null;
  return colorPlan(cells[0].shot.a, cells[i].shot.a, strength).after;
}
