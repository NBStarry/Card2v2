import type { HandPattern } from "../../../shared/src/types.js";
import { formatPatternName, RANK_LABEL } from "../utils/format.js";
import { escapeHtml } from "./cards.js";

export type FxKind =
  | "supreme_rocket"
  | "rocket"
  | "bomb"
  | "heavy_cannon"
  | "airplane"
  | "straight"
  | "consecutive_pairs"
  | "four_with"
  | "kicker_counter"
  | "finish";

export interface ActiveFx {
  kind: FxKind;
  title: string;
  subtitle?: string;
  shake?: "light" | "medium" | "heavy";
  durationMs: number;
  key: number;
}

export function classifyPlayFx(
  pattern: HandPattern,
  prevPattern: HandPattern | null,
  playerName: string,
): ActiveFx | null {
  const key = Date.now() + Math.random();
  const main = RANK_LABEL[pattern.mainRank];

  if (pattern.type === "ROCKET") {
    if (pattern.length === 4) {
      return {
        kind: "supreme_rocket",
        title: "👑 天王炸",
        subtitle: `${playerName} · 四王齐发 无敌清场`,
        shake: "heavy",
        durationMs: 1600,
        key,
      };
    }
    return {
      kind: "rocket",
      title: "⚡ 王炸",
      subtitle: `${playerName} · 大小王压场`,
      shake: "heavy",
      durationMs: 1450,
      key,
    };
  }

  if (pattern.type === "BOMB") {
    return {
      kind: "bomb",
      title: `💣 炸弹 · 四个${main}`,
      subtitle: `${playerName} 强势开炸`,
      shake: "medium",
      durationMs: 1300,
      key,
    };
  }

  // 1.0.1 Signature Moment: Same mainRank beaten purely by higher kickers!
  if (
    prevPattern &&
    prevPattern.type === pattern.type &&
    prevPattern.mainRank === pattern.mainRank &&
    pattern.kickers.length > 0
  ) {
    return {
      kind: "kicker_counter",
      title: `⚔️ 副牌反杀 · ${formatPatternName(pattern)}`,
      subtitle: `${playerName} 同主${main}以大副牌压制！`,
      shake: "light",
      durationMs: 1350,
      key,
    };
  }

  if (
    pattern.type === "AIRPLANE" ||
    pattern.type === "AIRPLANE_WITH_SINGLES" ||
    pattern.type === "AIRPLANE_WITH_PAIRS"
  ) {
    const stride = pattern.type === "AIRPLANE" ? 3 : pattern.type === "AIRPLANE_WITH_SINGLES" ? 4 : 5;
    const count = pattern.length / stride;
    return {
      kind: "airplane",
      title: `✈️ ${count}连${formatPatternName(pattern)}`,
      subtitle: `${playerName} 呼啸起飞`,
      shake: "light",
      durationMs: 1350,
      key,
    };
  }

  if (
    pattern.type === "EIGHT_WITH_FOUR_SINGLES" ||
    pattern.type === "EIGHT_WITH_FOUR_PAIRS" ||
    pattern.type === "SEVEN_WITH_THREE_SINGLES" ||
    pattern.type === "SEVEN_WITH_THREE_PAIRS" ||
    pattern.type === "SIX_WITH_TWO_SINGLES" ||
    pattern.type === "SIX_WITH_TWO_PAIRS" ||
    pattern.type === "FIVE_WITH_TWO_SINGLES" ||
    pattern.type === "FIVE_WITH_TWO_PAIRS"
  ) {
    const isMega = pattern.type.startsWith("SEVEN_") || pattern.type.startsWith("EIGHT_");
    return {
      kind: "heavy_cannon",
      title: `${isMega ? "☄️ 超级重炮" : "🔥 重型多带"} · ${formatPatternName(pattern)}`,
      subtitle: `${playerName} · 主${main}轰击（${pattern.length}张）`,
      shake: isMega ? "medium" : "light",
      durationMs: 1350,
      key,
    };
  }

  if (pattern.type === "STRAIGHT") {
    return {
      kind: "straight",
      title: `🌊 ${pattern.length}张顺子`,
      subtitle: `${playerName} · 通天至 ${main}`,
      durationMs: 1100,
      key,
    };
  }

  if (pattern.type === "CONSECUTIVE_PAIRS") {
    return {
      kind: "consecutive_pairs",
      title: `⚔️ ${pattern.length / 2}连对`,
      subtitle: `${playerName} · 步步紧逼至 ${main}`,
      durationMs: 1100,
      key,
    };
  }

  if (pattern.type === "FOUR_WITH_SINGLE" || pattern.type === "FOUR_WITH_PAIR") {
    return {
      kind: "four_with",
      title: `🎯 ${formatPatternName(pattern)}`,
      subtitle: `${playerName} · 四个${main}带牌出击`,
      durationMs: 1050,
      key,
    };
  }

  return null;
}

function renderParticles(count: number, variant: string): string {
  return Array.from({ length: count }, (_, i) => {
    const angle = Math.round((360 / count) * i + (i % 2) * 11);
    const dist = 85 + (i % 3) * 42;
    const delay = (i % 4) * 28;
    return `<span class="fx-particle fx-particle--${variant}" style="--p-angle:${angle}deg;--p-dist:${dist}px;--p-delay:${delay}ms;"></span>`;
  }).join("");
}

export function renderFxOverlay(fx: ActiveFx | null): string {
  if (!fx) return "";

  let visualExtra = "";
  switch (fx.kind) {
    case "supreme_rocket":
      visualExtra = `
        <div class="fx-flash fx-flash--supreme"></div>
        <div class="fx-shockwave fx-shockwave--supreme"></div>
        <div class="fx-shockwave fx-shockwave--supreme fx-shockwave--delayed"></div>
        <div class="fx-particles">${renderParticles(16, "gold")}</div>`;
      break;
    case "rocket":
      visualExtra = `
        <div class="fx-flash fx-flash--rocket"></div>
        <div class="fx-shockwave fx-shockwave--rocket"></div>
        <div class="fx-particles">${renderParticles(12, "violet")}</div>`;
      break;
    case "bomb":
      visualExtra = `
        <div class="fx-flash fx-flash--bomb"></div>
        <div class="fx-shockwave fx-shockwave--bomb"></div>
        <div class="fx-particles">${renderParticles(12, "ember")}</div>`;
      break;
    case "heavy_cannon":
      visualExtra = `
        <div class="fx-shockwave fx-shockwave--cannon"></div>
        <div class="fx-particles">${renderParticles(10, "gold")}</div>`;
      break;
    case "airplane":
      visualExtra = `
        <div class="fx-plane-track">
          <div class="fx-plane-trail"></div>
          <div class="fx-plane-icon">✈️</div>
        </div>`;
      break;
    case "straight":
      visualExtra = `<div class="fx-ribbon fx-ribbon--straight"></div>`;
      break;
    case "consecutive_pairs":
      visualExtra = `
        <div class="fx-slash fx-slash--1"></div>
        <div class="fx-slash fx-slash--2"></div>`;
      break;
    case "kicker_counter":
      visualExtra = `
        <div class="fx-slash fx-slash--counter"></div>
        <div class="fx-particles">${renderParticles(8, "emerald")}</div>`;
      break;
    case "finish":
      visualExtra = `<div class="fx-particles">${renderParticles(14, "gold")}</div>`;
      break;
    default:
      break;
  }

  return `<div class="fx-layer" data-fx-key="${fx.key}">
    ${visualExtra}
    <div class="fx-card fx-card--${fx.kind}">
      <div class="fx-card__title">${escapeHtml(fx.title)}</div>
      ${fx.subtitle ? `<div class="fx-card__sub">${escapeHtml(fx.subtitle)}</div>` : ""}
    </div>
  </div>`;
}
