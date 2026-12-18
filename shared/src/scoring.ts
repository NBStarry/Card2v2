import { SEATS, type PlayerStats, type RoundResult, type Seat, type SeatScore, type Teams } from "./types.js";

export function scoreRound(finishOrder: readonly Seat[], teams: Teams): RoundResult {
  if (teams.filter(team => team === "A").length !== 2) throw new Error("每队必须有两人");
  if (new Set(finishOrder).size !== finishOrder.length || !finishOrder.every(s => SEATS.includes(s))) {
    throw new Error("位次中有重复或非法座位");
  }
  const [first, second, third] = finishOrder;
  if (first === undefined || second === undefined) throw new Error("尚未确定前两位次");
  const leadingTeam = teams[first];
  const perfect = teams[second] === leadingTeam;
  if (!perfect && third === undefined) throw new Error("尚未确定第三位次");

  const order = perfect ? finishOrder.slice(0, 2) : [...finishOrder];
  if (order.length === 3) order.push(SEATS.find(seat => !order.includes(seat))!);
  const outcome = perfect ? "perfect" : teams[order[2]!] === leadingTeam ? "win" : "draw";
  const winnerTeam = outcome === "draw" ? null : leadingTeam;
  const bonus = { perfect: 6, win: 4, draw: 2 }[outcome];

  function score(seat: Seat): SeatScore {
    const place = ([1, 2, 3, 4] as const)[order.indexOf(seat)] ?? null;
    const rankPoints = place === null ? 0.5 : 4 - place;
    const teamPoints = winnerTeam === null || teams[seat] === winnerTeam ? bonus : 0;
    return { seat, place, rankPoints, teamPoints, totalPoints: rankPoints + teamPoints, isConsolation: place === null };
  }

  return {
    outcome, winnerTeam, teams: [...teams], finishOrder: order,
    scores: [score(0), score(1), score(2), score(3)],
  };
}

export function emptyStats(): PlayerStats {
  return { rounds: 0, wins: 0, perfectWins: 0, draws: 0, firsts: 0, totalPoints: 0 };
}

export function updateStats(stats: PlayerStats, result: RoundResult, seat: Seat): PlayerStats {
  const won = result.teams[seat] === result.winnerTeam;
  return {
    rounds: stats.rounds + 1,
    wins: stats.wins + Number(won),
    perfectWins: stats.perfectWins + Number(won && result.outcome === "perfect"),
    draws: stats.draws + Number(result.outcome === "draw"),
    firsts: stats.firsts + Number(result.finishOrder[0] === seat),
    totalPoints: stats.totalPoints + result.scores[seat].totalPoints,
  };
}
