/**
 * ③ 手動の編集画面（src/manual/）を開く。
 * src/manual/ は別の作業（claude/overnight-manual-editor）で作っていて、このブランチにはまだ無い。
 * 無くてもビルドが通るように import.meta.glob で読む。src/manual/index.ts が入れば、そのままつながる。
 * 型は、その index.ts が出している openManual・manualCtx・prepareImages に合わせてある。
 */
import { ANGLE_LABEL } from '../classify';
import { exportDoc } from '../doc/export';
import type { Doc, RenderCtx } from '../doc/types';
import { toast } from '../ui/motion';
import { giveFiles, withFull } from './files';
import { thumbOf } from './parts';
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
    shots?: { id: string; label: string; thumb: HTMLCanvasElement }[];
    onExit(doc: Doc): void;
    onExport(doc: Doc): Promise<void>;
  }): void;
  manualCtx(ctx: RenderCtx): RenderCtx;
  prepareImages(doc: Doc): Promise<unknown>;
}
const found = Object.values(import.meta.glob('../manual/index.ts'))[0] as (() => Promise<Manual>) | undefined;

export const manualReady = !!found;

/** back は、手動の画面を閉じたときに戻る先 */
export async function startManual(start: Start, back: () => void) {
  if (!found) return toast('カスタマイズの編集画面は、まだこの版に入っていません');
  let m: Manual;
  try {
    m = await found();
  } catch (e) {
    console.error(e);
    return toast('カスタマイズの編集画面を開けませんでした。ネットにつないで、もう一度押してください', { error: true });
  }
  host.setScreen('manual');
  host.app.replaceChildren();
  m.openManual({
    root: host.app,
    start,
    ctx,
    shots: S.rounds.flatMap((r) => r.shots.filter((s) => !s.skip).map((s) => ({ id: s.id, label: `${roundShort(r)}・${ANGLE_LABEL[s.angle]}`, thumb: thumbOf(s, 180, 240) }))),
    onExit: () => back(), // 手動で直した作品は ② には戻さない（② の画面は自分の型の形だけを扱う）
    async onExport(doc) {
      await m.prepareImages(doc);
      const files = await withFull(allPhotos(doc).map((l) => l.shotId), () => {}, () => exportDoc(doc, m.manualCtx(ctx), 'image/jpeg'));
      await giveFiles(files.map((f) => new File([f.blob], f.name, { type: f.blob.type })));
    },
  });
}
