/** 動作確認の手順を短く書くための小さな道具（開発サーバーだけ） */
import * as f from './fake-dropbox';
export { f };
export const W = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const q = (s: string) => document.querySelector<HTMLElement>(s);
export const click = async (s: string, ms = 400) => {
  const e = s.startsWith('=') ? [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.innerText.trim() === s.slice(1)) : q(s);
  if (!e) throw new Error(`見つからない: ${s}`);
  e.click();
  await W(ms);
};
const cp = () => (window as any).__cp;
export const S = () => cp().as();
export const photos = () => S().doc.pages.flatMap((p: any) => p.layers.filter((l: any) => l.kind === 'photo').map((l: any) => ({ role: l.role, shot: l.shotId, angle: l.angleHint, part: l.part, blur: l.blurEyes, blurs: l.blurs?.eyes.length ?? null, black: l.blackBg })));
export const dl: string[] = [];
/** 検索 → 撮影回 → 読み込み（型の画面まで） */
export async function open(o: { real?: string; type?: string } = {}, wait = 60000) {
  await f.install(o);
  const c = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) dl.push(this.download);
    else c.call(this);
  };
  cp().top();
  await W(300);
  const i = q('#q') as HTMLInputElement;
  i.value = '99';
  i.oninput!(new Event('input'));
  await W(900);
  await click('[data-hit]', 1200);
  await click('[data-load]', 500);
  for (let t = 0; t < wait && S().load; t += 200) await W(200);
  await W(500);
  if (o.type) await click(`[data-type="${o.type}"]`, 1000);
}
