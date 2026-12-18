import { describe, expect, it } from "vitest";
import { createDeck } from "../src/deck.js";
import { canBeat, classifyPlay, findBeatingPlays } from "../src/hands.js";
import { HAND_TYPES, type Card, type HandPattern, type HandType, type Rank } from "../src/types.js";

function cards(text: string): Card[] {
  const deck = createDeck();
  return [...text].map(c => {
    const index = deck.findIndex(card => card.rank === "3456789TJQKA2xy".indexOf(c) + 3);
    if (index < 0) throw new Error(`Invalid fixture: ${text}`);
    return deck.splice(index, 1)[0];
  });
}

const patterns = (text: string) => classifyPlay(cards(text));
const examples: Record<HandType, [string, Rank, Rank[]]> = {
  SINGLE: ["y", 17, []],
  PAIR: ["xx", 16, []],
  TRIPLE: ["222", 15, []],
  TRIPLE_WITH_SINGLE: ["333y", 3, [17]],
  TRIPLE_WITH_PAIR: ["444yy", 4, [17]],
  FOUR_WITH_SINGLE: ["33334", 3, [4]],
  FOUR_WITH_PAIR: ["333344", 3, [4]],
  FIVE_WITH_TWO_SINGLES: ["3333344", 3, [4, 4]],
  FIVE_WITH_TWO_PAIRS: ["333334444", 3, [4, 4]],
  SIX_WITH_TWO_SINGLES: ["3333334x", 3, [16, 4]],
  SIX_WITH_TWO_PAIRS: ["33333355xx", 3, [16, 5]],
  SEVEN_WITH_THREE_SINGLES: ["33333334y2", 3, [17, 15, 4]],
  SEVEN_WITH_THREE_PAIRS: ["3333333442255", 3, [15, 5, 4]],
  EIGHT_WITH_FOUR_SINGLES: ["333333334444", 3, [4, 4, 4, 4]],
  EIGHT_WITH_FOUR_PAIRS: ["33333333442244xx", 3, [16, 15, 4, 4]],
  STRAIGHT: ["KQAJT", 14, []],
  CONSECUTIVE_PAIRS: ["443355", 5, []],
  AIRPLANE: ["444333", 4, []],
  AIRPLANE_WITH_SINGLES: ["333444xy", 4, [17, 16]],
  AIRPLANE_WITH_PAIRS: ["3334445555", 4, [5, 5]],
  BOMB: ["2222", 15, []],
  ROCKET: ["xy", 17, []],
};

describe("classifyPlay", () => {
  it.each(HAND_TYPES)("recognizes %s and can lead it", type => {
    const [text, mainRank, kickers] = examples[type];
    const expected = { type, length: text.length, mainRank, kickers };
    expect(patterns(text)).toContainEqual(expected);
    expect(findBeatingPlays(cards(text), null).map(p => p.pattern)).toContainEqual(expected);
  });

  it.each(["", "34", "33333", "333333", "3333334", "33333333", "333345",
    "3456", "34568", "JQKA2", "QKA2x", "3344", "KKAA22", "AAA222", "333555",
    "3334445", "3334445567", "xyy", "xxy"])("rejects [%s]", text => {
    expect(patterns(text)).toEqual([]);
  });

  it("does not admit joker triples or bombs with invented ids", () => {
    for (const joker of cards("xy")) {
      const four = Array.from({ length: 4 }, (_, i) => ({ ...joker, id: String(i) }));
      expect(classifyPlay(four.slice(0, 3))).toEqual([]);
      expect(classifyPlay(four)).toEqual([]);
    }
  });

  it("distinguishes duplicate ids from equal cards in two decks", () => {
    const [a, b] = cards("yy");
    expect(classifyPlay([a, a])).toEqual([]);
    expect(classifyPlay([a, b])[0].type).toBe("PAIR");
  });

  it("permits airplane wings to reuse main ranks, but not physical cards", () => {
    expect(patterns("33334444")).toEqual([
      { type: "AIRPLANE_WITH_SINGLES", length: 8, mainRank: 4, kickers: [4, 3] },
    ]);
    expect(patterns("3333344444")).toContainEqual(
      { type: "AIRPLANE_WITH_PAIRS", length: 10, mainRank: 4, kickers: [4, 3] },
    );
  });

  it("retains all distinct interpretations, strongest first within a type", () => {
    expect(patterns("333444555666")).toEqual([
      { type: "AIRPLANE", length: 12, mainRank: 6, kickers: [] },
      { type: "AIRPLANE_WITH_SINGLES", length: 12, mainRank: 6, kickers: [3, 3, 3] },
      { type: "AIRPLANE_WITH_SINGLES", length: 12, mainRank: 5, kickers: [6, 6, 6] },
    ]);
    const doubles = patterns("3333333344444444").filter(p => p.type === "EIGHT_WITH_FOUR_PAIRS");
    expect(doubles.map(p => p.mainRank)).toEqual([4, 3]);
  });
});

describe("canBeat", () => {
  it.each([
    ["2222", "3333"], ["4443", "333y"], ["33333359", "33333349"],
    ["3333333399887766", "3333333399887744"],
    ["3334449x", "3334448x"], ["33344499xx", "33344488xx"],
    ["3334443y", "333444xx"], ["45678", "34567"], ["yy", "xx"],
  ])("%s beats %s, not vice versa", (high, low) => {
    const a = patterns(high)[0], b = patterns(low)[0];
    expect(canBeat(a, b)).toBe(true);
    expect(canBeat(b, a)).toBe(false);
  });

  it.each([["34567", "456789"], ["334455", "44556677"], ["333444", "444555666"],
    ["333344", "334455"], ["33344455", "444555666789"], ["33344499", "33344499"],
  ])("%s and %s are incomparable", (one, two) => {
    const a = patterns(one)[0], b = patterns(two)[0];
    expect(canBeat(a, b) || canBeat(b, a)).toBe(false);
  });

  it("both rockets beat all other types, never each other", () => {
    const rockets = [patterns("xy")[0], patterns("xxyy")[0]];
    const bomb = patterns("3333")[0];
    for (const rocket of rockets) {
      for (const other of rockets) expect(canBeat(rocket, other)).toBe(false);
      for (const type of HAND_TYPES) {
        if (type === "ROCKET") continue;
        const other = patterns(examples[type][0]).find(p => p.type === type)!;
        expect(canBeat(rocket, other)).toBe(true);
        expect(canBeat(other, rocket)).toBe(false);
        expect(canBeat(bomb, other)).toBe(type !== "BOMB");
      }
    }
  });
});

function exhaustive(hand: Card[], prev: HandPattern | null) {
  const expected = new Map<string, HandPattern>();
  for (let mask = 1; mask < 2 ** hand.length; mask++) {
    const subset = hand.filter((_, i) => mask & (1 << i));
    const key = subset.map(c => c.rank).sort().join(",");
    for (const p of classifyPlay(subset)) {
      if (prev && !canBeat(p, prev)) continue;
      const before = expected.get(key + p.type);
      if (!before || canBeat(p, before)) expected.set(key + p.type, p);
    }
  }
  return [...expected.values()];
}

describe("findBeatingPlays", () => {
  it.each([
    ["333444555666", ""], ["33334444xy", "33344434"], ["4445556677", "3334448899"],
    ["3456789TJQ", "34567"], ["3333445566", "334455"], ["333334444xy", "3333322"],
    ["333333455x", "33333345"], ["33334444xxyy", "3333"], ["3333xxyy", "xy"],
  ])("matches physical subsets: %s vs [%s]", (text, previous) => {
    const hand = cards(text);
    const prev = previous ? patterns(previous)[0] : null;
    const expected = exhaustive(hand, prev);
    const hints = findBeatingPlays(hand, prev);
    expect(hints).toHaveLength(expected.length);
    expect(hints.map(h => h.pattern)).toEqual(expect.arrayContaining(expected));
    for (const hint of hints) {
      expect(hint.cards.every(c => hand.includes(c))).toBe(true);
      const sameType = classifyPlay(hint.cards).filter(p => p.type === hint.pattern.type);
      expect(sameType[0]).toEqual(hint.pattern);
    }
    expect(findBeatingPlays(hand, prev, 3)).toEqual(hints.slice(0, 3));
  });

  it("limits 26-card leads and wing-heavy responses without mutating the hand", () => {
    const hand = cards("3334445556667778889TJQKA2x");
    const original = hand.slice();
    expect(hand).toHaveLength(26);
    expect(findBeatingPlays(hand, null, 0)).toEqual([]);
    expect(findBeatingPlays(hand, null, 1)).toHaveLength(1);
    const prev = patterns("333444555666777888333344").find(p => p.type === "AIRPLANE_WITH_SINGLES")!;
    expect(findBeatingPlays(hand, prev, 7)).toHaveLength(7);
    expect(hand).toEqual(original);
  });
});
