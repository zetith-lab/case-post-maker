/**
 * ③ 手動の編集画面（src/manual/）を開く。
 * src/manual/ は別の作業（claude/overnight-manual-editor）で作っていて、このブランチにはまだ無い。
 * 無くてもビルドが通るように import.meta.glob で読む。src/manual/index.ts が入れば、そのままつながる。
 * 型は、その index.ts が出している openManual・manualCtx・prepareImages に合わせてある。
 */
import { ANGLE_LABEL } from '../classify';
import { exportDoc } from '../doc/export';
import type { Doc, Page, RenderCtx } from '../doc/types';
import * as dbx from '../dropbox';
import { toast } from '../ui/motion';
import { want } from '../prefetch';
import { giveFiles, shotsOf, withFull } from './files';
import { thumbOf } from './parts';
import { forgetMade } from './patient';
import { beginPost, endPost, madeFile, postSaved, savePost } from './drafts';
import { facts, POST_TYPE, postPages } from './post';
import { proposer, talkNow } from './propose';
import { review } from './review';
import { askSave } from './save-choice';
import { pickSenzai } from './senzai';
import { allPhotos, ctx, host, roundShort, S } from './state';
import { keeper } from './works';

type Start =
  | { from: 'blank'; w?: number; h?: number; name?: string }
  | { from: 'template'; id?: string }
  | { from: 'doc'; doc: Doc; images?: Record<string, string> }
  | { from: 'cases'; cases: { before?: string | null; after?: string | null; title?: string }[] };
interface Manual {
  openManual(o: {
    root: HTMLElement;
    start?: Start;
    ctx: RenderCtx;
    shots?: { id: string; label: string; thumb: HTMLCanvasElement; round?: string; angle?: string }[];
    onExit(doc: Doc): void;
    onExport(doc: Doc, o?: { dropbox: boolean }): Promise<void>;
    canSaveToDropbox?(doc: Doc): boolean;
    onChange?(doc: Doc): void;
    images?: Record<string, string>;
    saved?(): boolean;
    lost?(doc: Doc): number;
    review?: typeof review;
    facts?: { names: string[]; all: string; prices: string[]; risk: string };
    noFill?: boolean;
    pages?: { label: string; note: string; make(): Page }[];
    stock?: { label: string; icon: string; open(use: (f: File) => Promise<void>): void };
    helper?: { label: string; icon: string; open(host: HTMLElement, doc: { get(): Doc; set(d: Doc): void }): void };
  }): void;
  manualCtx(ctx: RenderCtx): RenderCtx;
  prepareImages(doc: Doc): Promise<unknown>;
  imagesOf(doc: Doc): Promise<Record<string, string>>;
}
const found = Object.values(import.meta.glob('../manual/index.ts'))[0] as (() => Promise<Manual>) | undefined;

export const manualReady = !!found;

/** 保存先。作品の写真が全部、今の患者の写真のときだけ（1枚でも別の出どころなら null） */
function saveTarget(doc: Doc): { p: NonNullable<typeof S.patient>; rounds: string[]; what: string; date: Date } | null {
  const p = S.patient;
  if (!p) return null;
  const ids = [...new Set(allPhotos(doc).map((l) => l.shotId).filter((x): x is string => !!x))];
  if (!ids.length) return null;
  const rs = S.rounds.filter((r) => r.shots.some((s) => ids.includes(s.id)));
  const known = new Set(S.rounds.flatMap((r) => r.shots.map((s) => s.id)));
  if (!rs.length || ids.some((i) => !known.has(i))) return null;
  const after = rs.filter((r) => !r.isBefore);
  return { p, rounds: (after.length ? after : rs).map((r) => r.name), what: doc.name || 'カスタム', date: new Date() };
}

/** back は、手動の画面を閉じたときに戻る先。work は、途中の作品の続き（id）か、写真なしで始めたとき（free） */
export async function startManual(start: Start, back: () => void, work: { id?: string; free?: boolean } = {}) {
  if (!found) return toast('カスタムの編集画面は、まだこの版に入っていません');
  let m: Manual;
  try {
    m = await found();
  } catch (e) {
    console.error(e);
    return toast('カスタムの編集画面を開けませんでした。ネットにつないで、もう一度押してください', { error: true });
  }
  host.setScreen('manual');
  host.app.replaceChildren();
  const post = start.from === 'doc' && start.doc.from.typeId === POST_TYPE;
  let begun = false;
  const mine = post ? null : keeper(work);
  m.openManual({
    root: host.app,
    start,
    helper: post ? proposer(start.doc) : undefined,
    ...(post && { images: start.images, saved: postSaved, review, pages: postPages() }),
    ...(mine && { saved: mine.saved, lost: mine.lost }),
    noFill: !!work.free,
    facts: post || work.free || !S.patient ? undefined : facts(S.patient),
    stock: post ? { label: '宣材', icon: 'photo', open: pickSenzai } : undefined,
    ctx,
    shots: S.rounds.flatMap((r) => r.shots.filter((s) => !s.skip).map((s) => ({ id: s.id, label: `${roundShort(r)}・${ANGLE_LABEL[s.angle]}`, round: roundShort(r), angle: ANGLE_LABEL[s.angle], thumb: thumbOf(s, 180, 240) }))),
    onExit: () => {
      if (post) endPost();
      back();
    }, // 手動で直した作品は ② には戻さない（② の画面は自分の型の形だけを扱う）
    // 今の作品に使っている写真の元サイズを、裏で取っておく（外した写真は手放す）
    onChange: (doc) => {
      if (post) {
        // 開いたときの 1 回目は、覚えるだけで保存しない
        if (begun) savePost(doc);
        else beginPost(doc, talkNow);
        begun = true;
      }
      mine?.save(doc);
      want(shotsOf(allPhotos(doc).map((l) => l.shotId)));
    },
    // canSaveToDropbox は渡さない（manual 側の小さなチェックは出さず、書き出しのあとにここで毎回聞く）
    async onExport(doc) {
      await m.prepareImages(doc);
      const files = await withFull(allPhotos(doc).map((l) => l.shotId), () => {}, () => exportDoc(doc, m.manualCtx(ctx), 'image/jpeg'));
      const made = files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
      // 患者を選んで、その患者の写真だけで作ったときだけ聞く。別の患者の写真・端末の写真が混ざるときは聞かない
      const to = saveTarget(doc);
      if (!to || !dbx.isLoggedIn() || !(await askSave(to.p, { rounds: to.rounds, what: to.what, date: to.date }, made.length))) return void (await giveFiles(made));
      // 共有シートは、押した直後でないと開けない。確認ボタンを押した今のうちに開き、保存は並べて進める
      // 共有シートは押した直後でないと開けないので、ここでは待たない
      const making = post ? m.imagesOf(doc).then((x) => madeFile(doc, x)).catch((e) => (console.error(e), null)) : null;
      const up = dbx.uploadCreated(to.p, to, made).then(async (r) => {
        // あとから直すための記録。残せなくても、画像の保存は済んでいる
        if (making) {
          const data = await making;
          if (!data) toast('画像は保存しました。あとから直すための記録は残せませんでした', { error: true, ms: 5000 });
          else await dbx.uploadCreated(to.p, to, [data]).catch((e) => (console.error(e), toast('画像は保存しました。あとから直すための記録は残せませんでした', { error: true, ms: 5000 })));
        }
        return r;
      });
      const give = giveFiles(made);
      const saved = up.then(
        ({ folder }) => {
          toast(`Dropbox の作成画像に ${made.length} 枚保存しました`);
          console.info('[dropbox] saved', folder);
          forgetMade(to.p);
        },
        (e) => {
          console.error(e);
          toast((e as Error).message || 'Dropbox に保存できませんでした', { error: true, ms: 5000 });
        },
      );
      await Promise.all([give, saved]);
    },
  });
}
