import type { Card } from "../../../shared/src/types.js";
import { isRedSuit, RANK_LABEL, SUIT_SYMBOL } from "../utils/format.js";

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function suitClass(card: Card): string {
  if (card.suit === "BJ") return "card--bj";
  if (card.suit === "SJ") return "card--sj";
  return isRedSuit(card.suit) ? "card--red" : "card--black";
}

function cornerRank(card: Card): string {
  if (card.suit === "BJ") return "大\n王";
  if (card.suit === "SJ") return "小\n王";
  return RANK_LABEL[card.rank];
}

export interface CardRenderOptions {
  size?: "hand" | "mini" | "played" | "clash";
  selected?: boolean;
  dimmed?: boolean;
  highlight?: boolean;
  interactive?: boolean;
  badgeText?: string;
  dealIndex?: number;
}

export function renderCardHtml(card: Card, opts: CardRenderOptions = {}): string {
  const size = opts.size ?? "hand";
  const isJoker = card.suit === "BJ" || card.suit === "SJ";
  const classes = [
    "pcard",
    `pcard--${size}`,
    suitClass(card),
    isJoker ? "pcard--joker" : "",
    opts.selected ? "is-selected" : "",
    opts.dimmed ? "is-dimmed" : "",
    opts.highlight ? "is-highlight" : "",
    opts.interactive ? "is-interactive" : "",
    opts.dealIndex !== undefined ? "is-dealing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const styleAttr = opts.dealIndex !== undefined ? ` style="--deal-idx:${opts.dealIndex};"` : "";

  const rankText = isJoker
    ? `<span class="pcard__joker-vert">${card.suit === "BJ" ? "大<br>王" : "小<br>王"}</span>`
    : `<span class="pcard__rank">${escapeHtml(cornerRank(card))}</span>`;
  const suitSym = SUIT_SYMBOL[card.suit];
  const centerArt = isJoker
    ? `<div class="pcard__joker-emblem">
         <span class="pcard__joker-crown">${suitSym}</span>
         <span class="pcard__joker-tag">${card.suit === "BJ" ? "JOKER" : "JOKER"}</span>
       </div>`
    : `<span class="pcard__center-suit">${suitSym}</span>`;

  const badge = opts.badgeText ? `<span class="pcard__badge">${escapeHtml(opts.badgeText)}</span>` : "";

  return `<div class="${classes}"${styleAttr} data-card-id="${escapeHtml(card.id)}" role="${opts.interactive ? "button" : "img"}" aria-label="${escapeHtml(
    isJoker ? (card.suit === "BJ" ? "大王" : "小王") : `${suitSym}${RANK_LABEL[card.rank]}`,
  )}" aria-pressed="${opts.selected ? "true" : "false"}">
    <div class="pcard__corner pcard__corner--tl">
      ${rankText}
      ${isJoker ? "" : `<span class="pcard__suit">${suitSym}</span>`}
    </div>
    <div class="pcard__center">${centerArt}</div>
    <div class="pcard__corner pcard__corner--br">
      ${rankText}
      ${isJoker ? "" : `<span class="pcard__suit">${suitSym}</span>`}
    </div>
    ${badge}
  </div>`;
}

export function renderCardBackHtml(size: "mini" | "clash" = "clash", label?: string): string {
  return `<div class="pcard pcard--${size} pcard--back" aria-label="扣置扑克牌">
    <div class="pcard__back-frame">
      <span class="pcard__back-mark">♠</span>
      ${label ? `<span class="pcard__back-label">${escapeHtml(label)}</span>` : ""}
    </div>
  </div>`;
}
