/**
 * カスタムの途中の作品。作品ごとに 1 件ずつ、新しい順にこの端末へ残す（新しく作っても、前の作品は置き換えない）。
 * 残すのは文字・配置と「どの写真を使ったか」だけ。写真そのものは残さず、続きを開くときに Dropbox から読み直す。
 */
import type { Doc } from '../doc/types';
import { MANUAL_WORK_KEY } from '../manual/image-store';
import { toast } from '../ui/motion';
import { allPhotos, host, refsOf, S, type ShotRef } from './state';

export const MAX_WORKS = 5;
export interface ManualWork {
  v: 1;
  id: string;
  /** 患者のフォルダ。患者の写真を使わない作品は空 */
  path: string;
  at: string;
  sessions: string[];
  doc: Doc;
  shots: Record<string, ShotRef>;
}
const ok = (w: ManualWork): boolean => w?.v === 1 && !!w.id && !!w.doc?.pages?.length && Array.isArray(w.sessions) && !!w.shots;
const all = (): ManualWork[] => {
  try {
    const a = JSON.parse(localStorage.getItem(MANUAL_WORK_KEY) || '[]');
    return Array.isArray(a) ? a.filter(ok) : [];
  } catch {
    return [];
  }
};
const put = (a: ManualWork[]) => localStorage.setItem(MANUAL_WORK_KEY, JSON.stringify(a));
/** 新しい順。最近の患者から消えた患者の作品は出さない */
export const listWorks = (): ManualWork[] => {
  const known = new Set(['', ...host.recent().map((r) => r.p.path)]);
  return all().filter((w) => known.has(w.path));
};
export const workFor = (path: string): ManualWork | null => listWorks().find((w) => w.path === path) ?? null;
export function dropManual(id: string) {
  try {
    put(all().filter((w) => w.id !== id));
  } catch (e) {
    console.error(e);
  }
}
/** 一覧に出す見出し：いちばん大きい文字。なければページ数だけ */
export const workTitle = (d: Doc): string => {
  const t = d.pages.flatMap((p) => p.layers.flatMap((l) => (l.kind === 'text' && !l.hidden && l.text.trim() ? [l] : []))).sort((a, b) => b.size - a.size)[0];
  const s = (t?.text ?? '').replace(/\s+/g, ' ').trim();
  return [s ? `「${s.length > 18 ? `${s.slice(0, 18)}…` : s}」` : '', `${d.pages.length} ページ`].filter(Boolean).join('・');
};

/** 開いている作品 1 つぶんの保存。free は、TOP の「写真なしで始める」から開いたとき */
export function keeper(o: { id?: string; free?: boolean } = {}) {
  const id = o.id ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
  let last: Doc | null = null, saved = true, told = false;
  return {
    saved: () => saved,
    /** 端末の写真から作った作品の写真は、読み直せない */
    lost: (doc: Doc) => (S.patient ? 0 : new Set(allPhotos(doc).flatMap((l) => (l.shotId ? [l.shotId] : []))).size),
    /** 開いたときの 1 回目は、覚えるだけで保存しない */
    save(doc: Doc) {
      if (!last || doc === last) return void (last ??= doc);
      last = doc;
      const shots = refsOf(doc);
      // 前に開いた患者が残っていても、その写真を使わない作品には患者を付けない
      const path = S.patient && (!o.free || Object.keys(shots).length) ? S.patient.path : '';
      const w: ManualWork = { v: 1, id, path, at: new Date().toISOString(), sessions: path ? S.sessions : [], doc, shots: path ? shots : {} };
      try {
        put([w, ...listWorks().filter((x) => x.id !== id)].slice(0, MAX_WORKS));
        saved = true;
      } catch (e) {
        console.error(e);
        saved = false;
        if (!told) toast('途中の作業を端末に残せません。アプリを閉じる前に書き出してください', { error: true, ms: 6000 });
        told = true;
      }
    },
  };
}
