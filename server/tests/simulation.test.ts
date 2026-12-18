import { expect, it } from "vitest";
import { createDeck, shuffleDeck } from "../../shared/src/deck.js";
import { SEATS } from "../../shared/src/types.js";
import { chooseClash, chooseMove } from "../src/botAI.js";
import { GameSession } from "../src/gameSession.js";

it("4 AI 连续完成 32 局：合法行动、无死局、牌数与积分守恒", () => {
  const game = new GameSession();
  const rounds = 32;
  const seed = 20261218;
  let state = seed;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const started = performance.now();
  const outcomes = { perfect: 0, win: 0, draw: 0 };
  let turns = 0;
  let maxTurns = 0;

  for (let round = 1; round <= rounds; round++) {
    const deck = shuffleDeck(createDeck(), random);
    const remaining = new Set(deck.map(card => card.id));
    game.startRound(deck);
    for (const seat of SEATS) {
      const id = chooseClash(game.view(seat), seat);
      game.submitClash(seat, id);
      expect(remaining.delete(id)).toBe(true);
    }
    expect(game.view(0).handCounts).toEqual([26, 26, 26, 26]);
    game.revealDone();

    let actions = 0;
    while (game.phase === "playing") {
      // 每次出牌至少消耗一张，连续过牌最多三次。
      const seat = game.currentSeat;
      if (++actions > 104 * 4 || seat === null) throw new Error(`第 ${round} 局未正常推进`);
      const view = game.view(seat);
      const move = chooseMove(view, seat);
      if (move.type === "pass_turn") {
        expect(view.trick).not.toBeNull();
        game.passTurn(seat);
      } else {
        game.playCards(seat, move.cardIds, move.preferredType);
        for (const id of move.cardIds) expect(remaining.delete(id)).toBe(true);
      }
    }
    turns += actions;
    maxTurns = Math.max(maxTurns, actions);
    expect(game.phase).toBe("round_over");
    expect(game.roundNumber).toBe(round);
    const result = game.roundResult!;
    outcomes[result.outcome]++;
    const total = result.scores.reduce((sum, score) => sum + score.totalPoints, 0);
    expect(total).toBe({ perfect: 18, win: 14, draw: 14 }[result.outcome]);
    const left = SEATS.flatMap(seat => game.view(seat).myHand.map(card => card.id));
    expect(left.length).toBe(remaining.size);
    expect(new Set(left)).toEqual(remaining);
  }
  expect(game.view(0).roundHistory).toHaveLength(rounds);
  console.info({ seed, rounds, turns, maxTurns, outcomes, ms: Math.round(performance.now() - started) });
}, 30_000);
