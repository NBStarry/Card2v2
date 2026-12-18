import { describe, expect, it } from "vitest";
import { EMOTES, isClientMessage, type ClientMessage } from "../src/protocol.js";
import { HAND_TYPES } from "../src/types.js";

const join = { type: "join_room", roomCode: "012345", nickname: "玩家" } as const;
const play = { type: "play_cards", cardIds: ["0-S-14", "1-S-14"] } as const;

describe("isClientMessage", () => {
  it("accepts every client action, including optional fields and false flags", () => {
    const messages: ClientMessage[] = [
      { type: "create_room", nickname: "玩家" },
      { type: "quick_solo", nickname: "玩家" },
      join, { ...join, playerToken: "abc-123" },
      { type: "leave_room" },
      { type: "toggle_bot", seat: 0, enabled: false },
      { type: "swap_seat", targetSeat: 3 },
      { type: "set_ready", ready: false },
      { type: "start_game" },
      { type: "submit_clash", cardId: "1-BJ-17" },
      { type: "play_cards", cardIds: ["0-SJ-16"] },
      { type: "pass_turn" },
      { type: "next_round" },
      { type: "send_emote", emoteId: "hello" },
    ];
    for (const msg of messages) expect(isClientMessage(msg)).toBe(true);
    expect(new Set(HAND_TYPES).size).toBe(22);
    for (const preferredType of HAND_TYPES) {
      expect(isClientMessage({ ...play, preferredType })).toBe(true);
    }
  });

  it("rejects unknown actions and malformed or missing fields", () => {
    for (const msg of [
      null, undefined, [], 1, "start_game", {}, { type: "room_state" },
      { type: "quick_solo" }, { type: "create_room", nickname: "  " },
      { ...join, nickname: "a".repeat(33) }, { ...join, nickname: 123 },
      { ...join, roomCode: 123456 }, { ...join, roomCode: "12345" },
      { ...join, roomCode: "dddddd" }, { ...join, roomCode: "1234567" },
      { ...join, roomCode: "12345x" }, { ...join, playerToken: null },
      { ...join, playerToken: " " }, { ...join, playerToken: "a".repeat(129) },
      { type: "set_ready", ready: 1 }, { type: "toggle_bot", seat: 0, enabled: "false" },
      { type: "submit_clash", cardId: "" }, { type: "submit_clash", cardId: "a".repeat(65) },
    ]) expect(isClientMessage(msg)).toBe(false);
  });

  it("allows only integer seat numbers from 0 through 3", () => {
    for (const seat of [-1, 4, 1.1, NaN, Infinity, "0", null, undefined]) {
      expect(isClientMessage({ type: "toggle_bot", seat, enabled: true })).toBe(false);
      expect(isClientMessage({ type: "swap_seat", targetSeat: seat })).toBe(false);
    }
  });

  it("rejects malformed, duplicate or excessive card IDs and unknown hand types", () => {
    const ids = Array.from({ length: 26 }, (_, i) => String(i));
    expect(isClientMessage({ ...play, cardIds: ids })).toBe(true);
    for (const cardIds of [null, "id", [], [1], [" "], ["a".repeat(65)], ["a", "a"], [...ids, "26"]]) {
      expect(isClientMessage({ ...play, cardIds })).toBe(false);
    }
    for (const preferredType of [null, [], "FOUR_WITH_TWO", "single"]) {
      expect(isClientMessage({ ...play, preferredType })).toBe(false);
    }
  });

  it("allows only predefined emotes, not inherited keys or free text", () => {
    expect(EMOTES).toMatchObject({ ally: "队友给力！", bomb: "炸他！" });
    for (const emoteId of ["hello", "nice", "hurry", "thanks", "sorry", "gg", "ally", "bomb"]) {
      expect(isClientMessage({ type: "send_emote", emoteId })).toBe(true);
      expect(EMOTES[emoteId]).toBeTruthy();
    }
    for (const emoteId of ["constructor", "toString", "__proto__", "任意文本", ["hello"]]) {
      expect(isClientMessage({ type: "send_emote", emoteId })).toBe(false);
    }
  });
});
