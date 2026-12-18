import "./styles/main.css";
import { canBeat, classifyPlay } from "../../shared/src/hands.js";
import { EMOTES } from "../../shared/src/protocol.js";
import type { Card, HandPattern, HandType, Play, RoomStateView, Seat } from "../../shared/src/types.js";
import { sfx } from "./audio/sfx.js";
import {
  clearSavedSession,
  GameSocketClient,
  loadSavedNickname,
  loadSavedSession,
  type ConnectionStatus,
  type SavedSession,
} from "./net/client.js";
import { escapeHtml, renderCardBackHtml, renderCardHtml } from "./ui/cards.js";
import { classifyPlayFx, renderFxOverlay, type ActiveFx } from "./ui/fx.js";
import {
  renderClashHistoryModal,
  renderRoundOverModal,
  renderRulesModal,
  renderScoreboardModal,
} from "./ui/modals.js";
import {
  buildWeeklyReportText,
  formatCardShort,
  formatPatternDetail,
  formatPatternName,
  formatPlaceLabel,
  formatScore,
  formatTeamLabel,
  orderPlayCardsForDisplay,
  relativeSeatPosition,
  relativeSeatTitle,
} from "./utils/format.js";
import { buildSmartHints, sortHandCards, type SortMode } from "./utils/hints.js";

type ActiveModal = null | "rules" | "scoreboard" | "clash_peek";

interface ActiveEmote {
  text: string;
  expiresAt: number;
}

interface ToastItem {
  id: number;
  text: string;
  isError: boolean;
}

class Card2v2App {
  private readonly root: HTMLElement;
  private readonly client: GameSocketClient;

  private connStatus: ConnectionStatus = "connecting";
  private state: RoomStateView | null = null;
  private savedSession: SavedSession | null = loadSavedSession();

  private draftNickname = loadSavedNickname() || `牌手${Math.floor(100 + Math.random() * 900)}`;
  private draftRoomCode = "";

  private sortMode: SortMode = "rank";
  private selectedIds = new Set<string>();
  private preferredType: HandType | undefined = undefined;
  private cachedHints: Play[] = [];
  private hintKey = "";
  private hintCursor = -1;

  private activeModal: ActiveModal = null;
  private emoteTrayOpen = false;
  private seatEmotes = new Map<Seat, ActiveEmote>();
  private toasts: ToastItem[] = [];
  private nextToastId = 1;
  private activeFx: ActiveFx | null = null;
  private fxTimer: number | null = null;

  // Pointer slide-to-select state (zero full re-render while dragging)
  private dragActive = false;
  private dragMode: "select" | "deselect" = "select";
  private dragTouched = new Set<string>();

  // Dealing animation state (prevents mid-deal DOM resets when bots submit clash cards)
  private dealingActive = false;
  private dealEndTimer: number | null = null;
  private dealTickTimers: number[] = [];
  private lastDealtRoundKey = "";

  // Authoritative turn countdown state (updates timer DOM in-place without full re-render)
  private serverClockOffsetMs = 0;
  private countdownInterval: number | null = null;
  private lastCountdownBeepSec = -1;

  // Per-seat action keys so entrance animation ONLY runs once for the seat that just played (never flickers existing cards)
  private lastSeatPlayKeys: [string, string, string, string] = ["", "", "", ""];
  private enteringSeats = new Set<Seat>();
  private clashRevealAnimatedKey = "";
  private appShellMounted = false;

  constructor(root: HTMLElement) {
    this.root = root;

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get("room");
    if (urlRoom && /^[0-9]{6}$/.test(urlRoom)) {
      this.draftRoomCode = urlRoom;
    }

    this.client = new GameSocketClient({
      onStatus: (status) => {
        this.connStatus = status;
        if (!this.state) {
          this.updateLandingConnectionBadge();
        } else {
          this.render();
        }
      },
      onSessionAck: (roomCode) => {
        this.savedSession = loadSavedSession();
        this.syncRoomUrl(roomCode);
      },
      onState: (nextState) => this.handleRoomState(nextState),
      onEmote: (seat, _emoteId, text) => this.handleEmote(seat, text),
      onError: (_code, message) => {
        this.savedSession = loadSavedSession();
        this.showToast(message, true);
        if (!this.state) this.render();
      },
    });

    this.bindGlobalEvents();
    this.render();
    this.client.connect();

    // Auto-reconnect if saved session matches current URL (or no different ?room= param)
    if (this.savedSession && (!urlRoom || urlRoom === this.savedSession.roomCode)) {
      this.client.resumeSavedSession(this.savedSession);
    }
  }

  private syncRoomUrl(roomCode: string | null): void {
    try {
      const url = new URL(window.location.href);
      if (roomCode) url.searchParams.set("room", roomCode);
      else url.searchParams.delete("room");
      window.history.replaceState({}, "", url.toString());
    } catch {
      // ignore history errors
    }
  }

  private handleRoomState(next: RoomStateView): void {
    const prev = this.state;
    this.state = next;
    if (next.turnTimer) {
      this.serverClockOffsetMs = next.turnTimer.serverNow - Date.now();
    }
    this.syncCountdownLoop(next);

    // Prune selected cards that are no longer in hand or when phase changes
    const handSet = new Set(next.myHand.map((c) => c.id));
    if (!prev || prev.phase !== next.phase || prev.roundNumber !== next.roundNumber) {
      this.selectedIds.clear();
      this.preferredType = undefined;
      this.hintCursor = -1;
      this.hintKey = "";
      this.emoteTrayOpen = false;
      if (next.phase === "clash" || next.phase === "lobby") {
        if (this.activeModal === "clash_peek") this.activeModal = null;
      }
    } else {
      for (const id of [...this.selectedIds]) {
        if (!handSet.has(id)) this.selectedIds.delete(id);
      }
    }

    // Compute which seat(s) just made a brand-new play so ONLY those cards play the slide-in entrance once
    this.enteringSeats.clear();
    const nextPlayKeys: [string, string, string, string] = ["", "", "", ""];
    for (const s of [0, 1, 2, 3] as Seat[]) {
      const act = next.seatLastAction[s];
      const key =
        act && act.type === "play"
          ? `${next.roundNumber}:${act.cards.map((c) => c.id).join(",")}`
          : act && act.type === "pass"
            ? `${next.roundNumber}:pass`
            : "";
      nextPlayKeys[s] = key;
      if (act && act.type === "play" && key !== this.lastSeatPlayKeys[s]) {
        this.enteringSeats.add(s);
      }
    }
    this.lastSeatPlayKeys = nextPlayKeys;

    // Trigger dealing animation once per new round entering clash (when human hasn't submitted yet)
    const roundKey = `${next.roomCode}:${next.roundNumber}`;
    if (
      next.phase === "clash" &&
      !next.clash.submitted[next.mySeat] &&
      this.lastDealtRoundKey !== roundKey
    ) {
      this.lastDealtRoundKey = roundKey;
      this.startDealAnimation();
      this.render();
      return;
    }

    // If deal animation is currently running during clash, keep state updated silently so CSS fly-in never resets
    if (this.dealingActive) {
      if (next.phase !== "clash") {
        this.stopDealAnimation();
      } else {
        return;
      }
    }

    // Audio + FX cues on state deltas (defer triggerFx until after this.render() so shake attaches cleanly)
    let pendingFx: ActiveFx | null = null;
    if (prev) {
      if (prev.phase !== "clash_reveal" && next.phase === "clash_reveal") {
        sfx.playClashFlip();
      }
      const newTrickPlayed =
        next.trick &&
        (!prev.trick ||
          prev.trick.seat !== next.trick.seat ||
          prev.trick.cards.map((c) => c.id).join(",") !== next.trick.cards.map((c) => c.id).join(","));

      if (newTrickPlayed && next.trick) {
        const actorName = next.seats[next.trick.seat]?.nickname ?? `座位${next.trick.seat + 1}`;
        const prevPat = prev.trick?.pattern ?? null;
        const fx = classifyPlayFx(next.trick.pattern, prevPat, actorName);
        if (fx) {
          pendingFx = fx;
          this.playFxSound(fx.kind);
        } else {
          sfx.playCard();
        }
      } else if (next.trick && prev.trick && next.trick.passes.length > prev.trick.passes.length) {
        sfx.playPass();
      }

      if (next.finishOrder.length > prev.finishOrder.length && next.phase === "playing") {
        const newlyFinished = next.finishOrder[next.finishOrder.length - 1];
        const place = next.finishOrder.length as 1 | 2 | 3 | 4;
        const name = next.seats[newlyFinished]?.nickname ?? `座位${newlyFinished + 1}`;
        pendingFx = {
          kind: "finish",
          title: `🎉 ${name} 拿下${formatPlaceLabel(place)}！`,
          subtitle: place === 1 ? "率先清光全部手牌！" : "成功跑出本局",
          durationMs: 1500,
          key: Date.now() + Math.random(),
        };
        sfx.playWin();
      }

      if (next.phase === "playing" && next.currentSeat === next.mySeat && prev.currentSeat !== next.mySeat) {
        sfx.playTurn();
      }

      if (prev.phase !== "round_over" && next.phase === "round_over" && next.roundResult) {
        const myTeam = next.roundResult.teams[next.mySeat];
        if (next.roundResult.winnerTeam === null || next.roundResult.winnerTeam === myTeam) {
          sfx.playWin();
        }
      }
    }

    this.render();
    if (pendingFx) {
      this.triggerFx(pendingFx);
    }
  }

  private startDealAnimation(): void {
    this.stopDealAnimation();
    this.dealingActive = true;
    const totalMs = 1420;
    const tickCount = 14;
    for (let i = 0; i < tickCount; i++) {
      const t = window.setTimeout(() => {
        if (!this.dealingActive) return;
        sfx.playDealTick(i);
        const dealtCount = Math.min(27, Math.round(((i + 1) / tickCount) * 27));
        document.querySelectorAll<HTMLElement>("[data-deal-counter]").forEach((el) => {
          el.textContent = `🂠 ${dealtCount}`;
        });
        const progressEl = document.getElementById("deal-progress-text");
        if (progressEl) {
          progressEl.textContent = `正在逆时针发牌 · ${dealtCount} / 27 张`;
        }
      }, 60 + i * 88);
      this.dealTickTimers.push(t);
    }
    this.dealEndTimer = window.setTimeout(() => {
      this.stopDealAnimation();
      this.render();
    }, totalMs);
  }

  private stopDealAnimation(): void {
    this.dealingActive = false;
    if (this.dealEndTimer !== null) {
      window.clearTimeout(this.dealEndTimer);
      this.dealEndTimer = null;
    }
    for (const t of this.dealTickTimers) window.clearTimeout(t);
    this.dealTickTimers = [];
  }

  private getRemainingTurnMs(state: RoomStateView): number {
    if (!state.turnTimer) return 0;
    const estNow = Date.now() + this.serverClockOffsetMs;
    return Math.max(0, state.turnTimer.deadlineAt - estNow);
  }

  private syncCountdownLoop(state: RoomStateView | null): void {
    const activeTimer = state?.phase === "playing" ? state.turnTimer : null;
    if (!activeTimer) {
      if (this.countdownInterval !== null) {
        window.clearInterval(this.countdownInterval);
        this.countdownInterval = null;
      }
      this.lastCountdownBeepSec = -1;
      return;
    }
    if (this.countdownInterval === null) {
      this.countdownInterval = window.setInterval(() => this.tickCountdownDom(), 100);
    }
  }

  private tickCountdownDom(): void {
    if (!this.state?.turnTimer || this.state.phase !== "playing") {
      this.syncCountdownLoop(null);
      return;
    }
    const { durationMs, seat } = this.state.turnTimer;
    const remainingMs = this.getRemainingTurnMs(this.state);
    const secs = Math.ceil(remainingMs / 1000);
    const pct = durationMs > 0 ? Math.max(0, Math.min(100, (remainingMs / durationMs) * 100)) : 0;
    const isUrgent = secs <= 5;

    if (seat === this.state.mySeat && secs >= 1 && secs <= 5 && secs !== this.lastCountdownBeepSec) {
      this.lastCountdownBeepSec = secs;
      sfx.playCountdownTick(secs <= 3);
    } else if (secs > 5) {
      this.lastCountdownBeepSec = -1;
    }

    document.querySelectorAll<HTMLElement>("[data-turn-countdown]").forEach((el) => {
      el.textContent = `${secs}s`;
      el.classList.toggle("is-urgent", isUrgent);
    });
    document.querySelectorAll<HTMLElement>("[data-turn-clock]").forEach((el) => {
      el.classList.toggle("is-urgent", isUrgent);
    });
    document.querySelectorAll<HTMLElement>("[data-turn-progress]").forEach((el) => {
      el.style.width = `${pct.toFixed(1)}%`;
      el.classList.toggle("is-urgent", isUrgent);
    });
  }

  private handleEmote(seat: Seat, text: string): void {
    const expiresAt = Date.now() + 2800;
    this.seatEmotes.set(seat, { text, expiresAt });
    this.render();
    window.setTimeout(() => {
      const current = this.seatEmotes.get(seat);
      if (current && current.expiresAt <= Date.now() + 40) {
        this.seatEmotes.delete(seat);
        this.render();
      }
    }, 2850);
  }

  private playFxSound(kind: ActiveFx["kind"]): void {
    switch (kind) {
      case "supreme_rocket":
        sfx.playSupremeRocket();
        break;
      case "rocket":
        sfx.playRocket();
        break;
      case "bomb":
        sfx.playBomb();
        break;
      case "heavy_cannon":
        sfx.playHeavyCombo();
        break;
      case "airplane":
        sfx.playAirplane();
        break;
      case "straight":
        sfx.playStraight();
        break;
      case "consecutive_pairs":
        sfx.playConsecutivePairs();
        break;
      case "four_with":
        sfx.playFourWith();
        break;
      case "kicker_counter":
        sfx.playKickerCounter();
        break;
      default:
        sfx.playCard();
        break;
    }
  }

  private triggerFx(fx: ActiveFx): void {
    if (this.fxTimer !== null) window.clearTimeout(this.fxTimer);
    this.activeFx = fx;
    this.renderFxLayer();
    if (fx.shake) {
      const shell = this.root.querySelector<HTMLElement>(".table-shell");
      if (shell) {
        shell.classList.remove("table-shake--light", "table-shake--medium", "table-shake--heavy");
        void shell.offsetWidth;
        shell.classList.add(`table-shake--${fx.shake}`);
      }
    }
    this.fxTimer = window.setTimeout(() => {
      this.activeFx = null;
      this.fxTimer = null;
      this.renderFxLayer();
    }, fx.durationMs);
  }

  private renderFxLayer(): void {
    const host = document.getElementById("fx-layer-host");
    if (!host) return;
    host.innerHTML = renderFxOverlay(this.activeFx);
  }

  private showToast(text: string, isError = false): void {
    const id = this.nextToastId++;
    this.toasts = this.toasts.filter((t) => t.text !== text);
    this.toasts.push({ id, text, isError });
    this.renderToasts();
    window.setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== id);
      this.renderToasts();
    }, 2400);
  }

  private renderToasts(): void {
    const existing = document.getElementById("toast-layer");
    if (!existing) return;
    existing.innerHTML = this.toasts
      .map((t) => `<div class="toast ${t.isError ? "toast--error" : ""}">${escapeHtml(t.text)}</div>`)
      .join("");
  }

  private updateLandingConnectionBadge(): void {
    const el = document.getElementById("landing-conn-status");
    if (!el) return;
    el.innerHTML = this.renderConnText();
  }

  private renderConnText(): string {
    const map: Record<ConnectionStatus, string> = {
      connected: "联机服务已连接",
      connecting: "正在连接联机服...",
      reconnecting: "断线重连中...",
      offline: "未连接",
    };
    return `<span class="conn-dot conn-dot--${this.connStatus}"></span>${map[this.connStatus]}`;
  }

  private bindGlobalEvents(): void {
    // Resize recomputes hand overlap cleanly
    let resizeTimer: number | null = null;
    window.addEventListener("resize", () => {
      if (!this.state || this.state.phase === "lobby") return;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        this.render();
      }, 90);
    });

    // Click delegation
    this.root.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Modal close on backdrop or close button
      if (target.dataset.closeModal === "1") {
        this.activeModal = null;
        this.render();
        return;
      }

      const actionEl = target.closest<HTMLElement>("[data-action]");
      if (!actionEl) {
        if (this.emoteTrayOpen && !target.closest(".emote-tray")) {
          this.emoteTrayOpen = false;
          this.render();
        }
        return;
      }

      const action = actionEl.dataset.action;
      this.handleAction(action!, actionEl);
    });

    // Input state sync for landing screen
    this.root.addEventListener("input", (e) => {
      const input = e.target as HTMLInputElement | null;
      if (!input) return;
      if (input.id === "nickname-input") {
        this.draftNickname = input.value;
      } else if (input.id === "room-code-input") {
        this.draftRoomCode = input.value.replace(/\D/g, "").slice(0, 6);
        input.value = this.draftRoomCode;
      }
    });

    // Pointer slide-to-select on hand cards
    this.root.addEventListener("pointerdown", (e) => {
      const target = e.target as HTMLElement | null;
      const cardEl = target?.closest<HTMLElement>(".pcard--hand.is-interactive");
      if (!cardEl || !this.state) return;
      const cardId = cardEl.dataset.cardId;
      if (!cardId) return;
      if (this.state.phase === "clash" && this.state.clash.submitted[this.state.mySeat]) return;

      e.preventDefault();
      this.hintCursor = -1;

      if (this.state.phase === "clash") {
        const already = this.selectedIds.has(cardId);
        this.selectedIds.clear();
        if (!already) this.selectedIds.add(cardId);
        sfx.playSelect();
        this.syncSelectionVisuals();
        return;
      }

      if (this.state.phase === "playing") {
        this.dragActive = true;
        this.dragMode = this.selectedIds.has(cardId) ? "deselect" : "select";
        this.dragTouched.clear();
        this.applyCardSelection(cardId, this.dragMode);
        sfx.playSelect();
        this.syncSelectionVisuals();
      }
    });

    window.addEventListener("pointermove", (e) => {
      if (!this.dragActive) return;
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const cardEl = el?.closest<HTMLElement>(".pcard--hand.is-interactive");
      const cardId = cardEl?.dataset.cardId;
      if (!cardId || this.dragTouched.has(cardId)) return;
      this.applyCardSelection(cardId, this.dragMode);
      sfx.playSelect();
      this.syncSelectionVisuals();
    });

    const endDrag = () => {
      if (!this.dragActive) return;
      this.dragActive = false;
      this.dragTouched.clear();
    };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);

    // Keyboard shortcuts on desktop (Enter to play/submit clash, Space for hint, Escape to deselect/close modal)
    window.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape") {
        if (this.activeModal) {
          this.activeModal = null;
          this.render();
        } else if (this.selectedIds.size > 0) {
          this.selectedIds.clear();
          this.preferredType = undefined;
          this.syncSelectionVisuals();
        }
      } else if (e.key === "Enter" && this.state) {
        if (this.state.phase === "clash" && !this.state.clash.submitted[this.state.mySeat] && this.selectedIds.size === 1) {
          this.submitClashSelection();
        } else if (this.state.phase === "playing" && this.state.currentSeat === this.state.mySeat) {
          this.submitPlaySelection();
        }
      }
    });
  }

  private applyCardSelection(cardId: string, mode: "select" | "deselect"): void {
    this.dragTouched.add(cardId);
    if (mode === "select") this.selectedIds.add(cardId);
    else this.selectedIds.delete(cardId);
  }

  private evaluateSelection(): {
    all: HandPattern[];
    valid: HandPattern[];
    chosen: HandPattern | null;
    selectedCards: Card[];
  } {
    if (!this.state) return { all: [], valid: [], chosen: null, selectedCards: [] };
    const selectedCards = this.state.myHand.filter((c) => this.selectedIds.has(c.id));
    if (!selectedCards.length) return { all: [], valid: [], chosen: null, selectedCards: [] };

    const raw = classifyPlay(selectedCards);
    const prev = this.state.trick?.pattern ?? null;
    // Keep strongest interpretation per HandType
    const uniqueAll: HandPattern[] = [];
    const seenAll = new Set<HandType>();
    for (const p of raw) {
      if (!seenAll.has(p.type)) {
        seenAll.add(p.type);
        uniqueAll.push(p);
      }
    }
    const valid = uniqueAll.filter((p) => !prev || canBeat(p, prev));
    let chosen: HandPattern | null = null;
    if (valid.length > 0) {
      chosen = (this.preferredType ? valid.find((p) => p.type === this.preferredType) : undefined) ?? valid[0];
    }
    return { all: uniqueAll, valid, chosen, selectedCards };
  }

  /** Fast DOM sync while selecting/dragging cards without wiping card nodes */
  private syncSelectionVisuals(): void {
    const cards = this.root.querySelectorAll<HTMLElement>(".pcard--hand");
    cards.forEach((node) => {
      const id = node.dataset.cardId;
      const sel = Boolean(id && this.selectedIds.has(id));
      node.classList.toggle("is-selected", sel);
      node.setAttribute("aria-pressed", sel ? "true" : "false");
    });

    const strip = document.getElementById("action-strip");
    if (strip && this.state) {
      strip.innerHTML = this.renderActionStripInner(this.state);
    }
  }

  private handleAction(action: string, el: HTMLElement): void {
    switch (action) {
      case "quick-solo": {
        const nick = this.getValidNickname();
        if (!nick) return;
        this.client.send({ type: "quick_solo", nickname: nick });
        break;
      }
      case "create-room": {
        const nick = this.getValidNickname();
        if (!nick) return;
        this.client.send({ type: "create_room", nickname: nick });
        break;
      }
      case "join-room": {
        const nick = this.getValidNickname();
        if (!nick) return;
        const code = this.draftRoomCode.trim();
        if (!/^[0-9]{6}$/.test(code)) {
          this.showToast("请输入 6 位数字房间号", true);
          return;
        }
        this.client.send({ type: "join_room", roomCode: code, nickname: nick });
        break;
      }
      case "resume-session": {
        if (this.savedSession) {
          this.client.resumeSavedSession(this.savedSession);
        }
        break;
      }
      case "clear-saved-session": {
        clearSavedSession();
        this.savedSession = null;
        this.render();
        break;
      }
      case "leave-room": {
        this.stopDealAnimation();
        this.syncCountdownLoop(null);
        this.lastDealtRoundKey = "";
        this.lastSeatPlayKeys = ["", "", "", ""];
        this.enteringSeats.clear();
        this.clashRevealAnimatedKey = "";
        this.activeFx = null;
        this.renderFxLayer();
        this.client.send({ type: "leave_room" });
        this.state = null;
        this.savedSession = null;
        this.selectedIds.clear();
        this.activeModal = null;
        this.syncRoomUrl(null);
        this.render();
        break;
      }
      case "skip-deal": {
        if (this.dealingActive) {
          this.stopDealAnimation();
          this.render();
        }
        break;
      }
      case "copy-invite": {
        if (!this.state) return;
        const url = new URL(window.location.href);
        url.searchParams.set("room", this.state.roomCode);
        const text = `来打 2V2 扑克游戏！房间号 ${this.state.roomCode}，点击直达：${url.toString()}`;
        void this.copyToClipboard(text, `已复制房间 ${this.state.roomCode} 邀请链接`);
        break;
      }
      case "copy-report": {
        if (!this.state) return;
        const report = buildWeeklyReportText(this.state);
        void this.copyToClipboard(report, "已复制对局战报到剪贴板");
        break;
      }
      case "toggle-bot": {
        const seat = Number(el.dataset.seat) as Seat;
        const enabled = el.dataset.enabled === "true";
        this.client.send({ type: "toggle_bot", seat, enabled });
        break;
      }
      case "fill-all-bots": {
        if (!this.state) return;
        for (const s of [0, 1, 2, 3] as Seat[]) {
          if (!this.state.seats[s]) {
            this.client.send({ type: "toggle_bot", seat: s, enabled: true });
          }
        }
        break;
      }
      case "swap-seat": {
        const targetSeat = Number(el.dataset.seat) as Seat;
        this.client.send({ type: "swap_seat", targetSeat });
        break;
      }
      case "toggle-ready": {
        if (!this.state) return;
        const cur = this.state.seats[this.state.mySeat]?.ready ?? false;
        this.client.send({ type: "set_ready", ready: !cur });
        break;
      }
      case "start-game": {
        this.client.send({ type: "start_game" });
        break;
      }
      case "next-round": {
        this.client.send({ type: "next_round" });
        break;
      }
      case "submit-clash": {
        this.submitClashSelection();
        break;
      }
      case "play-cards": {
        this.submitPlaySelection();
        break;
      }
      case "pass-turn": {
        this.selectedIds.clear();
        this.preferredType = undefined;
        this.client.send({ type: "pass_turn" });
        break;
      }
      case "clear-selection": {
        this.selectedIds.clear();
        this.preferredType = undefined;
        this.hintCursor = -1;
        this.syncSelectionVisuals();
        break;
      }
      case "pick-preferred": {
        this.preferredType = el.dataset.handType as HandType;
        this.syncSelectionVisuals();
        break;
      }
      case "hint": {
        this.applyNextHint();
        break;
      }
      case "toggle-sort": {
        this.sortMode = this.sortMode === "rank" ? "count" : "rank";
        sfx.playSelect();
        this.render();
        break;
      }
      case "toggle-sound": {
        sfx.toggleMute();
        this.render();
        break;
      }
      case "open-rules": {
        this.activeModal = "rules";
        this.render();
        break;
      }
      case "open-scoreboard": {
        this.activeModal = "scoreboard";
        this.render();
        break;
      }
      case "open-clash-peek": {
        this.activeModal = "clash_peek";
        this.render();
        break;
      }
      case "toggle-emote-tray": {
        this.emoteTrayOpen = !this.emoteTrayOpen;
        this.render();
        break;
      }
      case "send-emote": {
        const emoteId = el.dataset.emoteId;
        if (emoteId) {
          this.client.send({ type: "send_emote", emoteId });
          this.emoteTrayOpen = false;
          this.render();
        }
        break;
      }
    }
  }

  private getValidNickname(): string | null {
    const nick = this.draftNickname.trim();
    if (!nick) {
      this.showToast("请先输入一个牌手昵称", true);
      return null;
    }
    return nick.slice(0, 24);
  }

  private submitClashSelection(): void {
    if (!this.state || this.state.phase !== "clash") return;
    if (this.state.clash.submitted[this.state.mySeat]) return;
    const [cardId] = [...this.selectedIds];
    if (!cardId) {
      this.showToast("请先从手牌中点选 1 张拼点牌", true);
      return;
    }
    sfx.playCard();
    this.client.send({ type: "submit_clash", cardId });
  }

  private submitPlaySelection(): void {
    if (!this.state || this.state.phase !== "playing" || this.state.currentSeat !== this.state.mySeat) return;
    const evalRes = this.evaluateSelection();
    if (!evalRes.chosen) {
      this.showToast(evalRes.all.length ? "当前牌型压不过上家" : "所选牌未组成合法牌型", true);
      return;
    }
    const cardIds = evalRes.selectedCards.map((c) => c.id);
    this.client.send({ type: "play_cards", cardIds, preferredType: evalRes.chosen.type });
  }

  private applyNextHint(): void {
    if (!this.state || this.state.phase !== "playing" || this.state.currentSeat !== this.state.mySeat) return;
    const key = `${this.state.myHand.map((c) => c.id).join(",")}|${
      this.state.trick ? `${this.state.trick.pattern.type}:${this.state.trick.pattern.length}:${this.state.trick.pattern.mainRank}:${this.state.trick.pattern.kickers.join(",")}` : "LEAD"
    }`;
    if (this.hintKey !== key) {
      this.hintKey = key;
      this.cachedHints = buildSmartHints(this.state.myHand, this.state.trick?.pattern ?? null);
      this.hintCursor = -1;
    }
    if (!this.cachedHints.length) {
      this.showToast("没有可压过上家的牌型，点击「不出」过牌");
      return;
    }
    this.hintCursor = (this.hintCursor + 1) % this.cachedHints.length;
    const picked = this.cachedHints[this.hintCursor]!;
    this.selectedIds = new Set(picked.cards.map((c) => c.id));
    this.preferredType = picked.pattern.type;
    sfx.playSelect();
    this.syncSelectionVisuals();
  }

  private async copyToClipboard(text: string, successMsg: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.showToast(successMsg);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
      this.showToast(successMsg);
    }
  }

  // ==================== Rendering ====================
  private ensureShell(): void {
    if (this.appShellMounted) return;
    this.root.innerHTML = `<div id="app-stage" style="width:100%;height:100%;"></div><div id="fx-layer-host"></div><div id="toast-layer" class="toast-container"></div>`;
    this.appShellMounted = true;
  }

  private render(): void {
    this.ensureShell();
    let bodyHtml = "";
    if (!this.state) {
      bodyHtml = this.renderLanding();
    } else if (this.state.phase === "lobby") {
      bodyHtml = this.renderLobby(this.state);
    } else {
      bodyHtml = this.renderGameTable(this.state);
    }

    const modalHtml = this.renderActiveModal();
    const stage = document.getElementById("app-stage");
    if (stage) {
      stage.innerHTML = `${bodyHtml}${modalHtml}`;
    }
    // Consume one-shot enter animations so subsequent non-play renders (emotes, sort, sound) never replay them
    this.enteringSeats.clear();
    this.renderToasts();
  }

  private renderActiveModal(): string {
    if (this.activeModal === "rules") return renderRulesModal();
    if (this.state && this.activeModal === "scoreboard") return renderScoreboardModal(this.state);
    if (this.state && this.activeModal === "clash_peek") return renderClashHistoryModal(this.state);
    if (this.state && this.state.phase === "round_over") return renderRoundOverModal(this.state);
    return "";
  }

  private renderLanding(): string {
    const reconnectHtml = this.savedSession
      ? `<div class="reconnect-banner">
          <span>上次房间 <strong>${escapeHtml(this.savedSession.roomCode)}</strong> 可直接重连</span>
          <div style="display:flex;gap:6px;">
            <button class="btn btn--primary btn--sm" data-action="resume-session">重连</button>
            <button class="btn btn--ghost btn--sm" data-action="clear-saved-session">忽略</button>
          </div>
        </div>`
      : "";

    return `<div class="landing-wrap">
      <div class="landing-card">
        <div class="brand-crest">
          <div class="brand-emblem">♠</div>
          <span class="brand-kicker">2V2 POKER · ONLINE V1.0.1</span>
          <h1 class="brand-title">2V2 扑克游戏</h1>
          <p class="brand-sub">两副牌 108 张 · 秘密拼点分阵营 · PC & 手机线上联机</p>
        </div>

        ${reconnectHtml}

        <div class="field-group">
          <label class="field-label" for="nickname-input">牌手昵称</label>
          <input id="nickname-input" class="text-input" type="text" maxlength="24" placeholder="输入你的昵称" value="${escapeHtml(this.draftNickname)}" />
        </div>

        <div class="landing-actions">
          <button class="btn btn--primary btn--lg" data-action="quick-solo">⚡ 单人人机开局（1 人 + 3 人机）</button>
          <button class="btn btn--emerald btn--lg" data-action="create-room">🎴 创建联机房间（可邀请好友 / 加人机）</button>
        </div>

        <div class="divider-line">或输入 6 位房间号加入好友对局</div>

        <div class="join-row">
          <input id="room-code-input" class="text-input" type="text" inputmode="numeric" maxlength="6" placeholder="输入 6 位房间号" value="${escapeHtml(this.draftRoomCode)}" />
          <button class="btn btn--ghost" data-action="join-room">加入房间</button>
        </div>

        <div class="landing-footer">
          <span id="landing-conn-status">${this.renderConnText()}</span>
          <button class="pill-btn pill-btn--gold" data-action="open-rules">📖 规则 1.0.1 速查</button>
        </div>
      </div>
    </div>`;
  }

  private renderTopBar(state: RoomStateView): string {
    const myTeam = state.teams ? state.teams[state.mySeat] : null;
    const allySeat = myTeam
      ? ([0, 1, 2, 3] as Seat[]).find((s) => s !== state.mySeat && state.teams?.[s] === myTeam) ?? null
      : null;
    const allyName = allySeat !== null ? state.seats[allySeat]?.nickname ?? `座位${allySeat + 1}` : null;

    const teamChip = myTeam
      ? `<span class="team-status-chip team-status-chip--${myTeam}" title="${formatTeamLabel(myTeam)}${allyName ? ` · 队友 ${escapeHtml(allyName)}` : ""}">
          <span class="team-status-chip__text">${formatTeamLabel(myTeam)}${allyName ? ` · 队友 ${escapeHtml(allyName)}` : ""}</span>
        </span>`
      : state.phase !== "lobby"
        ? `<span class="pill-btn">第 ${Math.max(1, state.roundNumber)} 局</span>`
        : "";

    const clashPeekBtn = state.clash.result
      ? `<button class="pill-btn" data-action="open-clash-peek" title="查看本局弃置的 4 张拼点牌">🃏<span class="hide-xs"> 拼点弃牌</span></button>`
      : "";

    return `<header class="top-bar">
      <div class="top-bar__left">
        <button class="room-chip" data-action="copy-invite" title="点击复制邀请链接">
          <span class="hide-xs">房间 </span>${escapeHtml(state.roomCode)}<span class="hide-xs"> · 复制邀请</span>
        </button>
        ${teamChip}
      </div>
      <div class="top-bar__right">
        ${clashPeekBtn}
        <button class="pill-btn" data-action="open-scoreboard" title="积分榜">🏆<span class="hide-xs"> 积分榜</span></button>
        <button class="pill-btn pill-btn--gold" data-action="open-rules" title="规则 1.0.1">📖<span class="hide-xs"> 规则</span></button>
        <button class="icon-btn" data-action="toggle-sound" title="${sfx.isMuted() ? "开启音效" : "静音"}">${sfx.isMuted() ? "🔇" : "🔊"}</button>
        <button class="pill-btn pill-btn--exit" data-action="leave-room">退出</button>
      </div>
    </header>`;
  }

  private renderLobby(state: RoomStateView): string {
    const isHost = state.hostSeat === state.mySeat;
    const filledCount = state.seats.filter(Boolean).length;
    const myReady = state.seats[state.mySeat]?.ready ?? false;

    const seatCards = ([0, 1, 2, 3] as Seat[])
      .map((s) => {
        const info = state.seats[s];
        const isMine = s === state.mySeat;
        const isSeatHost = s === state.hostSeat;
        const posLabel = `座位 ${s + 1}（逆时针）`;

        if (info) {
          return `<div class="lobby-seat-card ${isMine ? "is-mine" : ""}">
            <div class="lobby-seat-top">
              <span class="lobby-seat-index">${posLabel}</span>
              <div>
                ${isSeatHost ? '<span class="first-badge">房主</span>' : ""}
                ${info.isBot ? '<span class="mini-tag">AI 补位</span>' : info.ready ? '<span class="ally-tag">已准备</span>' : '<span class="muted" style="font-size:11px;">待准备</span>'}
              </div>
            </div>
            <div class="lobby-seat-name">
              ${escapeHtml(info.nickname)}
              ${isMine ? '<span class="mini-tag">你</span>' : ""}
              ${!info.connected ? '<span class="offline-tag">离线</span>' : ""}
            </div>
            <div class="lobby-seat-actions">
              ${isHost && info.isBot ? `<button class="btn btn--ghost btn--sm" data-action="toggle-bot" data-seat="${s}" data-enabled="false">移除人机</button>` : ""}
              ${info.stats.rounds > 0 ? `<span class="muted" style="font-size:12px;">累计 ${formatScore(info.stats.totalPoints)} 分</span>` : ""}
            </div>
          </div>`;
        }

        return `<div class="lobby-seat-card">
          <div class="lobby-seat-top">
            <span class="lobby-seat-index">${posLabel}</span>
            <span class="muted" style="font-size:11px;">空座</span>
          </div>
          <div class="lobby-seat-empty">等待好友加入或添加人机</div>
          <div class="lobby-seat-actions">
            <button class="btn btn--ghost btn--sm" data-action="swap-seat" data-seat="${s}">换到此座</button>
            ${isHost ? `<button class="btn btn--emerald btn--sm" data-action="toggle-bot" data-seat="${s}" data-enabled="true">+ 添加人机</button>` : ""}
          </div>
        </div>`;
      })
      .join("");

    return `<div class="lobby-wrap">
      ${this.renderTopBar(state)}
      <main class="lobby-content">
        <div class="lobby-hero">
          <h1>房间 ${escapeHtml(state.roomCode)} · 等待发牌</h1>
          <p>分享邀请链接给好友，或添加人机补齐 4 席即可开始 2V2 扑克游戏（规则 1.0.1）</p>
        </div>

        <div class="lobby-seats-grid">${seatCards}</div>

        <div class="lobby-controls">
          <button class="btn btn--ghost" data-action="copy-invite">🔗 复制邀请链接</button>
          ${
            isHost && filledCount < 4
              ? `<button class="btn btn--emerald" data-action="fill-all-bots">🤖 一键补齐人机（${filledCount}/4）</button>`
              : ""
          }
          ${
            isHost
              ? `<button class="btn btn--primary btn--lg" data-action="start-game" ${filledCount < 4 ? "disabled" : ""}>发牌开局（${filledCount}/4）</button>`
              : `<button class="btn btn--primary btn--lg" data-action="toggle-ready">${myReady ? "取消准备" : "我准备好了"}</button>`
          }
        </div>
      </main>
    </div>`;
  }

  private renderGameTable(state: RoomStateView): string {
    const rightSeat = ((state.mySeat + 1) % 4) as Seat;
    const topSeat = ((state.mySeat + 2) % 4) as Seat;
    const leftSeat = ((state.mySeat + 3) % 4) as Seat;
    const isClash = state.phase === "clash" || state.phase === "clash_reveal";

    const emoteTrayHtml = this.emoteTrayOpen
      ? `<div class="emote-tray">
          ${Object.entries(EMOTES)
            .map(
              ([id, label]) =>
                `<button class="emote-option" data-action="send-emote" data-emote-id="${escapeHtml(id)}">${escapeHtml(label)}</button>`,
            )
            .join("")}
        </div>`
      : "";

    const centerContent = this.dealingActive
      ? this.renderDealingStage(state)
      : isClash
        ? this.renderClashStage(state)
        : state.phase === "playing" && !state.trick && state.currentSeat !== null
          ? `<div class="free-lead-callout">
              ${
                state.currentSeat === state.mySeat
                  ? "✨ 新一轮自由领出 · 轮到你先出牌"
                  : `新一轮 · 等待 ${escapeHtml(state.seats[state.currentSeat]?.nickname ?? `座位${state.currentSeat + 1}`)} 领出`
              }
            </div>`
          : "";

    return `<div class="table-shell">
      ${this.renderTopBar(state)}

      <main class="table-arena ${isClash ? "is-clash-mode" : "is-play-mode"}">
        ${this.renderOpponentZone(state, topSeat, "top")}
        ${this.renderOpponentZone(state, leftSeat, "left")}

        <section class="center-stage ${isClash ? "center-stage--clash" : ""}">
          ${centerContent}
        </section>

        ${this.renderOpponentZone(state, rightSeat, "right")}

        <div class="my-play-zone">
          ${this.renderMyPlaySlot(state)}
        </div>

        <span class="ccw-hint">逆时针出牌 ↺</span>
      </main>

      ${this.renderPlayerDock(state)}
      ${emoteTrayHtml}
    </div>`;
  }

  private renderOpponentZone(state: RoomStateView, seat: Seat, pos: "left" | "top" | "right"): string {
    const info = state.seats[seat];
    const team = state.teams ? state.teams[seat] : null;
    const myTeam = state.teams ? state.teams[state.mySeat] : null;
    const isAlly = Boolean(team && myTeam && team === myTeam && seat !== state.mySeat);
    const isTurn = state.phase === "playing" && state.currentSeat === seat;
    const finishIdx = state.finishOrder.indexOf(seat);
    const finishedRank = finishIdx >= 0 ? ((finishIdx + 1) as 1 | 2 | 3 | 4) : null;
    const emote = this.seatEmotes.get(seat);
    const count = state.handCounts[seat];

    const plateClasses = [
      "seat-plate",
      team ? `is-team-${team}` : "",
      isAlly ? "is-ally" : "",
      isTurn ? "is-turn" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const statusBadge =
      finishedRank !== null
        ? `<span class="finished-badge">${formatPlaceLabel(finishedRank)}</span>`
        : this.dealingActive
          ? `<span class="card-count-pill is-dealing-count" data-deal-counter="1">🂠 0</span>`
          : `<span class="card-count-pill ${count <= 3 && state.phase === "playing" ? "is-low" : ""}">🂠 ${count}</span>`;

    const actionDisplay = this.renderSeatPlaySlot(state, seat, isTurn, pos);

    return `<div class="seat-zone seat-zone--${pos}">
      <div class="${plateClasses}">
        ${emote ? `<div class="emote-bubble">${escapeHtml(emote.text)}</div>` : ""}
        <div class="seat-plate__row1">
          <span class="seat-plate__name">${escapeHtml(info?.nickname ?? `座位${seat + 1}`)}${!info?.connected ? '<span class="offline-tag">离线</span>' : ""}</span>
          <span class="seat-plate__pos">${relativeSeatTitle(state.mySeat, seat)}</span>
        </div>
        <div class="seat-plate__row2">
          <div class="seat-tags">
            ${team ? `<span class="team-badge team-badge--${team}">${formatTeamLabel(team)}</span>` : ""}
            ${isAlly ? '<span class="ally-tag">队友</span>' : ""}
          </div>
          ${statusBadge}
        </div>
      </div>
      ${actionDisplay}
    </div>`;
  }

  private renderPlayedCardsGroup(
    cards: readonly Card[],
    pattern: HandPattern,
    isActiveTrick: boolean,
    align: "left" | "center" | "right",
    isEntering: boolean,
  ): string {
    const ordered = orderPlayCardsForDisplay(cards, pattern);
    const isMobile = window.innerWidth < 768;
    const maxPerRow = isMobile ? (align === "center" ? 8 : 6) : 9;
    const rows: Card[][] = [];
    for (let i = 0; i < ordered.length; i += maxPerRow) {
      rows.push(ordered.slice(i, i + maxPerRow));
    }

    const fanRowsHtml = rows
      .map(
        (row) =>
          `<div class="played-fan ${row.length > 6 ? "played-fan--dense" : ""}">
            ${row.map((c) => renderCardHtml(c, { size: "played", highlight: isActiveTrick })).join("")}
          </div>`,
      )
      .join("");

    const labelText = isActiveTrick ? formatPatternDetail(pattern) : formatPatternName(pattern);

    return `<div class="played-cluster played-cluster--${align} played-from--${align} ${isEntering ? "is-entering" : ""} ${isActiveTrick ? "is-active-trick" : "is-stale-play"}">
      <div class="played-rows">${fanRowsHtml}</div>
      <span class="pattern-tag ${isActiveTrick ? "pattern-tag--active" : ""}">
        ${isActiveTrick ? "当前最大 · " : ""}${escapeHtml(labelText)}
      </span>
    </div>`;
  }

  private renderDealingStage(state: RoomStateView): string {
    const dirs = ["bottom", "right", "top", "left"] as const;
    const flyers = Array.from({ length: 20 }, (_, i) => {
      const dir = dirs[i % 4];
      const delay = i * 54;
      const rot = ((i % 5) - 2) * 7;
      return `<div class="deal-fly-card deal-fly--${dir}" style="--fly-delay:${delay}ms;--fly-rot:${rot}deg;">
        <div class="pcard pcard--mini pcard--back">
          <div class="pcard__back-frame"><span class="pcard__back-mark">♠</span></div>
        </div>
      </div>`;
    }).join("");

    return `<div class="deal-stage" data-action="skip-deal" title="点击可跳过发牌动画">
      <div class="deal-deck-wrap">
        <div class="deal-deck-shadow"></div>
        <div class="deal-deck-layer deal-deck-layer--3">${renderCardBackHtml("clash")}</div>
        <div class="deal-deck-layer deal-deck-layer--2">${renderCardBackHtml("clash")}</div>
        <div class="deal-deck-layer deal-deck-layer--1">${renderCardBackHtml("clash", "108张")}</div>
        ${flyers}
      </div>
      <div class="deal-banner">
        <span class="deal-banner__round">第 ${Math.max(1, state.roundNumber)} 局</span>
        <span id="deal-progress-text" class="deal-banner__text">正在逆时针发牌 · 0 / 27 张</span>
      </div>
    </div>`;
  }

  private renderSeatPlaySlot(state: RoomStateView, seat: Seat, isTurn: boolean, pos: "left" | "top" | "right"): string {
    if (this.dealingActive) {
      return `<div class="seat-play-slot seat-play-slot--${pos}"></div>`;
    }
    if (state.phase === "clash") {
      const done = state.clash.submitted[seat];
      return `<div class="seat-play-slot seat-play-slot--${pos}">
        <span class="${done ? "pattern-tag" : "pass-stamp"}">${done ? "已扣拼点牌" : "选牌中..."}</span>
      </div>`;
    }
    if (state.phase !== "playing" && state.phase !== "round_over") {
      return `<div class="seat-play-slot seat-play-slot--${pos}"></div>`;
    }
    if (state.phase === "playing" && isTurn) {
      const hasTimer = state.turnTimer && state.turnTimer.seat === seat;
      const secs = hasTimer ? Math.ceil(this.getRemainingTurnMs(state) / 1000) : null;
      return `<div class="seat-play-slot seat-play-slot--${pos}">
        <span class="thinking-stamp ${secs !== null && secs <= 5 ? "is-urgent" : ""}" data-turn-clock="1">
          思考出牌中${secs !== null ? ` · <strong data-turn-countdown="1">${secs}s</strong>` : "..."}
        </span>
      </div>`;
    }
    const act = state.seatLastAction[seat];
    if (!act) return `<div class="seat-play-slot seat-play-slot--${pos}"></div>`;
    if (act.type === "pass") {
      return `<div class="seat-play-slot seat-play-slot--${pos}"><span class="pass-stamp">不出</span></div>`;
    }
    const isActiveTrick = Boolean(state.trick && state.trick.seat === seat);
    const align = pos === "left" ? "left" : pos === "right" ? "right" : "center";
    return `<div class="seat-play-slot seat-play-slot--${pos}">
      ${this.renderPlayedCardsGroup(act.cards, act.pattern, isActiveTrick, align, this.enteringSeats.has(seat))}
    </div>`;
  }

  private renderMyPlaySlot(state: RoomStateView): string {
    if (state.phase !== "playing" && state.phase !== "round_over") return "";
    if (state.phase === "playing" && state.currentSeat === state.mySeat) return "";
    const act = state.seatLastAction[state.mySeat];
    if (!act) return "";
    if (act.type === "pass") {
      return `<span class="pass-stamp">不出</span>`;
    }
    const isActiveTrick = Boolean(state.trick && state.trick.seat === state.mySeat);
    return this.renderPlayedCardsGroup(act.cards, act.pattern, isActiveTrick, "center", this.enteringSeats.has(state.mySeat));
  }

  private renderClashStage(state: RoomStateView): string {
    const isReveal = state.phase === "clash_reveal" && state.clash.result !== null;
    const res = state.clash.result;
    const order: Seat[] = [
      state.mySeat,
      ((state.mySeat + 1) % 4) as Seat,
      ((state.mySeat + 2) % 4) as Seat,
      ((state.mySeat + 3) % 4) as Seat,
    ];

    const revealKey = `${state.roomCode}:${state.roundNumber}`;
    const shouldAnimateFlip = isReveal && this.clashRevealAnimatedKey !== revealKey;
    if (isReveal) this.clashRevealAnimatedKey = revealKey;

    const slotsHtml = order
      .map((s) => {
        const info = state.seats[s];
        const submitted = state.clash.submitted[s];
        const isMe = s === state.mySeat;

        if (isReveal && res) {
          const card = res.cards[s];
          const team = res.teams[s];
          const isFirst = res.firstSeat === s;
          return `<div class="clash-slot ${shouldAnimateFlip ? "clash-reveal-flip" : ""}">
            ${renderCardHtml(card, { size: "clash", highlight: isFirst, badgeText: isFirst ? "先手" : undefined })}
            <span class="clash-slot__name">${escapeHtml(info?.nickname ?? `座位${s + 1}`)}</span>
            <span class="team-badge team-badge--${team}">${formatTeamLabel(team)}</span>
          </div>`;
        }

        const mySubmittedCard = isMe && state.clash.myCardId ? state.myHand.find((c) => c.id === state.clash.myCardId) : null;
        return `<div class="clash-slot">
          ${
            submitted
              ? renderCardBackHtml("clash", mySubmittedCard ? formatCardShort(mySubmittedCard) : "已扣")
              : `<div class="pcard pcard--clash" style="background:rgba(255,255,255,0.06);border:1.5px dashed rgba(228,185,103,0.38);box-shadow:none;display:flex;align-items:center;justify-content:center;color:rgba(246,242,232,0.4);font-size:12px;">待选</div>`
          }
          <span class="clash-slot__name">${escapeHtml(info?.nickname ?? `座位${s + 1}`)}</span>
          <span class="clash-slot__status">${submitted ? "已扣牌" : "思考中"}</span>
        </div>`;
      })
      .join("");

    return `<div class="clash-stage">
      <div class="clash-stage__title">
        ${isReveal ? "🎴 拼点揭晓 · 阵营与先手确定！" : "⚔️ 开局拼点 · 秘密扣置 1 张分阵营"}
      </div>
      <p class="clash-stage__sub">
        ${
          isReveal && res
            ? escapeHtml(res.reason)
            : "最大 2 人成金红队，其余成靛蓝队；同花同点直接成队。拼点牌翻开后弃置，每人剩 26 张开打。"
        }
      </p>
      <div class="clash-slots">${slotsHtml}</div>
      ${isReveal ? '<div class="reveal-bar"><div class="reveal-bar__fill"></div></div>' : ""}
    </div>`;
  }

  private renderActionStripInner(state: RoomStateView): string {
    if (this.dealingActive) {
      return `<div class="preview-bar"><span class="preview-pill preview-pill--bomb">🃏 洗牌发牌中，请稍候...</span></div>`;
    }
    if (state.phase === "clash") {
      const done = state.clash.submitted[state.mySeat];
      const [selectedId] = [...this.selectedIds];
      const selectedCard = selectedId ? state.myHand.find((c) => c.id === selectedId) : null;
      if (done) {
        return `<div class="preview-bar"><span class="preview-pill preview-pill--valid">✓ 已提交拼点牌，等待其他牌手...</span></div>`;
      }
      return `<div class="preview-bar">
          ${
            selectedCard
              ? `<span class="preview-pill preview-pill--valid">已选拼点牌：${escapeHtml(formatCardShort(selectedCard))}（翻开后将弃置）</span>`
              : `<span class="preview-pill preview-pill--info">请点击下方手牌选择 1 张扣置拼点</span>`
          }
        </div>
        <div class="controls-row">
          <button class="btn btn--primary" data-action="submit-clash" ${selectedCard ? "" : "disabled"}>确认扣牌拼点</button>
        </div>`;
    }

    if (state.phase === "clash_reveal") {
      return `<div class="preview-bar"><span class="preview-pill preview-pill--bomb">正在分配阵营，马上进入出牌...</span></div>`;
    }

    if (state.phase === "playing") {
      const isMyTurn = state.currentSeat === state.mySeat;
      const myFinishedIdx = state.finishOrder.indexOf(state.mySeat);
      if (myFinishedIdx >= 0) {
        return `<div class="preview-bar"><span class="preview-pill preview-pill--valid">🎉 你已获得${formatPlaceLabel((myFinishedIdx + 1) as 1 | 2 | 3 | 4)}，观战队友收尾中...</span></div>`;
      }

      const evalRes = this.evaluateSelection();
      let previewHtml = "";
      if (evalRes.selectedCards.length > 0) {
        if (evalRes.chosen) {
          const isHeavy = evalRes.chosen.type === "BOMB" || evalRes.chosen.type === "ROCKET";
          previewHtml = `<span class="preview-pill ${isHeavy ? "preview-pill--bomb" : "preview-pill--valid"}">${
            isHeavy ? "🔥" : "✓"
          } ${escapeHtml(formatPatternDetail(evalRes.chosen))}</span>`;
          if (evalRes.valid.length > 1) {
            previewHtml += evalRes.valid
              .map(
                (p) =>
                  `<button class="disambig-btn ${p.type === evalRes.chosen?.type ? "is-active" : ""}" data-action="pick-preferred" data-hand-type="${p.type}">按${escapeHtml(formatPatternName(p))}</button>`,
              )
              .join("");
          }
        } else if (evalRes.all.length > 0) {
          previewHtml = `<span class="preview-pill preview-pill--invalid">✗ ${escapeHtml(formatPatternDetail(evalRes.all[0]))} · 压不过上家</span>`;
        } else {
          previewHtml = `<span class="preview-pill preview-pill--invalid">已选 ${evalRes.selectedCards.length} 张 · 暂未组成合法牌型</span>`;
        }
      } else if (isMyTurn) {
        previewHtml = `<span class="preview-pill preview-pill--info">${
          state.trick ? "轮到你跟牌 · 可点击或滑动选牌，或点「提示」" : "轮到你自由领出 · 点击或滑动选牌"
        }</span>`;
      } else if (state.currentSeat !== null) {
        const curName = state.seats[state.currentSeat]?.nickname ?? `座位${state.currentSeat + 1}`;
        const curPos = relativeSeatTitle(state.mySeat, state.currentSeat);
        previewHtml = `<span class="preview-pill preview-pill--info">等待 ${escapeHtml(curName)}（${curPos}）行动...</span>`;
      }

      const canPlay = isMyTurn && evalRes.chosen !== null;
      const canPass = isMyTurn && state.trick !== null;
      const noBeatingCards = isMyTurn && state.trick !== null && !state.myCanBeat;
      const myTimer = isMyTurn && state.turnTimer?.seat === state.mySeat ? state.turnTimer : null;
      const remainMs = myTimer ? this.getRemainingTurnMs(state) : 0;
      const remainSecs = myTimer ? Math.ceil(remainMs / 1000) : 0;
      const remainPct = myTimer && myTimer.durationMs > 0 ? Math.max(0, Math.min(100, (remainMs / myTimer.durationMs) * 100)) : 0;
      const isUrgent = myTimer !== null && remainSecs <= 5;

      if (noBeatingCards && evalRes.selectedCards.length === 0) {
        previewHtml = `<span class="preview-pill preview-pill--warning">⚠️ 手牌没有更大的牌 · ${Math.round((myTimer?.durationMs ?? 10000) / 1000)} 秒内自动不出</span>`;
      }

      const clockHtml = myTimer
        ? `<div class="turn-clock-pill ${noBeatingCards ? "is-short" : ""} ${isUrgent ? "is-urgent" : ""}" data-turn-clock="1" title="${noBeatingCards ? "无更大牌，最多思考 10 秒" : "出牌思考限时 30 秒"}">
            <span class="turn-clock-pill__top">⏱ <strong data-turn-countdown="1">${remainSecs}s</strong></span>
            <span class="turn-clock-bar"><span class="turn-clock-bar__fill ${isUrgent ? "is-urgent" : ""}" data-turn-progress="1" style="width:${remainPct.toFixed(1)}%;"></span></span>
          </div>`
        : "";

      return `<div class="preview-bar">${previewHtml}</div>
        <div class="controls-row">
          ${
            isMyTurn
              ? `${clockHtml}
                 <button class="btn ${noBeatingCards ? "btn--amber" : "btn--ghost"}" data-action="pass-turn" ${canPass ? "" : "disabled"}>不出</button>
                 <button class="btn btn--ghost" data-action="hint" ${noBeatingCards ? "disabled" : ""}>💡 提示</button>
                 <button class="btn btn--ghost" data-action="clear-selection" ${this.selectedIds.size ? "" : "disabled"}>重选</button>
                 <button class="btn btn--primary" data-action="play-cards" ${canPlay ? "" : "disabled"}>出牌</button>`
              : this.selectedIds.size
                ? `<button class="btn btn--ghost btn--sm" data-action="clear-selection">取消已选 (${this.selectedIds.size})</button>`
                : ""
          }
        </div>`;
    }

    return "";
  }

  private renderPlayerDock(state: RoomStateView): string {
    const me = state.seats[state.mySeat];
    const myTeam = state.teams ? state.teams[state.mySeat] : null;
    const myEmote = this.seatEmotes.get(state.mySeat);
    const isMyTurn = state.phase === "playing" && state.currentSeat === state.mySeat;
    const sortedHand = sortHandCards(state.myHand, this.sortMode);

    const isMobile = window.innerWidth < 768;
    const rows: Card[][] =
      isMobile && sortedHand.length > 14
        ? [sortedHand.slice(0, Math.ceil(sortedHand.length / 2)), sortedHand.slice(Math.ceil(sortedHand.length / 2))]
        : [sortedHand];

    const interactive =
      !this.dealingActive &&
      ((state.phase === "clash" && !state.clash.submitted[state.mySeat]) || state.phase === "playing");

    let dealCursor = 0;
    const handHtml = rows
      .map((row) => {
        if (!row.length) return "";
        const cardW = isMobile ? 52 : window.innerHeight <= 660 ? 58 : 68;
        const availW = isMobile ? Math.max(300, window.innerWidth - 20) : Math.min(window.innerWidth - 40, 1080);
        const rawStride = row.length > 1 ? (availW - cardW) / (row.length - 1) : cardW;
        const minStride = isMobile ? 22 : 26;
        const maxStride = isMobile ? 42 : 52;
        const stride = Math.max(minStride, Math.min(maxStride, rawStride));
        const overlap = Math.round(stride - cardW);

        return `<div class="hand-row" style="--card-overlap:${overlap}px;">
          ${row
            .map((card) => {
              const idx = dealCursor++;
              return renderCardHtml(card, {
                size: "hand",
                selected: this.selectedIds.has(card.id),
                interactive,
                badgeText: state.phase === "clash" && state.clash.myCardId === card.id ? "已扣" : undefined,
                dealIndex: this.dealingActive ? idx : undefined,
              });
            })
            .join("")}
        </div>`;
      })
      .join("");

    const myFinishIdx = state.finishOrder.indexOf(state.mySeat);
    const myPos = relativeSeatPosition(state.mySeat, state.mySeat);

    return `<section class="player-dock" data-pos="${myPos}">
      <div id="action-strip" class="action-strip">
        ${this.renderActionStripInner(state)}
      </div>

      <div class="me-meta-row">
        <div class="me-badge-group me-badge-group--info" style="position:relative;">
          ${myEmote ? `<div class="emote-bubble" style="left:60px;">${escapeHtml(myEmote.text)}</div>` : ""}
          <strong class="me-name">${escapeHtml(me?.nickname ?? "我")}</strong>
          ${myTeam ? `<span class="team-badge team-badge--${myTeam}">${formatTeamLabel(myTeam)}</span>` : ""}
          ${isMyTurn ? '<span class="first-badge">你的回合</span>' : ""}
          ${myFinishIdx >= 0 ? `<span class="finished-badge">${formatPlaceLabel((myFinishIdx + 1) as 1 | 2 | 3 | 4)}</span>` : `<span class="card-count-pill">${state.myHand.length}张</span>`}
          <span class="muted hide-xs">总分 ${formatScore(me?.stats.totalPoints ?? 0)}</span>
        </div>
        <div class="me-badge-group me-badge-group--tools">
          <button class="pill-btn" data-action="toggle-sort">⇅ ${this.sortMode === "rank" ? "按点数" : "按张数"}</button>
          <button class="pill-btn" data-action="toggle-emote-tray">💬 <span class="hide-xs">喊话</span></button>
        </div>
      </div>

      <div class="hand-stage">
        ${handHtml}
      </div>
    </section>`;
  }
}

const appRoot = document.getElementById("app");
if (appRoot) {
  new Card2v2App(appRoot);
}
