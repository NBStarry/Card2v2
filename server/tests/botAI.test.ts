import { describe, expect, it } from "vitest";
import { createDeck } from "../../shared/src/deck.js";
import { classifyPlay, findBeatingPlays } from "../../shared/src/hands.js";
import type { GameView, Rank, Seat } from "../../shared/src/types.js";
import { chooseClash, chooseMove } from "../src/botAI.js";

function table(ranks: Rank[], leader: Seat = 1, rank: Rank = 7, remaining = 9): GameView {
  const deck = createDeck();
  const take = (r: Rank) => deck.splice(deck.findIndex(c => c.rank === r), 1)[0]!;
  const view: GameView = {
    phase: "playing", roundNumber: 1, myHand: ranks.map(take),
    handCounts: [ranks.length, 9, 9, 9], currentSeat: 0, teams: ["A", "B", "A", "B"],
    clash: { submitted: [true, true, true, true], result: null, myCardId: null },
    trick: {
      seat: leader, cards: [take(rank)], passes: [],
      pattern: { type: "SINGLE", mainRank: rank, length: 1, kickers: [] },
    },
    seatLastAction: [null, null, null, null],
    finishOrder: [], roundResult: null, roundHistory: [],
  };
  view.handCounts[leader] = remaining;
  return view;
}

describe("机器人策略", () => {
  it("没有散牌时拼点也不拆四张或王炸，只有炸弹时合法兜底", () => {
    const view = table([14, 14, 14, 14, 5, 5, 15, 16, 17]);
    expect(view.myHand.filter(c => c.rank === 5).map(c => c.id)).toContain(chooseClash(view, 0));
    const locked = table([7, 7, 7, 7, 16, 17]);
    expect(locked.myHand.map(c => c.id)).toContain(chooseClash(locked, 0));
  });

  it("领出不把四个 7 拆成四带、顺子、联对或副牌", () => {
    const view = table([7, 7, 7, 7, 5, 5, 6, 6, 8, 9, 16, 17]);
    view.trick = null;
    expect(chooseMove(view, 0)).toMatchObject({
      preferredType: "PAIR", cardIds: view.myHand.slice(4, 6).map(c => c.id),
    });
  });

  it("五张 6 优先带真正散单，保留三张、2 和王", () => {
    const view = table([6, 6, 6, 6, 6, 8, 10, 3, 3, 3, 15, 16, 17]);
    view.trick = null;
    expect(chooseMove(view, 0)).toMatchObject({
      preferredType: "FIVE_WITH_TWO_SINGLES", cardIds: view.myHand.slice(0, 7).map(c => c.id),
    });
  });

  it("能带小散单时不把大对子当作副牌", () => {
    const view = table([6, 6, 6, 6, 6, 7, 9, 3, 3, 14, 14, 15]);
    view.trick = null;
    expect(chooseMove(view, 0)).toMatchObject({
      preferredType: "FIVE_WITH_TWO_SINGLES", cardIds: view.myHand.slice(0, 7).map(c => c.id),
    });
  });

  it("八张带四小对，不受前 128 个领出提示截断", () => {
    const view = table([8, 8, 8, 8, 8, 8, 8, 8, 3, 3, 4, 4, 5, 5, 6, 6, 9, 10, 11, 12, 13, 14, 15]);
    view.trick = null;
    expect(findBeatingPlays(view.myHand, null, 128).some(p => p.pattern.type === "EIGHT_WITH_FOUR_PAIRS")).toBe(false);
    expect(chooseMove(view, 0)).toMatchObject({ preferredType: "EIGHT_WITH_FOUR_PAIRS" });
  });

  it("顺延已出完座位，给下家队友送最小的安全单张或对子", () => {
    const view = table([3, 3, 3, 3, 4, 4, 5, 5, 6, 7, 8]);
    view.trick = null;
    view.handCounts[1] = 0;
    view.handCounts[2] = 1;
    expect(chooseMove(view, 0)).toMatchObject({ preferredType: "SINGLE", cardIds: [view.myHand[4]!.id] });
    view.handCounts[2] = 2;
    expect(chooseMove(view, 0)).toMatchObject({
      preferredType: "PAIR", cardIds: view.myHand.slice(4, 6).map(c => c.id),
    });
  });

  it("下家队友缺单或对时可拆普通对子和三张", () => {
    const single = table([3, 3, 6, 6]);
    const pair = table([3, 3, 3, 9, 10]);
    for (const view of [single, pair]) {
      view.trick = null;
      view.teams = ["A", "A", "B", "B"];
    }
    single.handCounts[1] = 1;
    pair.handCounts[1] = 2;
    expect(chooseMove(single, 0)).toMatchObject({ cardIds: [single.myHand[0]!.id] });
    expect(chooseMove(pair, 0)).toMatchObject({ cardIds: pair.myHand.slice(0, 2).map(c => c.id) });
  });

  it("队友剩五张或出多张让牌，即使能整炸走完也不炸队友", () => {
    expect(chooseMove(table([14], 2, 4, 5), 0)).toEqual({ type: "pass_turn" });
    expect(chooseMove(table([14], 2, 12), 0)).toEqual({ type: "pass_turn" });
    const view = table([9, 9], 2, 8);
    const cards = createDeck().filter(c => c.rank === 8).slice(0, 2);
    view.trick = { seat: 2, cards, pattern: classifyPlay(cards)[0]!, passes: [] };
    expect(chooseMove(view, 0)).toEqual({ type: "pass_turn" });
    expect(chooseMove(table([7, 7, 7, 7], 2, 4), 0)).toEqual({ type: "pass_turn" });
    expect(chooseMove(table([16, 17], 2, 4), 0)).toEqual({ type: "pass_turn" });
  });

  it("对手剩四张就积极压制，只能拆四张或王炸跟单时用整炸", () => {
    const view = table([8, 14, 6], 1, 7, 4);
    expect(chooseMove(view, 0)).toMatchObject({ cardIds: [view.myHand[1]!.id] });
    const bomb = table([7, 7, 7, 7, 3, 4], 1, 6, 2);
    expect(chooseMove(bomb, 0)).toMatchObject({ preferredType: "BOMB" });
    const rocket = table([16, 17, 3, 4], 1, 15, 2);
    expect(chooseMove(rocket, 0)).toMatchObject({ preferredType: "ROCKET" });
    rocket.handCounts[1] = 8;
    expect(chooseMove(rocket, 0)).toEqual({ type: "pass_turn" });
  });

  it("只剩炸弹和王炸时整炸领出，不会过牌", () => {
    const view = table([7, 7, 7, 7, 16, 17]);
    view.trick = null;
    expect(chooseMove(view, 0)).toMatchObject({ preferredType: "BOMB" });
  });

  it("拼点选择最大普通散牌，不拆对子和王炸，不改变原手牌", () => {
    const view = table([16, 14, 8, 13, 14, 15, 17]);
    view.phase = "clash";
    const before = structuredClone(view.myHand);
    expect(chooseClash(view, 0)).toBe(before[3]!.id);
    expect(view.myHand).toEqual(before);
  });

  it("队友出大牌或只剩两张，保留牌权给队友", () => {
    expect(chooseMove(table([14, 6], 2, 13), 0)).toEqual({ type: "pass_turn" });
    expect(chooseMove(table([14, 6], 2, 4, 2), 0)).toEqual({ type: "pass_turn" });
  });

  it("平时小牌跟压，对手只剩一张时改用大牌", () => {
    const view = table([14, 8, 6]);
    expect(chooseMove(view, 0)).toMatchObject({ cardIds: [view.myHand[1]!.id] });
    view.handCounts[1] = 1;
    expect(chooseMove(view, 0)).toMatchObject({ cardIds: [view.myHand[0]!.id] });
  });

  it("七带三跟牌不被前 128 种高主牌组合截断", () => {
    const view = table([
      14, 14, 14, 14, 14, 14, 14, 8, 8, 8, 8, 8, 8, 8,
      3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 16, 17,
    ]);
    const deck = createDeck();
    const cards = [
      ...deck.filter(c => c.rank === 7).slice(0, 7),
      ...deck.filter(c => c.deck === 1 && c.rank === 3).slice(0, 3),
    ];
    const pattern = classifyPlay(cards)[0]!;
    view.trick = { seat: 1, cards, pattern, passes: [] };
    const prefix = findBeatingPlays(view.myHand, pattern, 128);
    expect(prefix).toHaveLength(128);
    expect(prefix.every(p => p.pattern.mainRank === 14)).toBe(true);
    const move = chooseMove(view, 0);
    expect(move).toMatchObject({ type: "play_cards", preferredType: "SEVEN_WITH_THREE_SINGLES" });
    if (move.type === "play_cards") {
      const played = view.myHand.filter(c => move.cardIds.includes(c.id));
      expect(classifyPlay(played)[0]?.mainRank).toBe(8);
    }
  });

  it("对手临近出完，可以动用炸弹", () => {
    const view = table([3, 3, 3, 3, 4, 8], 1, 15);
    expect(chooseMove(view, 0)).toEqual({ type: "pass_turn" });
    view.handCounts[1] = 2;
    expect(chooseMove(view, 0)).toMatchObject({ type: "play_cards", preferredType: "BOMB" });
  });

  it("不能压时过，领出时优先走顺子", () => {
    const view = table([3, 4, 5, 6, 7, 15], 1, 17, 1);
    expect(chooseMove(view, 0)).toEqual({ type: "pass_turn" });
    view.trick = null;
    expect(chooseMove(view, 0)).toMatchObject({ type: "play_cards", preferredType: "STRAIGHT" });
  });

  it("能整手走完则直接出完", () => {
    const view = table([16, 17]);
    expect(chooseMove(view, 0)).toEqual({
      type: "play_cards", preferredType: "ROCKET", cardIds: view.myHand.map(c => c.id),
    });
  });
});
