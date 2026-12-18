export const SEATS = [0, 1, 2, 3] as const;
export type Seat = (typeof SEATS)[number];
export type Seats<T> = [T, T, T, T];
export type Team = "A" | "B";
export type Teams = Seats<Team>;

export type Suit = "S" | "H" | "D" | "C" | "SJ" | "BJ";
export type Rank = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17;
export interface Card {
  id: string;
  deck: 0 | 1;
  rank: Rank;
  suit: Suit;
}

// The 1.0.1 table names 22 distinct identifiers, including BOMB and ROCKET.
export const HAND_TYPES = [
  "SINGLE",
  "PAIR",
  "TRIPLE",
  "TRIPLE_WITH_SINGLE",
  "TRIPLE_WITH_PAIR",
  "FOUR_WITH_SINGLE",
  "FOUR_WITH_PAIR",
  "FIVE_WITH_TWO_SINGLES",
  "FIVE_WITH_TWO_PAIRS",
  "SIX_WITH_TWO_SINGLES",
  "SIX_WITH_TWO_PAIRS",
  "SEVEN_WITH_THREE_SINGLES",
  "SEVEN_WITH_THREE_PAIRS",
  "EIGHT_WITH_FOUR_SINGLES",
  "EIGHT_WITH_FOUR_PAIRS",
  "STRAIGHT",
  "CONSECUTIVE_PAIRS",
  "AIRPLANE",
  "AIRPLANE_WITH_SINGLES",
  "AIRPLANE_WITH_PAIRS",
  "BOMB",
  "ROCKET",
] as const;
export type HandType = (typeof HAND_TYPES)[number];

export interface HandPattern {
  type: HandType;
  mainRank: Rank; // Highest main rank for runs; 17 for either rocket.
  length: number; // Total cards including kickers.
  kickers: Rank[]; // Descending; each attached pair contributes one rank.
}

export interface Play {
  cards: Card[];
  pattern: HandPattern;
}

export interface ClashResult {
  cards: Seats<Card>;
  teams: Teams;
  firstSeat: Seat;
  reason: string;
}

export type RoundOutcome = "perfect" | "win" | "draw";
export interface SeatScore {
  seat: Seat;
  place: 1 | 2 | 3 | 4 | null;
  rankPoints: number;
  teamPoints: number;
  totalPoints: number;
  isConsolation: boolean;
}

export interface RoundResult {
  outcome: RoundOutcome;
  winnerTeam: Team | null;
  teams: Teams;
  finishOrder: Seat[];
  scores: Seats<SeatScore>;
}

export interface PlayerStats {
  rounds: number;
  wins: number; // Includes perfect wins.
  perfectWins: number;
  draws: number;
  firsts: number;
  totalPoints: number;
}

export type Phase = "lobby" | "clash" | "clash_reveal" | "playing" | "round_over";
export type SeatLastAction = ({ type: "play" } & Play) | { type: "pass" } | null;
export type Trick = Play & { seat: Seat; passes: Seat[] };

export interface GameView {
  phase: Phase;
  roundNumber: number;
  myHand: Card[];
  handCounts: Seats<number>;
  clash: { submitted: Seats<boolean>; myCardId: string | null; result: ClashResult | null };
  currentSeat: Seat | null;
  trick: Trick | null;
  seatLastAction: Seats<SeatLastAction>;
  teams: Teams | null;
  finishOrder: Seat[];
  roundResult: RoundResult | null;
  roundHistory: RoundResult[];
}

export interface SeatView {
  seat: Seat;
  nickname: string;
  isBot: boolean;
  connected: boolean;
  ready: boolean;
  handCount: number;
  stats: PlayerStats;
}

export interface RoomStateView extends GameView {
  turnTimer: { seat: Seat; deadlineAt: number; durationMs: number; serverNow: number } | null;
  myCanBeat: boolean;
  roomCode: string;
  mySeat: Seat;
  hostSeat: Seat;
  seats: Seats<SeatView | null>;
  scoreboard: (PlayerStats & { seat: Seat; nickname: string })[];
}
