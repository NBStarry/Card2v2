import { resolveClash } from "../../shared/src/clash.js";
import { createDeck, dealCards, shuffleDeck, sortCards } from "../../shared/src/deck.js";
import { canBeat, classifyPlay } from "../../shared/src/hands.js";
import { scoreRound } from "../../shared/src/scoring.js";
import { SEATS } from "../../shared/src/types.js";
import type {
  Card, ClashResult, GameView, HandType, Phase, RoundResult, Seat, Seats, SeatLastAction, Trick,
} from "../../shared/src/types.js";

function checkSeat(seat: Seat): void {
  if (!SEATS.includes(seat)) throw new Error("座位号无效");
}

export class GameSession {
  private stage: Phase = "lobby";
  private turn: Seat | null = null;
  private readonly history: RoundResult[] = [];
  private hands: Seats<Card[]> = [[], [], [], []];
  private submitted: Seats<Card | null> = [null, null, null, null];
  private clash: ClashResult | null = null;
  private trick: Trick | null = null;
  private actions: Seats<SeatLastAction> = [null, null, null, null];
  private finishOrder: Seat[] = [];

  get phase(): Phase { return this.stage; }
  get currentSeat(): Seat | null { return this.turn; }
  get roundNumber(): number {
    return this.history.length + (this.stage === "lobby" || this.stage === "round_over" ? 0 : 1);
  }
  get roundResult(): RoundResult | null {
    return this.stage === "round_over" ? structuredClone(this.history.at(-1)!) : null;
  }

  startRound(deck?: readonly Card[]): void {
    if (this.stage !== "lobby" && this.stage !== "round_over") throw new Error("本局尚未结束");
    const cards = deck === undefined ? shuffleDeck(createDeck()) : structuredClone(deck);
    const hands = dealCards(cards, this.history.at(-1)?.finishOrder[0]);
    this.hands = hands.map(sortCards) as Seats<Card[]>;
    this.submitted = [null, null, null, null];
    this.clash = null;
    this.finishOrder = [];
    this.clearTrick();
    this.turn = null;
    this.stage = "clash";
  }

  submitClash(seat: Seat, cardId: string): void {
    checkSeat(seat);
    if (this.stage !== "clash") throw new Error("当前不是拼点阶段");
    if (this.submitted[seat]) throw new Error("已提交拼点牌");
    const card = this.hands[seat].find(c => c.id === cardId);
    if (!card) throw new Error("拼点牌不在你的手牌中");

    const picks: Seats<Card | null> = [...this.submitted];
    picks[seat] = card;
    if (picks.every(c => c !== null)) {
      this.clash = resolveClash(picks as Seats<Card>, this.history.at(-1)?.finishOrder[0]);
      for (const s of SEATS) this.hands[s] = this.hands[s].filter(c => c !== picks[s]);
      this.stage = "clash_reveal";
    }
    this.submitted = picks;
  }

  revealDone(): void {
    if (this.stage !== "clash_reveal" || !this.clash) throw new Error("当前不是拼点展示阶段");
    this.stage = "playing";
    this.turn = this.clash.firstSeat;
  }

  private checkTurn(seat: Seat): void {
    checkSeat(seat);
    if (this.stage !== "playing") throw new Error("当前不是出牌阶段");
    if (this.turn !== seat) throw new Error("还没轮到你出牌");
  }

  playCards(seat: Seat, cardIds: string[], preferredType?: HandType): void {
    this.checkTurn(seat);
    const hand = this.hands[seat];
    if (!Array.isArray(cardIds) || !cardIds.length || cardIds.length > hand.length) {
      throw new Error("出牌张数无效");
    }
    const ids = new Set(cardIds);
    if (ids.size !== cardIds.length) throw new Error("不能重复选择同一张牌");
    const cards = hand.filter(c => ids.has(c.id));
    if (cards.length !== ids.size) throw new Error("所选牌不在你的手牌中");

    // classifyPlay 同型解释由强到弱排列，指定牌型时不回退到其他类型。
    const previous = this.trick?.pattern;
    const pattern = classifyPlay(cards).find(p =>
      (preferredType === undefined || p.type === preferredType) && (!previous || canBeat(p, previous)),
    );
    if (!pattern) throw new Error("牌型不合法或无法压过桌面牌");

    this.hands[seat] = hand.filter(c => !ids.has(c.id));
    this.trick = { seat, cards, pattern, passes: [] };
    this.actions[seat] = { type: "play", cards, pattern };
    if (!this.hands[seat].length) {
      this.finishOrder.push(seat);
      const teams = this.clash!.teams;
      const [first, second] = this.finishOrder;
      if (this.finishOrder.length === 3 ||
          (first !== undefined && second !== undefined && teams[first] === teams[second])) {
        const result = scoreRound(this.finishOrder, teams);
        this.history.push(result);
        this.finishOrder = result.finishOrder;
        this.turn = null;
        this.stage = "round_over";
        return;
      }
    }
    this.turn = this.nextActive(seat);
  }

  passTurn(seat: Seat): void {
    this.checkTurn(seat);
    const trick = this.trick;
    if (!trick) throw new Error("自由出牌时不能不出");
    trick.passes.push(seat);
    this.actions[seat] = { type: "pass" };
    const next = this.nextActive(seat);
    // 回到出牌者，或出牌者已走完、绕回首位过牌者（接风）。
    if (next === trick.seat || next === trick.passes[0]) this.clearTrick();
    this.turn = next;
  }

  private nextActive(seat: Seat): Seat {
    do { seat = ((seat + 1) % 4) as Seat; } while (!this.hands[seat].length);
    return seat;
  }

  private clearTrick(): void {
    this.trick = null;
    this.actions = [null, null, null, null];
  }

  view(seat: Seat): GameView {
    checkSeat(seat);
    return structuredClone<GameView>({
      phase: this.phase,
      roundNumber: this.roundNumber,
      myHand: this.hands[seat],
      handCounts: this.hands.map(hand => hand.length) as Seats<number>,
      clash: {
        submitted: this.submitted.map(Boolean) as Seats<boolean>,
        myCardId: this.submitted[seat]?.id ?? null,
        result: this.clash,
      },
      currentSeat: this.turn,
      trick: this.trick,
      seatLastAction: this.actions,
      teams: this.clash?.teams ?? null,
      finishOrder: this.finishOrder,
      roundResult: this.roundResult,
      roundHistory: this.history,
    });
  }
}
