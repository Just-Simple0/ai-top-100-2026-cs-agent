import { isObject } from "../agent/actions";

export function conversationKey(data: Readonly<Record<string, unknown>>): string {
  const author = isObject(data.author) ? data.author : undefined;
  const user = isObject(data.user) ? data.user : undefined;
  // Developers Bot: gateway#message-create documents the speaker and chat keys.
  const candidates = [
    ["kakao:user", data.botUserKey],
    ["kakao", author?.id],
    ["kakao", user?.id],
    ["kakao", data.userId],
    ["kakao:group", data.botGroupKey],
  ] as const;
  for (const [prefix, id] of candidates) {
    if ((typeof id === "string" && id.trim() !== "") ||
        (typeof id === "number" && Number.isFinite(id))) return `${prefix}:${id}`;
  }
  // Never share anonymous conversations when the upstream omits identity.
  return `anonymous:${crypto.randomUUID()}`;
}

export function payloadKeyPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap((item: unknown) => payloadKeyPaths(item, `${prefix}[]`)))];
  }
  if (!isObject(value)) return [];
  return Object.keys(value).flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return [path, ...payloadKeyPaths(value[key], path)];
  });
}
