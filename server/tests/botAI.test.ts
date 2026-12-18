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
