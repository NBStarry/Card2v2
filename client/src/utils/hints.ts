import { suitStrength } from "../../../shared/src/deck.js";
import { findBeatingPlays } from "../../../shared/src/hands.js";
import type { Card, HandPattern, Play } from "../../../shared/src/types.js";

export type SortMode = "rank" | "count";

export function sortHandCards(cards: readonly Card[], mode: SortMode): Card[] {
  if (mode === "rank") {
    return [...cards].sort((a, b) => b.rank - a.rank || suitStrength(b.suit) - suitStrength(a.suit));
  }
  const counts = new Map<number, number>();
  for (const c of cards) counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
  return [...cards].sort((a, b) => {
    const ca = counts.get(a.rank) ?? 0;
    const cb = counts.get(b.rank) ?? 0;
    if (cb !== ca) return cb - ca;
    if (b.rank !== a.rank) return b.rank - a.rank;
    return suitStrength(b.suit) - suitStrength(a.suit);
  });
}

function tierWeight(pattern: HandPattern): number {
  if (pattern.type === "ROCKET") return 3;
  if (pattern.type === "BOMB") return 2;
  return 1;
}

function compareKickersAsc(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Generates clean, economical hints for the UI "提示" button:
 * - Follows: keeps the most economical kicker per (type, length, mainRank), ordered weakest -> strongest, bombs/rockets last.
 * - Leads: prioritizes clean non-bomb patterns (pairs/triples/straights/singles), keeping one economical pick per (type, length, mainRank).
 */
export function buildSmartHints(hand: readonly Card[], prev: HandPattern | null): Play[] {
  const raw = prev ? findBeatingPlays(hand, prev) : findBeatingPlays(hand, null, 240);
  if (!raw.length) return [];

  const byBucket = new Map<string, Play>();
  for (const play of raw) {
    const { type, length, mainRank, kickers } = play.pattern;
    const bucket = `${type}:${length}:${mainRank}`;
    const existing = byBucket.get(bucket);
    if (!existing) {
      byBucket.set(bucket, play);
    } else if (compareKickersAsc(kickers, existing.pattern.kickers) < 0) {
      byBucket.set(bucket, play);
    }
  }

  const list = [...byBucket.values()];
  list.sort((a, b) => {
    const ta = tierWeight(a.pattern);
    const tb = tierWeight(b.pattern);
    if (ta !== tb) return ta - tb;
    if (!prev) {
      // When leading, prefer shedding multi-card non-bomb groups first, smallest mainRank first.
      if (a.cards.length !== b.cards.length) return b.cards.length - a.cards.length;
    }
    if (a.pattern.mainRank !== b.pattern.mainRank) return a.pattern.mainRank - b.pattern.mainRank;
    return compareKickersAsc(a.pattern.kickers, b.pattern.kickers);
  });

  return list;
}
