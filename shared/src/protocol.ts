import { HAND_TYPES, SEATS, type HandType, type RoomStateView, type Seat } from "./types.js";

export type ClientMessage =
  | { type: "create_room"; nickname: string }
  | { type: "quick_solo"; nickname: string }
  | { type: "join_room"; roomCode: string; nickname: string; playerToken?: string }
  | { type: "leave_room" }
  | { type: "toggle_bot"; seat: Seat; enabled: boolean }
  | { type: "swap_seat"; targetSeat: Seat }
  | { type: "set_ready"; ready: boolean }
  | { type: "start_game" }
  | { type: "submit_clash"; cardId: string }
  | { type: "play_cards"; cardIds: string[]; preferredType?: HandType }
  | { type: "pass_turn" }
  | { type: "next_round" }
  | { type: "send_emote"; emoteId: string };

export type ServerMessage =
  | { type: "session_ack"; roomCode: string; seat: Seat; playerToken: string }
  | { type: "room_state"; state: RoomStateView }
  | { type: "emote_broadcast"; seat: Seat; emoteId: string; text: string; ts: number }
  | { type: "error"; code: string; message: string };

export const EMOTES: Record<string, string> = Object.freeze({
  hello: "大家好！",
  nice: "好牌！",
  hurry: "快出牌吧！",
  thanks: "谢谢！",
  sorry: "不好意思！",
  gg: "打得漂亮！",
  ally: "队友给力！",
  bomb: "炸他！",
});

function nonBlank(value: unknown, max: number): boolean {
  return typeof value === "string" && value.length <= max && value.trim().length > 0;
}

// Validate JSON fields only. Card ownership, phase and permissions belong to the server.
export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const msg = value as Record<string, unknown>;
  switch (msg.type) {
    case "create_room":
    case "quick_solo":
      return nonBlank(msg.nickname, 32);
    case "join_room":
      return nonBlank(msg.nickname, 32)
        && typeof msg.roomCode === "string" && /^[0-9]{6}$/.test(msg.roomCode)
        && (msg.playerToken === undefined || nonBlank(msg.playerToken, 128));
    case "toggle_bot":
      return SEATS.some(seat => seat === msg.seat) && typeof msg.enabled === "boolean";
    case "swap_seat":
      return SEATS.some(seat => seat === msg.targetSeat);
    case "set_ready":
      return typeof msg.ready === "boolean";
    case "submit_clash":
      return nonBlank(msg.cardId, 64);
    case "play_cards": {
      const { cardIds, preferredType } = msg;
      if (!Array.isArray(cardIds) || cardIds.length < 1 || cardIds.length > 26) return false;
      for (const id of cardIds) if (!nonBlank(id, 64)) return false;
      return new Set(cardIds).size === cardIds.length
        && (preferredType === undefined || HAND_TYPES.some(type => type === preferredType));
    }
    case "send_emote":
      return typeof msg.emoteId === "string" && Object.hasOwn(EMOTES, msg.emoteId);
    case "leave_room":
    case "start_game":
    case "pass_turn":
    case "next_round":
      return true;
    default:
      return false;
  }
}
