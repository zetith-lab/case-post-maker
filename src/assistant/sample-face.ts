/**
 * canvas で描いた仮の顔。患者の写真ではない。
 * 型を作る・並べ替える画面や TOP の絵のように、患者を選んでいないときに使う（画面案の lab でも使う）。
 * 向き・大きさ・位置・傾き・明るさを少しずつ変えて、位置合わせと色合わせが本物と同じように働くようにする。
 */
import type { Angle, Shot } from '../classify';
import { rgbToLab, type Analysis } from '../detect';

interface FaceOpt {
  yaw: number;
  pitch: number;
  cx: number;
  cy: number;
  r: number;
  rot: number;
  skin: [number, number, number];
  /** 鼻筋の高さ（術前・術後の見分け用） */
  nose: number;
}
const W = 900, H = 1200;
const css = ([r, g, b]: number[], k = 1) => `rgb(${Math.round(Math.min(255, r * k))},${Math.round(Math.min(255, g * k))},${Math.round(Math.min(255, b * k))})`;
const HAIR = '#2c211d', LINE = '#3a2a24';

function draw(o: FaceOpt): { photo: HTMLCanvasElement; a: Analysis } {
  const photo = document.createElement('canvas');
  photo.width = W;
  photo.height = H;
  const c = photo.getContext('2d', { willReadFrequently: true })!;
  c.fillStyle = '#14151a';
  c.fillRect(0, 0, W, H);
  const rad = (o.rot * Math.PI) / 180;
  const P = (x: number, y: number) => ({ x: o.cx + (x * Math.cos(rad) - y * Math.sin(rad)) * o.r, y: o.cy + (x * Math.sin(rad) + y * Math.cos(rad)) * o.r });
  const el = (x: number, y: number, rx: number, ry: number, f: string, a = 0) => {
    c.fillStyle = f;
    c.beginPath();
    c.ellipse(x, y, Math.max(0.005, rx), ry, a, 0, 7);
    c.fill();
  };
  const stroke = (pts: [number, number][], w: number, col: string) => {
    c.strokeStyle = col;
    c.lineWidth = w;
    c.lineCap = c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(...pts[0]);
    if (pts.length === 3) c.quadraticCurveTo(...pts[1], ...pts[2]);
    else pts.slice(1).forEach((p) => c.lineTo(...p));
    c.stroke();
  };
  const dir = o.yaw < 0 ? -1 : 1;
  const ay = Math.abs(o.yaw);
  const profile = ay >= 55;
  const aori = o.pitch < -15;
  const skin = css(o.skin), shade = css(o.skin, 0.82), dark = css(o.skin, 0.66);
  c.save();
  c.translate(o.cx, o.cy);
  c.rotate(rad);
  c.scale(o.r * dir, o.r); // 右向きで描いて、左向きは裏返す
  const pts: Record<number, [number, number]> = {};
  let nose: [number, number], mouth: [number, number], e1: [number, number], e2: [number, number];
  // 体（撮影用のガウン）
  c.fillStyle = shade;
  c.fillRect(profile ? -0.5 : -0.36, 0.7, profile ? 0.72 : 0.72, 1.2);
  el(0, 2.55, 1.55, 0.95, '#59656f');
  if (profile) {
    el(-0.2, -0.22, 0.98, 1.05, HAIR);
    c.fillStyle = skin;
    c.beginPath();
    c.moveTo(0.2, -1.02);
    c.quadraticCurveTo(0.62, -0.86, 0.68, -0.42);
    c.quadraticCurveTo(0.69, -0.24, 0.62, -0.12);
    c.quadraticCurveTo(0.74 + o.nose * 0.5, 0.1, 0.93 + o.nose * 0.3, 0.27);
    c.quadraticCurveTo(0.92, 0.37, 0.7, 0.39);
    c.quadraticCurveTo(0.7, 0.46, 0.78, 0.53);
    c.quadraticCurveTo(0.76, 0.6, 0.7, 0.61);
    c.quadraticCurveTo(0.78, 0.68, 0.72, 0.76);
    c.quadraticCurveTo(0.66, 0.84, 0.74, 0.98);
    c.quadraticCurveTo(0.72, 1.16, 0.46, 1.15);
    c.quadraticCurveTo(0.1, 1.04, -0.22, 0.72);
    c.quadraticCurveTo(-0.34, -0.3, 0.2, -1.02);
    c.fill();
    el(-0.16, 0.06, 0.12, 0.2, shade);
    el(-0.15, 0.06, 0.06, 0.12, dark);
    el(0.5, -0.08, 0.08, 0.055, '#f3efe9');
    el(0.54, -0.08, 0.035, 0.055, '#2a1a12');
    stroke([[0.4, -0.12], [0.5, -0.19], [0.6, -0.1]], 0.025, LINE);
    stroke([[0.36, -0.28], [0.52, -0.38], [0.66, -0.3]], 0.04, LINE);
    stroke([[0.7, 0.35], [0.66, 0.3], [0.71, 0.24]], 0.02, dark);
    stroke([[0.56, 0.61], [0.62, 0.62], [0.71, 0.61]], 0.028, '#9c4a4c');
    nose = [0.93, 0.27];
    mouth = [0.7, 0.61];
    e1 = e2 = [0.5, -0.08];
  } else {
    const y0 = (ay * Math.PI) / 180;
    const lift = aori ? -0.2 : 0;
    const X = (phi: number, rr = 0.86) => rr * Math.sin((phi * Math.PI) / 180 + y0);
    const K = (phi: number) => Math.cos((phi * Math.PI) / 180 + y0);
    el(-Math.sin(y0) * 0.22, -0.25, 1.0, 1.2, HAIR);
    el(Math.sin(y0) * 0.14, 0, 0.8 - Math.sin(y0) * 0.06, 1.15, skin);
    if (aori) el(0, 1.02, 0.5, 0.2, shade);
    // 前髪の分け目
    c.fillStyle = HAIR;
    c.beginPath();
    c.ellipse(Math.sin(y0) * 0.1, -0.86, 0.72, 0.36, 0, 0, 7);
    c.fill();
    for (const s of [-1, 1]) {
      const x = X(s * 24), k = Math.max(0.35, K(s * 24)), y = -0.08 + lift;
      el(x, y, 0.155 * k, 0.066, '#f3efe9');
      el(x + 0.02 * Math.sin(y0), y, 0.06 * Math.max(0.6, k), 0.064, '#2a1a12');
      stroke([[x - 0.17 * k, y + 0.01], [x, y - 0.15], [x + 0.17 * k, y + 0.01]], 0.026, LINE);
      stroke([[x - 0.2 * k, y - 0.2], [x, y - 0.31], [x + 0.2 * k, y - 0.21]], 0.045, LINE);
      el(X(s * 42), 0.34 + lift, 0.16 * Math.max(0.3, K(s * 42)), 0.12, css([o.skin[0] * 1.02, o.skin[1] * 0.9, o.skin[2] * 0.88]));
      const base = `${s}` === '-1' ? 33 : 362;
      pts[base] = [x - 0.155 * k, y];
      pts[base === 33 ? 133 : 263] = [x + 0.155 * k, y];
      pts[s < 0 ? 70 : 300] = [x + s * 0.2 * k, y - 0.2];
      pts[s < 0 ? 105 : 334] = [x, y - 0.28];
      pts[s < 0 ? 159 : 386] = [x, y - 0.066];
      pts[s < 0 ? 145 : 374] = [x, y + 0.066];
    }
    const nx = X(0, 1.02 + o.nose * 0.4), bx = X(0, 0.84), ny = 0.27 + lift * 1.4;
    const wing = 0.15 - o.nose * 0.25;
    stroke([[bx + 0.05, -0.08 + lift], [nx + 0.02, 0.08 + lift], [nx + 0.05, ny]], 0.02, shade);
    el(nx, ny, 0.09, 0.075, css(o.skin, 1.06));
    for (const s of [-1, 1]) el(nx + s * wing * 0.5, ny + 0.07 - (aori ? 0.01 : 0), 0.035, aori ? 0.035 : 0.018, dark);
    stroke([[nx - wing, ny + 0.02], [nx - wing - 0.02, ny + 0.1], [nx - wing * 0.6, ny + 0.09]], 0.018, dark);
    stroke([[nx + wing, ny + 0.02], [nx + wing + 0.02, ny + 0.1], [nx + wing * 0.6, ny + 0.09]], 0.018, dark);
    const mx = X(0, 0.88), my = 0.62 + lift * 1.1;
    el(mx, my, 0.22 * Math.cos(y0), 0.065, '#b8696a');
    stroke([[mx - 0.22 * Math.cos(y0), my], [mx, my + 0.02], [mx + 0.22 * Math.cos(y0), my]], 0.016, '#8a4042');
    Object.assign(pts, { 168: [bx, -0.1 + lift], 6: [bx, 0 + lift], 197: [nx, 0.1 + lift], 1: [nx, ny], 2: [nx, ny + 0.08], 98: [nx - wing, ny + 0.06], 327: [nx + wing, ny + 0.06], 61: [mx - 0.22, my], 291: [mx + 0.22, my], 13: [mx, my - 0.02], 14: [mx, my + 0.02], 199: [mx, 0.98], 152: [Math.sin(y0) * 0.16, 1.15] });
    nose = [nx, ny];
    mouth = [mx, my];
    e1 = [X(-24), -0.08 + lift];
    e2 = [X(24), -0.08 + lift];
  }
  c.restore();
  const Q = ([x, y]: [number, number]) => P(x * dir, y);
  let lm: Float32Array | null = null;
  if (!profile) {
    lm = new Float32Array(478 * 2);
    for (let i = 0; i < 478; i++) {
      const t = (i / 478) * Math.PI * 2, p = P(0.8 * Math.cos(t) + dir * 0.14 * Math.sin((ay * Math.PI) / 180), 1.15 * Math.sin(t));
      lm.set([p.x, p.y], i * 2);
    }
    // 裏返したときは左右の点を入れ替える
    const swap: Record<number, number> = { 33: 263, 263: 33, 133: 362, 362: 133, 98: 327, 327: 98, 61: 291, 291: 61, 70: 300, 300: 70, 105: 334, 334: 105, 159: 386, 386: 159, 145: 374, 374: 145 };
    for (const [i, p] of Object.entries(pts)) {
      const q = Q(p);
      lm.set([q.x, q.y], (dir < 0 ? swap[Number(i)] ?? Number(i) : Number(i)) * 2);
    }
  }
  const mw = 90, mh = 120;
  const mask = new Uint8ClampedArray(mw * mh);
  for (let y = 0; y < mh; y++)
    for (let x = 0; x < mw; x++) {
      const dx = (x * 10 - o.cx) / o.r, dy = (y * 10 - o.cy) / o.r;
      const hit = Math.hypot(dx / 1.25, (dy + 0.15) / 1.45) < 1 || (dy > 0.7 && Math.abs(dx) < 0.6) || Math.hypot(dx / 1.65, (dy - 2.55) / 1.05) < 1;
      if (hit) mask[y * mw + x] = 255;
    }
  const [L, A, B] = rgbToLab(...o.skin);
  const kp = [e1, e2, nose, mouth, [-0.16, 0.06] as [number, number], [-0.16, 0.06] as [number, number]].map(Q);
  const top = P(0, profile ? -1.27 : -1.45).y, chin = P(0, 1.15).y;
  const x0 = profile ? Math.min(Q([-0.4, 0]).x, Q([0.93, 0]).x) : o.cx - o.r * 0.8;
  const a: Analysis = {
    w: W, h: H, faceFound: true, top, chin, cx: o.cx, faceW: o.r * 1.5,
    eyes: (profile ? [e1] : [e1, e2]).map((e) => ({ cx: Q(e).x, cy: Q(e).y, rx: o.r * 0.24, ry: o.r * 0.13 })),
    needsCheck: false, mask, conf: mask, maskW: mw, maskH: mh, blackPoint: 30, yaw: o.yaw, pitch: o.pitch, poseSource: profile ? 'keypoints' : 'matrix',
    box: { x: x0, y: o.cy - o.r * 0.8, w: o.r * (profile ? 1.33 : 1.6), h: o.r * 2 }, headW: o.r * 2, lm, kp, skin: { L, a: A, b: B, sL: 6, sa: 3, sb: 3, n: 1000 },
  };
  return { photo, a };
}

const POSE: Record<Angle, [number, number]> = { front: [0, 5], obliqueL: [-34, 4], obliqueR: [34, 4], profileL: [-82, 3], profileR: [82, 3], aori: [0, -36] };
const ORDER: Angle[] = ['front', 'front', 'obliqueL', 'obliqueL', 'obliqueR', 'profileL', 'profileL', 'profileR', 'aori'];

/** 1 回分の撮影（9 枚）。without の向きは撮っていないことにする */
export function fakeRound(key: string, o: { skin: [number, number, number]; nose: number; seed: number; without?: Angle[] }): Shot[] {
  let s = o.seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  return ORDER.filter((a) => !o.without?.includes(a)).map((angle, i) => {
    const [yaw, pitch] = POSE[angle];
    const { photo, a } = draw({
      yaw: yaw + rnd() * 2, pitch, cx: 450 + rnd() * 40, cy: 540 + rnd() * 40, r: 250 + rnd() * 25, rot: rnd() * 3, skin: o.skin, nose: o.nose,
    });
    const name = `${key}_${String(i + 1).padStart(2, '0')}.jpg`;
    return { id: `${key}-${i}`, name, file: new File([], name), photo, a, angle };
  });
}
