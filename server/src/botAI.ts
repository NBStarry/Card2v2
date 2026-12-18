import { sortCards } from "../../shared/src/deck.js";
import { canBeat, classifyPlay, findBeatingPlays } from "../../shared/src/hands.js";
import type { ClientMessage } from "../../shared/src/protocol.js";
import type { Card, GameView, HandPattern, Play, Seat } from "../../shared/src/types.js";

function counts(hand: Card[]): number[] {
  const result = Array<number>(18).fill(0);
  for (const card of hand) result[card.rank]++;
  return result;
}

// 先移出整炸和每一对大小王，避免顺连、带牌或拼点误拆。多出的单王仍可用。
function unreserved(hand: Card[], count: number[]): Card[] {
  const rockets = Math.min(count[16], count[17]);
  const seen = [0, 0];
  return hand.filter(({ rank }) => rank < 16 ? count[rank] !== 4 : seen[rank - 16]++ >= rockets);
}

export function chooseClash(view: GameView, _seat: Seat): string {
  const hand = sortCards(view.myHand);
  const count = counts(hand);
  const free = unreserved(hand, count);
  const ordinary = free.filter(card => card.rank < 15);
  const single = ordinary.find(card => count[card.rank] === 1);
  return (single ?? ordinary[0] ?? free[0] ?? hand[hand.length - 1]).id;
}

function isBomb(pattern: HandPattern): boolean {
  return pattern.type === "BOMB" || pattern.type === "ROCKET";
}

function leadOrder({ type, kickers }: HandPattern): number {
  if (type.startsWith("AIRPLANE")) return 1;
  if (kickers.length >= 2) return 0; // 五带二至八带四
  if (type === "CONSECUTIVE_PAIRS") return 2;
  if (type === "STRAIGHT") return 3;
  if (type === "PAIR") return 5;
  if (type === "SINGLE") return 6;
  return 4;
}

export function chooseMove(
  view: GameView,
  seat: Seat,
): Extract<ClientMessage, { type: "play_cards" | "pass_turn" }> {
  const { trick, teams, myHand, handCounts } = view;
  const ally = trick && teams && teams[seat] === teams[trick.seat];
  if (trick && ally && (handCounts[trick.seat] <= 5 || trick.pattern.mainRank >= 12 || trick.pattern.length > 1)) {
    return { type: "pass_turn" };
  }
  const finish = classifyPlay(myHand).find(pattern =>
    !trick || (canBeat(pattern, trick.pattern) && !(ally && isBomb(pattern))),
  );
  if (finish) {
    return { type: "play_cards", cardIds: myHand.map(c => c.id), preferredType: finish.type };
  }

  const urgent = trick && !ally && handCounts[trick.seat] <= 4;
  const count = counts(myHand);
  const free = unreserved(myHand, count);
  const previous = trick?.pattern ?? null;
  // 主牌较大的副牌组合可能占满固定提示条数，领出和跟牌都要看全。
  const regular = findBeatingPlays(free, previous).filter(p => !isBomb(p.pattern));
  let next = seat;
  do { next = ((next + 1) % 4) as Seat; } while (next !== seat && !handCounts[next]);
  const feed = !trick && teams && teams[next] === teams[seat] ? handCounts[next] : 0;

  function priority(play: Play) {
    const { pattern, cards } = play;
    const { kickers } = pattern;
    const used = counts(cards);
    const split = cards.some(c => used[c.rank] < count[c.rank]);
    const pairWing = pattern.type.endsWith("PAIR") || pattern.type.endsWith("PAIRS");
    const badWing = kickers.some(r => count[r] !== (pairWing ? 2 : 1));
    const feedMatch = (feed === 1 || feed === 2) && cards.length === feed;
    const highWing = kickers[0] >= 15 ? 2 : kickers[0] >= 12 ? 1 : 0;
    return { play, feedMatch, split, badWing, highWing };
  }
  const best = regular.map(priority).sort((a, b) => {
    const x = a.play.pattern, y = b.play.pattern;
    const rank = x.mainRank - y.mainRank;
    const wings = Number(a.badWing) - Number(b.badWing);
    const control = a.highWing - b.highWing;
    if (trick) return control || (urgent ? -rank : rank) || wings;
    if (a.feedMatch || b.feedMatch) return Number(b.feedMatch) - Number(a.feedMatch) || rank;
    return Number(a.highWing === 2) - Number(b.highWing === 2) || Number(a.split) - Number(b.split) ||
      Number(x.mainRank >= 12) - Number(y.mainRank >= 12) || wings ||
      leadOrder(x) - leadOrder(y) || control || y.length - x.length || rank;
  })[0]?.play;

  // 只剩保留牌时必须领出；跟牌仅在对手快出完时动用整炸。
  const chosen = best ?? ((!trick || urgent)
    ? findBeatingPlays(myHand, previous).find(p => isBomb(p.pattern)) : undefined);
  if (!chosen) return { type: "pass_turn" };
  return { type: "play_cards", cardIds: chosen.cards.map(c => c.id), preferredType: chosen.pattern.type };
}
