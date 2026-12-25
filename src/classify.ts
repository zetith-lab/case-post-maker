/**
 * 角度の自動分類と、術前・術後のペア提案。
 * しきい値はテスト写真で調整する（settings で変えられるようにはしない。まずは固定値で検証）。
 */
import type { Analysis } from './detect';

export type Angle = 'front' | 'aori' | 'obliqueL' | 'obliqueR' | 'profileL' | 'profileR';

/** 分類の「該当なし」の表示名 */
export const SKIP_LABEL = '該当なし';
export const shotLabel = (s: Shot) => (s.skip ? SKIP_LABEL : ANGLE_LABEL[s.angle]);
export const ANGLES: Angle[] = ['front', 'obliqueL', 'obliqueR', 'profileL', 'profileR', 'aori'];
export const ANGLE_LABEL: Record<Angle, string> = {
  front: '正面',
  aori: 'あおり',
  obliqueL: '斜め（左向き）',
  obliqueR: '斜め（右向き）',
  profileL: '横（左向き）',
  profileR: '横（右向き）',
};

/** 配置ルール用の大分類（MonitorCollage の Kind と同じ） */
export function kindOf(a: Angle): 'front' | 'oblique' | 'aori' | 'profile' {
  if (a === 'front' || a === 'aori') return a;
  return a.startsWith('oblique') ? 'oblique' : 'profile';
}

export const TH = {
  /** これ未満の横向きは正面 */
  front: 12,
  /** これ以上の横向きは横顔 */
  profile: 55,
  /** pitch がこれ以下（下から見上げる角度）ならあおり。テスト写真: あおり −33〜−48°、正面 +4〜+6° */
  aori: -15,
};

export function classify(a: Analysis): Angle {
  const side = a.yaw < 0 ? 'L' : 'R';
  // 顔ランドマークが取れない = ほぼ真横
  if (a.poseSource !== 'matrix') return a.poseSource === 'keypoints' ? (`profile${side}` as Angle) : 'front';
  const y = Math.abs(a.yaw);
  if (y >= TH.profile) return `profile${side}` as Angle;
  if (y >= TH.front) return `oblique${side}` as Angle;
  if (a.pitch <= TH.aori) return 'aori';
  return 'front';
}

export interface Shot {
  id: string;
  name: string;
  /** 解析・プレビューに使った画像（Dropbox からは縮小版） */
  file: File;
  /** 書き出し用に元サイズを取ってくる（Dropbox のみ。なければ file を使う） */
  fetchFull?: () => Promise<File>;
  /** 解析・プレビュー用の縮小画像（長辺 1600px）。解析の座標はこの画像が基準 */
  photo: HTMLCanvasElement;
  /** 横倒し・逆さまを起こすために時計回りに回した角度（photo・full とも回した後の画像） */
  rot?: 0 | 90 | 180 | 270;
  /** 書き出し用の高解像度画像（選ばれたペアだけ読み込む） */
  full?: HTMLCanvasElement;
  a: Analysis;
  angle: Angle;
  /** 分類「該当なし」：どの向きにも当てはまらない写真（記録ボードを持った写真など）。自動では選ばない */
  skip?: boolean;
}

/**
 * 記録ボード（手書きの白い板）を持っているか。
 * 顎より下・顔の幅の左右2倍の範囲で、白っぽい画素（明るく色の薄い所）の割合を見る。
 * 黒幕・黒い服の撮影が前提。白い服でも当たることがあるが、外すのではなく選ぶ順を後ろにするだけ。
 */
const boardCache = new WeakMap<Shot, boolean>();
export function hasBoard(s: Shot): boolean {
  const hit = boardCache.get(s);
  if (hit !== undefined) return hit;
  const { photo, a } = s;
  let res = false;
  if (a.faceFound && a.chin < photo.height * 0.85) {
    const faceH = Math.max(1, a.chin - a.top);
    const y0 = Math.round(a.chin + faceH * 0.15);
    const y1 = photo.height;
    const x0 = Math.max(0, Math.round(a.cx - a.faceW * 2));
    const x1 = Math.min(photo.width, Math.round(a.cx + a.faceW * 2));
    if (y1 - y0 > 8 && x1 - x0 > 8) {
      const d = photo.getContext('2d')!.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let white = 0, n = 0;
      for (let i = 0; i < d.length; i += 16) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mn > 185 && mx - mn < 30) white++;
        n++;
      }
      res = n > 0 && white / n > 0.12;
    }
  }
  boardCache.set(s, res);
  return res;
}
/** 記録ボード入りの写真を選ぶ順で後ろにするための足し点 */
const BOARD_PENALTY = 1000;
export const boardPenalty = (s: Shot) => (hasBoard(s) ? BOARD_PENALTY : 0) + (lying(s) ? BOARD_PENALTY : 0);
/**
 * 起こしたあとも、顔が横倒し・逆さまのままに見えるか（目から口への向きが真下から 50° より外）。まっすぐな写真は実写で 22° まで。
 * 向きの分類も当てにならないので、ほかに写真があれば選ばない
 */
export function lying({ a }: Shot): boolean {
  if (!a.faceFound || a.kp.length < 4) return false;
  const [r, l, , m] = a.kp;
  return Math.abs(Math.atan2(m.x - (r.x + l.x) / 2, m.y - (r.y + l.y) / 2)) > (50 * Math.PI) / 180;
}

/**
 * 額からあごまで写っているか。寄って撮った写真は、額が写真の上の端・あごが下の端より外に出ている
 * （顔の点は写真の外でも推定されるので、位置で分かる。点が取れない横顔は顔の枠で見る）。
 */
export function faceCut(s: Shot): boolean {
  const { a } = s;
  if (!a.faceFound) return false;
  const brow = a.lm ? a.lm[10 * 2 + 1] : a.box.y;
  return brow < a.h * 0.015 || a.chin > a.h * 0.985;
}
/** 顔が左右の端から出ている割合（%） */
function sideOut(s: Shot): number {
  const { a } = s;
  let x0 = a.box.x, x1 = a.box.x + a.box.w;
  if (a.lm) for (let i = ((x0 = Infinity), (x1 = -Infinity), 0); i < a.lm.length; i += 2) (x0 = Math.min(x0, a.lm[i]), x1 = Math.max(x1, a.lm[i]));
  return (Math.max(0, -x0, x1 - a.w) / a.w) * 100;
}
/** 顔全体を見せるときの足し点。寄った写真は、全部写っている写真がないときだけ使う（記録ボードよりは先） */
export const framePenalty = (s: Shot) => (faceCut(s) ? 200 : 0) + Math.min(20, sideOut(s) * 2);

/** 寄る部位から、顔全体（額〜あご）が写っている必要があるかを決める。顎下はあごまで要る */
export const wholeFace = (part: string | null | undefined) => !part || part === 'chin';

/** 2枚の向きの近さ（小さいほど近い） */
export function poseDistance(p: Shot, q: Shot) {
  return Math.abs(p.a.yaw - q.a.yaw) + Math.abs(p.a.pitch - q.a.pitch) * 0.7;
}

export interface Pair {
  angle: Angle;
  before: Shot;
  after: Shot;
  /** 同じ角度の候補（選び直し用） */
  beforeCands: Shot[];
  afterCands: Shot[];
}

/** 同じ側（左向き／右向き）か、正面・あおりのどちらか */
function group(a: Angle) {
  if (a === 'front' || a === 'aori') return a;
  return a.endsWith('L') ? 'L' : 'R';
}

/**
 * 角度ごとにペアを作る。
 * 術後の写真の角度を基準に、術前は「同じ側」の写真の中から向き（yaw・pitch）が一番近いものを選ぶ。
 * 術前の分類（斜めか横か）が多少ずれていても、向きが近い写真同士で組み合わさる。
 * 同じ術前写真を2つの角度で使い回さない（ほかに候補がない場合を除く）。
 * whole = 顔全体を見せる作り方。額からあごまで写っている写真を先に選ぶ（目元・鼻などに寄るときは false）。
 */
export function makePairs(before: Shot[], after: Shot[], whole = true): Pair[] {
  const penalty = (s: Shot) => boardPenalty(s) + (whole ? framePenalty(s) : 0);
  type Opt = { angle: Angle; b: Shot; a: Shot; d: number };
  const opts: Opt[] = [];
  for (const a of after) {
    for (const b of before) {
      if (group(b.angle) !== group(a.angle)) continue;
      opts.push({ angle: a.angle, b, a, d: poseDistance(b, a) + penalty(a) + penalty(b) });
    }
  }
  opts.sort((x, y) => x.d - y.d);
  const chosen = new Map<Angle, Opt>();
  const usedB = new Set<Shot>();
  for (const o of opts) if (!chosen.has(o.angle) && !usedB.has(o.b)) (chosen.set(o.angle, o), usedB.add(o.b));
  for (const o of opts) if (!chosen.has(o.angle)) chosen.set(o.angle, o);
  return ANGLES.filter((g) => chosen.has(g)).map((g) => {
    const o = chosen.get(g)!;
    const side = group(g);
    return {
      angle: g,
      before: o.b,
      after: o.a,
      beforeCands: before.filter((s) => group(s.angle) === side).sort((x, y) => poseDistance(x, o.a) + penalty(x) - poseDistance(y, o.a) - penalty(y)),
      afterCands: after.filter((s) => s.angle === g).sort((x, y) => penalty(x) - penalty(y)),
    };
  });
}
