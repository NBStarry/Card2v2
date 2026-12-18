import { describe, expect, it } from "vitest";
import { createDeck, sortCards } from "../../shared/src/deck.js";
import { SEATS, type Card, type Seat } from "../../shared/src/types.js";
import { GameSession } from "../src/gameSession.js";

// 指定前几张牌，仍然发完整两副牌，不改状态机内部字段。
function arranged(first: string[], extra: Partial<Record<Seat, string[]>> = {}): Card[] {
  const deck = createDeck();
  for (const seat of SEATS) {
    [first[seat], ...(extra[seat] ?? [])].forEach((id, i) => {
      const at = seat + i * 4;
      const from = deck.findIndex(c => c.id === id);
      if (from < 0) throw new Error(`缺少测试牌 ${id}`);
      [deck[at], deck[from]] = [deck[from], deck[at]];
    });
  }
  return deck;
}

const clash = ["0-S-10", "0-S-9", "0-BJ-17", "0-S-11"];

function playing(deck: Card[]): GameSession {
  const game = new GameSession();
  game.startRound(deck);
  for (const s of SEATS) game.submitClash(s, deck[s].id);
  game.revealDone();
  return game;
}

function rejected(game: GameSession, action: () => void): void {
  const before = SEATS.map(s => game.view(s));
  expect(action).toThrow(/\p{Script=Han}/u);
  expect(SEATS.map(s => game.view(s))).toEqual(before);
}

describe("权威对局", () => {
  it("校验发牌、提交与展示阶段；集齐才同时移除并公开四张牌", () => {
    const game = new GameSession();
    expect(game.view(1)).toMatchObject({ phase: "lobby", roundNumber: 0, myHand: [] });
    expect(() => game.view(4 as Seat)).toThrow();
    const deck = arranged(clash);
    rejected(game, () => game.startRound([...deck.slice(1), deck[1]]));
    game.startRound(deck);
    for (const s of SEATS) {
      expect(game.view(s).myHand).toEqual(sortCards(deck.filter((_, i) => i % 4 === s)));
    }
    rejected(game, () => game.startRound());
    rejected(game, () => game.submitClash(0, clash[1]));
    rejected(game, () => game.submitClash(-1 as Seat, clash[1]));
    for (const s of [0, 2, 1] as const) game.submitClash(s, clash[s]);
    expect(SEATS.map(s => game.view(s).clash.myCardId)).toEqual([clash[0], clash[1], clash[2], null]);
    const view = game.view(3);
    expect(view).toMatchObject({
      phase: "clash", roundNumber: 1, teams: null, currentSeat: null,
      clash: { submitted: [true, true, true, false], result: null }, handCounts: [27, 27, 27, 27],
    });
    for (const card of deck.filter((_, i) => i % 4 !== 3)) {
      expect(JSON.stringify(view)).not.toContain(JSON.stringify(card.id));
    }
    rejected(game, () => game.submitClash(0, deck[4].id));
    rejected(game, () => game.revealDone());
    game.submitClash(3, clash[3]);
    expect(game.view(3)).toMatchObject({
      phase: "clash_reveal", currentSeat: null, handCounts: [26, 26, 26, 26],
      clash: { myCardId: clash[3], result: { cards: deck.slice(0, 4), firstSeat: 2 } },
    });
    for (const s of SEATS) expect(game.view(s).myHand).not.toContainEqual(deck[s]);
    rejected(game, () => game.playCards(2, [deck[6].id]));
    game.revealDone();
    rejected(game, () => game.revealDone());
    rejected(game, () => game.playCards(2, [clash[2]]));
    expect(game.currentSeat).toBe(2);
    expect(game.view(1).clash.result?.cards).toEqual(deck.slice(0, 4));
  });

  it("拒绝越权、重复、不合法牌；新压牌重新计过，先过者可再压", () => {
    const deck = arranged(clash, { 2: ["1-S-4", "1-D-5"], 3: ["1-C-3", "1-S-8"], 0: ["0-S-6"] });
    const game = playing(deck);
    rejected(game, () => game.passTurn(2));
    rejected(game, () => game.playCards(0, ["0-S-6"]));
    rejected(game, () => game.playCards(2, []));
    rejected(game, () => game.playCards(2, ["1-S-4", "1-S-4"]));
    rejected(game, () => game.playCards(2, ["1-S-4", "0-S-6"]));
    rejected(game, () => game.playCards(2, ["1-S-4", "1-D-5"]));
    rejected(game, () => game.playCards(2, ["1-S-4"], "PAIR"));
    game.playCards(2, ["1-S-4"]);
    rejected(game, () => game.playCards(3, ["1-C-3"]));
    game.passTurn(3);
    expect(game.view(0).trick?.passes).toEqual([3]);
    game.playCards(0, ["0-S-6"]);
    expect(game.view(1).trick?.passes).toEqual([]);
    game.passTurn(1);
    game.passTurn(2);
    game.playCards(3, ["1-S-8"]);
    for (const s of [0, 1, 2] as const) game.passTurn(s);
    expect(game.view(3)).toMatchObject({ currentSeat: 3, trick: null, seatLastAction: [null, null, null, null] });
  });

  it("手牌、拼点和牌桌快照与注入牌堆均不可反向修改对局", () => {
    const deck = arranged(clash);
    const game = playing(deck);
    game.playCards(2, [deck[6].id]);
    const before = game.view(3);
    const snapshot = game.view(3);
    snapshot.trick!.cards.length = 0;
    snapshot.myHand[0].id = "x";
    snapshot.clash.result!.cards[0].id = "y";
    deck[7].id = "z";
    expect(game.view(3)).toEqual(before);
  });

  it("四组三张按指定牌型解释，带单飞机取最强三节", () => {
    const ids = [3, 4, 5, 6].flatMap(rank => ["C", "D", "H"].map(suit => `0-${suit}-${rank}`));
    const deck = arranged(clash, { 2: ids });
    const game = playing(deck);
    game.playCards(2, ids, "AIRPLANE_WITH_SINGLES");
    expect(game.view(1).trick?.pattern).toMatchObject({
      type: "AIRPLANE_WITH_SINGLES", mainRank: 6, kickers: [3, 3, 3],
    });
    const other = playing(deck);
    other.playCards(2, ids, "AIRPLANE");
    expect(other.view(1).trick?.pattern.type).toBe("AIRPLANE");
  });
});

// 单张领出、其余人全过；最后一张留给调用方检验接风或立即结算。
function finish(game: GameSession, seat: Seat): void {
  const hand = game.view(seat).myHand;
  for (const card of hand) {
    game.playCards(seat, [card.id]);
    if (card !== hand.at(-1)) {
      for (let i = 0; i < 3 && game.currentSeat !== seat; i++) game.passTurn(game.currentSeat!);
      expect(game.currentSeat).toBe(seat);
    }
  }
}

it.each([
  { outcome: "perfect", first: clash },
  { outcome: "win", first: [clash[3], clash[1], clash[2], clash[0]] },
  { outcome: "draw", first: [clash[0], clash[3], clash[2], clash[1]] },
])("接风、立即结算 $outcome、从一位次重发并保留历史", ({ outcome, first }) => {
  const game = playing(arranged(first));
  finish(game, 2);
  game.passTurn(3);
  game.passTurn(0);
  expect(game.view(1)).toMatchObject({ finishOrder: [2], trick: { seat: 2, passes: [3, 0] } });
  game.passTurn(1);
  expect(game.view(3)).toMatchObject({ currentSeat: 3, trick: null });
  finish(game, 3);
  if (outcome !== "perfect") {
    expect(game.view(0)).toMatchObject({ phase: "playing", finishOrder: [2, 3] });
    game.passTurn(0);
    game.passTurn(1);
    expect(game.view(0)).toMatchObject({ currentSeat: 0, trick: null });
    finish(game, 0);
  }
  const result = game.roundResult;
  const finishOrder = outcome === "perfect" ? [2, 3] : [2, 3, 0, 1];
  expect(result).toMatchObject({ outcome, finishOrder });
  expect(game.view(1)).toMatchObject({
    phase: "round_over", roundNumber: 1, currentSeat: null, roundHistory: [result], finishOrder,
  });
  rejected(game, () => game.passTurn(1));
  rejected(game, () => game.startRound([]));
  const deck = arranged(["0-S-3", "1-S-3", "0-S-9", "1-S-9"]);
  game.startRound(deck);
  expect(game.view(2)).toMatchObject({
    phase: "clash", roundNumber: 2, trick: null, currentSeat: null, teams: null,
    roundHistory: [result], roundResult: null, finishOrder: [], seatLastAction: [null, null, null, null],
    clash: { submitted: [false, false, false, false], myCardId: null, result: null },
  });
  for (const s of SEATS) {
    expect(game.view(s).myHand).toEqual(sortCards(deck.filter((_, i) => (i + 2) % 4 === s)));
    game.submitClash(s, deck[(s + 2) % 4].id);
  }
  game.revealDone();
  expect(game.currentSeat).toBe(2);
});
