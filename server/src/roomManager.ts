import { randomBytes, randomInt } from 'node:crypto';
import { WebSocket } from 'ws';
import { findBeatingPlays } from '../../shared/src/hands.js';
import { EMOTES, type ClientMessage, type ServerMessage } from '../../shared/src/protocol.js';
import { emptyStats, updateStats } from '../../shared/src/scoring.js';
import { SEATS, type PlayerStats, type Seat, type Seats, type SeatView } from '../../shared/src/types.js';
import { chooseClash, chooseMove } from './botAI.js';
import { GameSession } from './gameSession.js';

export interface RoomOptions {
  maxRooms?: number;
  turnTimeoutMs?: number;
  noPlayTimeoutMs?: number;
  clashRevealMs?: number;
  botDelayMs?: number;
  idleRoomMs?: number;
}

interface Player {
  nickname: string;
  token: string | null; // Only bots have no token; a disconnected human retains theirs.
  socket: WebSocket | null;
  grace?: NodeJS.Timeout;
  ready: boolean;
  stats: PlayerStats;
}

interface Room {
  code: string;
  host: Seat;
  seats: Seats<Player | null>;
  game: GameSession;
  turn?: { seat: Seat; deadlineAt: number; durationMs: number; canBeat: boolean; timer?: NodeJS.Timeout };
  action?: { timer: NodeJS.Timeout; seat: Seat | null };
  idle?: NodeJS.Timeout;
}

function automated(player: Player | null) {
  return player && !player.socket && !player.grace;
}

const botNames: Seats<string> = ['AI 1', '水木', 'MarsPigger', 'Onionknight'];

function bot(seat: Seat): Player {
  return { nickname: botNames[seat], token: null, socket: null, ready: true, stats: emptyStats() };
}

function send(socket: WebSocket, message: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function betweenRounds(room: Room) {
  return room.game.phase === 'lobby' || room.game.phase === 'round_over';
}

function start(room: Room) {
  if (room.seats.includes(null)) throw new Error('需坐满四席才能开局');
  room.game.startRound();
  for (const player of room.seats) if (player?.token) player.ready = false;
}

function move(room: Room, seat: Seat, msg: Extract<ClientMessage, { type: 'play_cards' | 'pass_turn' }>) {
  const { game } = room;
  if (msg.type === 'pass_turn') game.passTurn(seat);
  else game.playCards(seat, msg.cardIds, msg.preferredType);
  clearTimeout(room.turn?.timer);
  delete room.turn;

  // Only a successful move can end a round. Reconnects and broadcasts never award points.
  const result = game.roundResult;
  if (game.phase === 'round_over' && result) {
    for (const s of SEATS) {
      const player = room.seats[s]!;
      player.stats = updateStats(player.stats, result, s);
    }
  }
}

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly connections = new Map<WebSocket, Room>();

  constructor(private readonly options: RoomOptions = {}) {}

  private get maxRooms() {
    return this.options.maxRooms ?? 20;
  }

  getStatusSnapshot() {
    let humanPlayers = 0;
    let botPlayers = 0;
    const rooms = Array.from(this.rooms.values(), ({ code, game, seats }) => {
      const seated = seats.filter(p => p !== null);
      const humans = seated.filter(p => p.token !== null).length;
      const bots = seated.length - humans;
      humanPlayers += humans;
      botPlayers += bots;
      return {
        code, phase: game.phase, round: game.roundNumber, humans, bots,
        onlineHumans: seated.filter(p => p.token !== null && p.socket?.readyState === WebSocket.OPEN).length,
        players: seated.map(p => p.nickname),
      };
    });
    return { roomCount: this.rooms.size, maxRooms: this.maxRooms, humanPlayers, botPlayers, rooms };
  }

  handle(socket: WebSocket, msg: ClientMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      const room = this.connections.get(socket);
      if (msg.type === 'create_room' || msg.type === 'quick_solo' || msg.type === 'join_room') {
        if (room) throw new Error('请先离开当前房间');
        this.enter(socket, msg);
        return;
      }
      if (!room) throw new Error('请先加入房间');
      const seat = SEATS.find(s => room.seats[s]?.socket === socket)!;
      if (['start_game', 'next_round', 'toggle_bot'].includes(msg.type) && seat !== room.host) {
        throw new Error('仅房主可操作');
      }
      switch (msg.type) {
        case 'leave_room':
          if (room.turn?.seat === seat) {
            clearTimeout(room.turn.timer);
            delete room.turn;
          }
          this.connections.delete(socket);
          room.seats[seat] = betweenRounds(room) ? null : bot(seat);
          if (room.host === seat) {
            room.host = SEATS.find(s => room.seats[s]?.socket) ?? SEATS.find(s => room.seats[s]?.token) ?? seat;
          }
          break;
        case 'toggle_bot': {
          if (!betweenRounds(room)) throw new Error('本局进行中，不可调整座位');
          const target = room.seats[msg.seat];
          if (msg.enabled ? target !== null : target?.token !== null) throw new Error('目标座位不可操作');
          room.seats[msg.seat] = msg.enabled ? bot(msg.seat) : null;
          break;
        }
        case 'swap_seat':
          if (room.game.phase !== 'lobby' || room.seats[msg.targetSeat]) throw new Error('仅可在大厅换至空座');
          room.seats[msg.targetSeat] = room.seats[seat];
          room.seats[seat] = null;
          if (room.host === seat) room.host = msg.targetSeat;
          break;
        case 'set_ready':
          if (!betweenRounds(room)) throw new Error('本局进行中');
          room.seats[seat]!.ready = msg.ready;
          if (room.game.phase === 'round_over' && room.seats.every(p => p?.ready)) start(room);
          break;
        case 'start_game':
          if (room.game.phase !== 'lobby') throw new Error('仅可在大厅开局');
          start(room);
          break;
        case 'next_round':
          if (room.game.phase !== 'round_over') throw new Error('尚未结算');
          start(room);
          break;
        case 'submit_clash':
          room.game.submitClash(seat, msg.cardId);
          break;
        case 'play_cards':
        case 'pass_turn':
          if (room.turn?.seat === seat && Date.now() >= room.turn.deadlineAt) {
            this.publish(room);
            throw new Error('出牌已超时');
          }
          move(room, seat, msg);
          break;
        case 'send_emote': {
          const { emoteId } = msg;
          if (!Object.hasOwn(EMOTES, emoteId)) throw new Error('未知表情');
          const ts = Date.now();
          for (const p of room.seats) {
            if (p?.socket) send(p.socket, { type: 'emote_broadcast', seat, emoteId, text: EMOTES[emoteId]!, ts });
          }
          return;
        }
      }
      this.publish(room);
    } catch (error) {
      send(socket, { type: 'error', code: 'INVALID_ACTION', message: error instanceof Error ? error.message : '操作失败' });
    }
  }

  private create(): Room {
    if (this.rooms.size >= this.maxRooms) throw new Error('当前房间已达上限，请稍后再试');
    for (let attempt = 0; attempt < 100; attempt++) {
      const code = String(randomInt(100000, 1000000));
      if (this.rooms.has(code)) continue;
      const room: Room = { code, host: 0, seats: [null, null, null, null], game: new GameSession() };
      this.rooms.set(code, room);
      return room;
    }
    throw new Error('房间已满，请稍后再试');
  }

  private enter(socket: WebSocket, msg: Extract<ClientMessage, { type: 'join_room' | 'create_room' | 'quick_solo' }>) {
    const nickname = msg.nickname.trim();
    if (!nickname) throw new Error('昵称不可为空');
    const room = msg.type === 'join_room' ? this.rooms.get(msg.roomCode) : this.create();
    if (!room) throw new Error('房间不存在或已过期');
    const token = msg.type === 'join_room' ? msg.playerToken : undefined;
    let seat: Seat | undefined;
    if (token !== undefined) {
      seat = SEATS.find(s => room.seats[s]?.token === token);
      if (seat === undefined) throw new Error('重连令牌无效');
      const player = room.seats[seat]!;
      clearTimeout(player.grace);
      delete player.grace;
      if (room.action?.seat === seat) {
        clearTimeout(room.action.timer);
        delete room.action;
      }
      const old = player.socket;
      if (old) {
        this.connections.delete(old);
        old.close(4001, '已在其他设备重连');
      }
      player.socket = socket;
    } else {
      if (!betweenRounds(room)) throw new Error('本局进行中');
      seat = SEATS.find(s => !room.seats[s]);
      if (seat === undefined) throw new Error('房间已满');
      if (!room.seats[room.host]?.token) room.host = seat;
      room.seats[seat] = { nickname, socket, token: randomBytes(32).toString('hex'), ready: false, stats: emptyStats() };
      if (msg.type === 'quick_solo') {
        for (const s of SEATS) if (s !== seat) room.seats[s] = bot(s);
        start(room);
      }
    }
    this.connections.set(socket, room);
    send(socket, { type: 'session_ack', roomCode: room.code, seat, playerToken: room.seats[seat]!.token! });
    this.publish(room);
  }

  disconnect(socket: WebSocket): void {
    const room = this.connections.get(socket);
    if (!room) return;
    this.connections.delete(socket);
    const player = room.seats.find(p => p?.socket === socket)!;
    player.socket = null;
    player.ready = false;
    player.grace = setTimeout(() => {
      delete player.grace;
      this.publish(room);
    }, 30_000);
    this.publish(room);
  }

  private publish(room: Room) {
    const { game } = room;
    if (room.turn && !room.seats[room.turn.seat]?.socket) {
      // Pause callbacks, not the deadline, even when the entire table disconnects.
      clearTimeout(room.turn.timer);
      delete room.turn.timer;
    }
    const online = SEATS.find(s => room.seats[s]?.socket);
    if (online === undefined) {
      clearTimeout(room.action?.timer);
      delete room.action;
      room.idle ??= setTimeout(() => this.remove(room), this.options.idleRoomMs ?? 30 * 60_000);
      return;
    }
    if (automated(room.seats[room.host])) room.host = online;
    clearTimeout(room.idle);
    delete room.idle;
    // Also settle overdue turns synchronously on reconnect or a late frame.
    if (room.turn && room.seats[room.turn.seat]?.socket && room.turn.deadlineAt <= Date.now()) {
      const { seat } = room.turn;
      const view = game.view(seat);
      move(room, seat, view.trick ? { type: 'pass_turn' } : chooseMove(view, seat));
    }
    const serverNow = Date.now();
    const turn = this.onlineTurn(room, serverNow);
    const turnTimer = turn && { seat: turn.seat, deadlineAt: turn.deadlineAt, durationMs: turn.durationMs, serverNow };
    for (const mySeat of SEATS) {
      const recipient = room.seats[mySeat];
      if (!recipient?.socket) continue;
      const view = game.view(mySeat);
      // A new occupant must never inherit the previous player's remaining cards.
      if (view.phase === 'round_over' && !recipient.stats.rounds) view.myHand = [];
      const seats: Seats<SeatView | null> = [null, null, null, null];
      for (const seat of SEATS) {
        const p = room.seats[seat];
        if (!p) continue;
        seats[seat] = { seat, nickname: p.nickname, isBot: !p.token, connected: !!p.socket || !p.token,
          ready: p.ready, handCount: view.handCounts[seat], stats: p.stats };
      }
      const scoreboard = seats.flatMap(p => p ? [{ seat: p.seat, nickname: p.nickname, ...p.stats }] : [])
        .sort((a, b) => b.totalPoints - a.totalPoints);
      const myCanBeat = turn?.seat !== mySeat || turn.canBeat;
      send(recipient.socket, { type: 'room_state', state: {
        ...view, roomCode: room.code, hostSeat: room.host, mySeat, seats, scoreboard, turnTimer, myCanBeat,
      } });
    }
    this.schedule(room);
  }

  private onlineTurn(room: Room, now: number) {
    const { game } = room;
    const seat = game.currentSeat;
    if (game.phase !== 'playing' || seat === null || !room.seats[seat]?.socket) return null;
    if (!room.turn) {
      const { myHand, trick } = game.view(seat);
      const canBeat = !trick || findBeatingPlays(myHand, trick.pattern, 1).length > 0;
      const durationMs = canBeat ? this.options.turnTimeoutMs ?? 30_000 : this.options.noPlayTimeoutMs ?? 10_000;
      room.turn = { seat, canBeat, durationMs, deadlineAt: now + durationMs };
    }
    const turn = room.turn;
    turn.timer ??= setTimeout(() => {
      if (room.turn !== turn) return;
      delete turn.timer;
      const wakeAt = Date.now();
      if (wakeAt < turn.deadlineAt) {
        this.onlineTurn(room, wakeAt);
        return;
      }
      this.publish(room);
    }, turn.deadlineAt - Date.now());
    return turn;
  }

  private schedule(room: Room) {
    if (room.action || betweenRounds(room)) return;
    const { game } = room;
    const reveal = game.phase === 'clash_reveal';
    let seat = game.currentSeat;
    if (game.phase === 'clash') {
      const submitted = game.view(0).clash.submitted;
      seat = SEATS.find(s => automated(room.seats[s]) && !submitted[s]) ?? null;
    }
    if (!reveal && (seat === null || !automated(room.seats[seat]))) return;
    const timer = setTimeout(() => {
      delete room.action;
      if (reveal) game.revealDone();
      else if (seat !== null) {
        const view = game.view(seat);
        if (view.phase === 'clash') game.submitClash(seat, chooseClash(view, seat));
        else move(room, seat, chooseMove(view, seat));
      }
      this.publish(room);
    }, reveal ? this.options.clashRevealMs ?? 3500 : this.options.botDelayMs ?? 600);
    room.action = { timer, seat };
  }

  private remove(room: Room) {
    for (const p of room.seats) clearTimeout(p?.grace);
    clearTimeout(room.turn?.timer);
    clearTimeout(room.action?.timer);
    clearTimeout(room.idle);
    this.rooms.delete(room.code);
  }

  close(): void {
    for (const room of this.rooms.values()) this.remove(room);
    this.connections.clear();
  }
}
