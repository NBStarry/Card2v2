import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import * as deck from '../../shared/src/deck.js';
import { EMOTES, type ClientMessage, type ServerMessage } from '../../shared/src/protocol.js';
import { RoomManager } from '../src/roomManager.js';

let manager: RoomManager;
beforeEach(() => {
  vi.useFakeTimers();
  manager = new RoomManager({ botDelayMs: 10, idleRoomMs: 60_000 });
});
afterEach(() => {
  manager.close();
  vi.useRealTimers();
});

function client() {
  const frames: ServerMessage[] = [];
  const transport = {
    readyState: Number(WebSocket.OPEN),
    send(data: string) { frames.push(JSON.parse(data)); },
    close() { this.readyState = WebSocket.CLOSED; },
  };
  const socket = transport as unknown as WebSocket;
  return {
    frames, socket,
    send(msg: ClientMessage) { manager.handle(socket, msg); },
    disconnect() { manager.disconnect(socket); transport.close(); },
    get ack() { return frames.find(m => m.type === 'session_ack')!; },
    get state() { return frames.filter(m => m.type === 'room_state').at(-1)!.state; },
    get last() { return frames.at(-1)!; },
  };
}

function table(count: number) {
  const host = client();
  host.send({ type: 'create_room', nickname: '  房主 ' });
  const players = [host];
  while (players.length < count) {
    const guest = client();
    guest.send({ type: 'join_room', roomCode: host.ack.roomCode, nickname: `来宾${players.length}` });
    players.push(guest);
  }
  return players;
}

function resume(old: ReturnType<typeof client>) {
  const next = client();
  const { roomCode, playerToken } = old.ack;
  next.send({ type: 'join_room', roomCode, playerToken, nickname: '临时昵称' });
  return next;
}

it('keeps tokens private, binds actions to the active socket and preserves identity across swaps', () => {
  const [host, guest] = table(2);
  expect(host.ack.roomCode).toMatch(/^[0-9]{6}$/);
  expect(host.ack.playerToken).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(guest.frames)).not.toContain(host.ack.playerToken);
  expect(JSON.stringify(host.frames.slice(1))).not.toContain(host.ack.playerToken);
  const intruder = client();
  intruder.send({ type: 'join_room', playerToken: 'bad', roomCode: host.ack.roomCode, nickname: 'X' });
  expect(intruder.last.type).toBe('error');
  host.send({ type: 'swap_seat', targetSeat: 1 });
  expect(host.last.type).toBe('error');
  host.send({ type: 'swap_seat', targetSeat: 3 });
  expect(host.state).toMatchObject({ hostSeat: 3, mySeat: 3 });
  const replacement = resume(host);
  expect(replacement.ack.seat).toBe(3);
  expect(replacement.state.seats[3]?.nickname).toBe('房主');
  expect(host.socket.readyState).toBe(WebSocket.CLOSED);
  host.send({ type: 'leave_room' });
  host.disconnect();
  guest.send({ type: 'send_emote', emoteId: 'hello' });
  expect(replacement.last).toMatchObject({ type: 'emote_broadcast', seat: 1, text: EMOTES.hello });
  expect(guest.last).toEqual(replacement.last);
  replacement.send({ type: 'leave_room' });
  expect(guest.state.hostSeat).toBe(1);
  expect(guest.state.seats[3]).toBeNull();
  expect(resume(host).last.type).toBe('error');
});

it('restricts bot management and opening to the host; active leave transfers play to a bot', () => {
  const [host, guest] = table(2);
  host.send({ type: 'start_game' });
  expect(host.last.type).toBe('error');
  guest.send({ type: 'toggle_bot', seat: 2, enabled: true });
  expect(guest.last.type).toBe('error');
  host.send({ type: 'toggle_bot', seat: 1, enabled: false });
  expect(host.last.type).toBe('error');
  host.send({ type: 'toggle_bot', seat: 2, enabled: true });
  host.send({ type: 'toggle_bot', seat: 2, enabled: false });
  expect(host.state.seats[2]).toBeNull();
  host.send({ type: 'toggle_bot', seat: 2, enabled: true });
  host.send({ type: 'toggle_bot', seat: 3, enabled: true });
  guest.send({ type: 'start_game' });
  expect(guest.last.type).toBe('error');
  host.send({ type: 'start_game' });
  expect(guest.state.phase).toBe('clash');
  host.send({ type: 'leave_room' });
  expect(guest.state.hostSeat).toBe(1);
  expect(guest.state.seats[0]?.isBot).toBe(true);
  expect(resume(host).last.type).toBe('error');
  vi.advanceTimersByTime(30);
  expect(guest.state.clash.submitted).toEqual([true, false, true, true]);
});

it('pauses an empty room, promotes the returning guest and cancels a pending takeover on reconnect', () => {
  const [host, guest, third, fourth] = table(4);
  host.send({ type: 'start_game' });
  const hand = host.state.myHand;
  for (const p of [host, guest, third, fourth]) p.disconnect();
  vi.advanceTimersByTime(31_000);
  const back = resume(guest);
  expect(back.state.hostSeat).toBe(1);
  expect(back.state.clash.submitted).toEqual([false, false, false, false]);
  const owner = resume(host);
  expect(owner.state.myHand).toEqual(hand);
  vi.advanceTimersByTime(50);
  expect(owner.state.clash.submitted).toEqual([false, false, true, true]);
  owner.disconnect();
  vi.advanceTimersByTime(29_999);
  expect(back.state.clash.submitted[0]).toBe(false);
  vi.advanceTimersByTime(11);
  expect(back.state.clash.submitted[0]).toBe(true);
  expect(resume(host).state.myHand).toEqual(hand);
});

it('reclaims unoccupied rooms, including all-bot tables, without leaving timers behind', () => {
  const solo = client();
  solo.send({ type: 'quick_solo', nickname: 'solo' });
  expect(solo.state.seats.filter(p => p?.isBot)).toHaveLength(3);
  solo.send({ type: 'leave_room' });
  const [host] = table(1);
  host.disconnect();
  vi.advanceTimersByTime(60_000);
  expect(resume(host).last.type).toBe('error');
  expect(vi.getTimerCount()).toBe(0);
  const next = client();
  next.send({ type: 'quick_solo', nickname: 'solo' });
  manager.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('reveals for 3500 ms, settles once, starts on unanimous readiness', () => {
  const players = table(4);
  const [host, guest] = players;
  host.send({ type: 'start_game' });
  for (const p of players) p.send({ type: 'submit_clash', cardId: p.state.myHand[0].id });
  vi.advanceTimersByTime(3499);
  expect(host.state.phase).toBe('clash_reveal');
  vi.advanceTimersByTime(1);
  expect(host.state.phase).toBe('playing');
  for (let i = 0; i < 320 && host.state.phase === 'playing'; i++) {
    const p = players[host.state.currentSeat!];
    p.send(p.state.trick ? { type: 'pass_turn' } : { type: 'play_cards', cardIds: [p.state.myHand[0].id] });
    expect(p.last.type).toBe('room_state');
  }
  expect(host.state.phase).toBe('round_over');
  guest.send({ type: 'next_round' });
  expect(guest.last.type).toBe('error');
  host.send({ type: 'set_ready', ready: true });
  for (const p of host.state.scoreboard) {
    expect(p.rounds).toBe(1);
    expect(p.totalPoints).toBe(host.state.roundResult!.scores[p.seat].totalPoints);
  }
  const seat = players.findIndex(p => p.state.myHand.length > 0);
  players[seat].send({ type: 'leave_room' });
  const newcomer = client();
  newcomer.send({ type: 'join_room', roomCode: host.ack.roomCode, nickname: '新人' });
  expect(newcomer.state.myHand).toEqual([]);
  expect(newcomer.state.seats[seat]?.stats.rounds).toBe(0);
  players[seat] = newcomer;
  for (const p of players) p.send({ type: 'set_ready', ready: true });
  expect(newcomer.state).toMatchObject({ phase: 'clash', roundNumber: 2 });
  expect(newcomer.state.myHand).toHaveLength(27);
});

function playing() {
  // Seat 0 holds both jokers and wins the clash; seat 1 can cover a three but not a rocket.
  const cards = deck.createDeck();
  [cards[4], cards[53]] = [cards[53], cards[4]];
  const shuffle = vi.spyOn(deck, 'shuffleDeck').mockReturnValueOnce(cards);
  const players = table(4);
  players[0].send({ type: 'start_game' });
  shuffle.mockRestore();
  ['0-C-15', '0-D-5', '0-H-5', '0-S-5'].forEach((cardId, s) => players[s].send({ type: 'submit_clash', cardId }));
  expect(players[0].state.turnTimer).toBeNull();
  vi.advanceTimersByTime(3500);
  expect(players[0].state.currentSeat).toBe(0);
  return players;
}

it('shares the initial deadline and leads legally on expiry even after a rejected action', () => {
  const players = playing();
  const [first] = players;
  const serverNow = Date.now();
  for (const p of players) {
    expect(p.state.turnTimer).toEqual({ seat: 0, serverNow, durationMs: 30_000, deadlineAt: serverNow + 30_000 });
    expect(p.state.myCanBeat).toBe(true);
  }
  vi.advanceTimersByTime(29_999);
  first.send({ type: 'pass_turn' });
  expect(first.last.type).toBe('error');
  expect(first.state.currentSeat).toBe(0);
  vi.advanceTimersByTime(1);
  expect(first.state.trick?.seat).toBe(0);
  expect(first.state.myHand.length).toBeLessThan(26);
  expect(first.state.currentSeat).toBe(1);
});

it('reschedules an early wake without broadcasting or extending the deadline', () => {
  const [first] = playing();
  const count = first.frames.length;
  vi.setSystemTime(Date.now() - 1);
  vi.advanceTimersByTime(30_000);
  expect(first.frames).toHaveLength(count);
  vi.advanceTimersByTime(1);
  expect(first.frames).toHaveLength(count + 1);
  expect(first.state.currentSeat).toBe(1);
});

it.each([
  { cardIds: ['0-C-3'], canBeat: true, durationMs: 30_000 },
  { cardIds: ['0-SJ-16', '0-BJ-17'], canBeat: false, durationMs: 10_000 },
])('passes after $durationMs ms and only shows the follower their ability to beat', ({cardIds, canBeat, durationMs}) => {
  const players = playing();
  const [first, second] = players;
  first.send({ type: 'play_cards', cardIds });
  for (const p of players) {
    expect(p.state.turnTimer).toMatchObject({ seat: 1, durationMs });
    expect(p.state.myCanBeat).toBe(p === second ? canBeat : true);
  }
  vi.advanceTimersByTime(durationMs - 1);
  expect(first.state.currentSeat).toBe(1);
  vi.advanceTimersByTime(1);
  expect(first.state.trick?.passes).toEqual([1]);
  expect(first.state.currentSeat).toBe(2);
});

it('cancels on valid moves and gives the returning leader a fresh configured deadline', () => {
  manager = new RoomManager({ turnTimeoutMs: 200, noPlayTimeoutMs: 40 });
  const [first, second, third, fourth] = playing();
  vi.advanceTimersByTime(190);
  first.send({ type: 'play_cards', cardIds: ['0-SJ-16', '0-BJ-17'] });
  expect(first.state.turnTimer?.durationMs).toBe(40);
  vi.advanceTimersByTime(10);
  expect(first.state.currentSeat).toBe(1);
  for (const p of [second, third, fourth]) p.send({ type: 'pass_turn' });
  expect(first.state.turnTimer).toMatchObject({ seat: 0, durationMs: 200, deadlineAt: Date.now() + 200 });
  expect(vi.getTimerCount()).toBe(1);
  first.send({ type: 'leave_room' });
  expect(second.state.turnTimer).toBeNull();
  vi.advanceTimersByTime(200);
  expect(second.state.currentSeat).toBe(0);
  manager.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not renew on replacement, other seats disconnecting, or reconnecting during grace', () => {
  const [first, second] = playing();
  const deadlineAt = first.state.turnTimer!.deadlineAt;
  vi.advanceTimersByTime(8_000);
  second.disconnect();
  expect(first.state.turnTimer).toMatchObject({ deadlineAt, serverNow: Date.now() });
  resume(second);
  const replacement = resume(first);
  expect(replacement.state.turnTimer?.deadlineAt).toBe(deadlineAt);
  replacement.disconnect();
  vi.advanceTimersByTime(21_999);
  const back = resume(replacement);
  expect(back.state.turnTimer).toMatchObject({ deadlineAt, serverNow: Date.now() });
  vi.advanceTimersByTime(1);
  expect(back.state.currentSeat).toBe(1);
});

it('applies an expired pass before broadcasting to the first reconnect after everyone left', () => {
  const players = playing();
  players[0].send({ type: 'play_cards', cardIds: ['0-SJ-16', '0-BJ-17'] });
  for (const p of players) p.disconnect();
  vi.advanceTimersByTime(11_000);
  const back = resume(players[1]);
  expect(back.state.trick?.passes).toEqual([1]);
  expect(back.state.currentSeat).toBe(2);
  expect(back.state.turnTimer).toBeNull();
});

it('rejects a late play even if the timer callback has not run yet', () => {
  const [first, second] = playing();
  first.send({ type: 'play_cards', cardIds: ['0-C-3'] });
  vi.setSystemTime(second.state.turnTimer!.deadlineAt);
  second.send({ type: 'play_cards', cardIds: ['0-D-6'] });
  expect(second.last.type).toBe('error');
  expect(second.state.trick?.passes).toEqual([1]);
  expect(second.state.currentSeat).toBe(2);
});
