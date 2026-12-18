import { suitStrength } from "./deck.js";
import type { Card, ClashResult, Seat, Seats, Teams } from "./types.js";

export function sameCard(a: Card, b: Card): boolean {
  return a.rank === b.rank && a.suit === b.suit;
}

export function resolveClash(
  cards: Seats<Card>,
  lastRoundFirstSeat?: Seat | null,
  random = Math.random,
): ClashResult {
  const seats: Seats<Seat> = [0, 1, 2, 3];
  const [a, b, c, d] = seats.sort((i, j) =>
    cards[j].rank - cards[i].rank || suitStrength(cards[j].suit) - suitStrength(cards[i].suit),
  );
  const teams: Teams = ["B", "B", "B", "B"];
  const highPair = sameCard(cards[a], cards[b]);
  const lowPair = sameCard(cards[c], cards[d]);
  let firstSeat = a;
  let reason: string;

  if (highPair) {
    teams[a] = teams[b] = "A";
    if (lowPair) {
      firstSeat = lastRoundFirstSeat ?? (Math.floor(random() * 4) as Seat);
      reason = lastRoundFirstSeat == null ? "双同牌，首局随机抽签" : "双同牌，上局一位次先手";
    } else if (Math.abs(a - b) === 2) {
      firstSeat = c;
      reason = "最大同牌为对家，第二大牌先手";
    } else {
      firstSeat = (a + 1) % 4 === b ? b : a;
      reason = "最大同牌相邻，逆时针下家先手";
    }
  } else if (lowPair || sameCard(cards[b], cards[c])) {
    teams[c] = teams[lowPair ? d : b] = "A";
    reason = "同牌成队，唯一最大牌先手";
  } else {
    teams[a] = teams[b] = "A";
    reason = "四牌各异，前两名成队，最大牌先手";
  }
  return { cards: [...cards], teams, firstSeat, reason };
}
