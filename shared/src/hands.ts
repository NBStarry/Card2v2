import type { Card, HandPattern, HandType, Play } from "./types.js";

export function canBeat(next: HandPattern, prev: HandPattern): boolean {
  if (prev.type === "ROCKET") return false;
  if (next.type === "ROCKET") return true;
  if (next.type !== prev.type) return next.type === "BOMB";
  if (next.length !== prev.length) return false;
  if (next.mainRank !== prev.mainRank) return next.mainRank > prev.mainRank;
  for (let i = 0; i < next.kickers.length; i++) {
    if (next.kickers[i] !== prev.kickers[i]) return next.kickers[i] > prev.kickers[i];
  }
  return false;
}

// minGroups > 1 表示顺连；每节各带 wingCount 个单张或对子。
const shapes: [type: HandType, width: number, minGroups: number, wingSize?: 1 | 2, wingCount?: number][] = [
  ["SINGLE", 1, 1],
  ["PAIR", 2, 1],
  ["TRIPLE", 3, 1],
  ["STRAIGHT", 1, 5],
  ["CONSECUTIVE_PAIRS", 2, 3],
  ["AIRPLANE", 3, 2],
  ["AIRPLANE_WITH_SINGLES", 3, 2, 1],
  ["AIRPLANE_WITH_PAIRS", 3, 2, 2],
  ["TRIPLE_WITH_SINGLE", 3, 1, 1],
  ["TRIPLE_WITH_PAIR", 3, 1, 2],
  ["FOUR_WITH_SINGLE", 4, 1, 1],
  ["FOUR_WITH_PAIR", 4, 1, 2],
  ["FIVE_WITH_TWO_SINGLES", 5, 1, 1, 2],
  ["FIVE_WITH_TWO_PAIRS", 5, 1, 2, 2],
  ["SIX_WITH_TWO_SINGLES", 6, 1, 1, 2],
  ["SIX_WITH_TWO_PAIRS", 6, 1, 2, 2],
  ["SEVEN_WITH_THREE_SINGLES", 7, 1, 1, 3],
  ["SEVEN_WITH_THREE_PAIRS", 7, 1, 2, 3],
  ["EIGHT_WITH_FOUR_SINGLES", 8, 1, 1, 4],
  ["EIGHT_WITH_FOUR_PAIRS", 8, 1, 2, 4],
  ["BOMB", 4, 1],
];

// 按点数而非实体牌组合，同层跳过相同点数，下一层仍可选同点。
function* choose(pool: Card[][], count: number, start = 0, picked: Card[][] = []): Generator<Card[][]> {
  if (count === 0) {
    yield picked.slice();
    return;
  }
  for (let i = start; i <= pool.length - count; i++) {
    if (i > start && pool[i][0].rank === pool[i - 1][0].rank) continue;
    picked.push(pool[i]);
    yield* choose(pool, count - 1, i + 1, picked);
    picked.pop();
  }
}

// 识别和提示共用构型；识别限定总长度，因此剩余牌必须恰好用完。
function* plays(hand: readonly Card[], exact: boolean, prev: HandPattern | null): Generator<Play> {
  if (prev?.type === "ROCKET" || !hand.length) return;
  const groups: Card[][] = Array.from({ length: 18 }, () => []);
  const ids = new Set<string>();
  for (const card of hand) {
    if (ids.has(card.id) || card.rank < 3 || !groups[card.rank]) return;
    ids.add(card.id);
    if (groups[card.rank].length >= (card.rank >= 16 ? 2 : 8)) return;
    groups[card.rank].push(card);
  }
  const ranks = groups.flatMap(group => group.length ? [group[0].rank] : []);
  for (const [type, width, minGroups, wingSize = 0, wingCount = 1] of shapes) {
    if (prev && type !== prev.type && type !== "BOMB") continue;
    const run = minGroups > 1;
    const stride = width + wingSize * wingCount;
    const maxGroups = run ? Math.min(12, Math.floor(hand.length / stride)) : 1;
    const target = exact ? hand.length : type === prev?.type ? prev.length : null;
    // 带牌可能有多种主牌解释，先生成最强的，方便按 preferredType 消歧。
    const mains = wingSize ? ranks.slice().reverse() : ranks;
    for (let n = minGroups; n <= maxGroups; n++) {
      const length = stride * n;
      if (length > hand.length || (target !== null && target !== length)) continue;
      for (const mainRank of mains) {
        if (run && mainRank > 14) continue;
        if (type === prev?.type && mainRank < prev.mainRank) continue;
        const low = mainRank - n + 1;
        if (low < 3) continue;
        const body = groups.slice(low, mainRank + 1);
        if (body.some(group => group.length < width)) continue;
        const cards = body.flatMap(group => group.slice(0, width));
        if (!wingSize) {
          yield { cards, pattern: { type, length, mainRank, kickers: [] } };
          continue;
        }
        const pool: Card[][] = [];
        for (const rank of ranks) {
          if (!run && rank === mainRank) continue;
          const used = rank >= low && rank <= mainRank ? width : 0;
          for (let i = used; i + wingSize <= groups[rank].length; i += wingSize) {
            pool.push(groups[rank].slice(i, i + wingSize));
          }
        }
        for (const wings of choose(pool, n * wingCount)) {
          const kickers = wings.map(wing => wing[0].rank).reverse();
          yield { cards: cards.concat(...wings), pattern: { type, length, mainRank, kickers } };
        }
      }
    }
  }
  for (const n of [1, 2]) {
    if (exact && hand.length !== 2 * n) continue;
    if (groups[16].length < n || groups[17].length < n) continue;
    const cards = [...groups[16].slice(0, n), ...groups[17].slice(0, n)];
    yield { cards, pattern: { type: "ROCKET", mainRank: 17, length: cards.length, kickers: [] } };
  }
}

export function classifyPlay(cards: readonly Card[]): HandPattern[] {
  return Array.from(plays(cards, true, null), play => play.pattern);
}

export function findBeatingPlays(hand: readonly Card[], prev: HandPattern | null, limit = Infinity): Play[] {
  const result: Play[] = [];
  const seen = new Set<string>();
  limit = Math.floor(limit);
  if (!(limit > 0)) return result;
  for (const play of plays(hand, false, prev)) {
    const { pattern, cards } = play;
    if (prev && !canBeat(pattern, prev)) continue;
    if (pattern.kickers.length) {
      const key = pattern.type + ":" + cards.map(c => c.rank).sort().join(",");
      if (seen.has(key)) continue;
      seen.add(key);
    }
    result.push(play);
    if (result.length === limit) break;
  }
  return result;
}
