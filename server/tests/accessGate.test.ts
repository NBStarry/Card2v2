import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { resolveAccessPasscode } from "../src/accessGate.js";
import { createGameServer } from "../src/index.js";

const secret = "测试暗号-2026";
const servers: Server[] = [];
let root: string;
let now = Date.UTC(2026, 0, 1);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "card-gate-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "monitor.html"), "<title>房间监控</title>");
  await writeFile(join(root, "index.html"), "<title>2V2 扑克 Card2v2</title>");
  await writeFile(join(root, "gate.html"), "<title>好友入口</title>测试页面");
  await writeFile(join(root, "assets/anything.js"), "private");
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function start(accessPasscode = secret, staticDir = root, maxRooms?: number) {
  const server = createGameServer({ staticDir, accessPasscode, gateNow: () => now, maxRooms });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
});

function login(origin: string, passcode: string) {
  return fetch(`${origin}/api/gate`, { method: "POST", body: JSON.stringify({ passcode }) });
}

it("prefers the environment, trims BOM and whitespace, and fails closed on bad files", async () => {
  const file = join(root, "fixture.txt");
  const env = { ACCESS_PASSCODE_FILE: file };
  expect(resolveAccessPasscode({})).toBe("");
  expect(resolveAccessPasscode({ ...env, ACCESS_PASSCODE: ` ${secret} ` })).toBe(secret);
  expect(() => resolveAccessPasscode(env)).toThrow(/ACCESS_PASSCODE_FILE/);
  await writeFile(file, "\uFEFF \n");
  expect(() => resolveAccessPasscode(env)).toThrow(/为空/);
  await writeFile(file, `\uFEFF ${secret}\n`);
  expect(resolveAccessPasscode({ ...env, ACCESS_PASSCODE: " " })).toBe(secret);
});

it("keeps the site open without a passcode", async () => {
  const origin = await start("");
  expect(await (await fetch(origin)).text()).toContain("Card2v2");
  const res = await login(origin, "");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(await (await fetch(`${origin}/monitor`)).text()).toContain("房间监控");
  const status = await fetch(`${origin}/api/status`);
  expect(status.headers.get("cache-control")).toBe("no-store");
  expect(await status.json()).toMatchObject({
    roomCount: 0, maxRooms: 20, wsConnections: 0, rooms: [],
    gate: { enabled: false, failedTotal: 0, recentFailures: 0, blockedIps: 0 },
  });
});

it("exposes only the invitation page and health check to visitors", async () => {
  const origin = await start();
  for (const path of ["/", "/?room=123456", "/index.html?room=123456", "/monitor", "/monitor.html"]) {
    const res = await fetch(origin + path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await res.text();
    expect(html).toContain("测试页面");
    expect(html).not.toMatch(/2V2 扑克|Card2v2|监控|房间/);
    const head = await fetch(origin + path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  }
  expect((await fetch(`${origin}/api/status`, { method: "HEAD" })).status).toBe(401);
  for (const path of ["/api/status", "/assets/anything.js", "/gate.html", "/favicon.ico", "/ws", "/%69ndex.html"]) {
    const res = await fetch(origin + path);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await res.text()).toBe("");
  }
  expect(await (await fetch(`${origin}/health`)).json()).toEqual({ ok: true });
  expect((await fetch(`${origin}/health`, { method: "HEAD" })).status).toBe(200);
  expect((await fetch(`${origin}/api/gate`, { method: "PUT" })).status).toBe(405);
  const fallback = await fetch(await start(secret, join(root, "missing")));
  expect(fallback.status).toBe(200);
  const html = await fallback.text();
  expect(html).toContain("<title>好友入口</title>");
  expect(html).not.toMatch(/扑克|游戏|Card2v2/i);
});

it("enforces the byte limit for fixed and chunked bodies", async () => {
  const origin = await start();
  const body = JSON.stringify({ passcode: secret });
  const exact = body + " ".repeat(4096 - Buffer.byteLength(body));
  const post = (body: string) => fetch(`${origin}/api/gate`, { method: "POST", body });
  expect((await post(exact)).status).toBe(200);
  expect((await post(exact + " ")).status).toBe(413);
  const req = request(`${origin}/api/gate`, { method: "POST" });
  const reply = once(req, "response");
  req.write(exact);
  req.end(" ");
  const [response] = await reply;
  response.resume();
  expect(response.statusCode).toBe(413);
  expect((await post("{")).status).toBe(401);
});

it("blocks attempt eleven even if correct, ages failures individually and resets on success", async () => {
  const origin = await start();
  const wrong = await login(origin, "wrong");
  expect(wrong.status).toBe(401);
  expect(await wrong.json()).toEqual({ ok: false, error: "暗号不对，请重试" });
  now += 1000;
  for (let i = 0; i < 9; i++) expect((await login(origin, "wrong")).status).toBe(401);
  const locked = await login(origin, secret);
  expect(locked.status).toBe(429);
  expect(await locked.json()).toEqual({ ok: false, error: "尝试次数过多，请稍后再试" });
  now += 599_000;
  expect((await login(origin, secret)).status).toBe(200);
  expect((await login(origin, "wrong")).status).toBe(401);
  expect((await login(origin, secret)).status).toBe(200);
});

it("authorizes HTTP and WS with a signed cookie until expiry or passcode rotation", async () => {
  const origin = await start();
  const url = origin.replace("http:", "ws:") + "/ws?room=123456";
  const visitor = new WebSocket(url);
  try {
    await expect(once(visitor, "open")).rejects.toThrow(/Unexpected server response: 401/);
  } finally {
    visitor.terminate();
  }
  const loginResponse = await login(origin, ` ${secret} `);
  expect(loginResponse.status).toBe(200);
  expect(await loginResponse.json()).toEqual({ ok: true });
  expect(loginResponse.headers.get("cache-control")).toBe("no-store");
  const value = loginResponse.headers.get("set-cookie")!;
  expect(value).toMatch(/^card_gate=[0-9]+[.][0-9a-f]{64}; Path=[/]; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  expect(value).not.toMatch(/Secure/i);
  const cookie = value.split(";")[0];
  const headers = { Cookie: `other=1; ${cookie}; last=2` };
  const home = await fetch(origin, { headers });
  expect(home.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(await home.text()).toContain("Card2v2");
  const client = new WebSocket(url, { headers });
  try {
    await once(client, "open");
    client.send(JSON.stringify({ type: "create_room", nickname: "访客" }));
    const [ack] = await once(client, "message");
    expect(JSON.parse(ack.toString()).type).toBe("session_ack");
  } finally {
    client.terminate();
  }
  const asset = (host: string, Cookie = cookie) => fetch(`${host}/assets/anything.js`, { headers: { Cookie } });
  expect((await asset(origin, cookie.slice(0, -1))).status).toBe(401);
  expect((await asset(origin, cookie.replace(/[.]./, cookie.includes(".0") ? ".1" : ".0"))).status).toBe(401);
  expect((await asset(await start("新测试暗号"))).status).toBe(401);
  const restarted = await start();
  now += 2592000_000 - 1;
  expect((await asset(restarted)).status).toBe(200);
  now++;
  expect((await asset(restarted)).status).toBe(401);
});

it("reports live room counts without cards or tokens and caps both creation paths", async () => {
  const origin = await start(secret, root, 1);
  const headers = { Cookie: (await login(origin, secret)).headers.get("set-cookie")!.split(";")[0] };
  for (const path of ["/monitor", "/monitor.html"]) {
    expect(await (await fetch(origin + path, { headers })).text()).toContain("房间监控");
  }
  const status = `${origin}/api/status`;
  const head = await fetch(status, { headers, method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  const url = origin.replace("http:", "ws:") + "/ws";
  const host = new WebSocket(url, { headers });
  const guest = new WebSocket(url, { headers });
  try {
    await Promise.all([once(host, "open"), once(guest, "open")]);
    host.send(JSON.stringify({ type: "quick_solo", nickname: "访客" }));
    const [ack] = await once(host, "message");
    const { roomCode } = JSON.parse(ack.toString());
    for (const type of ["create_room", "quick_solo"]) {
      guest.send(JSON.stringify({ type, nickname: "第二位" }));
      const [error] = await once(guest, "message");
      expect(JSON.parse(error.toString())).toMatchObject({ type: "error", message: "当前房间已达上限，请稍后再试" });
    }
    now += 2500;
    const res = await fetch(status, { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true, now, uptimeSec: 2, memoryMb: expect.any(Number), wsConnections: 2,
      roomCount: 1, maxRooms: 1, humanPlayers: 1, botPlayers: 3,
      rooms: [{ code: roomCode, phase: "clash", round: 1, humans: 1, onlineHumans: 1, bots: 3,
        players: ["访客", expect.any(String), expect.any(String), expect.any(String)] }],
      gate: { enabled: true, failedTotal: 0, recentFailures: 0, blockedIps: 0 },
    });
    host.close();
    await once(host, "close");
    await expect.poll(async () => (await fetch(status, { headers })).json()).toMatchObject({
      wsConnections: 1, humanPlayers: 1, rooms: [{ onlineHumans: 0 }],
    });
  } finally {
    host.terminate();
    guest.terminate();
  }
});

it("counts only 401 attempts, expiring individual failures but preserving lifetime totals", async () => {
  const origin = await start();
  const headers = { Cookie: (await login(origin, secret)).headers.get("set-cookie")!.split(";")[0] };
  const stats = async () => (await (await fetch(`${origin}/api/status`, { headers })).json()).gate;
  await login(origin, "wrong");
  now += 1000;
  for (let i = 0; i < 9; i++) await login(origin, "wrong");
  expect((await login(origin, secret)).status).toBe(429);
  expect(await stats()).toEqual({ enabled: true, failedTotal: 10, recentFailures: 10, blockedIps: 1 });
  now += 599_000;
  expect(await stats()).toEqual({ enabled: true, failedTotal: 10, recentFailures: 9, blockedIps: 0 });
  now += 1000;
  expect(await stats()).toEqual({ enabled: true, failedTotal: 10, recentFailures: 0, blockedIps: 0 });
});
