export type ToolCall = {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
};
export type Message =
  | { readonly role: "system" | "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string | null; readonly tool_calls?: readonly ToolCall[] }
  | { readonly role: "tool"; readonly content: string; readonly tool_call_id: string };

export type IdentityState = {
  // Lookup matching is not a login-session or account-name authentication.
  verifiedMemberId: string | undefined;
  failedAttempts: number;
  probes: number;
  stopped: boolean;
  readonly orders: Map<string, { readonly [key: string]: unknown }>;
  readonly shipments: Map<string, { readonly [key: string]: unknown }>;
  readonly evidence: Map<string, { readonly [key: string]: unknown }>;
};

export function newIdentity(): IdentityState {
  return { verifiedMemberId: undefined, failedAttempts: 0, probes: 0, stopped: false,
    orders: new Map(), shipments: new Map(), evidence: new Map() };
}

type Conversation = {
  readonly turns: Message[][];
  identity: IdentityState;
  testCaseId: string | undefined;
  busy: boolean;
};

// Tool evidence is retained with its turn; never split assistant/tool-call pairs.
const users = new Map<string, Conversation>();

export function conversationFor(userId: string): Conversation {
  const existing = users.get(userId);
  if (existing) return existing;
  const created: Conversation = { turns: [], identity: newIdentity(), testCaseId: undefined, busy: false };
  users.set(userId, created);
  return created;
}

export function remember(conversation: Conversation, turn: Message[]): void {
  conversation.turns.push(turn);
  if (conversation.turns.length > 10) conversation.turns.splice(0, conversation.turns.length - 10);
}
