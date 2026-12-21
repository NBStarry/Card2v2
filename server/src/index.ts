import { constants, createReadStream } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { isClientMessage, type ServerMessage } from "../../shared/src/protocol.js";
import { RoomManager, type RoomOptions } from "./roomManager.js";
import { AccessGate, resolveAccessPasscode } from "./accessGate.js";

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".mp3": "audio/mpeg",
};

async function serveFile(dir: string, path: string, head: boolean, res: ServerResponse) {
  try {
    const decoded = decodeURIComponent(path);
    if (!decoded.startsWith("/") || /[\\\x00]/.test(decoded) || decoded.split("/").includes("..")) {
      res.writeHead(400).end();
      return;
    }
    const root = await realpath(dir);
    const file = await realpath(join(root, decoded === "/" ? "index.html" : decoded));
    // Validate the canonical path too: an asset may be a symlink.
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime[extname(file).toLowerCase()] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });
    if (head) res.end();
    else await pipeline(createReadStream(file), res);
  } catch (error) {
    if (res.headersSent) res.destroy();
    else if (path === "/" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, clientBuilt: false }));
    } else res.writeHead(error instanceof URIError ? 400 : 404).end();
  }
}

async function serveGate(dir: string, head: boolean, res: ServerResponse) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (head) return res.end();
  try {
    const file = await open(join(dir, "gate.html"), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      res.end(await file.readFile());
    } finally {
      await file.close();
    }
  } catch {
    if (!res.writableEnded) res.end("<!doctype html><meta charset=utf-8><title>好友入口</title>仅限受邀好友访问");
  }
}

type ServerOptions = RoomOptions & { staticDir?: string; accessPasscode?: string; gateNow?: () => number };

export function createGameServer({ staticDir = resolve("dist/client"), accessPasscode, gateNow, ...options }: ServerOptions = {}): Server {
  const passcode = accessPasscode?.trim();
  const gate = passcode ? new AccessGate(passcode, gateNow) : null;
  const rooms = new RoomManager(options);
  const clock = gateNow ?? Date.now;
  const startedAt = clock();
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?", 1)[0] ?? "";
    const head = req.method === "HEAD";
    if (gate) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    if (path === "/api/gate" && req.method === "POST") {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      if (gate) gate.login(req, res);
      else res.end(JSON.stringify({ ok: true }));
    } else if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: path === "/api/gate" ? "GET, HEAD, POST" : "GET, HEAD" }).end();
    } else if (path === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
    } else if (gate && !gate.allows(req)) {
      if (["/", "/index.html", "/monitor", "/monitor.html"].includes(path)) void serveGate(staticDir, head, res);
      else res.writeHead(401).end();
    } else if (path === "/api/status") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      if (head) return res.end();
      const now = clock();
      res.end(JSON.stringify({
        ok: true, now, uptimeSec: Math.floor((now - startedAt) / 1000),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576), wsConnections: ws.clients.size,
        ...rooms.getStatusSnapshot(),
        gate: gate?.getStats() ?? { enabled: false, failedTotal: 0, recentFailures: 0, blockedIps: 0 },
      }));
    } else if (path === "/ws") {
      res.writeHead(426, { Upgrade: "websocket" }).end();
    } else {
      void serveFile(staticDir, path === "/monitor" ? "/monitor.html" : path, head, res);
    }
  });

  const ws = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    const isWS = (req.url ?? "").split("?", 1)[0] === "/ws";
    if (!isWS || (gate && !gate.allows(req))) {
      socket.once("error", () => socket.destroy());
      const status = isWS ? "401 Unauthorized" : "404 Not Found";
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    ws.handleUpgrade(req, socket, head, (client) => {
      client.on("error", () => client.close());
      client.once("close", () => rooms.disconnect(client));
      client.on("message", (data, binary) => {
        if (client.readyState !== WebSocket.OPEN) return;
        let message: unknown;
        try {
          if (!binary) message = JSON.parse(data.toString());
        } catch {
          // Invalid JSON and invalid protocol fields get the same public error.
        }
        if (!isClientMessage(message)) {
          client.send(JSON.stringify({
            type: "error", code: "INVALID_MESSAGE", message: "消息格式不正确",
          } satisfies ServerMessage));
          return;
        }
        rooms.handle(client, message);
      });
    });
  });
  server.once("close", () => {
    ws.close();
    rooms.close();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createGameServer({ accessPasscode: resolveAccessPasscode(process.env) });
  server.listen(Number(process.env.PORT || 3000), () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`Card2v2 listening on port ${address.port}`);
  });
}
