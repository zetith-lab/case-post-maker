/**
 * ③ 手動の編集画面（src/manual/）を開く。
 * src/manual/ は別の作業（claude/overnight-manual-editor）で作っていて、このブランチにはまだ無い。
 * 無くてもビルドが通るように import.meta.glob で読む。src/manual/index.ts が入れば、そのままつながる。
 * 型は、その index.ts が出している openManual・manualCtx・prepareImages に合わせてある。
 */
import { ANGLE_LABEL } from '../classify';
import { exportDoc } from '../doc/export';
import type { Doc, RenderCtx } from '../doc/types';
import * as dbx from '../dropbox';
import { toast } from '../ui/motion';
import { giveFiles, withFull } from './files';
import { thumbOf } from './parts';
import { forgetMade } from './patient';
import { allPhotos, ctx, host, roundShort, S } from './state';

type Start =
  | { from: 'blank'; w?: number; h?: number; name?: string }
  | { from: 'template'; id?: string }
  | { from: 'doc'; doc: Doc }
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
  }): void;
  manualCtx(ctx: RenderCtx): RenderCtx;
  prepareImages(doc: Doc): Promise<unknown>;
}
const found = Object.values(import.meta.glob('../manual/index.ts'))[0] as (() => Promise<Manual>) | undefined;

export const manualReady = !!found;

/** back は、手動の画面を閉じたときに戻る先 */
export async function startManual(start: Start, back: () => void) {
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
  m.openManual({
    root: host.app,
    start,
    ctx,
    shots: S.rounds.flatMap((r) => r.shots.filter((s) => !s.skip).map((s) => ({ id: s.id, label: `${roundShort(r)}・${ANGLE_LABEL[s.angle]}`, round: roundShort(r), angle: ANGLE_LABEL[s.angle], thumb: thumbOf(s, 180, 240) }))),
    onExit: () => back(), // 手動で直した作品は ② には戻さない（② の画面は自分の型の形だけを扱う）
    // 患者フォルダが分かる作品（今の患者のもの）だけ、Dropbox にも保存できる
    canSaveToDropbox: (doc) => !!doc.patientPath && !!S.patient && S.patient.path === doc.patientPath && dbx.isLoggedIn(),
    async onExport(doc, o) {
      await m.prepareImages(doc);
      const files = await withFull(allPhotos(doc).map((l) => l.shotId), () => {}, () => exportDoc(doc, m.manualCtx(ctx), 'image/jpeg'));
      const made = files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
      if (o?.dropbox && S.patient && S.patient.path === doc.patientPath) {
        // 患者フォルダの中の「作成画像」へ保存（失敗しても書き出しは続ける）
        try {
          const { folder } = await dbx.uploadCreated(S.patient, { rounds: [S.rounds[S.o.after]?.name ?? ''].filter(Boolean), what: doc.name || 'カスタム' }, made);
          toast(`Dropbox の作成画像に ${made.length} 枚保存しました`);
          console.info('[dropbox] saved', folder);
          forgetMade(S.patient);
        } catch (e) {
          console.error(e);
          toast((e as Error).message || 'Dropbox に保存できませんでした', { error: true, ms: 5000 });
        }
      }
      await giveFiles(made);
    },
  });
}
