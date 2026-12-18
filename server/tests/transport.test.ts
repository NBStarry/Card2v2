import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createGameServer } from "../src/index.js";
import { RoomManager } from "../src/roomManager.js";

const base = resolve("server/tests/static-fixture");
let fixture: string;
let server: ReturnType<typeof createGameServer>;
let http: string;
let ws: string;

async function listen(instance: typeof server) {
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  const address = instance.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return `127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  await mkdir(base, { recursive: true });
  fixture = await mkdtemp(join(base, "run-"));
  const staticDir = join(fixture, "public");
  await mkdir(staticDir);
  await writeFile(join(staticDir, "index.html"), "<title>test</title>");
  await writeFile(join(staticDir, "app.js"), "export default 1;");
  await writeFile(join(fixture, "private"), "secret");
  await symlink("../private", join(staticDir, "link"));
  server = createGameServer({ staticDir });
  const host = await listen(server);
  http = `http://${host}`;
  ws = `ws://${host}`;
});

afterAll(async () => {
  try {
    if (server?.listening) {
      const close = vi.spyOn(RoomManager.prototype, "close");
      const closed = once(server, "close");
      server.close();
      await closed;
      expect(close).toHaveBeenCalledOnce();
    }
  } finally {
    vi.restoreAllMocks();
    if (fixture) await rm(fixture, { recursive: true, force: true });
  }
});

it("serves health, index and typed assets on one port", async () => {
  expect(await (await fetch(`${http}/health`)).json()).toEqual({ ok: true });
  expect(await (await fetch(`${http}/`)).text()).toBe("<title>test</title>");
  const asset = await fetch(`${http}/app.js?v=2`);
  expect(asset.headers.get("content-type")).toMatch(/javascript/);
  expect(await asset.text()).toBe("export default 1;");
  const head = await fetch(`${http}/`, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect((await fetch(`${http}/`, { method: "POST" })).status).toBe(405);
  expect((await fetch(`${http}/ws`)).status).toBe(426);
});

it("reports status at / even before the client has been built", async () => {
  const bare = createGameServer({ staticDir: join(fixture, "missing") });
  const origin = `http://${await listen(bare)}`;
  try {
    const root = await fetch(`${origin}/`);
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({ ok: true, clientBuilt: false });
    expect((await fetch(`${origin}/health`)).status).toBe(200);
    expect((await fetch(`${origin}/app.js`)).status).toBe(404);
  } finally {
    const closed = once(bare, "close");
    bare.close();
    await closed;
  }
});

it("rejects malformed paths, traversal and links outside the static root", async () => {
  for (const path of ["/%", "/%00", "/..%2Fprivate", "/..%5Cprivate"]) {
    expect((await fetch(http + path)).status).toBe(400);
  }
  for (const path of ["/missing", "/link"]) {
    expect((await fetch(http + path)).status).toBe(404);
  }
});

it("rejects upgrade outside /ws", async () => {
  const client = new WebSocket(`${ws}/wrong`);
  try {
    await expect(once(client, "open")).rejects.toThrow(/^Unexpected server response: 404$/);
  } finally {
    client.terminate();
  }
});

it("rejects malformed frames, then accepts a valid request on the same socket", async () => {
  const disconnect = vi.spyOn(RoomManager.prototype, "disconnect");
  const client = new WebSocket(`${ws}/ws`);
  try {
    await once(client, "open");
    const valid = JSON.stringify({ type: "create_room", nickname: "测试" });
    for (const data of ["{", "null", '{"type":"create_room","nickname":42}', Buffer.from(valid)]) {
      client.send(data);
      const [response] = await once(client, "message");
      expect(JSON.parse(response.toString())).toMatchObject({ type: "error", code: "INVALID_MESSAGE" });
    }
    client.send(valid);
    const [response] = await once(client, "message");
    expect(JSON.parse(response.toString())).toMatchObject({ type: "session_ack", seat: 0 });
    client.close();
    await once(client, "close");
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
  } finally {
    client.terminate();
    disconnect.mockRestore();
  }
});

it("closes oversized messages with 1009 without taking down HTTP", async () => {
  const client = new WebSocket(`${ws}/ws`);
  try {
    await once(client, "open");
    client.send("x".repeat(16 * 1024 + 1));
    const [code] = await once(client, "close");
    expect(code).toBe(1009);
    expect((await fetch(`${http}/health`)).status).toBe(200);
  } finally {
    client.terminate();
  }
});

it("accepts upgrades to /ws with a query string", async () => {
  const client = new WebSocket(`${ws}/ws?v=1`);
  try {
    await once(client, "open");
    expect(client.readyState).toBe(WebSocket.OPEN);
  } finally {
    client.terminate();
  }
});
