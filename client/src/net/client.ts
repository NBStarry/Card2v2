import type { ClientMessage, ServerMessage } from "../../../shared/src/protocol.js";
import type { RoomStateView, Seat } from "../../../shared/src/types.js";

const SESSION_KEY = "card2v2_session";
const NICKNAME_KEY = "card2v2_nickname";

export interface SavedSession {
  roomCode: string;
  playerToken: string;
  nickname: string;
}

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline";

export interface ClientCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onState: (state: RoomStateView) => void;
  onEmote: (seat: Seat, emoteId: string, text: string, ts: number) => void;
  onError: (code: string, message: string) => void;
  onSessionAck: (roomCode: string, seat: Seat, playerToken: string) => void;
}

export function loadSavedNickname(): string {
  try {
    return localStorage.getItem(NICKNAME_KEY) || "";
  } catch {
    return "";
  }
}

export function saveNickname(nickname: string): void {
  try {
    localStorage.setItem(NICKNAME_KEY, nickname.trim());
  } catch {
    // ignore
  }
}

export function loadSavedSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (parsed.roomCode && parsed.playerToken && parsed.nickname) {
      return parsed as SavedSession;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSession(session: SavedSession): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

export function clearSavedSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export class GameSocketClient {
  private ws: WebSocket | null = null;
  private status: ConnectionStatus = "offline";
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private pendingQueue: ClientMessage[] = [];
  private activeSession: SavedSession | null = null;
  private lastNickname = "";
  private closedManually = false;

  constructor(private readonly cb: ClientCallbacks) {}

  getStatus(): ConnectionStatus {
    return this.status;
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.cb.onStatus(status);
  }

  private wsUrl(): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws`;
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.closedManually = false;
    this.setStatus(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

    const ws = new WebSocket(this.wsUrl());
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.reconnectAttempt = 0;
      this.setStatus("connected");
      if (this.activeSession && this.pendingQueue.length === 0) {
        this.sendRaw({
          type: "join_room",
          roomCode: this.activeSession.roomCode,
          nickname: this.activeSession.nickname,
          playerToken: this.activeSession.playerToken,
        });
      }
      while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
        const msg = this.pendingQueue.shift()!;
        this.sendRaw(msg);
      }
    });

    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerMessage;
        switch (msg.type) {
          case "session_ack": {
            const nickname = this.lastNickname || this.activeSession?.nickname || "牌手";
            this.activeSession = { roomCode: msg.roomCode, playerToken: msg.playerToken, nickname };
            saveSession(this.activeSession);
            this.cb.onSessionAck(msg.roomCode, msg.seat, msg.playerToken);
            break;
          }
          case "room_state":
            this.cb.onState(msg.state);
            break;
          case "emote_broadcast":
            this.cb.onEmote(msg.seat, msg.emoteId, msg.text, msg.ts);
            break;
          case "error":
            if (msg.message.includes("房间不存在") || msg.message.includes("重连令牌无效")) {
              this.activeSession = null;
              clearSavedSession();
            }
            this.cb.onError(msg.code, msg.message);
            break;
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.addEventListener("close", (ev) => {
      this.ws = null;
      if (ev.code === 4001) {
        this.closedManually = true;
        this.activeSession = null;
        this.setStatus("offline");
        this.cb.onError("REPLACED", "当前账号已在其他窗口重连");
        return;
      }
      if (this.closedManually) {
        this.setStatus("offline");
        return;
      }
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // close event handles reconnect
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectAttempt += 1;
    this.setStatus("reconnecting");
    const delay = Math.min(4000, 600 * this.reconnectAttempt);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendRaw(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  send(msg: ClientMessage): void {
    if (msg.type === "create_room" || msg.type === "quick_solo" || msg.type === "join_room") {
      this.lastNickname = msg.nickname.trim();
      saveNickname(this.lastNickname);
    }
    if (msg.type === "leave_room") {
      this.activeSession = null;
      clearSavedSession();
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendRaw(msg);
    } else {
      this.pendingQueue.push(msg);
      this.connect();
    }
  }

  resumeSavedSession(session: SavedSession): void {
    this.activeSession = session;
    this.lastNickname = session.nickname;
    this.send({
      type: "join_room",
      roomCode: session.roomCode,
      nickname: session.nickname,
      playerToken: session.playerToken,
    });
  }
}
