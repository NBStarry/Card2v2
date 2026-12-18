import { on, once } from 'node:events';
import { beforeEach, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { findBeatingPlays } from '../../shared/src/hands.js';
import { EMOTES, type ClientMessage, type ServerMessage } from '../../shared/src/protocol.js';
import { SEATS, type RoomStateView } from '../../shared/src/types.js';
import { createGameServer } from '../src/index.js';

let address: string;
const sockets = new Set<WebSocket>();

beforeEach(async () => {
  const server = createGameServer({ botDelayMs: 0, clashRevealMs: 0 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('Expected TCP listener');
  address = `127.0.0.1:${bound.port}`;
  return async () => {
    for (const socket of sockets) socket.terminate();
    sockets.clear();
    const closed = once(server, 'close');
    server.close();
    await closed;
  };
});

async function connect() {
  const socket = new WebSocket(`ws://${address}/ws`);
  sockets.add(socket);
  // Buffer bursts, including reveal and bot moves sent in the same tick.
  const frames = on(socket, 'message', { close: ['close'] });
  await once(socket, 'open');

  async function receive<T extends ServerMessage['type']>(type: T) {
    for (;;) {
      const frame = await frames.next();
      if (frame.done) throw new Error(`Connection closed awaiting ${type}`);
      const msg: ServerMessage = JSON.parse(frame.value[0].toString());
      if (msg.type === type) return msg as Extract<ServerMessage, { type: T }>;
      if (msg.type !== 'room_state') throw new Error(`Expected ${type}, got ${JSON.stringify(msg)}`);
    }
  }

  return {
    socket, receive,
    send(msg: ClientMessage) { socket.send(JSON.stringify(msg)); },
    async state(matches: (view: RoomStateView) => boolean) {
      for (;;) {
        const { state } = await receive('room_state');
        if (matches(state)) return state;
      }
    },
    async error() {
      const { code, message } = await receive('error');
      expect(code).toMatch(/\S/);
      expect(message).toMatch(/\S/);
    },
  };
}

test('同端口健康检查、错误帧恢复、主动离开释放座位并撤销令牌', async () => {
  const health = await fetch(`http://${address}/health`, { headers: { Connection: 'close' } });
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({ ok: true });
  const host = await connect();
  host.socket.send('{');
  await host.error();
  host.send({ type: 'create_room', nickname: ' ' });
  await host.error();
  host.send({ type: 'create_room', nickname: '房主' });
  const { roomCode } = await host.receive('session_ack');
  host.send({ type: 'start_game' });
  await host.error();
  const guest = await connect();
  const join = { type: 'join_room', roomCode, nickname: '访客' } as const;
  guest.send(join);
  const { seat, playerToken } = await guest.receive('session_ack');
  await host.state(s => s.seats[seat]?.connected === true);
  guest.send({ type: 'leave_room' });
  await host.state(s => s.seats[seat] === null);
  const stale = await connect();
  stale.send({ ...join, playerToken });
  await stale.error();
});

test('四人免准备开局、秘密拼点、断线重连与公开翻牌、按座出牌和表情广播', async () => {
  const host = await connect();
  host.send({ type: 'create_room', nickname: '房主' });
  const ack = await host.receive('session_ack');
  const { roomCode } = ack;
  expect(roomCode).toMatch(/^\d{6}$/);
  const players = [{ client: host, ...ack }];
  for (const nickname of ['甲', '乙', '丙']) {
    const client = await connect();
    client.send({ type: 'join_room', nickname, roomCode });
    players.push({ client, ...await client.receive('session_ack') });
  }
  players.sort((a, b) => a.seat - b.seat);
  expect(players.map(p => p.seat)).toEqual(SEATS);
  expect(new Set(players.map(p => p.playerToken)).size).toBe(4);
  const guest = players.find(p => p.seat !== ack.seat)!;
  guest.client.send({ type: 'start_game' });
  await guest.client.error();
  host.send({ type: 'start_game' });
  const hands = await Promise.all(players.map(p => p.client.state(s => s.phase === 'clash')));
  const cards = hands.flatMap(s => s.myHand);
  expect(new Set(cards.map(c => c.id)).size).toBe(108);
  const choices = hands.map(s => s.myHand[0]!);
  for (const seat of SEATS) {
    const view = hands[seat]!;
    expect(view.mySeat).toBe(seat);
    expect(view.handCounts).toEqual([27, 27, 27, 27]);
    expect(view.myHand).toHaveLength(27);
    const json = JSON.stringify(view);
    for (const other of players) {
      expect(json).not.toContain(other.playerToken);
      if (other.seat === seat) continue;
      for (const card of hands[other.seat]!.myHand) expect(json).not.toContain(JSON.stringify(card.id));
    }
  }
  host.send({ type: 'submit_clash', cardId: choices[guest.seat]!.id });
  await host.error();
  guest.client.send({ type: 'submit_clash', cardId: choices[guest.seat]!.id });
  const hidden = await host.state(s => s.clash.submitted[guest.seat]);
  expect(hidden.clash.myCardId).toBeNull();
  expect(hidden.clash.result).toBeNull();
  expect(hidden.teams).toBeNull();
  expect(JSON.stringify(hidden)).not.toContain(JSON.stringify(choices[guest.seat]!.id));

  guest.client.socket.terminate();
  await host.state(s => s.seats[guest.seat]?.connected === false);
  guest.client = await connect();
  guest.client.send({ type: 'join_room', roomCode, nickname: hidden.seats[guest.seat]!.nickname,
    playerToken: guest.playerToken });
  expect(await guest.client.receive('session_ack')).toMatchObject({ roomCode, seat: guest.seat });
  const restored = await guest.client.state(s => s.phase === 'clash');
  expect(restored.clash.submitted[guest.seat]).toBe(true);
  expect(restored.clash.myCardId).toBe(choices[guest.seat]!.id);
  expect(restored.myHand).toEqual(hands[guest.seat]!.myHand);
  expect(restored.handCounts).toEqual([27, 27, 27, 27]);
  for (const p of players) {
    if (p !== guest) p.client.send({ type: 'submit_clash', cardId: choices[p.seat]!.id });
  }
  const views = await Promise.all(players.map(async p => {
    const reveal = await p.client.state(s => s.phase === 'clash_reveal');
    expect(reveal.clash.result?.cards).toEqual(choices);
    const view = await p.client.state(s => s.phase === 'playing');
    expect(view.clash.result).toEqual(reveal.clash.result);
    expect(view.myHand).toEqual(hands[p.seat]!.myHand.slice(1));
    expect(view.handCounts).toEqual([26, 26, 26, 26]);
    return view;
  }));
  const result = views[0]!.clash.result!;
  expect(result.teams.filter(t => t === 'A')).toHaveLength(2);
  for (const view of views) {
    expect(view.teams).toEqual(result.teams);
    expect(view.currentSeat).toBe(result.firstSeat);
  }
  const first = players[result.firstSeat]!.client;
  first.send({ type: 'pass_turn' });
  await first.error();
  const card = views[result.firstSeat]!.myHand[0]!;
  first.send({ type: 'play_cards', cardIds: [card.id] });
  for (const p of players) {
    const after = await p.client.state(s => s.trick !== null);
    expect(after.trick).toMatchObject({ seat: result.firstSeat, cards: [card] });
    expect(after.currentSeat).toBe((result.firstSeat + 1) % 4);
  }
  guest.client.send({ type: 'send_emote', emoteId: 'hello' });
  for (const p of players) {
    expect(await p.client.receive('emote_broadcast')).toMatchObject({
      seat: guest.seat, emoteId: 'hello', text: EMOTES.hello, ts: expect.any(Number),
    });
  }
});

test('quick_solo：与三名 AI 完成一局，核对积分和新局历史', async () => {
  const client = await connect();
  client.send({ type: 'quick_solo', nickname: '独行侠' });
  const { seat } = await client.receive('session_ack');
  const start = await client.state(s => s.phase === 'clash');
  expect(start.hostSeat).toBe(seat);
  expect(start.seats.filter(p => p?.isBot)).toHaveLength(3);
  client.send({ type: 'submit_clash', cardId: start.myHand[0]!.id });
  for (;;) {
    const view = await client.state(s => s.phase === 'round_over' ||
      (s.phase === 'playing' && s.currentSeat === seat));
    if (view.phase === 'round_over') {
      const result = view.roundResult!;
      expect(view.roundHistory).toEqual([result]);
      expect(view.scoreboard).toHaveLength(4);
      for (const i of SEATS) {
        const stats = view.seats[i]!.stats;
        expect(stats.rounds).toBe(1);
        expect(stats.totalPoints).toBe(result.scores[i].totalPoints);
        expect(view.scoreboard.find(row => row.seat === i)).toMatchObject(stats);
      }
      client.send({ type: 'next_round' });
      const next = await client.state(s => s.phase === 'clash');
      expect(next.roundNumber).toBe(start.roundNumber + 1);
      expect(next.myHand).toHaveLength(27);
      expect(next.roundResult).toBeNull();
      expect(next.roundHistory).toEqual([result]);
      expect(next.scoreboard).toEqual(view.scoreboard);
      break;
    }
    const [hint] = findBeatingPlays(view.myHand, view.trick?.pattern ?? null, 1);
    if (hint) {
      client.send({ type: 'play_cards', cardIds: hint.cards.map(c => c.id), preferredType: hint.pattern.type });
    } else {
      expect(view.trick).not.toBeNull();
      client.send({ type: 'pass_turn' });
    }
  }
}, 20_000);
