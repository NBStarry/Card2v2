import { expect, it, vi } from "vitest";
import { resolveClash, sameCard } from "../src/clash.js";
import { createDeck } from "../src/deck.js";
import { SEATS, type Card, type Seats } from "../src/types.js";

const deck = createDeck();
const card = (id: string) => deck.find(c => c.id === id)!;
const spade = card("0-S-14");
const copy = card("1-S-14");
const heart = card("0-H-14");
const low = card("1-C-3");
const jokers: Seats<Card> = [card("0-SJ-16"), card("1-BJ-17"), card("1-SJ-16"), card("0-BJ-17")];

it("同牌忽略副数，但区分花色与大小王", () => {
  expect(sameCard(spade, copy)).toBe(true);
  expect(sameCard(spade, heart)).toBe(false);
  expect(sameCard(jokers[0], jokers[1])).toBe(false);
  expect(sameCard(jokers[0], jokers[2])).toBe(true);
});

it("各异按点数再花色分高低队，保留原席位牌序", () => {
  const cards: Seats<Card> = [heart, low, card("0-C-15"), spade];
  expect(resolveClash(cards)).toMatchObject({ cards, teams: ["B", "B", "A", "A"], firstSeat: 2 });
  expect(resolveClash([card("0-D-14"), heart, spade, card("0-C-14")])).toMatchObject({
    teams: ["B", "A", "A", "B"], firstSeat: 2,
  });
});

it("非最大同牌在中间或末尾都成 A 队，唯一最大先手", () => {
  for (const other of [low, jokers[0]]) {
    expect(resolveClash([copy, other, spade, jokers[1]])).toMatchObject({
      teams: ["A", "B", "A", "B"], firstSeat: 3,
    });
  }
});

it.each([
  { cards: [spade, copy, heart, low], firstSeat: 1 },
  { cards: [low, spade, copy, heart], firstSeat: 2 },
  { cards: [heart, low, spade, copy], firstSeat: 3 },
  { cards: [copy, low, heart, spade], firstSeat: 0 },
  { cards: [spade, low, copy, heart], firstSeat: 3 },
  { cards: [heart, spade, low, copy], firstSeat: 0 },
])("最大同牌相邻取逆时针下家，对家取次大：$firstSeat 先手", ({ cards, firstSeat }) => {
  const result = resolveClash(cards as Seats<Card>);
  expect(result.teams).toEqual(cards.map(c => sameCard(c, spade) ? "A" : "B"));
  expect(result.firstSeat).toBe(firstSeat);
});

it.each(SEATS)("双同大小王沿用上局一位次 %i，不抽签", firstSeat => {
  const random = vi.fn(() => 0.99);
  const result = resolveClash(jokers, firstSeat, random);
  expect(result).toMatchObject({ teams: ["B", "A", "B", "A"], firstSeat });
  expect(result.reason).toContain("上局");
  expect(random).not.toHaveBeenCalled();
});

it.each(SEATS)("首局双同四席各占四分之一抽签区间：%i", seat => {
  for (const draw of [seat / 4, (seat + 0.999) / 4]) {
    const result = resolveClash(jokers, null, () => draw);
    expect(result.firstSeat).toBe(seat);
    expect(result.reason).toContain("抽签");
  }
});
