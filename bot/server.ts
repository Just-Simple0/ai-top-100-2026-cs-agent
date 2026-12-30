import { appendFile, open } from "node:fs/promises";
import { reply } from "../agent";
import { isObject } from "../agent/actions";
import { conversationKey, payloadKeyPaths } from "./event";
import { contentMediaUrl, prepareMessage } from "./media";

const PORT = Number(process.env.PORT ?? 8787);
const LOG = `${import.meta.dir}/requests.log`;

export async function appendDebugPayload(
  data: Readonly<Record<string, unknown>>,
  path = `${import.meta.dir}/debug_payload.jsonl`,
): Promise<void> {
  const token = typeof data.callbackToken === "string" ? data.callbackToken : "";
  function sanitize(value: unknown, key = ""): unknown {
    if (key.toLowerCase() === "callbacktoken") return "[masked]";
    if (typeof value === "string") {
      const masked = token ? value.replaceAll(token, "[masked]") : value;
      if (/^\s*[[{]/.test(masked)) {
        try {
          return sanitize(JSON.parse(masked));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      return /^https?:\/\//i.test(masked) ? masked : masked.slice(0, 120);
    }
    if (Array.isArray(value)) return value.map((item: unknown) => sanitize(item));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item, key)]));
    return value;
  }
  const type = typeof data.type === "string" ? data.type.toUpperCase() : "";
  const plainText = ["T", "TEXT"].includes(type) && typeof data.content === "string" &&
    !/^\s*[[{]/.test(data.content) && !contentMediaUrl(data.content);
  const entry = plainText ? { "d.type": sanitize(data.type ?? null) } : {
    "d.type": sanitize(data.type ?? null), contentType: typeof data.content, content: sanitize(data.content ?? null),
  };
  const file = await open(path, "a", 0o600);
  try {
    await file.chmod(0o600);
    await file.appendFile(JSON.stringify(entry) + "\n");
  } finally {
    await file.close();
  }
}

export async function handleRequest(req: Request): Promise<Response> {
    const BOT_TOKEN = process.env.KAKAO_BOT_TOKEN;
    const WEBHOOK_SECRET = process.env.KAKAO_WEBHOOK_SECRET;
    const url = new URL(req.url);
    const body = await req.text();
    let payload: unknown;
    try {
      payload = body ? JSON.parse(body) : null;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      payload = null;
    }
    const entry = {
      at: new Date().toISOString(),
      method: req.method,
      path: url.pathname,
      // Keep credentials, identifiers, and message content out of request logs.
    };
    void appendFile(LOG, JSON.stringify(entry) + "\n").catch((error: unknown) => {
      console.error("request_log_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    });

    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname !== "/kakao") return new Response("Not found", { status: 404 });
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
    if (!WEBHOOK_SECRET || req.headers.get("x-webhook-secret") !== WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (payload === null || typeof payload !== "object") {
      return new Response("Invalid JSON event", { status: 400 });
    }
    if (!("t" in payload) || payload.t !== "MESSAGE_CREATE") {
      return new Response(null, { status: 204 });
    }
    const messageType = "d" in payload && isObject(payload.d) ? payload.d.type : undefined;
    void appendFile(LOG, JSON.stringify({
      keyPaths: payloadKeyPaths(payload),
      messageType: typeof messageType === "number" && Number.isFinite(messageType) ? messageType :
        typeof messageType === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(messageType) ? messageType : "unknown",
    }) + "\n").catch((error: unknown) => {
      console.error("request_log_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    });
    if (!("d" in payload) || !isObject(payload.d)) {
      return new Response("Invalid message event", { status: 400 });
    }
    const data = payload.d;
    await appendDebugPayload(data).catch((error: unknown) => {
      console.error("debug_payload_log_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    });
    if (!("callbackToken" in data) || typeof data.callbackToken !== "string" || !data.callbackToken) {
      return new Response("Invalid message event", { status: 400 });
    }
    if (!BOT_TOKEN) return new Response("Bot token not configured", { status: 503 });

    // Acknowledge within one second; deliver the reply separately through Kakao's REST API.
    const userId = conversationKey(data);
    const callbackToken = data.callbackToken;
    void prepareMessage(data).then((message) => message.kind === "ready"
      ? reply(userId, message.text, {
        ...(message.imageDataUrl ? { imageDataUrl: message.imageDataUrl } : {}),
        ...(message.voiceTranscript ? { voiceTranscript: true } : {}),
      })
      : message.reply).then((text) => fetch("https://kapi.kakao.com/v1/bot/callback", {
      method: "POST",
      headers: {
        Authorization: `KakaoAK ${BOT_TOKEN}`,
        "X-Bot-Callback-Token": callbackToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        skillResponse: {
          version: "2.0",
          template: { outputs: [{ simpleText: { text } }] },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    })).then((response) => {
      console.log("kakao_callback", { status: response.status });
    }).catch((error: unknown) => {
      console.error("kakao_callback_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    });
    return new Response(null, { status: 204 });
}

// Import the handler for isolated transport tests without starting a second server.
if (import.meta.main) {
  Bun.serve({ port: PORT, fetch: handleRequest });
  console.log(`listening on :${PORT}`);
}
