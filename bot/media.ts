import { AgentError, isObject } from "../agent/actions";

const TEXT_REQUEST = "죄송합니다. 이 첨부 메시지는 확인하기 어렵습니다. 문의 내용을 글로 보내주시겠어요?";
const MEDIA_KEYS = [
  "content", "attachment", "attachments", "media", "image", "images", "photo", "photos",
  "audio", "voice", "file", "files", "url", "urls", "downloadUrl", "download_url",
  "originalUrl", "original_url", "imageUrl", "image_url", "audioUrl", "audio_url",
  "voiceUrl", "fileUrl", "src",
] as const;
const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
const EXTENSION_MIMES: Readonly<Record<string, string>> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", mp3: "audio/mpeg", wav: "audio/wav",
  amr: "audio/amr", ogg: "audio/ogg", caf: "audio/x-caf",
};
const AUDIO_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm", "video/webm": "webm",
  "audio/ogg": "ogg", "audio/flac": "flac",
  "audio/aac": "aac", "audio/x-aac": "aac", "audio/amr": "amr", "audio/caf": "caf", "audio/x-caf": "caf",
  "video/mp4": "mp4",
};

export type PreparedMessage =
  | { readonly kind: "ready"; readonly text: string; readonly imageDataUrl?: string; readonly voiceTranscript?: boolean }
  | { readonly kind: "unsupported"; readonly reply: string };

// These are defensive candidates, not a documented Kakao attachment schema.
function attachmentFields(value: unknown, depth = 0): { urls: string[]; mimes: string[] } {
  if (depth > 5) return { urls: [], mimes: [] };
  if (typeof value === "string") {
    if (value.startsWith("https://")) return { urls: [value], mimes: [] };
    if (/^\s*[[{]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        return attachmentFields(parsed, depth + 1);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return { urls: [], mimes: [] };
  }
  if (Array.isArray(value)) {
    const entries = value.slice(0, 10).map((item: unknown) => attachmentFields(item, depth + 1));
    return { urls: entries.flatMap((entry) => entry.urls), mimes: entries.flatMap((entry) => entry.mimes) };
  }
  if (!isObject(value)) return { urls: [], mimes: [] };
  const entries = (depth === 0 ? MEDIA_KEYS.map((key) => value[key]) : Object.values(value))
    .map((item) => attachmentFields(item, depth + 1));
  const mimes = ["mimeType", "mime_type", "contentType", "content_type", "mimetype"]
    .flatMap((key) => typeof value[key] === "string" ? [value[key].toLowerCase().split(";")[0] ?? ""] : []);
  return { urls: entries.flatMap((entry) => entry.urls), mimes: [...mimes, ...entries.flatMap((entry) => entry.mimes)] };
}

function mediaUrl(raw: string): URL {
  const url = new URL(raw);
  // No speculative KakaoAK header: the docs do not define download auth.
  // Accept only Kakao-hosted HTTPS attachments, never a customer-supplied arbitrary host.
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") ||
      !["kakaocdn.net", "kakao.com", "kakao.net"].some((host) =>
        url.hostname === host || url.hostname.endsWith(`.${host}`))) throw new AgentError("unsupported_media_host");
  return url;
}

export function contentMediaUrl(content: unknown): URL | undefined {
  if (typeof content !== "string" || !/^https:\/\/\S+$/i.test(content.trim())) return;
  try {
    const url = mediaUrl(content.trim());
    if (["kakaocdn.net", "kakao.com"].some((host) =>
      url.hostname === host || url.hostname.endsWith(`.${host}`))) return url;
  } catch (error) {
    if (!(error instanceof AgentError || error instanceof TypeError)) throw error;
  }
}

async function download(url: URL, limit: number): Promise<{ readonly bytes: Buffer; readonly mime: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: "error" });
  if (!response.ok || !response.body) throw new AgentError("media_download_failed");
  const mime = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const byteLimit = mime.startsWith("image/") ? Math.min(limit, 10 * 1024 * 1024) : limit;
  const declaredSize = Number(response.headers.get("content-length"));
  if (declaredSize > byteLimit) {
    await response.body.cancel();
    throw new AgentError("media_too_large");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > byteLimit) throw new AgentError("media_too_large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (!size) throw new AgentError("empty_media");
  return { bytes: Buffer.concat(chunks), mime };
}

export async function prepareMessage(data: Readonly<Record<string, unknown>>): Promise<PreparedMessage> {
  const unsupported: PreparedMessage = { kind: "unsupported", reply: TEXT_REQUEST };
  try {
    const type = typeof data.type === "string" ? data.type.toUpperCase() : "";
    const text = typeof data.content === "string" ? data.content : "";
    const directUrl = contentMediaUrl(data.content);
    // A single signed Kakao URL is media even when its type claims text or file.
    if (!directUrl && ["T", "TEXT"].includes(type) && typeof data.content === "string" && !/^\s*[[{]/.test(text)) {
      return text.trim() ? { kind: "ready", text } : unsupported;
    }
    const fields = attachmentFields(data);
    if (!directUrl && ["FILE", "DOCUMENT", "VIDEO", "STICKER", "EMOTICON"].includes(type)) return unsupported;
    if (!directUrl && !fields.urls.length) return data.type === undefined && text.trim() && !/^\s*[[{]/.test(text)
      ? { kind: "ready", text } : unsupported;
    const rawUrl = directUrl?.href ?? fields.urls[0];
    if (!rawUrl) return unsupported;
    let media = await download(mediaUrl(rawUrl), 20 * 1024 * 1024);
    const extension = new URL(rawUrl).pathname.split(".").at(-1)?.toLowerCase() ?? "";
    const fallbackMime = EXTENSION_MIMES[extension];
    if (media.mime === "image/jpg") media = { ...media, mime: "image/jpeg" };
    const recognized = IMAGE_MIMES.some((mime) => mime === media.mime) ||
      ["image/heic", "image/heif"].includes(media.mime) || Boolean(AUDIO_EXTENSIONS[media.mime]);
    // Kakao CDN returns non-standard types such as "etc/m4a"; trust the URL extension when the MIME is unrecognized.
    if (!recognized && fallbackMime) {
      media = { ...media, mime: fallbackMime };
    }
    const kind = IMAGE_MIMES.some((mime) => mime === media.mime) || ["image/heic", "image/heif"].includes(media.mime) ? "image" :
      AUDIO_EXTENSIONS[media.mime] ? "audio" : undefined;
    if (!kind || (kind === "image" && media.bytes.length > 10 * 1024 * 1024)) return unsupported;
    if (kind === "image") {
      if (["image/heic", "image/heif"].includes(media.mime)) {
        media = { bytes: Buffer.from(await new Response(new Bun.Image(media.bytes).jpeg()).arrayBuffer()), mime: "image/jpeg" };
      }
      return { kind: "ready", text: text.trim() && !/^\s*(?:https:\/\/|[[{])/.test(text)
        ? text.slice(0, 8_000) : "첨부한 상품 사진을 이전 상담 내용과 함께 확인해 주세요.",
        imageDataUrl: `data:${media.mime};base64,${media.bytes.toString("base64")}` };
    }
    let audioExtension = AUDIO_EXTENSIONS[media.mime];
    if (!audioExtension) return unsupported;
    if (["aac", "amr", "caf"].includes(audioExtension)) {
      const conversion = Bun.spawn(["ffmpeg", "-v", "error", "-i", "pipe:0", "-vn", "-f", "mp3", "pipe:1"], {
        stdin: media.bytes, stdout: "pipe", stderr: "ignore", timeout: 10_000,
      });
      const bytes = Buffer.from(await new Response(conversion.stdout).arrayBuffer());
      if (await conversion.exited !== 0 || !bytes.length || bytes.length > 20 * 1024 * 1024) return unsupported;
      media = { bytes, mime: "audio/mpeg" };
      audioExtension = "mp3";
    }
    const key = process.env.OPENAI_API_KEY;
    if (!key) return unsupported;
    const form = new FormData();
    form.set("model", "gpt-4o-mini-transcribe");
    form.set("language", "ko");
    form.set("file", new File([media.bytes], `voice.${audioExtension}`, { type: media.mime }));
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new AgentError("transcription_failed");
    const result: unknown = await response.json();
    if (!isObject(result) || typeof result.text !== "string" || !result.text.trim()) return unsupported;
    return { kind: "ready", text: result.text.trim().slice(0, 8_000), voiceTranscript: true };
  } catch (error) {
    console.error("media_message_failed", {
      kind: error instanceof AgentError ? error.code : error instanceof Error ? error.name : "UnknownError",
    });
    return unsupported;
  }
}
