import type { Card, HandPattern, HandType, Rank, RoomStateView, RoundResult, Seat, Suit, Team } from "../../../shared/src/types.js";

export const RANK_LABEL: Record<Rank, string> = {
  3: "3",
  4: "4",
  5: "5",
  6: "6",
  7: "7",
  8: "8",
  9: "9",
  10: "10",
  11: "J",
  12: "Q",
  13: "K",
  14: "A",
  15: "2",
  16: "小王",
  17: "大王",
};

export const SUIT_SYMBOL: Record<Suit, string> = {
  S: "♠",
  H: "♥",
  D: "♦",
  C: "♣",
  SJ: "★",
  BJ: "♛",
};

export const SUIT_NAME: Record<Suit, string> = {
  S: "黑桃",
  H: "红桃",
  D: "方块",
  C: "梅花",
  SJ: "",
  BJ: "",
};

export const HAND_TYPE_LABEL: Record<HandType, string> = {
  SINGLE: "单牌",
  PAIR: "对牌",
  TRIPLE: "三张",
  TRIPLE_WITH_SINGLE: "三带一",
  TRIPLE_WITH_PAIR: "三带一对",
  FOUR_WITH_SINGLE: "四带一",
  FOUR_WITH_PAIR: "四带一对",
  FIVE_WITH_TWO_SINGLES: "五带二",
  FIVE_WITH_TWO_PAIRS: "五带两对",
  SIX_WITH_TWO_SINGLES: "六带二",
  SIX_WITH_TWO_PAIRS: "六带两对",
  SEVEN_WITH_THREE_SINGLES: "七带三",
  SEVEN_WITH_THREE_PAIRS: "七带三对",
  EIGHT_WITH_FOUR_SINGLES: "八带四",
  EIGHT_WITH_FOUR_PAIRS: "八带四对",
  STRAIGHT: "顺子",
  CONSECUTIVE_PAIRS: "联对",
  AIRPLANE: "飞机",
  AIRPLANE_WITH_SINGLES: "飞机带单翼",
  AIRPLANE_WITH_PAIRS: "飞机带对翼",
  BOMB: "炸弹",
  ROCKET: "王炸",
};

export function formatCardShort(card: Card): string {
  if (card.suit === "BJ") return "大王";
  if (card.suit === "SJ") return "小王";
  return `${SUIT_SYMBOL[card.suit]}${RANK_LABEL[card.rank]}`;
}

export function formatCardFull(card: Card): string {
  if (card.suit === "BJ") return "大王";
  if (card.suit === "SJ") return "小王";
  return `${SUIT_NAME[card.suit]}${RANK_LABEL[card.rank]}`;
}

export function orderPlayCardsForDisplay(cards: readonly Card[], pattern: HandPattern): Card[] {
  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  if (!pattern.kickers.length) return sorted;

  const isAirplane = pattern.type === "AIRPLANE_WITH_SINGLES" || pattern.type === "AIRPLANE_WITH_PAIRS";
  if (isAirplane) {
    const stride = pattern.type === "AIRPLANE_WITH_SINGLES" ? 4 : 5;
    const groups = pattern.length / stride;
    const low = pattern.mainRank - groups + 1;
    const usedPerRank = new Map<number, number>();
    const mainCards: Card[] = [];
    const wingCards: Card[] = [];
    for (const c of sorted) {
      const taken = usedPerRank.get(c.rank) ?? 0;
      if (c.rank >= low && c.rank <= pattern.mainRank && taken < 3) {
        usedPerRank.set(c.rank, taken + 1);
        mainCards.push(c);
      } else {
        wingCards.push(c);
      }
    }
    return [...mainCards, ...wingCards];
  }

  const mainCards = sorted.filter((c) => c.rank === pattern.mainRank);
  const kickerCards = sorted.filter((c) => c.rank !== pattern.mainRank);
  return [...mainCards, ...kickerCards];
}

export function isRedSuit(suit: Suit): boolean {
  return suit === "H" || suit === "D" || suit === "BJ";
}

export function formatPatternName(pattern: HandPattern): string {
  if (pattern.type === "ROCKET") {
    return pattern.length === 4 ? "天王炸" : "王炸";
  }
  return HAND_TYPE_LABEL[pattern.type];
}

export function formatPatternDetail(pattern: HandPattern): string {
  const name = formatPatternName(pattern);
  const main = RANK_LABEL[pattern.mainRank];
  switch (pattern.type) {
    case "ROCKET":
      return pattern.length === 4 ? "天王炸 · 四王齐发" : "王炸 · 大小王";
    case "BOMB":
      return `炸弹 · 四个${main}`;
    case "SINGLE":
      return `单牌 ${main}`;
    case "PAIR":
      return `对${main}`;
    case "TRIPLE":
      return `三个${main}`;
    case "STRAIGHT":
      return `${pattern.length}张顺子（至${main}）`;
    case "CONSECUTIVE_PAIRS":
      return `${pattern.length / 2}连对（至${main}）`;
    case "AIRPLANE":
      return `${pattern.length / 3}连飞机（至${main}）`;
    case "AIRPLANE_WITH_SINGLES":
      return `${pattern.length / 4}连飞机带单（主${main} · 翼${pattern.kickers.map(r => RANK_LABEL[r]).join("/")}）`;
    case "AIRPLANE_WITH_PAIRS":
      return `${pattern.length / 5}连飞机带对（主${main} · 翼对${pattern.kickers.map(r => RANK_LABEL[r]).join("/")}）`;
    default: {
      const isPairWing = pattern.type.endsWith("_PAIR") || pattern.type.endsWith("_PAIRS");
      const kickerStr = pattern.kickers
        .map(r => (isPairWing ? `对${RANK_LABEL[r]}` : RANK_LABEL[r]))
        .join("+");
      return `${name} · 主${main}带${kickerStr}`;
    }
  }
}

export function formatTeamLabel(team: Team): string {
  return team === "A" ? "金红队" : "靛蓝队";
}

export function formatPlaceLabel(place: 1 | 2 | 3 | 4 | null): string {
  if (place === 1) return "一位次";
  if (place === 2) return "二位次";
  if (place === 3) return "三位次";
  if (place === 4) return "四位次";
  return "未完赛";
}

export function formatOutcomeLabel(outcome: RoundResult["outcome"]): string {
  if (outcome === "perfect") return "完胜";
  if (outcome === "win") return "胜利";
  return "打平";
}

export function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function relativeSeatPosition(mySeat: Seat, seat: Seat): "bottom" | "right" | "top" | "left" {
  const diff = (seat - mySeat + 4) % 4;
  if (diff === 0) return "bottom";
  if (diff === 1) return "right";
  if (diff === 2) return "top";
  return "left";
}

export function relativeSeatTitle(mySeat: Seat, seat: Seat): string {
  const diff = (seat - mySeat + 4) % 4;
  if (diff === 0) return "我";
  if (diff === 1) return "下家";
  if (diff === 2) return "对家";
  return "上家";
}

export function buildWeeklyReportText(state: RoomStateView): string {
  const lines: string[] = [
    `【2V2 扑克游戏 · 规则 1.0.1 战报】`,
    `房间号：${state.roomCode}｜已完赛：第 ${state.roundHistory.length} 局`,
  ];
  const last = state.roundResult ?? state.roundHistory.at(-1);
  if (last) {
    lines.push(
      `本局结果：${formatOutcomeLabel(last.outcome)}${last.winnerTeam ? `（${formatTeamLabel(last.winnerTeam)}胜）` : ""}`,
    );
    const orderedSeats: Seat[] = [0, 1, 2, 3].sort((a, b) => {
      const pa = last.scores[a].place ?? 9;
      const pb = last.scores[b].place ?? 9;
      return pa - pb;
    }) as Seat[];
    for (const s of orderedSeats) {
      const sc = last.scores[s];
      const name = state.seats[s]?.nickname ?? `座位${s + 1}`;
      const team = formatTeamLabel(last.teams[s]);
      const detail = sc.isConsolation
        ? "安慰分 0.5"
        : `位次${formatScore(sc.rankPoints)}+团队${formatScore(sc.teamPoints)}=${formatScore(sc.totalPoints)}`;
      lines.push(`- ${formatPlaceLabel(sc.place)} ${name}（${team}）：+${formatScore(sc.totalPoints)} 分（${detail}）`);
    }
  }
  lines.push("—— 房间累计积分榜 ——");
  state.scoreboard.forEach((row, idx) => {
    lines.push(
      `${idx + 1}. ${row.nickname}：${formatScore(row.totalPoints)} 分（一位次 ${row.firsts}｜胜 ${row.wins}｜完胜 ${row.perfectWins}｜平 ${row.draws}）`,
    );
  });
  return lines.join("\n");
}
