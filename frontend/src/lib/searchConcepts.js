// Visitor language to covenant-type stems.
//
// The list endpoint ORs at most eight ILIKE terms, and those terms have to be
// the English ids the index stores. A menu of kinds cannot learn a redeem
// script that did not exist when the menu was written. This module does two
// smaller things instead: a fixed lexicon of how people actually ask for the
// kinds Covex already builds, and a fuzzy read of whatever stem is sitting on
// a row the page has already loaded. A kind that shows up tomorrow is found
// by its own id, with no list to edit.

const EXACT_ONLY = new Set(['kaspa', 'kas', 'mainnet', 'covenant', 'covex', 'studio', 'wallet']);

const STOP = new Set([
  'or', 'and', 'the', 'for', 'with', 'from', 'that', 'this', 'just', 'only', 'any', 'all',
  'not', 'but', 'you', 'your', 'are', 'was', 'has', 'have', 'its', 'into', 'onto', 'over',
  'in', 'on', 'of', 'an', 'at', 'by', 'is', 'it', 'be', 'as', 'up', 'my', 'no', 'so', 'if', 'ok', 'we',
  'de', 'la', 'le', 'el', 'los', 'las', 'un', 'una', 'une', 'des', 'du', 'en', 'et', 'ou', 'les', 'aux',
  'und', 'der', 'die', 'das', 'ein', 'eine', 'von', 'zu', 'mit', 'auf', 'fur', 'im', 'am',
  'di', 'da', 'do', 'del', 'della', 'il', 'lo', 'gli', 'che', 'per', 'con', 'delle',
  'het', 'een', 'van', 'voor', 'met', 'niet',
  've', 'ile', 'bir', 'icin',
  'na', 'od', 'za', 'nie', 'to', 'jest', 'sie',
  'ili', 'eto', 'это', 'или', 'на', 'по', 'из', 'от',
  'من', 'في', 'على', 'الى', 'و',
  '的', '了', '和', '是', '在',
  'を', 'は', 'の', 'が', 'に',
  '에', '의', '를', '은', '는',
]);

export function foldText(raw) {
  return String(raw || '')
    .replace(/ß/g, 'ss')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ø/g, 'o')
    .replace(/ł/g, 'l')
    .replace(/đ/g, 'd')
    .replace(/ð/g, 'd')
    .replace(/þ/g, 'th')
    .replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

export function searchTokens(raw) {
  return foldText(raw)
    .split(/[\s,/|+]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOP.has(token));
}

function editDistance(a, b) {
  const limit = 2;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = new Array(b.length + 1);
  let curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > limit) return limit + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[b.length];
}

// Exact, a real prefix, or a small edit. Same-length edits wait until six
// characters so "part" does not become "pari" and "spell" does not become "spiel".
export function fuzzyWord(token, word) {
  if (!token || !word || STOP.has(token)) return false;
  if (token === word) return true;
  if (EXACT_ONLY.has(token) || EXACT_ONLY.has(word)) return false;
  if (token[0] !== word[0]) return false;
  if (token.length >= 4 && word.startsWith(token) && word.length > token.length) return true;
  const allowed = token.length <= 3 ? 0 : token.length <= 5 ? 1 : 2;
  if (!allowed) return false;
  const diff = Math.abs(token.length - word.length);
  if (diff === 0 && token.length < 6) return false;
  if (diff > allowed) return false;
  return editDistance(token, word) <= allowed;
}

function words(list) {
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const folded = foldText(item);
    if (!folded || seen.has(folded)) continue;
    seen.add(folded);
    out.push(folded);
  }
  return Object.freeze(out);
}

function concept(id, query, wordList, extra = {}) {
  return Object.freeze({
    id,
    query: Object.freeze(query),
    words: words(wordList),
    kinds: Object.freeze(extra.kinds || query.filter((term) => term.includes('_') || term.startsWith('p2sh-') || term.includes('-'))),
    standing: Object.freeze(extra.standing || []),
  });
}

const BET_QUERY = Object.freeze([
  'parimutuel_bid', 'binary_oracle_select', 'conditional_pool', 'conditional_outcome',
  'oracle', 'prediction', 'market', 'bet',
]);
const PRICE_QUERY = Object.freeze([
  'binary_oracle_select', 'conditional_outcome', 'conditional_pool', 'oracle',
  'price', 'ath', 'parimutuel_bid',
]);
const SPORTS_QUERY = Object.freeze([
  'chess_clock', 'tictactoe_grid', 'checkers', 'chess', 'tictactoe',
]);

export const SEARCH_CONCEPTS = Object.freeze([
  concept('bet', BET_QUERY, [
    'bet', 'bets', 'betting', 'wager', 'wagers', 'wagering', 'odds', 'bookie', 'bookmaker',
    'parimutuel', 'pari-mutuel', 'parlay', 'punt', 'punter', 'vig', 'juice', 'longshot', 'degen',
    'prediction', 'predictions', 'predict', 'market', 'markets', 'prediction market', 'prediction markets',
    'betting market', 'pred market',
    'apuesta', 'apuestas', 'pronostico', 'prediccion', 'mercado', 'cuota', 'cuotas', 'casa de apuestas',
    'parier', 'pronostic', 'cote', 'cotes', 'marche',
    'wette', 'wetten', 'wettanbieter', 'vorhersage', 'prognose', 'quote', 'quoten',
    'aposta', 'apostas', 'previsao', 'palpite', 'cotacao',
    'scommessa', 'scommesse', 'previsione',
    'weddenschap', 'gokken', 'voorspelling',
    'zaklad', 'zaklady', 'prognoza',
    'bahis', 'tahmin', 'oran', 'piyasa',
    'ставка', 'ставки', 'прогноз', 'коэффициент', 'рынок',
    'رهان', 'مراهنة', 'توقع', 'توقعات', 'احتمالات',
    '投注', '下注', '博彩', '预测', '预测市场', '赔率', '盘口',
    '賭け', 'ベット', '予想', '予測', 'オッズ', '予測市場',
    '베팅', '도박', '예측', '예측시장', '배당',
    'सट्टा', 'बाजी', 'भविष्यवाणी', 'दांव',
    'taruhan', 'prediksi', 'peluang',
    'cuoc', 'dự đoán', 'ty le', 'cá cược',
    'הימור', 'חיזוי',
    'vadslagning', 'forutsagelse',
  ], { kinds: ['parimutuel_bid', 'binary_oracle_select', 'conditional_pool', 'conditional_outcome', 'oracle'] }),
  concept('price', PRICE_QUERY, [
    'price', 'prices', 'pricing', 'quote', 'quotes', 'ath', 'all time high', 'all-time high',
    'precio', 'precios', 'cotizacion',
    'prix', 'cours',
    'preis', 'preise',
    'preco', 'cotacao',
    'prezzo', 'prezzi', 'quotazione',
    'prijs', 'koers',
    'cena', 'ceny',
    'fiyat',
    'цена', 'цены',
    'سعر', 'اسعار',
    '价格', '报价',
    '価格', '値段',
    '가격', '시세',
    'कीमत', 'भाव',
    'harga',
    'gia', 'giá',
    'מחיר',
    'pris',
  ], { kinds: ['binary_oracle_select', 'conditional_outcome', 'conditional_pool', 'oracle', 'parimutuel_bid'] }),
  concept('sports', SPORTS_QUERY, [
    'sport', 'sports', 'game', 'games', 'gameplay', 'esport', 'esports', 'athletics',
    'deporte', 'deportes', 'juego', 'juegos',
    'jeux',
    'sportart',
    'esporte', 'esportes', 'jogos',
    'gioco', 'giochi',
    'spellen',
    'gry',
    'spor', 'oyun', 'oyunlar',
    'спорт', 'игра', 'игры',
    'رياضة', 'لعبة',
    '体育', '运动', '游戏', '比赛',
    'スポーツ', '試合', 'ゲーム',
    '스포츠', '경기',
    'खेल', 'खेलकूद',
    'olahraga', 'permainan',
    'the thao', 'thể thao',
    'ספורט',
    'idrott',
    'checkers', 'draughts',
  ], {
    kinds: ['chess_clock', 'tictactoe_grid', 'checkers', 'chess'],
    standing: ['standing-chess', 'standing-tictactoe'],
  }),
  concept('chess', ['chess_clock', 'chess'], [
    'chess', 'chessboard', 'clocked', 'staunton', 'fide', 'ajedrez', 'echecs', 'schach', 'xadrez', 'scacchi', 'schaak', 'szachy', 'satranc', 'шахматы', 'شطرنج', '国际象棋', 'チェス', '체스', 'शतरंज', 'catur', 'cờ vua', 'שחמט', 'schack',
  ], { kinds: ['chess_clock', 'chess'], standing: ['standing-chess'] }),
  concept('grid', ['tictactoe_grid', 'tictactoe', 'grid'], [
    'tictactoe', 'tic-tac-toe', 'tic tac toe', 'noughts', 'crosses', 'noughts and crosses', 'grid',
    'tres en raya', 'morpion', 'gatto',
  ], { kinds: ['tictactoe_grid', 'tictactoe'], standing: ['standing-tictactoe'] }),
  concept('raffle', ['raffle', 'ticket', 'tickets', 'king', 'draw', 'hall', 'lucky', 'kaspian'], [
    'raffle', 'lottery', 'giveaway', 'loteria', 'sorteo', 'rifa', 'boleto', 'boletos',
    'loterie', 'tombola', 'billet', 'billets',
    'verlosung', 'gewinnspiel',
    'bilhete',
    'lotteria', 'biglietto',
    'loterij',
    'loteria', 'bilet',
    'çekiliş', 'piyango',
    'лотерея', 'розыгрыш', 'билет',
    'يانصيب',
    '抽奖', '彩票',
    '抽選', '宝くじ',
    '추첨', '복권',
    'लॉटरी', 'राफल',
    'undian', 'lotre',
    'xo so', 'xổ số',
    'הגרלה',
    'lotteri',
  ], { kinds: ['raffle_ten', 'raffle_lucky', 'raffle'] }),
  concept('deadman', ['deadman', 'switch', 'heir', 'silence'], [
    'deadman', 'dead man', "dead man's switch", 'heir', 'silence', 'inactivity',
    'heredero', 'heritier', 'erbe', 'herdeiro', 'erede', 'erfgenaam', 'spadkobierca', 'miras', 'наследник', 'وارث', '继承人', '相続', '상속', 'वारिस', 'ahli waris', 'thừa kế', 'יורש', 'arvinge',
  ], { kinds: ['deadman'] }),
  concept('vault', ['timelock', 'hashlock', 'vault'], [
    'timelock', 'time lock', 'time-lock', 'vault', 'vesting', 'vest', 'hodl',
    'bloqueo', 'cofre', 'coffre', 'tresor', 'zeit Schloss', 'zeitschloss', 'cofre', 'caveau', 'kasa', 'сейф', 'خزنة', '时间锁', 'タイムロック', '타임락', 'तिजोरी', 'brankas', 'két', 'כספת',
  ], { kinds: ['timelock', 'hashlock'] }),
  concept('age', ['rcsv'], [
    'rcsv', 'output age', 'relative timelock', 'relative time', 'csv lock',
  ], { kinds: ['rcsv', 'relative_timelock'] }),
  concept('secret', ['hashlock', 'htlc'], [
    'hashlock', 'hash lock', 'preimage', 'secret', 'password', 'htlc', 'atomic swap', 'atomic',
    'secreto', 'geheimnis', 'segredo', 'segreto', 'geheim', 'gizli', 'секрет', 'سر', '秘密', '비밀', 'रहस्य', 'rahasia', 'bí mật', 'סוד', 'hemlighet',
  ], { kinds: ['hashlock', 'htlc'] }),
  concept('escrow', ['escrow_bound', 'escrow', 'oracle_escrow'], [
    'escrow', 'two-key escrow', 'two key escrow', 'fideicomiso', 'sequestre', 'treuhand', 'cauzione', 'emanet', 'эскроу', 'ضمان', '托管', 'エスクロー', '에스크로', 'एस्क्रो', 'escrow',
  ], { kinds: ['escrow_bound', 'escrow', 'oracle_escrow'] }),
  concept('multisig', ['multisig'], [
    'multisig', 'multisignature', 'multi-sig', 'several keys', 'two of three',
    'multifirma', 'multifirme', 'mehrfach', 'coklu imza', 'мультиподпись', 'متعدد', '多签', 'マルチシグ', '다중서명', 'बहुहस्ताक्षर',
  ], { kinds: ['multisig'] }),
  concept('decay', ['timedecay'], [
    'timedecay', 'time decay', 'decaying', 'decay', 'desvanecimiento', 'verfall', 'decadimento',
  ], { kinds: ['timedecay'] }),
  concept('channel', ['channel'], [
    'channel', 'state channel', 'payment channel', 'canal', 'kanal', 'canale', 'канал', 'قناة', '通道', 'チャネル', '채널', 'चैनल',
  ], { kinds: ['channel'] }),
  concept('winner', ['winner_bound'], [
    'winner bound', 'pay one key', 'pay the winner', 'pagar al ganador',
  ], { kinds: ['winner_bound'] }),
  concept('keep', ['p2sh-keep'], [
    'refreshing lock', 'refreshing', 'keepalive', 'keep lock',
  ], { kinds: ['keep', 'p2sh-keep'] }),
  concept('whitelist', ['p2sh-whitelist'], [
    'pay list', 'whitelist', 'allowlist', 'lista blanca', 'liste blanche', 'allow list',
  ], { kinds: ['whitelist', 'p2sh-whitelist'] }),
  concept('seats', ['silverscript'], [
    'open seats', 'silver script', 'silverscript',
  ], { kinds: ['silverscript'] }),
  concept('zkchess', ['zk_chess_event'], [
    'zk chess', 'zero knowledge chess', 'zkchess',
  ], { kinds: ['zk_chess_event'] }),
  concept('zkmarket', ['zk_market_escrow'], [
    'zk market', 'zero knowledge market', 'zkmarket',
  ], { kinds: ['zk_market_escrow'] }),
  concept('script', ['p2sh-commitment', 'raw-covenant', 'generic-covenant'], [
    'raw covenant', 'generic covenant', 'hidden script', 'any script', 'script commitment',
  ], { kinds: ['p2sh-commitment', 'raw-covenant', 'generic-covenant'] }),
  concept('night', ['night', 'reveal'], [
    'night reveal', 'the night reveal',
  ]),
  concept('courier', ['htlc', 'courier', 'seal'], [
    'courier', 'courier seal',
  ], { kinds: ['htlc'] }),
  concept('year', ['year', 'gate'], [
    'year gate',
  ]),
  concept('onekey', ['singlesig'], [
    'singlesig', 'single sig', 'one key', 'my key', 'checksig', 'signature',
    'firma', 'clave', 'signature', 'unterschrift', 'schluessel', 'assinatura', 'imza', 'подпись', 'مفتاح', '签名', '署名', '서명', 'हस्ताक्षर', 'tanda tangan', 'chu ky', 'חתימה', 'signatur',
  ], { kinds: ['singlesig'] }),
]);

function wordHits(folded, tokens, word) {
  if (!word) return false;
  if (word.includes(' ')) return folded.includes(word);
  if (/[^\u0000-\u024f]/.test(word)) return folded.includes(word);
  return tokens.some((token) => fuzzyWord(token, word));
}

export function conceptsMatching(raw) {
  const folded = foldText(raw);
  if (!folded) return [];
  const tokens = searchTokens(raw);
  if (!tokens.length && !/[^\u0000-\u024f]/.test(folded)) return [];
  return SEARCH_CONCEPTS.filter((item) => item.words.some((word) => wordHits(folded, tokens, word)));
}

export function mergeConceptQueries(concepts) {
  const lists = (concepts || []).map((item) => item.query || []);
  const out = [];
  const seen = new Set();
  const longest = lists.reduce((n, list) => Math.max(n, list.length), 0);
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      const term = list[i];
      if (!term || seen.has(term)) continue;
      seen.add(term);
      out.push(term);
    }
  }
  return out;
}

const SKIP_TERMS = new Set(['keep']);

export const KNOWN_STEMS = Object.freeze([
  'singlesig', 'hashlock', 'timelock', 'multisig', 'htlc', 'channel', 'oracle', 'oracle_escrow',
  'deadman', 'rcsv', 'timedecay', 'binary_oracle_select', 'conditional_pool', 'conditional_outcome',
  'parimutuel_bid', 'winner_bound', 'escrow_bound', 'escrow', 'zk_chess_event', 'zk_market_escrow',
  'whitelist', 'raffle_ten', 'raffle_lucky', 'silverscript', 'chess_clock', 'tictactoe_grid',
  'checkers', 'raw-covenant', 'generic-covenant', 'p2sh-commitment', 'p2sh-keep', 'p2sh-whitelist',
]);

function rememberStem(out, seen, stem) {
  const folded = foldText(stem).replace(/^p2sh-/, '').split(':')[0];
  if (!folded || folded.length < 4 || !/^[a-z0-9_-]+$/.test(folded) || seen.has(folded)) return;
  seen.add(folded);
  out.push(folded);
}

export function kindStemsFromRows(rows) {
  const out = [];
  const seen = new Set();
  for (const row of rows || []) {
    for (const field of [row?.covenant_type, row?.redeem_kind]) {
      const head = foldText(field).replace(/^p2sh-/, '').split(':')[0];
      if (!head) continue;
      rememberStem(out, seen, head);
      for (const part of head.split(/[_-]+/)) rememberStem(out, seen, part);
    }
  }
  return out;
}

export function stemHits(raw, stems) {
  const tokens = searchTokens(raw).filter((token) => token.length >= 4);
  if (!tokens.length) return [];
  const hits = [];
  const seen = new Set();
  const add = (term) => {
    if (!term || seen.has(term) || SKIP_TERMS.has(term)) return;
    if (!/^[a-z0-9_-]+$/.test(term) || term.length < 4) return;
    seen.add(term);
    hits.push(term);
  };
  for (const stem of stems || []) {
    const folded = foldText(stem).replace(/^p2sh-/, '').split(':')[0];
    if (!folded || !/^[a-z0-9_-]+$/.test(folded)) continue;
    const parts = [folded, ...folded.split(/[_-]+/).filter((part) => part.length >= 4)];
    if (!tokens.some((token) => parts.some((part) => fuzzyWord(token, part)))) continue;
    add(folded);
    for (const part of parts) {
      if (part.length >= 5 && tokens.some((token) => fuzzyWord(token, part))) add(part);
    }
  }
  return hits;
}

export function typeHasKind(typeStem, kind) {
  if (!typeStem || !kind) return false;
  const stem = String(kind).replace(/^p2sh-/, '');
  if (typeStem === stem || typeStem.includes(stem)) return true;
  return stem.length >= 4 && typeStem.length >= 4 && stem.includes(typeStem);
}
