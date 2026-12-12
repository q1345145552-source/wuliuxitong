/**
 * 手机推送测试用的「本机假服务」（2026-12-12，手机推送第 52 轮）。test-push-send.ts、test-push-send-db.ts 共用。
 * 没有真钥匙、也不许往真的谷歌 / 苹果发请求，所以：
 *   · 钥匙现场生成（只在内存里，不落盘）：一对 RSA（冒充谷歌服务账号）、一对 EC P-256（冒充苹果 .p8）；
 *   · 假的谷歌：一个本机 HTTP 服务，同时扮令牌服务（POST /token）和 FCM（POST /v1/projects/<项目>/messages:send）；
 *   · 假的苹果：一个本机 HTTP/2 服务（POST /3/device/<令牌>），可以不加密（h2c），也可以给证书走 TLS。
 * 两个假服务都把收到的请求原样记下来，回什么由测试现场指定。
 */
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

export type Captured = { method: string; path: string; headers: IncomingHttpHeaders; body: string };
export type Reply = { status: number; json?: unknown; raw?: string; headers?: Record<string, string>; hang?: boolean; delayMs?: number };

/** 现场生成的谷歌服务账号（假的）：返回要填进环境变量的那一行 base64，和验签用的公钥 */
export function makeFakeServiceAccount(projectId = "doubleh-test-push"): { b64: string; publicKey: KeyObject; clientEmail: string; keyId: string; privatePem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const clientEmail = `firebase-adminsdk-test@${projectId}.iam.gserviceaccount.com`;
  const keyId = "0123456789abcdef0123456789abcdef01234567";
  const json = {
    type: "service_account", project_id: projectId, private_key_id: keyId, private_key: privatePem, client_email: clientEmail,
    // 文件里自带的地址故意写成别处：代码不许认它
    token_uri: "https://attacker.invalid/token",
  };
  return { b64: Buffer.from(JSON.stringify(json)).toString("base64"), publicKey, clientEmail, keyId, privatePem };
}

/** 现场生成的苹果推送钥匙（假的 .p8）：返回要填进环境变量的那一行 base64，和验签用的公钥 */
export function makeFakeApnsKey(): { b64: string; publicKey: KeyObject; privatePem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { b64: Buffer.from(privatePem).toString("base64"), publicKey, privatePem };
}

/** 拆开一个 JWT 并用公钥验签。alg = RS256（谷歌）或 ES256（苹果，签名是 r‖s 64 字节） */
export function readJwt(jwt: string, publicKey: KeyObject, alg: "RS256" | "ES256"): { header: Record<string, unknown>; claims: Record<string, unknown>; signatureOk: boolean } {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("不是三段的 JWT");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown>;
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  const signatureOk = alg === "RS256"
    ? verify("RSA-SHA256", data, publicKey, signature)
    : signature.length === 64 && verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
  return { header, claims, signatureOk };
}

export type FakeGoogle = {
  tokenUrl: string;
  fcmOrigin: string;
  tokenRequests: Captured[];
  sendRequests: Captured[];
  /** 发出去的访问令牌，按次序 */
  issued: string[];
  onToken: (req: Captured) => Reply;
  onSend: (req: Captured) => Reply;
  close: () => Promise<void>;
};

/** 假的谷歌：令牌服务 + FCM。默认：令牌服务每次发一个新的访问令牌（一小时有效），FCM 一律回成功 */
export async function startFakeGoogle(): Promise<FakeGoogle> {
  const hanging = new Set<import("node:http").ServerResponse>();
  const fake: FakeGoogle = {
    tokenUrl: "", fcmOrigin: "", tokenRequests: [], sendRequests: [], issued: [],
    onToken: () => {
      const accessToken = `ya29.fake-access-${fake.issued.length + 1}-${"x".repeat(40)}`;
      fake.issued.push(accessToken);
      return { status: 200, json: { access_token: accessToken, expires_in: 3600, token_type: "Bearer" } };
    },
    onSend: () => ({ status: 200, json: { name: "projects/doubleh-test-push/messages/0:1700000000000000%abc" } }),
    close: async () => undefined,
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const captured: Captured = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      let reply: Reply;
      if (captured.path === "/token") { fake.tokenRequests.push(captured); reply = fake.onToken(captured); }
      else { fake.sendRequests.push(captured); reply = fake.onSend(captured); }
      if (reply.hang) { hanging.add(res); return; }
      const send = () => {
        res.writeHead(reply.status, { "content-type": "application/json; charset=UTF-8", ...(reply.headers ?? {}) });
        res.end(reply.raw ?? (reply.json === undefined ? "" : JSON.stringify(reply.json)));
      };
      if (reply.delayMs) setTimeout(send, reply.delayMs); else send();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  fake.tokenUrl = `http://127.0.0.1:${port}/token`;
  fake.fcmOrigin = `http://127.0.0.1:${port}`;
  fake.close = async () => {
    for (const res of hanging) res.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return fake;
}

export type FakeApns = {
  origin: string;
  requests: Captured[];
  /** 到现在为止一共连上来过几条连接 */
  sessions: number;
  onRequest: (req: Captured) => Reply;
  /** 给现有的连接都发一个「我要关了」（GOAWAY） */
  goaway: () => void;
  close: () => Promise<void>;
};

/**
 * 假的苹果：HTTP/2 服务。不给 tls 就是不加密的 h2c（http://127.0.0.1），给了证书就是 TLS（https://127.0.0.1）。
 * maxConcurrentStreams 默认 1：学苹果「验过令牌之前一条连接只许一条流」。默认一律回成功。
 */
export async function startFakeApns(options: { tls?: { key: string | Buffer; cert: string | Buffer }; maxConcurrentStreams?: number } = {}): Promise<FakeApns> {
  const settings = { maxConcurrentStreams: options.maxConcurrentStreams ?? 1 };
  const server = options.tls
    ? http2.createSecureServer({ key: options.tls.key, cert: options.tls.cert, settings })
    : http2.createServer({ settings });
  const live = new Set<http2.ServerHttp2Session>();
  const fake: FakeApns = {
    origin: "", requests: [], sessions: 0,
    onRequest: () => ({ status: 200 }),
    goaway: () => { for (const s of live) s.goaway(); },
    close: async () => undefined,
  };
  server.on("session", (session) => {
    fake.sessions++;
    live.add(session);
    session.on("close", () => live.delete(session));
    session.on("error", () => undefined);
  });
  server.on("stream", (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
    const chunks: Buffer[] = [];
    stream.on("error", () => undefined);
    stream.on("data", (c: Buffer) => chunks.push(c));
    stream.on("end", () => {
      const captured: Captured = {
        method: String(headers[":method"] ?? ""), path: String(headers[":path"] ?? ""),
        headers: headers as unknown as IncomingHttpHeaders, body: Buffer.concat(chunks).toString("utf8"),
      };
      fake.requests.push(captured);
      const reply = fake.onRequest(captured);
      if (reply.hang) return;
      const send = () => {
        if (stream.destroyed || stream.closed) return;
        const body = reply.raw ?? (reply.json === undefined ? "" : JSON.stringify(reply.json));
        stream.respond({ ":status": reply.status, "apns-id": "123e4567-e89b-12d3-a456-4266554400a0", ...(body ? { "content-type": "application/json" } : {}) });
        stream.end(body);
      };
      if (reply.delayMs) setTimeout(send, reply.delayMs); else send();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  fake.origin = `${options.tls ? "https" : "http"}://127.0.0.1:${port}`;
  fake.close = async () => {
    for (const s of live) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return fake;
}
