import type { Card, Seat, Seats, Suit } from "./types.js";

const suits = ["C", "D", "H", "S"] as const;

export function suitStrength(suit: Suit): number {
  return suit === "BJ" || suit === "SJ" ? 0 : suits.indexOf(suit) + 1;
}

export function createDeck(): Card[] {
  const cards: Card[] = [];
  for (const deck of [0, 1] as const) {
    for (const rank of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const) {
      for (const suit of suits) {
        cards.push({ id: `${deck}-${suit}-${rank}`, deck, rank, suit });
      }
    }
    cards.push({ id: `${deck}-SJ-16`, deck, rank: 16, suit: "SJ" });
    cards.push({ id: `${deck}-BJ-17`, deck, rank: 17, suit: "BJ" });
  }
  return cards;
}

export function shuffleDeck(cards: readonly Card[], random = Math.random): Card[] {
  const deck = [...cards];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

export function dealCards(cards: readonly Card[], lastRoundFirstSeat?: Seat | null): Seats<Card[]> {
  if (cards.length !== 108 || new Set(cards.map(card => card.id)).size !== 108) {
    throw new Error("发牌需要 108 张 ID 不重复的牌");
  }
  const hands: Seats<Card[]> = [[], [], [], []];
  const start = lastRoundFirstSeat ?? 0;
  cards.forEach((card, i) => hands[(start + i) % 4]!.push(card));
  return hands;
}

export function sortCards(cards: readonly Card[]): Card[] {
  return [...cards].sort((a, b) => b.rank - a.rank || suitStrength(b.suit) - suitStrength(a.suit));
}
