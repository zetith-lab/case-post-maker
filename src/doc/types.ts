/**
 * 芯のデータの形（①・②・③ で共通）。
 *
 * - 作品（Doc）＝ ページの並び。1 ページ（Page）＝ レイヤー（Layer）の重なり（配列の先頭が一番下）。
 * - 型（CaseType）＝ 写真欄の位置と大きさが決まった作品のひな形。② は型を選ぶ → 写真欄に自動で写真を入れる → 書き出す。
 * - ③ は同じ作品を自由に直す。① や ② で作った作品を ③ で開いて続きができる。
 *
 * 座標はすべてページのピクセル（例: 1080×1350）。回転は度。
 * 写真そのものは作品に入れない。写真は shotId で参照し、描画するときに PhotoProvider から受け取る。
 * 医療広告ガイドライン: 写真の形は変えない。明るさ・色味（tone）は ③ だけで、使う人が選んだときだけ。前後ペアは同じ値。
 *
 * このファイルは分担の約束ごと。変えるときは統括（メインのセッション）に相談すること。
 */
import type { Analysis, Ellipse } from '../detect';
import type { Angle } from '../classify';

export const DOC_VERSION = 1;

/* ---------- レイヤー ---------- */

export type LayerKind = 'photo' | 'text' | 'shape' | 'image' | 'logo' | 'pen';

export interface LayerBase {
  id: string;
  kind: LayerKind;
  /** レイヤー一覧に出す名前（空なら種類と中身から作る） */
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 回転（度、中心まわり） */
  rot: number;
  /** 0〜1 */
  opacity: number;
  hidden?: boolean;
  locked?: boolean;
  /** まとめたレイヤーは同じ groupId を持つ */
  groupId?: string;
}

/** 写真欄の中での写真の動かし方（render.ts の Adjust と同じ意味。zoom 1 = 自動で合わせた大きさ） */
export interface PhotoAdjust {
  zoom: number;
  /** 写真欄の幅・高さに対する割合のずれ */
  dx: number;
  dy: number;
  rot: number;
}

/** 明るさ・色味（③ だけ。既定は全部 0 = なし）。-100〜100。前後ペア（同じ pairId）は必ず同じ値にする（医療広告ガイドライン） */
export interface Tone {
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
}
export const NO_TONE: Tone = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

export interface PhotoLabel {
  text: string;
  /** 'corner' = 左下などの角、'band' = 下の帯、'box' = 箱入り */
  style: 'corner' | 'band' | 'box';
  pos: 'tl' | 'tr' | 'bl' | 'br' | 'bc' | 'tc';
  /** ページの短い辺に対する % */
  size: number;
  color: string;
  bandColor?: string;
}

export interface PhotoLayer extends LayerBase {
  kind: 'photo';
  /** 入れた写真（なければ空の写真欄として描く） */
  shotId: string | null;
  /** 型から来た写真欄の役目 */
  role: 'before' | 'after' | 'single';
  /** 自動で写真を選ぶときの角度の希望 */
  angleHint?: Angle;
  /** 前後ペア。同じ pairId の before と after は顔の位置・大きさ・色をそろえ、「前後を一緒に動かす」の対象になる */
  pairId?: string;
  /** 寄りの部位（render.ts の Part） */
  part?: 'eyes' | 'mouth' | 'nose' | 'chin' | null;
  adjust: PhotoAdjust;
  blurEyes: boolean;
  /**
   * 手で動かした目元ぼかしの位置（写真の解析の座標）。無ければ自動で見つけた目の位置。
   * shot はどの写真の上で動かしたか。写真が入れ替わっていたら使わない（別の写真の位置でぼかして、目が出てしまわないように）
   */
  blurs?: { shot: string; eyes: Ellipse[]; /** ぼかしを足した・消した写真。前後で数や順番が違うので、ペアの相手とは連動させない */ own?: true };
  /** 目元ぼかしの強さ 1〜10（ふちのなめらかさ）。無ければ 6 */
  blurStrength?: number;
  /**
   * 目ごとのぼかしの大きさ（自動の大きさに対する横・縦の倍率）。無ければ 1。
   * 今の写真に合う blurs があればそちらが優先で、これは写真を入れ替えたあとも大きさを引き継ぐために使う
   */
  blurScale?: { w: number; h: number }[];
  /** 背景を黒くする強さ 0〜100（0 = そのまま） */
  blackBg: number;
  /** 背景を透明にする（人物だけを切り抜く。シンプルの「背景を透明にする」） */
  clear?: boolean;
  /** 術前・術後の色をそろえる強さ 0〜1 */
  colorMatch: number;
  tone: Tone;
  label: PhotoLabel | null;
  /** 写真欄の角丸（px） */
  radius: number;
  border: { width: number; color: string } | null;
}

export interface TextLayer extends LayerBase {
  kind: 'text';
  text: string;
  /** 患者の情報から自動で入れた文字。テンプレートに保存するときは blank（見本の文字）に戻す */
  auto?: { key: 'procs' | 'other'; blank: string };
  font: string;
  /** px */
  size: number;
  color: string;
  weight: 400 | 500 | 700 | 900;
  align: 'left' | 'center' | 'right' | 'justify';
  vertical: boolean;
  /** 行の高さ（文字の大きさに対する倍率） */
  lineHeight: number;
  letterSpacing: number;
  /** 文字の後ろの帯。opacity は帯だけの濃さ（0〜1。なければ 1） */
  band: { color: string; padding: number; radius: number; opacity?: number } | null;
  /** 行頭の記号 */
  bullet: 'none' | 'check' | 'dot';
  /** 一部の行だけ色を変える（行番号 → 色） */
  lineColors?: Record<number, string>;
  /** 一部の行だけ大きさを変える（行番号 → size に対する倍率） */
  lineSizes?: Record<number, number>;
  stroke?: { width: number; color: string } | null;
}

export interface ShapeLayer extends LayerBase {
  kind: 'shape';
  shape: 'rect' | 'ellipse' | 'triangle' | 'line' | 'arrow' | 'chevron';
  fill: string | null;
  stroke: { width: number; color: string } | null;
  /** rect の角丸（px） */
  radius: number;
}

export interface ImageLayer extends LayerBase {
  kind: 'image';
  /** ImageStore のキー（data URL はストアの中に持つ） */
  src: string;
  clip: 'none' | 'circle' | 'rounded' | 'square';
  radius: number;
  border: { width: number; color: string } | null;
}

export interface LogoLayer extends LayerBase {
  kind: 'logo';
  /** finish.ts の LOGO_SHAPES の id（public/logos） */
  logoId: string;
  /** 色を変えられるロゴの色（無ければ白） */
  color?: string;
}

export type PenKind = 'ball' | 'pencil' | 'marker';
export type PenEnd = 'none' | 'arrow' | 'round' | 'bar';
/** ペンの設定。marker（蛍光ペン）は線種と端の形を使わない */
export interface PenStyle {
  pen: PenKind;
  color: string;
  /** 太さ（px） */
  width: number;
  /** 補正の強さ: 0 = 描いたまま、1 = 弱、2 = 中、3 = 強 */
  smooth: 0 | 1 | 2 | 3;
  dash: 'solid' | 'dash' | 'dot';
  start: PenEnd;
  end: PenEnd;
}
/** 手で描いた線 1 本、または曲線（arch）。補正は描くたびに計算する（src/doc/pen.ts） */
export interface PenLayer extends LayerBase, PenStyle {
  kind: 'pen';
  /** 描いたままの点。箱の幅・高さに対する割合を x, y, x, y … と並べたもの */
  pts: number[];
  /** 曲線。pts は始まり・頂点・終わりの 3 点で、その 3 点を通る弓なりの線にする（補正は使わない） */
  arch?: true;
}

export type Layer = PhotoLayer | TextLayer | ShapeLayer | ImageLayer | LogoLayer | PenLayer;

/* ---------- ページ・作品 ---------- */

export interface Page {
  id: string;
  w: number;
  h: number;
  /** 背景色（null = 透明） */
  bg: string | null;
  bgImage?: { src: string; fit: 'cover' | 'contain' } | null;
  layers: Layer[];
}

export type Mode = 'moriya' | 'assistant' | 'manual';

export interface Doc {
  v: typeof DOC_VERSION;
  id: string;
  name: string;
  pages: Page[];
  /** どこから作ったか */
  from: { mode: Mode; typeId?: string; clinicId?: string };
  /** 患者のフォルダ（この端末の中だけ。書き出す画像には入れない） */
  patientPath?: string;
  createdAt: string;
  updatedAt: string;
  /** 明るさ・色味を使ったときに一度だけ出す注意を出したか */
  toneWarned?: boolean;
}

/* ---------- 型 ---------- */

/** 書き出しの組み方 */
export type Arrangement =
  /** 写真欄を全部 1 枚の画像にする */
  | 'one'
  /** 写真欄ごとに別々のファイルにする（Canva の写真欄に 1 枚ずつ入れる） */
  | 'split';

export interface CaseTypeSlot {
  x: number;
  y: number;
  w: number;
  h: number;
  role: 'before' | 'after' | 'single';
  pairId?: string;
  angleHint?: Angle;
  /** 寄りの部位（部位アップの型） */
  part?: 'eyes' | 'mouth' | 'nose' | 'chin' | null;
}

export interface CaseType {
  id: string;
  name: string;
  /** 初めから入っている型（消せない。隠すことはできる） */
  builtin: boolean;
  arrangement: Arrangement;
  /** ページ（書き出し）の大きさ */
  w: number;
  h: number;
  slots: CaseTypeSlot[];
  /** ラベルの既定（null = ラベルなし） */
  label: Omit<PhotoLabel, 'text'> | null;
  blurEyes: boolean;
  blackBg: number;
  /** 写真の間のすき間（写真欄の位置には、もう入っている）。color が null なら透明 */
  gap?: { size: number; color: string | null };
  /** 背景を透明にする */
  clear?: boolean;
  /** 提案する角度（順番どおりに作品のページを作る） */
  angles: Angle[];
  /** この型を出す院（空 = 全院） */
  clinics: string[];
  /** 使う所（型の絵の「どこに入るか」。例: 'canva' 'story' 'reel' 'feed' 'concern' 'part'） */
  use?: string;
  /** 例: 「Canva の写真欄 424×565 を測った」 */
  note?: string;
  hidden?: boolean;
}

/** 型.json（Dropbox の 症例写真/_Aligne/型.json）の中身 */
export interface CaseTypeFile {
  v: 1;
  /** 自分で作った型 */
  types: CaseType[];
  /** 初めから入っている型のうち隠したもの */
  hiddenBuiltins: string[];
  /** 院ごとの並び（院 id → 型 id の順番） */
  order: Record<string, string[]>;
  updatedAt: string;
}

/* ---------- 描画するときに渡すもの ---------- */

export interface PhotoSource {
  /** 解析に使った画像（座標の基準） */
  photo: HTMLCanvasElement;
  /** 書き出し用の高解像度画像（あれば使う） */
  full?: HTMLCanvasElement;
  analysis: Analysis | null;
}

export interface RenderCtx {
  photo(shotId: string): PhotoSource | undefined;
  image(src: string): HTMLImageElement | HTMLCanvasElement | undefined;
  logo(logoId: string): HTMLImageElement | undefined;
}

export interface RenderOptions {
  /** 1 = ページの実寸。画面のプレビューは小さくする */
  scale?: number;
  /** 書き出しのとき true（高解像度の写真を使う） */
  final?: boolean;
}

/**
 * 約束する関数（src/doc/render.ts が実装する）:
 *   renderPage(page: Page, ctx: RenderCtx, opt?: RenderOptions): HTMLCanvasElement
 *   renderLayer(c: CanvasRenderingContext2D, layer: Layer, page: Page, ctx: RenderCtx, opt?: RenderOptions): void
 *   exportDoc(doc: Doc, ctx: RenderCtx, type: 'image/png' | 'image/jpeg'): Promise<{ name: string; blob: Blob }[]>
 *
 * 約束する関数（src/doc/model.ts が実装する）:
 *   newDoc / newPage / newLayer(kind) / cloneDoc / docFromType(type, picks) など
 */
