/**
 * 自動選び・位置合わせ・背景の黒を、手元の実写真（testdata）で数字にする。絵は出さない。
 *   node lab/check.mjs fk|ik      … 比較ペア 6 組の「切れ・顔の位置・肌の欠け」
 */
import * as C from '../src/classify';
import { rgbToLab } from '../src/detect';
import * as R from '../src/render';
import { realRounds } from './real-photos';

const w = window as any;
const opt: R.Options = { blurOn: false, blurStrength: 6, blurSize: 1, blackBg: true, blackLevel: 1, colorMatch: 0, labels: false, afterLabel: '' };
const faceOf = (a: C.Shot['a']) => {
  if (!a.lm) return { x: a.box.x + a.box.w / 2, top: a.box.y, chin: a.box.y + a.box.h };
  const xs = a.lm.filter((_, i) => i % 2 === 0);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, top: a.lm[21], chin: a.lm[305] };
};

function report(before: C.Shot[], after: C.Shot[]): string {
  const out: string[] = [];
  const pairs = C.makePairs(before.filter((s) => !s.skip), after.filter((s) => !s.skip));
  for (const lay of ['lr', 'tb'] as const) {
    const [CW, CH] = lay === 'lr' ? [540, 1012] : [1080, 540];
    out.push(lay === 'lr' ? '左右に並べたとき' : '上下に並べたとき');
    for (const p of pairs) {
      const st: R.PairState = { angle: p.angle, before: R.newSide(p.before), after: R.newSide(p.after) };
      const o = [p.angle, p.before.id, p.after.id, `向きの差${C.poseDistance(p.before, p.after).toFixed(1)}`];
      for (const side of ['before', 'after'] as const) {
        const M = R.sideMatrix(st, side, lay, CW, CH);
        const f = faceOf(p[side].a);
        const at = (y: number) => R.apply(M, f.x, y);
        const px = (o2: R.Options) => R.renderSide(st[side], M, CW, CH, null, o2, '', lay).getContext('2d')!.getImageData(0, 0, CW, CH).data;
        const A = px(opt), B = px({ ...opt, blackBg: false });
        let skin = 0, lost = 0;
        for (let i = 0; i < A.length; i += 4) {
          const l = 0.3 * B[i] + 0.59 * B[i + 1] + 0.11 * B[i + 2];
          if (l < 14) continue;
          const [, a, b] = rgbToLab(B[i], B[i + 1], B[i + 2]);
          if (a < 5 || a > 30 || b < 5 || b > 38) continue;
          skin++;
          if (0.3 * A[i] + 0.59 * A[i + 1] + 0.11 * A[i + 2] < l / 2) lost++;
        }
        const pc = (v: number, d: number) => Math.round((100 * v) / d);
        o.push(`| ${side === 'before' ? '前' : '後'} ${C.faceCut(p[side]) ? '切れ' : '全部'} 横${pc(at(f.top).x, CW)} 縦${pc(at(f.top).y, CH)}-${pc(at(f.chin).y, CH)} 肌の欠け${((100 * lost) / Math.max(1, skin)).toFixed(1)}%`);
      }
      out.push(o.join(' '));
    }
  }
  return out.join('\n');
}

void (async () => {
  const r = await realRounds(new URLSearchParams(location.search).get('real') ?? 'fk', () => {});
  if (r) Object.assign(w, { r, C, R, report: () => report(r.before, r.after) });
  w.ready = r ? 'ok' : 'なし';
})();
