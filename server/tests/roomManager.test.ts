import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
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
