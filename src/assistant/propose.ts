/**
 * 守屋先生モードの「文章」：この端末のショートカットから ChatGPT に頼み、返事を受け取って、ひな形に入れる。
 *
 * API は使わない。共有メニューから動かしたショートカット AligneGPT が ChatGPT に聞き、返事をコピーして終わる。
 * 共有メニューからなら、この画面を離れずに動く（URL で動かすとショートカットの画面に移り、自動では戻れない）。
 * 「返事を受け取る」を押すと、コピーした返事を読む。
 * ChatGPT に送るのは文字だけ。写真・患者の名前・カルテ番号は送らない（personal で止める）。
 * 書きかけと返事は、画面を閉じるまで覚えるだけで、端末には残さない。
 */
import * as dbx from '../dropbox';
import type { Doc } from '../doc/types';
import { esc, h, ic, sheet } from '../manual/dom';
import { toast } from '../ui/motion';
import { info, TODO } from './post';
import { applyPlan, caseText, DEFAULT_GUIDE, findPlaces, GUIDE_FILE, message, parse, personal, type Ask, type Places, type Reply, progressOf, risky, SHORTCUT, shortcutUrl } from './post-text';
import { afterRounds, S } from './state';
import './propose.css';

interface Talk { path: string; ask: Ask; replies: Reply[]; i: number; fix: string; wait: { at: number; again: boolean; jump: boolean } | null }
/** これだけ待っても返事を受け取っていなければ、頼み直しと手での貼り付けを勧める */
const SLOW = 120_000;
/** 同じ患者を開き直したときに続きから使えるように、最後の 1 人ぶんだけ覚える */
let kept: Talk | null = null;
/** 院の決まり。null = まだ読んでいない */
let guide: string | null = null;

function newTalk(): Talk {
  const p = S.patient;
  const names = info(p).names;
  return {
    path: p?.path ?? '', replies: [], i: 0, fix: '', wait: null,
    ask: { procedures: names === TODO.proc ? '' : names, progress: progressOf(afterRounds().pop()?.r.label ?? ''), sex: '女性', scope: p?.fullFace ? '全顔モニター' : '部分モニター', revision: /他院/.test(p?.procedures ?? ''), concern: '', comment: '', english: false },
  };
}
async function readGuide(): Promise<string> {
  if (guide !== null) return guide;
  if (!dbx.isLoggedIn()) return DEFAULT_GUIDE;
  const x = await dbx.readAligneJson<{ v?: number; text?: string }>(GUIDE_FILE);
  return (guide = typeof x?.text === 'string' && x.text.trim() ? x.text : DEFAULT_GUIDE);
}

export function proposer(start: Doc) {
  let places: Places = findPlaces(start);
  const path = S.patient?.path ?? '';
  const talk = path && kept?.path === path ? kept : newTalk();
  kept = talk;
  return {
    label: '文章',
    icon: 'talk',
    open(root: HTMLElement, doc: { get(): Doc; set(d: Doc): void }) {
      const s = sheet(root, '文章の提案', '<div class="pt"></div>');
      const box = s.el.querySelector<HTMLElement>('.pt')!;
      let rules: string | null = guide, failed = false;
      const live = () => s.el.isConnected;
      const loading = readGuide().then((t) => (rules = t), (e) => (console.error(e), (failed = true), (rules = DEFAULT_GUIDE))).then(() => live() && note());
      const $ = <T extends HTMLElement = HTMLElement>(q: string) => box.querySelector(q) as T;
      const say = (t: string, bad = false) => {
        const e = $('.pt-say');
        e.textContent = t;
        e.hidden = !t;
        e.classList.toggle('bad', bad);
        if (bad) e.scrollIntoView({ block: 'nearest' });
      };
      const note = () => {
        const e = box.querySelector('.pt-rule small');
        if (e) e.textContent = failed ? '読めませんでした。一般的な決まりで送ります' : rules === null ? '読み込んでいます' : rules === DEFAULT_GUIDE ? 'まだありません。一般的な決まりで送ります' : `院の決まりを付けて送ります（${rules.length} 文字）`;
      };

      /** 送る文。送れないときは理由を出して null */
      const compose = (again: boolean): string | null => {
        const a = talk.ask;
        if (!a.procedures.trim()) return say('術式を入力してください', true), null;
        if (!a.concern.trim() && !a.comment.trim()) return say('悩みか一言コメントを入力してください', true), null;
        if (again && !talk.fix.trim()) return say('直してほしいことを入力してください', true), null;
        const why = personal([a.procedures, a.progress, a.concern, a.comment, again ? talk.fix : ''].join('\n'), S.patient);
        if (why) return say(`送っていません。${why}`, true), null;
        const now = talk.replies[talk.i];
        return message(rules ?? DEFAULT_GUIDE, caseText(a), again && now ? { raw: now.raw, fix: talk.fix } : undefined);
      };
      /** jump = 共有メニューを使わず、ショートカットの画面に移って動かす */
      const send = async (again: boolean, jump = !navigator.share) => {
        // 決まりを読み終わる前に押したら、待ってもらう（待ってから開くと、押した扱いにならず開けない）
        if (rules === null) return say('院の決まりを読み込んでいます。少し待って、もう一度押してください', true);
        const t = compose(again);
        if (!t) return;
        const mine = (talk.wait = { at: Date.now(), again, jump });
        draw();
        box.scrollIntoView({ block: 'start' });
        if (jump) return void (location.href = shortcutUrl(t));
        try {
          await navigator.share({ text: t });
        } catch (e) {
          if (!live() || talk.wait !== mine) return;
          // iPad は、ショートカットを選んだときも「閉じた」と返す。区別できないので、何も言わずに待つ
          if ((e as Error).name === 'AbortError') return;
          console.error(e);
          talk.wait = null;
          draw();
          $<HTMLDetailsElement>('.pt-hand').open = true;
          say('共有メニューを開けませんでした。下の「ショートカットの画面で動かす」を試してください', true);
        }
      };
      const copy = async (t: string, ok: string) => {
        try {
          await navigator.clipboard.writeText(t);
          toast(ok);
        } catch {
          toast('コピーできませんでした', { error: true });
        }
      };
      const take = (t: string) => {
        const r = parse(t);
        if (!r) return say(t.trim() ? 'コピーされているのは、提案の返事ではないようです。ChatGPT の返事を全部コピーしてください' : '返事がコピーされていません', true);
        if (talk.replies.some((x) => x.raw === r.raw)) return say('前に受け取った返事と同じです。新しい返事が出てから、もう一度押してください', true);
        talk.replies.push(r);
        talk.i = talk.replies.length - 1;
        talk.fix = '';
        talk.wait = null;
        draw();
        $('.pt-out').scrollIntoView({ block: 'start' });
      };
      const receive = async () => {
        let t: string;
        try {
          t = await navigator.clipboard.readText();
        } catch {
          $<HTMLDetailsElement>('.pt-hand').open = true;
          return say('返事を読めませんでした。もう一度「返事を受け取る」を押し、続けて出る「ペースト」を押してください。だめなときは、下の欄に貼ってください', true);
        }
        if (live()) take(t);
      };
      const put = (k: number) => {
        const r = talk.replies[talk.i];
        const x = applyPlan(doc.get(), places, r.plans[k], r.notes);
        if (x.missing.includes('title')) return say('表紙の見出しが見つかりません。消した場合は、「取り消す」で戻してから選んでください', true);
        places = x.places;
        doc.set(x.doc);
        s.close();
        toast(x.missing.length ? '入れました。消した欄には入れていません' : x.kept.length ? '表紙に入れました。書きかえてある説明はそのままです' : '表紙と説明に入れました');
      };

      const field = (k: 'procedures' | 'progress' | 'concern' | 'comment', label: string, hint = '', rows = 0) =>
        `<label class="pt-f"><span>${label}</span>${rows ? `<textarea data-k="${k}" rows="${rows}" placeholder="${hint}">${esc(talk.ask[k])}</textarea>` : `<input data-k="${k}" value="${esc(talk.ask[k])}" placeholder="${hint}">`}</label>`;
      const seg = (k: 'sex' | 'scope' | 'revision' | 'english', label: string, o: [string, string][]) =>
        `<div class="mn-seg" role="group" aria-label="${label}">${o.map(([v, t]) => `<button data-s="${k}" data-v="${v}" class="${String(talk.ask[k]) === v ? 'on' : ''}" aria-pressed="${String(talk.ask[k]) === v}">${t}</button>`).join('')}</div>`;
      const warn = (t: string) => {
        const w = risky(t);
        return w.length ? `<small class="pt-w">避けたい表現：${esc(w.join('、'))}</small>` : '';
      };
      const result = (r: Reply) => {
        const notes = [r.notes.pre, r.notes.post1, r.notes.post2].filter(Boolean);
        return `<section class="pt-out"><div class="pt-h"><b>提案</b>${talk.replies.length > 1 ? `<span class="pt-n"><button class="mn-ib" data-go="-1" aria-label="前の提案" ${talk.i ? '' : 'disabled'}>‹</button>${talk.i + 1} / ${talk.replies.length}<button class="mn-ib" data-go="1" aria-label="次の提案" ${talk.i < talk.replies.length - 1 ? '' : 'disabled'}>›</button></span>` : ''}</div>
          ${r.plans.map((x, k) => `<div class="pt-c"><div><b>${esc(x.title)}</b>${x.lead ? `<p>${esc(x.lead)}</p>` : ''}${warn(`${x.title}\n${x.lead}`)}</div><button class="mn-btn" data-put="${k}">この案を入れる</button></div>`).join('')}
          ${r.notes.sub ? `<p class="pt-notes">表紙の術式：${esc(r.notes.sub)}</p>` : ''}
          ${notes.length ? `<p class="pt-notes">2 ページ目の説明：${esc(notes.join(' ／ '))}</p>${warn(notes.join('\n'))}` : ''}
          ${r.caption ? `<div class="pt-h"><b>キャプション</b><button class="mn-btn" data-cap>${ic('copy', 18)}コピー</button></div><div class="pt-cap">${esc(r.caption)}</div>${warn(r.caption)}` : ''}
          <div class="pt-f"><span>直してほしいこと</span><div class="pt-q">${['もう少しやわらかく', '短く', '別の方向の案を'].map((t) => `<button data-q="${t}">${t}</button>`).join('')}</div><textarea data-fix rows="2" aria-label="直してほしいこと" placeholder="例：案2の見出しを、もう少し上品に">${esc(talk.fix)}</textarea></div>
          <button class="mn-btn" data-again>再提案してもらう</button></section>`;
      };
      /**
       * 待ち画面。アプリから分かるのは押してからの時間だけなので、進み具合に見える表示はしない。
       * 時刻から数えるので、ショートカットの画面にいる間もずれない
       */
      const waiting = () => `<section class="pt-wait"><b>返事を待っています</b><span class="pt-time" role="timer"></span><small>頼んでからの時間</small>
          <p class="mn-p" data-hint></p>
          <button class="mn-btn pri" data-take>返事を受け取る</button>
          <div class="mn-2"><button class="mn-btn" data-resend>もう一度頼む</button><button class="mn-btn" data-stop>依頼に戻る</button></div>${talk.wait?.jump ? '' : `<small>${SHORTCUT} を選ばずに閉じたときは「もう一度頼む」</small>`}</section>`;
      let timer = 0, slow = false;
      const tick = () => {
        const e = box.querySelector('.pt-time');
        if (!live() || !talk.wait || !e) return clearInterval(timer);
        const ms = Math.max(0, Date.now() - talk.wait.at), sec = Math.floor(ms / 1000);
        e.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        const now = ms >= SLOW, hint = $('[data-hint]');
        if (hint.textContent && now === slow) return;
        slow = now;
        hint.textContent = slow ? '時間がかかっています。エラーや確認が出ていないか見てください。返事がないときは、もう一度頼むか、下の「うまくいかないとき」から手で貼れます。' : `${talk.wait.jump ? '返事ができたら、このアプリに戻って' : `共有メニューで「${SHORTCUT}」を選んでください。返事ができたら、`}「返事を受け取る」と、続けて出る「ペースト」を押してください。`;
      };
      const draw = () => {
        const r = talk.replies[talk.i];
        clearInterval(timer);
        const a = talk.ask;
        box.innerHTML = `
          <p class="pt-say" role="status" hidden></p>
          ${talk.wait ? waiting() : `${r ? result(r) : ''}
          <details class="pt-ask" ${r ? '' : 'open'}><summary>依頼の内容</summary>
            ${field('concern', '悩み', '例：鼻先の丸みと小鼻の広がり', 2)}${field('comment', '一言コメント', '例：お顔に溶け込む自然な鼻先に', 2)}
            <div class="pt-2">${field('procedures', '術式')}${field('progress', '経過', '例：術後1ヶ月')}</div>
            <div class="pt-2">${seg('sex', '性別', [['女性', '女性'], ['男性', '男性']])}${seg('scope', 'モニター', [['全顔モニター', '全顔'], ['部分モニター', '部分']])}${seg('revision', '他院修正', [['false', '他院修正なし'], ['true', 'あり']])}${seg('english', '英訳', [['false', '英訳なし'], ['true', 'あり']])}</div>
            <button class="mn-btn pri" data-send>ChatGPT に提案してもらう</button>
          </details>`}
          <p class="mn-p"><small>ChatGPT に送るのは文字だけです。写真・氏名・カルテ番号は送りません。表現は最後に確認してください。</small></p>
          <details class="pt-hand"><summary>うまくいかないとき・初めて使うとき</summary>
            <p class="mn-p">この端末の「ショートカット」に、名前が <b>${SHORTCUT}</b> のものが必要です。中身は次の順です。</p>
            <ol><li>モデルを使用：ChatGPT を選び、依頼文に「ショートカットの入力」を入れる</li><li>クリップボードにコピー：1 の返事</li></ol>
            <p class="mn-p">一番上の「…から…を受け取る」で「共有シートに表示」をオンにします。最後に「通知を表示」を足すと、返事ができたことが分かります。</p>
            <p class="mn-p">共有メニューに出ないときは、メニューの「その他」や「アクションを編集」を見てください。</p>
            <button class="mn-btn" data-jump>ショートカットの画面で動かす</button>
            <p class="mn-p">動かないときは、依頼文をコピーして ChatGPT に貼り、返事を下に貼ってください。</p>
            <button class="mn-btn" data-copy>依頼文をコピー</button>
            <label class="pt-f"><span>ChatGPT の返事</span><textarea data-raw rows="3"></textarea></label><button class="mn-btn" data-split>この返事を使う</button>
          </details>
          <details class="pt-rule"><summary>文章の決まり <small></small></summary><div data-rule></div></details>`;
        note();
        if (talk.wait) {
          tick();
          timer = window.setInterval(tick, 1000);
        }
      };
      const ruleForm = () => {
        const e = $('[data-rule]');
        if (e.firstChild || rules === null) return;
        if (failed) return void (e.innerHTML = '<p class="mn-p">Dropbox から読めませんでした。ネットにつないで、開き直してください。</p>');
        e.append(h(`<div class="pt-f"><small>院の Dropbox の _Aligne に置き、ほかの端末でも使います。過去のキャプションを例として足すと、文体が近づきます。患者様の情報は入れないでください。</small><textarea rows="12" aria-label="文章の決まり">${esc(rules)}</textarea><button class="mn-btn" data-keep>Dropbox に保存</button></div>`));
      };
      const keep = async (b: HTMLButtonElement) => {
        const t = $<HTMLTextAreaElement>('[data-rule] textarea').value.trim();
        if (!t) return say('決まりが空です', true);
        if (!dbx.isLoggedIn()) return say('先に Dropbox にログインしてください', true);
        if (/\d{5,}/.test(t.normalize('NFKC'))) return say('保存していません。5 桁以上の数字が入っています（カルテ番号ではありませんか）', true);
        b.disabled = true;
        try {
          await dbx.writeAligneJson(GUIDE_FILE, { v: 1, text: t });
          guide = rules = t;
          failed = false;
          toast(t.length > 4000 ? '保存しました。長いので、送れないときは短くしてください' : '保存しました');
          if (live()) note();
        } catch (e) {
          console.error(e);
          if (live()) say(`保存できませんでした。${String((e as Error).message ?? e)}`, true);
        }
        b.disabled = false;
      };

      box.addEventListener('input', (e) => {
        const t = e.target as HTMLTextAreaElement;
        if (t.dataset.k) talk.ask[t.dataset.k as 'concern'] = t.value;
        else if ('fix' in t.dataset) talk.fix = t.value;
      });
      box.addEventListener('toggle', (e) => (e.target as HTMLElement).matches('.pt-rule[open]') && void loading.then(() => live() && ruleForm()), true);
      box.addEventListener('click', (e) => {
        const b = (e.target as Element).closest('button');
        if (!b) return;
        const d = b.dataset;
        if (d.s) {
          const k = d.s as 'sex';
          (talk.ask as unknown as Record<string, unknown>)[k] = d.v === 'true' ? true : d.v === 'false' ? false : d.v;
          b.parentElement!.querySelectorAll('button').forEach((x) => (x.classList.toggle('on', x === b), x.setAttribute('aria-pressed', String(x === b))));
        } else if (d.q) {
          talk.fix = [talk.fix.trim(), d.q].filter(Boolean).join('。');
          $<HTMLTextAreaElement>('[data-fix]').value = talk.fix;
        } else if (d.go) (talk.i += +d.go), draw();
        else if (d.put) put(+d.put);
        else if ('send' in d) void send(false);
        else if ('again' in d) void send(true);
        else if ('take' in d) void receive();
        else if ('resend' in d) void send(!!talk.wait?.again, talk.wait?.jump);
        else if ('jump' in d) void send(talk.wait ? talk.wait.again : !!talk.fix.trim() && !!talk.replies.length, true);
        else if ('stop' in d) (talk.wait = null), draw();
        else if ('split' in d) take($<HTMLTextAreaElement>('[data-raw]').value);
        else if ('cap' in d) void copy(talk.replies[talk.i].caption, 'キャプションをコピーしました');
        else if ('copy' in d) {
          const t = compose(!!talk.fix.trim() && !!talk.replies.length);
          if (t) void copy(t, '依頼文をコピーしました');
        } else if ('keep' in d) void keep(b);
      });
      draw();
    },
  };
}
