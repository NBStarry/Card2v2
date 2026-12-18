import { expect, it } from "vitest";
import { createDeck, dealCards, shuffleDeck, sortCards, suitStrength } from "../src/deck.js";
import { SEATS } from "../src/types.js";

it("两副完整牌，108 个唯一 ID，大小王各两张", () => {
  const cards = createDeck();
  expect(cards).toHaveLength(108);
  expect(new Set(cards.map(c => c.id)).size).toBe(108);
  for (const deck of [0, 1]) {
    const copy = cards.filter(c => c.deck === deck);
    expect(copy).toHaveLength(54);
    for (let rank = 3; rank <= 15; rank++) {
      expect(copy.filter(c => c.rank === rank).map(c => c.suit).sort()).toEqual(["C", "D", "H", "S"]);
    }
    expect(copy).toContainEqual({ deck, id: `${deck}-SJ-16`, rank: 16, suit: "SJ" });
    expect(copy).toContainEqual({ deck, id: `${deck}-BJ-17`, rank: 17, suit: "BJ" });
  }
  for (const card of cards) expect(card.id).toBe(`${card.deck}-${card.suit}-${card.rank}`);
});

it("洗牌不改原数组，三张牌的 3×2 个等概率分支覆盖全部排列", () => {
  const cards = Object.freeze(createDeck().slice(0, 3));
  const permutations = new Set<string>();
  for (const first of [0, 0.5, 0.999]) {
    for (const second of [0, 0.999]) {
      const draws = [first, second];
      const shuffled = shuffleDeck(cards, () => draws.shift()!);
      expect(new Set(shuffled)).toEqual(new Set(cards));
      permutations.add(shuffled.map(c => c.id).join());
    }
  }
  expect(permutations.size).toBe(6);
});

it.each([null, ...SEATS])("从上局一位次 %s 逆时针轮发，每人 27 张且无重漏", start => {
  const cards = shuffleDeck(createDeck(), () => 0.42);
  const hands = dealCards(cards, start);
  for (const seat of SEATS) {
    expect(hands[seat]).toHaveLength(27);
    expect(hands[seat]).toEqual(cards.filter((_, i) => ((start ?? 0) + i) % 4 === seat));
  }
});

it("拒绝缺牌、重复 ID", () => {
  const cards = createDeck();
  expect(() => dealCards(cards.slice(1))).toThrow();
  expect(() => dealCards([cards[1]!, ...cards.slice(1)])).toThrow();
});

it("按点数、花色降序排列，双王无花色强度", () => {
  const cards = Object.freeze(createDeck().slice(0, 54));
  expect(sortCards(cards).slice(0, 7).map(c => c.id)).toEqual([
    "0-BJ-17", "0-SJ-16", "0-S-15", "0-H-15", "0-D-15", "0-C-15", "0-S-14",
  ]);
  expect((["BJ", "SJ", "C", "D", "H", "S"] as const).map(suitStrength)).toEqual([0, 0, 1, 2, 3, 4]);
});
