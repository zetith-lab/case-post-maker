/** TOP と ② アシスタント。main.ts はここだけを使う */
import './assistant.css';
import { startManual } from './manual-bridge';
import { S, saveWork, reset, setHost, useRoot, whenChanged, entry, type Host, type Mode, type Round } from './state';
import { clearQuery, showTop } from './top';
import { openTypes } from './types';

export { showTop, S as state };
export type { Recent } from './state';

let local = '';
let timer = 0;
export function init(h: Host) {
  setHost(h);
  // 1 手ごとに続きを残す（続けて変えている間はまとめる）
  whenChanged(() => {
    clearTimeout(timer);
    timer = window.setTimeout(saveWork, 400);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !timer) return;
    clearTimeout(timer);
    timer = 0;
    saveWork();
  });
}
export const mode = (): Mode => (entry.mode === 'save' ? 'assistant' : entry.mode === 'post' ? 'manual' : entry.mode);
/** ① で患者を読み込む前に、② の写真を手放す */
export function release() {
  clearQuery();
  reset(null, []);
}

/** 端末の写真から作る：選び終わったあとの行き先（シンプルは写真の画面、カスタムは手動） */
export const LOCAL_NEXT = { moriya: '写真を並べる', assistant: '写真を並べる', manual: 'カスタムで組む' } as const;
export function openLocal(rounds: Round[], back: () => void) {
  useRoot();
  // 戻って何も変えずに進んだときは、選んだ型・写真・調整を残す
  const now = rounds.map((r) => `${r.label}:${r.shots.map((s) => s.id).join()}`).join('/');
  if (S.patient || S.rounds !== rounds || now !== local) reset(null, rounds);
  local = now;
  if (entry.mode === 'manual') void startManual({ from: 'blank' }, back);
  else openTypes();
}
