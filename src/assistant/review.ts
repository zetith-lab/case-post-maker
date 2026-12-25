/** 守屋先生モードの、書き出す前の確認：全ページを投稿の順に見て、直し忘れとキャプションを確かめる */
import { renderPage } from '../doc/render';
import type { Doc, RenderCtx } from '../doc/types';
import { esc, h, ic, sheet } from '../manual/dom';
import { toast } from '../ui/motion';
import { savePost } from './drafts';
import { postGaps } from './post';
import { talkNow } from './propose';

/** 書き出すなら true。goPage は、直し忘れを押したときにそのページへ移る */
export function review(root: HTMLElement, doc: Doc, ctx: RenderCtx, goPage: (i: number) => void): Promise<boolean> {
  return new Promise((done) => {
    const gaps = postGaps(doc), n = doc.pages.length;
    const talk = talkNow(), reply = talk?.replies[talk.i];
    const s = sheet(root, '投稿の確認', `<div class="rv">
      <div class="rv-pages" tabindex="0" aria-label="ページ（横に動かす）"></div>
      <div class="rv-dots" aria-hidden="true">${doc.pages.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>
      ${gaps.length ? `<div class="rv-gaps"><b>${ic('warn', 18)}直していないところ（${gaps.length}）</b>${gaps.map((g) => `<button data-gap="${Number(g.match(/^(\d+) ページ/)?.[1] ?? 0)}">${esc(g)}</button>`).join('')}</div>` : `<p class="rv-ok">${ic('check', 18)}入れ忘れは見つかりませんでした</p>`}
      ${reply?.caption ? `<div class="rv-cap"><div><b>キャプション</b><button class="mn-btn" data-cap>${ic('copy', 18)}コピー</button></div><textarea rows="6" aria-label="キャプション">${esc(reply.caption)}</textarea></div>` : '<p class="mn-p">キャプションはまだありません。「文章」で提案してもらうと、ここからコピーできます</p>'}
      <div class="mn-2"><button class="mn-btn" data-close>戻って直す</button><button class="mn-btn pri" data-ok>${gaps.length ? 'このまま書き出す' : '書き出す'}</button></div></div>`, () => done(false));
    const box = s.el.querySelector<HTMLElement>('.rv')!, strip = box.querySelector<HTMLElement>('.rv-pages')!;
    doc.pages.forEach((p, i) => {
      const f = h(`<figure><figcaption>${i + 1} / ${n}</figcaption></figure>`);
      const c = renderPage(p, ctx, { scale: Math.min(1, 720 / p.w), pages: doc.pages });
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', `${i + 1} ページ目`);
      f.prepend(c);
      strip.append(f);
    });
    const dots = [...box.querySelectorAll('.rv-dots i')];
    strip.addEventListener('scroll', () => {
      const step = strip.scrollWidth / n;
      const end = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
      const at = end && strip.scrollLeft > 4 ? n - 1 : Math.round(strip.scrollLeft / step);
      dots.forEach((d, i) => d.classList.toggle('on', i === at));
    }, { passive: true });
    box.addEventListener('input', (e) => {
      if (!reply || !(e.target instanceof HTMLTextAreaElement)) return;
      reply.caption = e.target.value;
      reply.edited = true;
      savePost();
    });
    box.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('button');
      if (!b) return;
      if ('cap' in b.dataset) void navigator.clipboard.writeText(box.querySelector('textarea')!.value).then(() => toast('キャプションをコピーしました'), () => toast('コピーできませんでした', { error: true }));
      else if (b.dataset.gap) {
        const i = Number(b.dataset.gap);
        s.close();
        if (i) goPage(i - 1);
      } else if ('ok' in b.dataset) {
        s.remove();
        done(true);
      }
    });
    box.querySelector<HTMLElement>('[data-ok]')!.focus({ preventScroll: true });
  });
}
