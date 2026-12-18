import { sortCards } from "../../shared/src/deck.js";
import { canBeat, classifyPlay, findBeatingPlays } from "../../shared/src/hands.js";
import type { ClientMessage } from "../../shared/src/protocol.js";
import type { GameView, HandPattern, Seat } from "../../shared/src/types.js";

export function chooseClash(view: GameView, _seat: Seat): string {
  const hand = sortCards(view.myHand);
  // 拼点牌会弃置：用最大散牌争先手，尽量保留 2、王和整组牌。
  const ordinary = hand.filter(card => card.rank < 15);
  const single = ordinary.find(({ rank }, i) =>
    ordinary[i - 1]?.rank !== rank && ordinary[i + 1]?.rank !== rank,
  );
  return (single ?? ordinary[0] ?? hand[0]!).id;
}

function isBomb(pattern: HandPattern): boolean {
  return pattern.type === "BOMB" || pattern.type === "ROCKET";
}

export function chooseMove(
  view: GameView,
  seat: Seat,
): Extract<ClientMessage, { type: "play_cards" | "pass_turn" }> {
  const { trick, teams, myHand, handCounts } = view;
  // 整手出完不受提示条数上限影响。
  const finish = classifyPlay(myHand).find(pattern => !trick || canBeat(pattern, trick.pattern));
  if (finish) {
    return { type: "play_cards", cardIds: myHand.map(c => c.id), preferredType: finish.type };
  }

  const ally = trick && teams && teams[seat] === teams[trick.seat];
  if (trick && ally && (handCounts[trick.seat] <= 3 || trick.pattern.mainRank >= 12 || isBomb(trick.pattern))) {
    return { type: "pass_turn" };
  }

  const urgent = trick && !ally && handCounts[trick.seat] <= 3;
  // 跟牌时高主牌的副牌组合可能占满提示上限，不能截掉更低的主牌和炸弹。
  const plays = trick ? findBeatingPlays(myHand, trick.pattern) : findBeatingPlays(myHand, null, 128);
  // 优先用普通牌；领出时多走牌，跟牌通常省大牌，对手临近出完则反过来。
  const regular = plays.filter(play => !isBomb(play.pattern));
  const candidates = urgent && !regular.length ? plays : regular;
  const best = candidates.sort((a, b) =>
    (trick ? 0 : b.cards.length - a.cards.length) ||
    (urgent ? -1 : 1) * (a.pattern.mainRank - b.pattern.mainRank),
  )[0];
  if (!best) return { type: "pass_turn" };
  return { type: "play_cards", cardIds: best.cards.map(c => c.id), preferredType: best.pattern.type };
}
