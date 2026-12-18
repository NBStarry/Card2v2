import type { RoomStateView, Seat } from "../../../shared/src/types.js";
import {
  formatCardFull,
  formatOutcomeLabel,
  formatPlaceLabel,
  formatScore,
  formatTeamLabel,
} from "../utils/format.js";
import { escapeHtml, renderCardHtml } from "./cards.js";

export function renderRulesModal(): string {
  return `<div class="modal-backdrop" data-close-modal="1">
    <div class="modal-sheet modal-sheet--wide" role="dialog" aria-label="规则 1.0.1 速查">
      <div class="modal-head">
        <div>
          <span class="modal-kicker">2V2 POKER · RULES 1.0.1</span>
          <h2>2V2 扑克游戏 · 规则速查</h2>
        </div>
        <button class="icon-btn" data-close-modal="1" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body rules-body">
        <section class="rule-card">
          <h3>一、牌堆与开局拼点（108张 → 26张开打）</h3>
          <ul>
            <li><strong>两副牌共 108 张</strong>（含 2 张大王、2 张小王），4 人逆时针轮流发牌，每人起始 <strong>27 张</strong>。</li>
            <li><strong>秘密拼点</strong>：每人扣出 1 张牌同时翻开，<strong>拼点牌弃置移出本局</strong>，每人持剩余 <strong>26 张</strong>开打。</li>
            <li><strong>大小顺序</strong>：点数 <code>大王 &gt; 小王 &gt; 2 &gt; A &gt; K &gt; ... &gt; 3</code>；同点数比花色 <code>♠ &gt; ♥ &gt; ♦ &gt; ♣</code>。</li>
            <li><strong>分队与先手</strong>：
              <br>• 4 张各异：最大 2 人为金红队，最小 2 人为靛蓝队，<strong>最大牌先手</strong>。
              <br>• 出现同花同点牌：<strong>相同二人直接一队</strong>；若二者并列最大且<strong>相邻</strong>，由二者中<strong>逆时针下家先手</strong>；若为<strong>对家</strong>，由<strong>拼点第二大牌先手</strong>。
              <br>• 两队均为同花同点：各自成队，<strong>上局一位次先手</strong>（首局随机抽签）。
            </li>
          </ul>
        </section>

        <section class="rule-card">
          <h3>二、1.0.1 全部牌型与压制规则</h3>
          <div class="rule-grid">
            <div class="rule-pill"><strong>基础牌型</strong><span>单牌 · 对牌（双大王/双小王仅作对牌）· 三张</span></div>
            <div class="rule-pill"><strong>炸弹与王炸</strong><span><strong>仅 4 张同点</strong>为炸弹；大王+小王（或四王天王炸）为王炸，<strong>双王炸不可互压</strong></span></div>
            <div class="rule-pill"><strong>12 种多带（不可跨类比）</strong><span>三带一/一对 · <strong>四带一/一对</strong>（1.0.1取消四带二）· 五带二/两对 · 六带二/两对 · 七带三/三对 · 八带四/四对</span></div>
            <div class="rule-pill"><strong>顺连与飞机</strong><span>顺子（≥5单）· 联对（≥3对）· 飞机（≥2三张）· 飞机带单翼/对翼（均不含 2 和王）</span></div>
          </div>
          <p class="rule-note">💡 <strong>同主牌副牌压制</strong>：两副牌同点数有 8 张！多带牌型先比主牌，主牌相同时按被带牌从大到小逐位比，例：<code>三个4带3 &gt; 三个3带5 &gt; 三个3带4</code>。五张及以上不可当炸弹出，须配副牌或拆打。</p>
        </section>

        <section class="rule-card">
          <h3>三、逆时针出牌、下家顺延与叠加积分</h3>
          <p class="rule-note">按逆时针轮流出牌（思考限时 <strong>30 秒</strong>；手牌无更大牌时缩短为 <strong>10 秒</strong>，超时自动过牌或领出）。某人出完最后一张且其余所有未出完玩家皆不出时，由<strong>该玩家逆时针方向的下一位未出完玩家</strong>获得自由出牌权。一二位次同队立刻按完胜结算。</p>
          <table class="score-ref-table">
            <thead>
              <tr><th>赛果</th><th>一位次</th><th>二位次</th><th>三位次</th><th>四位次</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>完胜</strong>（1·2同队）</td><td>3+6 = <strong>9</strong></td><td>2+6 = <strong>8</strong></td><td colspan="2">败方二人各得安慰分 <strong>0.5</strong></td></tr>
              <tr><td><strong>胜利</strong>（1·3同队）</td><td>3+4 = <strong>7</strong></td><td>2+0 = <strong>2</strong></td><td>1+4 = <strong>5</strong></td><td>0+0 = <strong>0</strong></td></tr>
              <tr><td><strong>打平</strong>（1·4同队）</td><td>3+2 = <strong>5</strong></td><td>2+2 = <strong>4</strong></td><td>1+2 = <strong>3</strong></td><td>0+2 = <strong>2</strong></td></tr>
            </tbody>
          </table>
        </section>
      </div>
    </div>
  </div>`;
}

export function renderScoreboardModal(state: RoomStateView): string {
  const rows = state.scoreboard
    .map(
      (row, idx) => `<tr class="${row.seat === state.mySeat ? "is-me" : ""}">
        <td><span class="rank-medal rank-medal--${idx + 1}">${idx + 1}</span></td>
        <td><strong>${escapeHtml(row.nickname)}</strong>${row.seat === state.mySeat ? ' <span class="mini-tag">你</span>' : ""}</td>
        <td class="num strong-gold">${formatScore(row.totalPoints)}</td>
        <td class="num">${row.firsts}</td>
        <td class="num">${row.wins}（完胜${row.perfectWins}）</td>
        <td class="num">${row.draws}</td>
      </tr>`,
    )
    .join("");

  const historyHtml = state.roundHistory.length
    ? state.roundHistory
        .slice()
        .reverse()
        .map((round, revIdx) => {
          const roundIdx = state.roundHistory.length - revIdx;
          const firstSeat = round.finishOrder[0];
          const firstName = state.seats[firstSeat]?.nickname ?? `座位${firstSeat + 1}`;
          return `<div class="history-row">
            <span class="history-round">第 ${roundIdx} 局</span>
            <span class="outcome-pill outcome-pill--${round.outcome}">${formatOutcomeLabel(round.outcome)}</span>
            <span class="history-desc">一位次：<strong>${escapeHtml(firstName)}</strong>${
            round.winnerTeam ? ` · ${formatTeamLabel(round.winnerTeam)}胜` : " · 双方平分"
          }</span>
          </div>`;
        })
        .join("")
    : `<div class="empty-hint">还没有已完赛的对局，打完本局即可计入积分榜。</div>`;

  return `<div class="modal-backdrop" data-close-modal="1">
    <div class="modal-sheet modal-sheet--wide" role="dialog" aria-label="房间总积分榜">
      <div class="modal-head">
        <div>
          <span class="modal-kicker">2V2 POKER STANDINGS</span>
          <h2>房间累计积分榜（房间 ${escapeHtml(state.roomCode)}）</h2>
        </div>
        <button class="icon-btn" data-close-modal="1" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body">
        <table class="standings-table">
          <thead>
            <tr><th>#</th><th>牌手</th><th class="num">总分</th><th class="num">一位次</th><th class="num">胜场</th><th class="num">平局</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="history-section">
          <div class="history-head">
            <h3>历局战况（共 ${state.roundHistory.length} 局）</h3>
            <button class="btn btn--ghost btn--sm" data-action="copy-report">📋 复制对局战报</button>
          </div>
          <div class="history-list">${historyHtml}</div>
        </div>
      </div>
    </div>
  </div>`;
}

export function renderClashHistoryModal(state: RoomStateView): string {
  const res = state.clash.result;
  if (!res) return "";
  const items = ([0, 1, 2, 3] as Seat[])
    .map((s) => {
      const seatInfo = state.seats[s];
      const card = res.cards[s];
      const team = res.teams[s];
      const isFirst = res.firstSeat === s;
      return `<div class="clash-peek-item team-border--${team}">
        <div class="clash-peek-meta">
          <strong>${escapeHtml(seatInfo?.nickname ?? `座位${s + 1}`)}</strong>
          <span class="team-badge team-badge--${team}">${formatTeamLabel(team)}</span>
          ${isFirst ? '<span class="first-badge">👑 先手</span>' : ""}
        </div>
        ${renderCardHtml(card, { size: "clash", highlight: isFirst })}
        <div class="clash-peek-card-name">${escapeHtml(formatCardFull(card))}</div>
      </div>`;
    })
    .join("");

  return `<div class="modal-backdrop" data-close-modal="1">
    <div class="modal-sheet" role="dialog" aria-label="本局拼点弃牌">
      <div class="modal-head">
        <div>
          <span class="modal-kicker">DISCARDED CLASH CARDS</span>
          <h2>本局拼点弃牌（已移出牌堆）</h2>
        </div>
        <button class="icon-btn" data-close-modal="1" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body">
        <p class="clash-peek-reason">${escapeHtml(res.reason)}</p>
        <div class="clash-peek-grid">${items}</div>
      </div>
    </div>
  </div>`;
}

export function renderRoundOverModal(state: RoomStateView): string {
  const result = state.roundResult;
  if (!result) return "";

  const myTeam = result.teams[state.mySeat];
  const iWon = result.winnerTeam === myTeam;
  const isDraw = result.outcome === "draw";
  const bannerClass = isDraw ? "is-draw" : iWon ? "is-win" : "is-lose";
  const headline = isDraw
    ? "势均力敌 · 本局打平"
    : result.outcome === "perfect"
      ? iWon
        ? "🏆 绝佳配合 · 团队完胜！"
        : "惜败完胜 · 下局扳回！"
      : iWon
        ? "✨ 配合取胜 · 拿下本局！"
        : "遗憾落败 · 再战一局！";

  const orderedSeats = ([0, 1, 2, 3] as Seat[]).sort((a, b) => {
    const pa = result.scores[a].place ?? 9;
    const pb = result.scores[b].place ?? 9;
    return pa - pb || a - b;
  });

  const rows = orderedSeats
    .map((seat) => {
      const sc = result.scores[seat];
      const info = state.seats[seat];
      const team = result.teams[seat];
      const isMe = seat === state.mySeat;
      const isAlly = !isMe && team === myTeam;
      const breakdown = sc.isConsolation
        ? `<span class="consolation-tag">安慰分 0.5</span>`
        : `${formatScore(sc.rankPoints)} + ${formatScore(sc.teamPoints)}`;
      return `<tr class="${isMe ? "is-me" : ""}">
        <td><span class="place-pill place-pill--${sc.place ?? 0}">${formatPlaceLabel(sc.place)}</span></td>
        <td>
          <span class="team-dot team-dot--${team}"></span>
          <strong>${escapeHtml(info?.nickname ?? `座位${seat + 1}`)}</strong>
          ${isMe ? '<span class="mini-tag">你</span>' : isAlly ? '<span class="mini-tag mini-tag--ally">队友</span>' : ""}
        </td>
        <td class="num muted">${breakdown}</td>
        <td class="num strong-gold">+${formatScore(sc.totalPoints)}</td>
        <td class="num">${formatScore(info?.stats.totalPoints ?? sc.totalPoints)}</td>
      </tr>`;
    })
    .join("");

  const isHost = state.hostSeat === state.mySeat;
  const myReady = state.seats[state.mySeat]?.ready ?? false;
  const readyCount = state.seats.filter((s) => s?.ready).length;

  return `<div class="modal-backdrop modal-backdrop--settlement">
    <div class="modal-sheet modal-sheet--settlement" role="dialog" aria-label="本局结算">
      <div class="settlement-hero ${bannerClass}">
        <span class="settlement-kicker">第 ${state.roundHistory.length} 局结算 · ${formatOutcomeLabel(result.outcome)}</span>
        <h2>${headline}</h2>
        <p>${
          result.winnerTeam
            ? `${formatTeamLabel(result.winnerTeam)}赢得本局（${result.outcome === "perfect" ? "1·2位次锁定完胜，败方获0.5安慰分" : "1·3位次合力取胜"}）`
            : "1·4位次同队，四名牌手均获 +2 团队平局分"
        }</p>
      </div>
      <div class="modal-body">
        <table class="standings-table">
          <thead>
            <tr><th>位次</th><th>牌手</th><th class="num">位次+团队</th><th class="num">本局得分</th><th class="num">累计总分</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="settlement-actions">
          <button class="btn btn--ghost" data-action="copy-report">📋 复制战报</button>
          <button class="btn btn--ghost" data-action="leave-room">返回大厅</button>
          ${
            isHost
              ? `<button class="btn btn--primary btn--lg" data-action="next-round">再来一局（第 ${state.roundHistory.length + 1} 局）</button>`
              : `<button class="btn btn--primary btn--lg" data-action="toggle-ready">${
                  myReady ? `已准备（${readyCount}/4）` : `准备下一局（${readyCount}/4）`
                }</button>`
          }
        </div>
      </div>
    </div>
  </div>`;
}
