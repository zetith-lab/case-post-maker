/**
 * ゼティスビューティークリニック公式サイト（https://zetithbeautyclinic.com/ja-jp/）の公開情報より（2026-12 調べ）。
 * Instagram ID は各医師のプロフィールページに載っていたものだけ。載っていない・確認できないものは空（設定画面で入力できる）。
 * 医師ページ: https://zetithbeautyclinic.com/ja-jp/doctors/<名前>/ ／ 院ページ: https://zetithbeautyclinic.com/ja-jp/clinics/<院>/
 */

/** 院の住所（院の id → 住所とアクセス）。公式の院ページに郵便番号の記載はない */
export const CLINIC_ADDRESS: Record<string, string> = {
  ginza: '東京都中央区銀座4丁目2-17 銀座111レジャービル13F（銀座駅C6出口 徒歩約0分／有楽町駅 徒歩約1分／日比谷駅 徒歩約2分）',
  ikebukuro: '東京都豊島区南池袋1-22-1 池袋1221ビル 3・4・5階（池袋駅 東口 徒歩1分）',
  shinjuku: '東京都新宿区新宿4-4-1 第1スカイビル7F（新宿三丁目駅 徒歩約1分／JR新宿駅 徒歩約3分）',
  osaka: '大阪府大阪市中央区西心斎橋1-10-40 サンメゾン心斎橋セレブリテ2F（心斎橋駅 8番出口 徒歩2分）',
  fukuoka: '福岡市中央区天神2-3-24 天神ルーチェビル3F（地下鉄天神駅 徒歩6分／西鉄福岡（天神）駅 徒歩6分）',
};

export interface OfficialDoctor {
  /** 重複を防ぐための固定の名前（ローマ字） */
  key: string;
  name: string;
  title: string;
  /** 所属の院の id（先頭が主たる院） */
  clinics: string[];
  /** Instagram ID（@ なし）。確認できなければ空 */
  handle: string;
}
const D = (key: string, name: string, title: string, clinics: string[], handle = ''): OfficialDoctor => ({ key, name, title, clinics, handle });
export const OFFICIAL_DOCTORS: OfficialDoctor[] = [
  D('tetsu', '鉄 鑠', '理事長', ['ginza'], 'zetith_tetsu'),
  D('wang-su', '王 蘇', '銀座院 統括院長', ['ginza'], 'zetith_wangsu'),
  D('tachibana', '橘 澄', '銀座院 院長', ['ginza'], 'dr.kiyomi_t.zetith'),
  D('ogawa', '小川 悟史', '銀座院 副院長', ['ginza'], 'zetith_ogawa'),
  D('moriya', '守屋 亜妃', '銀座院 医師', ['ginza'], 'zetith.aki'),
  D('nakamura', '中村 宏光', '銀座院 医師', ['ginza'], 'zetith_nakamura'),
  D('nomura', '野村 直人', '麻酔科専門医', ['ginza']),
  D('takanashi', '髙梨 遼', '銀座院 非常勤医師', ['ginza']),
  D('kizuka', '木塚 雄一郎', '銀座院 非常勤医師', ['ginza']),
  D('kiribuchi', '桐渕 英人', '銀座院 非常勤医師', ['ginza']),
  D('soejima', '副島 直人', '新宿院 院長', ['shinjuku'], 'soejima_zetith'),
  D('arai', '新井 佑梨', '新宿院 医師', ['shinjuku'], 'zetith.yuri'),
  D('hayashi', '林 みどり', '新宿院 非常勤医師', ['shinjuku'], 'dr__midori'),
  D('kitamura', '北村 翔', '池袋院 院長', ['ikebukuro'], 'zetith.kitamura'),
  D('kusumoto', '楠本 拓哉', '大阪心斎橋院 院長', ['osaka'], 'zetith.kusumoto'),
  D('yamada', '山田 真由香', '大阪院 医師', ['osaka'], 'zetith.mayuka_yamada'),
  D('uekihara', '上木原 達哉', '非常勤医師（大阪・福岡）', ['osaka', 'fukuoka'], 'dr_uekihara'),
  D('tong', '佟 暁寧', '大阪静脈瘤クリニック 院長', ['osaka'], 'zetith.tong'),
  D('hane', '羽根 和秀', '福岡院 院長', ['fukuoka'], 'zetith_hane'),
  // 歯科（ゼティスデンタルクリニック銀座）。プロフィールを確認できていないので ID は空
  D('sakuma', '佐久間 絢子', '審美歯科 院長', ['ginza']),
  D('goto', '後藤 梨杏', '歯科医師', ['ginza']),
  D('uozumi', '魚住 周平', '歯科医師', ['ginza']),
  D('yajima', '矢嶋 愛加', '歯科医師', ['ginza']),
];
