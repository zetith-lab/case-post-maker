/**
 * 守屋先生モードの文章：ChatGPT への依頼文を組む・返事を分ける・ひな形の文字に入れる。
 * 画面は propose.ts。ここは文字と作品だけを扱う。
 */
import { tight } from '../doc/note';
import type { Doc, Layer, TextLayer } from '../doc/types';
import type { Patient } from '../dropbox';
import { BIG, coverText, LEAD, TODO } from './post';

/** iPad・iPhone の「ショートカット」に作る名前 */
export const SHORTCUT = 'AligneGPT';
export const GUIDE_FILE = '守屋先生モード_文章.json';

export interface Ask {
  procedures: string; progress: string; sex: '女性' | '男性'; scope: '全顔モニター' | '部分モニター'; revision: boolean; concern: string; comment: string; english: boolean;
}
export interface Plan { title: string; lead: string }
export interface Notes { pre: string; post1: string; post2: string }
/** titles：見出し（改行は「／」）。leads：どの見出しとも組み合わせられる説明行。edited：先生が画面で直した */
export interface Reply { raw: string; titles: string[]; leads: string[]; notes: Notes; caption: string; edited?: boolean }

/** 院の決まりを Dropbox に置いていないときに使う、一般的な決まり */
export const DEFAULT_GUIDE = `あなたは美容クリニックの症例投稿の文章を作るアシスタントです。
・です・ます調。やわらかく、1 文は短く
・医療広告ガイドラインに反する表現（最上級、効果の保証、満足度、誇張、安全の断定）は使わない`;

const FORMAT = `# 守ること
・患者様についての事実（悩み・術式・経過）は、依頼に書かれたものだけを使う。書かれていない診断・数値・施術・結果・感想は足さない
・術式の一般的な目的や、医師がどう考えて組み立てるかは説明してよい。効果や満足度は作らない
・価格・リスク・副作用、患者様の氏名や年齢は書かない
・見出しと説明行は、案ごとに言い方の方向を変える
・見出しと説明行は別々に選んで組み合わせるので、どれを合わせても意味が通り、同じ言葉が重ならないようにする
・見出しに術式名を並べない（術式はアプリが別の行に入れる）

# キャプションの書き方
・そのまま投稿できる、完成した文章にする。要約や箇条書きだけで終わらせない
・日本語の本文は 500〜700 文字（ハッシュタグと英訳は数えない）。英訳を付けるときは 100〜130 語にまとめる。全部で 2,000 文字以内
・悩みを 1 つずつ取り上げ、「どんな印象につながりやすいか」「どの術式で、何を整えるためか」までつなげて書く。目的がはっきりしない術式は、推測せず術式名だけを書く。原因は一般的な話として書き、この患者様の診断にしない
・複数の術式があれば、組み合わせる理由も書く
・一言コメントは写すだけにせず、医師の考え方として 2〜3 文に広げる
・どの症例にも使える文だけで埋めない。この症例の悩みと術式に沿った内容を中心にする
・同じ内容を言いかえて文字数を増やさない
・順番、文体、あいさつ、ハッシュタグの決まりが上にあれば、それに従う
・答える前に、抜けた項目や、短すぎる段落がないか見直す

# 答え方
次の形だけで答える。前置き、説明、飾りの記号は付けない。
[見出し]
1行A：全角12文字以内。例：鼻整形で中顔面すっきり
1行B：
2行A：2行で、改行は「／」で書く。1行は全角12文字以内。「きっかけや手段で／変化や印象へ」の流れが基本。例：小さな変化でも／洗練された印象へ
2行B：
・目立たせたい言葉があれば、見出しの中の1か所（2〜6文字）だけを「」で囲む。なくてもよい
[説明行]
A：見出しの下に小さく入れる一文。全角20文字以内で施術の工夫を書く。例：今ある鼻筋を活かして、鼻先を整える
B：
C：
[説明]
術前：術前の気になる点を全角9文字以内
変化：変化したところを全角9文字以内
工夫：工夫したところを全角9文字以内
[キャプション]
上の「キャプションの書き方」に沿った全文（途中で省略しない）`;

/** AFTER 6M → 術後6ヶ月 */
export function progressOf(label: string): string {
  if (/^JUST/i.test(label)) return '術直後';
  const m = label.match(/(\d+)\s*(D|W|M|Y)/i);
  return m ? `術後${m[1]}${{ D: '日', W: '週間', M: 'ヶ月', Y: '年' }[m[2].toUpperCase() as 'D' | 'W' | 'M' | 'Y']}` : '';
}

export function caseText(a: Ask): string {
  return [
    `【術式】${a.procedures.trim()}`,
    `【経過】術前／${a.progress.trim()}`,
    `【属性】${a.sex}・${a.scope}・他院修正${a.revision ? 'あり' : 'なし'}`,
    `【悩み】${a.concern.trim()}`,
    `【一言コメント】${a.comment.trim()}`,
    `【英訳】${a.english ? 'あり（キャプションの最後に英訳を続ける）' : 'なし'}`,
  ].join('\n');
}
export function message(guide: string, body: string, again?: { raw: string; fix: string }): string {
  return [guide.trim(), FORMAT, `# 依頼\n${body}`, again && `# 前回の答え\n${again.raw}`, again && `# 直してほしいこと\n${again.fix.trim()}\n\n直したあと、上の「答え方」の形で全部を出し直す。`].filter(Boolean).join('\n\n');
}
export const shortcutUrl = (text: string) => `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT)}&input=text&text=${encodeURIComponent(text)}`;

/** 患者が分かる言葉が入っていないか。入っていれば、その理由（送らない） */
export function personal(text: string, p: Patient | null): string | null {
  const t = text.normalize('NFKC').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  const flat = t.replace(/[\s・_-]/g, '');
  if (p?.karte && flat.includes(p.karte.normalize('NFKC'))) return 'カルテ番号が入っています';
  if (/\d{5,}/.test(t.replace(/\d{1,3}(,\d{3})+/g, ''))) return '5 桁以上の数字が入っています（カルテ番号ではありませんか）';
  if (p?.kana) {
    const kana = p.kana.normalize('NFKC').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
    const parts = kana.split(/[\s・_]+/).filter(Boolean);
    // 2 文字以下の名前は「ハナ」のように普通の言葉と重なるので、敬称が付くときだけ
    if (flat.includes(parts.join('')) || parts.some((x) => (x.length > 2 ? flat.includes(x) : flat.includes(`${x}様`) || flat.includes(`${x}サン`)))) return '患者様の名前が入っています';
  }
  const m = t.match(/([一-龠々]{1,5})\s*様/g)?.find((x) => !/(患者|皆|客|同|仕|多|有|模|異)\s*様$/.test(x));
  return m ? `「${m}」は名前ではありませんか` : null;
}

/** 「1行A：〇〇」の並びを分ける。目印のない行は、前の案の 2 行目とみなす */
function options(s = ''): string[] {
  const out: string[] = [];
  let named = false;
  for (const x of s.split('\n').map((v) => v.replace(/^[ \t・*-]+/, '').trim()).filter(Boolean)) {
    const m = x.match(/^(?:[1-3１-３]\s*行\s*[A-DＡ-Ｄ1-4１-４]?|案?\s*[A-DＡ-Ｄ1-4１-４])\s*[：:.．)）]\s*(.*)$/);
    if (m) (named = true), out.push(m[1]);
    else if (named) out[out.length - 1] = [out[out.length - 1], x].filter(Boolean).join('／');
    else out.push(x);
  }
  return [...new Set(out.map((x) => x.replace(/^[「『]([^「」『』]*)[」』]$/, '$1').replace(/^[（(]?(なし|無し)[)）]?[。.]?$/, '').trim()).filter(Boolean))];
}
/** 先生が画面で直した返事を、答え方の形に戻す（再提案に付ける） */
export const asText = (r: Reply): string =>
  [`[見出し]`, ...r.titles, '[説明行]', ...r.leads, '[説明]', `術前：${r.notes.pre}`, `変化：${r.notes.post1}`, `工夫：${r.notes.post2}`, '[キャプション]', r.caption].join('\n');

/** 返事を分ける。見出しが 1 つもなければ null */
export function parse(raw: string): Reply | null {
  const t = raw.replace(/\r/g, '').replace(/\*\*/g, '');
  const part: Record<string, string> = {};
  const re = /^[ \t#>・-]*[[［【]\s*(見出し|説明行|説明|キャプション)\s*[\]］】][ \t]*/gm;
  const at = [...t.matchAll(re)];
  at.forEach((m, i) => (part[m[1].normalize('NFKC').replace(/\s/g, '')] ??= t.slice(m.index! + m[0].length, at[i + 1]?.index ?? t.length).trim()));
  const get = (s: string | undefined, k: string) => (s?.match(new RegExp(`^[ \\t・-]*${k}[ \\t]*[：:][ \\t]*(.+)$`, 'm'))?.[1] ?? '').trim().replace(/^[「『]([^「」『』]*)[」』]$/, '$1');
  const titles = options(part['見出し']);
  if (!titles.length) return null;
  return { raw: raw.trim(), titles, leads: options(part['説明行']), notes: { pre: get(part['説明'], '術前'), post1: get(part['説明'], '変化'), post2: get(part['説明'], '工夫') }, caption: part['キャプション'] ?? '' };
}

/** 医療広告ガイドラインで避けたい言葉（見落としを減らすための目印。最後は先生が確かめる） */
const RISKY = /最高|最大限|No\.?\s*1|ナンバーワン|日本一|世界一|一番|最先端|他院より|絶対|必ず|100\s*[%％]|完全に|完璧|確実|一生もの|痛くない|痛みなし|腫れない|ダウンタイムなし|安全|リスクなし|満足|喜んで(?:いただ|頂|くださ|もら)|別人|劇的|生まれ変わ|誰でも|今だけ|激安|先着/gi;
export const risky = (s: string): string[] => [...new Set(s.normalize('NFKC').match(RISKY) ?? [])];

/* ---------- ひな形に入れる ---------- */
export type Slot = 'title' | 'pre' | 'post1' | 'post2';
const HINT: Partial<Record<Slot, string>> = { pre: TODO.pre, post1: TODO.post1, post2: TODO.post2 };
/** ids：見出しは行や目立たせる言葉で分かれ、説明行が付くこともあるので、全部を覚える */
export interface Place { id: string; put: string; ids?: string[] }
export type Places = Partial<Record<Slot, Place>>;

/** 開いたときのひな形から、入れる場所を覚える */
export function findPlaces(d: Doc): Places {
  const out: Places = {};
  for (const l of d.pages.flatMap((p) => p.layers)) {
    if (l.kind !== 'text') continue;
    if (l.name === BIG || l.name === LEAD) {
      if (out.title) out.title.ids!.push(l.id);
      else out.title = { id: l.id, put: l.text, ids: [l.id] };
    }
    for (const k of Object.keys(HINT) as Slot[]) if (l.text === HINT[k]) out[k] ??= { id: l.id, put: l.text };
  }
  return out;
}
/**
 * 案を作品に入れる。見出しと説明行は選んだ案で組み直す。
 * 2 ページ目の説明は、先生が書きかえていたら触らない（ひな形のまま、または前の案のままのときだけ入れる）。
 */
export function applyPlan(d: Doc, places: Places, plan: Plan, notes: Notes): { doc: Doc; places: Places; missing: Slot[]; kept: Slot[] } {
  const want: Record<Slot, string> = { title: plan.title, ...notes };
  const next: Places = { ...places }, kept: Slot[] = [];
  const done = new Set<Slot>();
  const swap = (l: Layer): Layer => {
    const k = (Object.keys(places) as Slot[]).find((x) => x !== 'title' && places[x]!.id === l.id);
    if (!k || l.kind !== 'text') return l;
    done.add(k);
    if (!want[k]) return l;
    if (l.text !== places[k]!.put) return kept.push(k), l;
    const t: TextLayer = tight({ ...l, text: want[k] });
    // 線が下に付く説明は、下の端を動かさない（長くなっても線に重ならない）
    if (k !== 'post2') t.y = l.y + l.h - t.h;
    next[k] = { id: l.id, put: t.text };
    return t;
  };
  // 見出しは案によって行の数も文字の数も変わるので、前の文字と入れかえて組み直す
  const old = places.title?.ids ?? [];
  const big = (p: Doc['pages'][number]): Layer[] => {
    const at = p.layers.findIndex((l) => old.includes(l.id));
    if (at < 0 || !want.title) return p.layers;
    done.add('title');
    const c = coverText(p, want.title, plan.lead);
    const put = c.lead ? [...c.big, c.lead] : c.big;
    next.title = { id: put[0].id, put: want.title, ids: put.map((l) => l.id) };
    return p.layers.flatMap((l, i) => (i === at ? put : old.includes(l.id) ? [] : [l]));
  };
  const doc = { ...d, pages: d.pages.map((p) => ({ ...p, layers: big(p).map(swap) })) };
  return { doc, places: next, missing: (Object.keys(want) as Slot[]).filter((k) => want[k] && !done.has(k)), kept };
}
