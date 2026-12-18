import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { isClientMessage, type ServerMessage } from "../../shared/src/protocol.js";
import { RoomManager, type RoomOptions } from "./roomManager.js";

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

export function createGameServer({ staticDir = resolve("dist/client"), ...options }: RoomOptions & { staticDir?: string } = {}): Server {
  const rooms = new RoomManager(options);
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?", 1)[0] ?? "";
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
    } else if (path === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
    } else if (path === "/ws") {
      res.writeHead(426, { Upgrade: "websocket" }).end();
    } else {
      void serveFile(staticDir, path, req.method === "HEAD", res);
    }
  });

  const ws = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if ((req.url ?? "").split("?", 1)[0] !== "/ws") {
      socket.once("error", () => socket.destroy());
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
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
  const server = createGameServer();
  server.listen(Number(process.env.PORT || 3000), () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`Card2v2 listening on port ${address.port}`);
  });
}
