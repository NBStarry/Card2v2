import { expect, it } from "vitest";
import { emptyStats, scoreRound, updateStats } from "../src/scoring.js";
import type { Teams } from "../src/types.js";

const teams: Teams = ["A", "B", "A", "B"];

it("完胜只计前两席，未出完两席无位次，安慰分归个人", () => {
  const result = scoreRound([3, 1], teams);
  expect(result).toMatchObject({ outcome: "perfect", winnerTeam: "B", finishOrder: [3, 1] });
  expect(result.scores).toEqual([
    { seat: 0, place: null, rankPoints: 0.5, teamPoints: 0, totalPoints: 0.5, isConsolation: true },
    { seat: 1, place: 2, rankPoints: 2, teamPoints: 6, totalPoints: 8, isConsolation: false },
    { seat: 2, place: null, rankPoints: 0.5, teamPoints: 0, totalPoints: 0.5, isConsolation: true },
    { seat: 3, place: 1, rankPoints: 3, teamPoints: 6, totalPoints: 9, isConsolation: false },
  ]);
  expect(scoreRound([3, 1, 2, 0], teams)).toEqual(result);
});

it("一三同队，自动补全第四席，不修改输入", () => {
  const order = Object.freeze([2, 1, 0] as const);
  const result = scoreRound(order, teams);
  expect(result).toMatchObject({ outcome: "win", winnerTeam: "A", finishOrder: [2, 1, 0, 3] });
  expect(result.scores.map(s => [s.place, s.rankPoints, s.teamPoints, s.totalPoints])).toEqual([
    [3, 1, 4, 5], [2, 2, 0, 2], [1, 3, 4, 7], [4, 0, 0, 0],
  ]);
  expect(scoreRound([2, 1, 0, 3], teams)).toEqual(result);
});

it("一四同队，双方各加两分", () => {
  const result = scoreRound([2, 3, 1], teams);
  expect(result).toMatchObject({ outcome: "draw", winnerTeam: null, finishOrder: [2, 3, 1, 0] });
  expect(result.scores.map(s => s.totalPoints)).toEqual([2, 3, 5, 4]);
  expect(result.scores.every(s => s.teamPoints === 2 && !s.isConsolation)).toBe(true);
});

it("未到结算时机、重复位次或分队失衡不能结算", () => {
  expect(() => scoreRound([0], teams)).toThrow();
  expect(() => scoreRound([0, 1], teams)).toThrow();
  expect(() => scoreRound([0, 1, 0], teams)).toThrow();
  expect(() => scoreRound([0, 1], ["A", "A", "A", "B"])).toThrow();
});

it("累计统计跨完胜、胜、平和安慰分，胜场含完胜且不修改旧统计", () => {
  const initial = Object.freeze(emptyStats());
  const results = [
    scoreRound([0, 2], teams), scoreRound([2, 3, 0], teams),
    scoreRound([0, 3, 1], teams), scoreRound([3, 1], teams),
  ];
  const stats = results.reduce((previous, result) => updateStats(previous, result, 0), initial);
  expect(stats).toEqual({ rounds: 4, wins: 2, perfectWins: 1, draws: 1, firsts: 2, totalPoints: 19.5 });
  expect(initial).toEqual({ rounds: 0, wins: 0, perfectWins: 0, draws: 0, firsts: 0, totalPoints: 0 });
});
