import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

export function resolveAccessPasscode(env: NodeJS.ProcessEnv): string {
  const value = env.ACCESS_PASSCODE?.trim();
  if (value) return value;
  if (env.ACCESS_PASSCODE_FILE === undefined) return "";
  let file: string;
  try {
    file = readFileSync(env.ACCESS_PASSCODE_FILE, "utf8");
  } catch {
    throw new Error("ACCESS_PASSCODE_FILE 无法读取，请检查文件路径与权限");
  }
  // trim also removes a leading UTF-8 BOM.
  const passcode = file.trim();
  if (!passcode) throw new Error("ACCESS_PASSCODE_FILE 内容为空");
  return passcode;
}

const MAX_AGE = 30 * 24 * 60 * 60;
const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 10;
const MAX_IPS = 10_000;
const MAX_BODY = 4096;
const hash = (value: string) => createHash("sha256").update(value).digest();

export class AccessGate {
  private readonly key: Buffer;
  private readonly target: Buffer;
  private readonly failures = new Map<string, number[]>();
  private failedTotal = 0;

  constructor(passcode: string, private readonly now: () => number = Date.now) {
    this.key = hash("card-gate-v1:" + passcode);
    this.target = hash(passcode);
  }

  private sign(exp: number) {
    return createHmac("sha256", this.key).update(String(exp)).digest("hex");
  }

  allows(req: IncomingMessage): boolean {
    const match = /(?:^|;)\s*card_gate=([1-9][0-9]*)\.([a-f0-9]+)(?:;|$)/.exec(req.headers.cookie ?? "");
    if (!match) return false;
    const exp = Number(match[1]);
    if (!Number.isSafeInteger(exp) || exp <= this.now()) return false;
    const expected = this.sign(exp);
    return match[2].length === expected.length && timingSafeEqual(Buffer.from(match[2]), Buffer.from(expected));
  }

  getStats() {
    const cutoff = this.now() - WINDOW_MS;
    let recentFailures = 0;
    let blockedIps = 0;
    for (const [ip, times] of this.failures) {
      while (times.length && times[0] <= cutoff) times.shift();
      if (!times.length) this.failures.delete(ip);
      recentFailures += times.length;
      if (times.length >= MAX_FAILURES) blockedIps++;
    }
    return { enabled: true, failedTotal: this.failedTotal, recentFailures, blockedIps };
  }

  private authenticate(ip: string, submitted: unknown, res: ServerResponse) {
    const now = this.now();
    const cutoff = now - WINDOW_MS;
    // Reinsert on failure so the oldest inactive IPs are always first.
    for (const [address, times] of this.failures) {
      if (times[times.length - 1] > cutoff) break;
      this.failures.delete(address);
    }
    const recent = (this.failures.get(ip) ?? []).filter(time => time > cutoff);
    if (recent.length >= MAX_FAILURES) {
      res.writeHead(429).end(JSON.stringify({ ok: false, error: "尝试次数过多，请稍后再试" }));
      return;
    }
    this.failures.delete(ip);
    if (typeof submitted !== "string" || !timingSafeEqual(hash(submitted.trim()), this.target)) {
      if (this.failures.size >= MAX_IPS) this.failures.delete(this.failures.keys().next().value!);
      this.failures.set(ip, [...recent, now]);
      this.failedTotal++;
      res.writeHead(401).end(JSON.stringify({ ok: false, error: "暗号不对，请重试" }));
      return;
    }
    const exp = now + MAX_AGE * 1000;
    res.setHeader("Set-Cookie", `card_gate=${exp}.${this.sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}`);
    res.writeHead(200).end(JSON.stringify({ ok: true }));
  }

  login(req: IncomingMessage, res: ServerResponse) {
    const ip = req.socket.remoteAddress ?? "unknown";
    const chunks: Buffer[] = [];
    let bytes = 0;
    const tooLarge = () => {
      res.writeHead(413, { Connection: "close" }).end(JSON.stringify({ ok: false, error: "请求体过大" }));
      req.resume();
    };
    if (Number(req.headers["content-length"]) > MAX_BODY) return tooLarge();
    req.on("data", (chunk: Buffer) => {
      if (res.writableEnded) return;
      bytes += chunk.length;
      if (bytes > MAX_BODY) return tooLarge();
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      let submitted: unknown;
      try {
        submitted = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.passcode;
      } catch {
        // Malformed JSON counts as a failed attempt too.
      }
      this.authenticate(ip, submitted, res);
    });
  }
}
