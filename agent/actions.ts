import type { IdentityState } from "./memory";

export type JsonObject = { readonly [key: string]: unknown };

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class AgentError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "AgentError";
  }
}

export type Action = {
  readonly name: string;
  readonly description: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly parameters: JsonObject;
  readonly pathKeys: readonly string[];
  readonly queryKeys: readonly string[];
  readonly baseUrl: string;
};

// Registry comes from the supplied OpenAPI, not user-controlled URLs.
export async function loadActions(): Promise<readonly Action[]> {
  const file = Bun.file(`${import.meta.dir}/../problem/api/actions.json`);
  if (!(await file.exists())) return [];
  const spec: unknown = await file.json();
  if (!isObject(spec) || !isObject(spec.paths)) throw new AgentError("invalid_action_spec");
  const server = Array.isArray(spec.servers) ? spec.servers[0] : undefined;
  if (!isObject(server) || typeof server.url !== "string") throw new AgentError("invalid_api_server");
  const registry: Action[] = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    if (!isObject(methods) || path.includes("action-data/reset")) continue;
    for (const [method, operation] of Object.entries(methods)) {
      if ((method !== "get" && method !== "post") || !isObject(operation) ||
          typeof operation.operationId !== "string") continue;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      const pathKeys: string[] = [];
      const queryKeys: string[] = [];
      for (const param of Array.isArray(operation.parameters) ? operation.parameters : []) {
        if (!isObject(param) || typeof param.name !== "string" ||
            (param.in !== "path" && param.in !== "query") || !isObject(param.schema)) continue;
        properties[param.name] = param.schema;
        if (param.required === true) required.push(param.name);
        (param.in === "path" ? pathKeys : queryKeys).push(param.name);
      }
      if (isObject(operation.requestBody) && isObject(operation.requestBody.content)) {
        const content = operation.requestBody.content["application/json"];
        if (isObject(content) && isObject(content.schema)) {
          properties.body = content.schema;
          required.push("body");
        }
      }
      registry.push({
        name: operation.operationId.replaceAll("-", "_"),
        description: `${operation.summary ?? operation.operationId}. ${
          method === "post" ? "정책과 조회 근거를 확인한 뒤 접수. 접수는 승인/처리 완료가 아님." : "실제 데이터 조회."
        }`,
        method: method === "get" ? "GET" : "POST",
        path: path.split("?")[0] ?? path,
        parameters: { type: "object", properties, required, additionalProperties: false },
        pathKeys,
        queryKeys,
        baseUrl: server.url,
      });
    }
  }
  return registry;
}

// Validate the primitive/object/array subset used by the supplied action specification.
export function matchesSchema(value: unknown, schema: JsonObject): boolean {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case "string":
      return typeof value === "string" &&
        (typeof schema.minLength !== "number" || value.length >= schema.minLength) &&
        (typeof schema.maxLength !== "number" || value.length <= schema.maxLength);
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array": {
      const items = schema.items;
      return Array.isArray(value) && isObject(items) &&
        value.every((item) => matchesSchema(item, items));
    }
    case "object": {
      if (!isObject(value)) return false;
      const properties = isObject(schema.properties) ? schema.properties : {};
      if (Array.isArray(schema.required) && schema.required.some(
        (key) => typeof key !== "string" || !(key in value),
      )) return false;
      return Object.entries(value).every(([key, item]) => {
        const child = properties[key];
        return isObject(child) ? matchesSchema(item, child) : schema.additionalProperties !== false;
      });
    }
    default:
      return false;
  }
}

export type ActionContext = {
  readonly testCaseId: string | undefined;
  readonly signal: AbortSignal;
  readonly hasKnowledge: boolean;
  readonly readOnly: boolean;
  readonly identity?: IdentityState;
  readonly customerText?: string;
};

function ownedOrder(identity: IdentityState, orderNo: unknown): boolean {
  return typeof orderNo === "string" && identity.verifiedMemberId !== undefined &&
    identity.orders.get(orderNo)?.member_id === identity.verifiedMemberId;
}

function scopeError(action: Action, args: JsonObject, context: ActionContext): JsonObject | undefined {
  const identity = context.identity;
  if (!identity || action.name === "API_35") return;
  if (identity.stopped) return { error: "IDENTITY_CHECK_STOPPED", instruction: "추가 탐색을 중단하고 정식 본인확인 담당자에게 이관하세요." };
  const supplied = context.customerText ?? "";
  if (action.name === "API_12" || action.name === "API_13") {
    const claim = args.member_id ?? args.name;
    if (typeof claim !== "string" || !supplied.includes(claim)) return { error: "CUSTOMER_IDENTIFIER_REQUIRED" };
    return;
  }
  if (action.name === "API_07") {
    if (typeof args.order_no !== "string" || !supplied.includes(args.order_no)) return { error: "CUSTOMER_ORDER_REQUIRED" };
    return;
  }
  if (["API_01", "API_02", "API_20", "API_21"].includes(action.name)) return;
  if (!identity.verifiedMemberId) return { error: "IDENTITY_REQUIRED", instruction: "고객이 직접 성함과 연락처 뒷자리 4자리를 제시하면 API_12 또는 API_13으로 대조하세요. 저장정보는 읽지 마세요." };
  if (args.member_id !== undefined && args.member_id !== identity.verifiedMemberId) return { error: "MEMBER_MISMATCH" };
  const orderNo = args.order_no ?? (isObject(args.body) ? args.body.order_no : undefined);
  if (orderNo !== undefined && !ownedOrder(identity, orderNo)) return { error: "ORDER_OWNERSHIP_REQUIRED" };
  if (args.shipment_id !== undefined) {
    const shipment = typeof args.shipment_id === "string" ? identity.shipments.get(args.shipment_id) : undefined;
    if (!shipment || !ownedOrder(identity, shipment.order_no)) return { error: "SHIPMENT_OWNERSHIP_REQUIRED", instruction: "본인 주문을 API_07로 확인한 뒤 API_11로 해당 배송 건을 확인하세요." };
  }
  if (args.approval_no !== undefined && ![...identity.orders.values()].some(
    (order) => ownedOrder(identity, order.order_no) && Array.isArray(order.payment_refs) && order.payment_refs.includes(args.approval_no),
  )) return { error: "PAYMENT_OWNERSHIP_REQUIRED" };
  if (args.lot_id !== undefined && ![...identity.shipments.values()].some(
    (shipment) => ownedOrder(identity, shipment.order_no) && Array.isArray(shipment.items) &&
      shipment.items.some((item: unknown) => isObject(item) && item.lot_id === args.lot_id),
  )) return { error: "LOT_SCOPE_REQUIRED" };
  if (["API_09", "API_14", "API_19", "API_40"].includes(action.name)) {
    return { error: "UNVERIFIED_SCOPE", instruction: "계정 귀속을 확인할 수 없는 범위는 담당자에게 확인하세요." };
  }
}

export async function executeAction(
  action: Action, args: unknown, context: ActionContext,
): Promise<JsonObject> {
  if (!isObject(args) || !matchesSchema(args, action.parameters)) {
    return { error: "INVALID_ARGUMENTS", instruction: "스키마의 필수값과 타입을 확인하세요." };
  }
  if (!context.testCaseId) return { error: "MISSING_TEST_CASE_ID", instruction: "고객에게 TC ID를 확인하세요." };
  if ([...action.pathKeys, ...action.queryKeys].some((key) => args[key] === context.testCaseId) ||
      (isObject(args.body) && args.body.order_no === context.testCaseId)) {
    return { error: "INVALID_TARGET", instruction: "TC ID는 주문·회원 식별자가 아닙니다. 고객에게 대상 식별자 하나만 확인하세요." };
  }
  if (context.readOnly && action.method === "POST") return { error: "READ_ONLY_TEST_MODE" };
  if (action.method === "POST" && action.path !== "/api/escalations" && !context.hasKnowledge) {
    return { error: "POLICY_UNAVAILABLE", instruction: "정책 근거가 없어 접수할 수 없습니다. 담당자 확인이 필요합니다." };
  }
  const denied = scopeError(action, args, context);
  if (denied) return denied;
  const base = process.env.AITOP_API_BASE ?? action.baseUrl;
  const token = process.env.AITOP_API_TOKEN;
  if (!token) return { error: "ACTION_API_NOT_CONFIGURED" };
  const path = action.pathKeys.reduce(
    (current, key) => current.replace(`{${key}}`, encodeURIComponent(String(args[key]))),
    action.path,
  );
  const url = new URL(`${base.replace(/\/$/, "")}${path}`);
  for (const key of action.queryKeys) {
    if (args[key] !== undefined) url.searchParams.set(key, String(args[key]));
  }
  const response = await fetch(url, {
    method: action.method,
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Aitop100-Test-Case-Id": context.testCaseId,
      "Content-Type": "application/json",
    },
    ...(action.method === "POST" ? { body: JSON.stringify(args.body ?? {}) } : {}),
    signal: AbortSignal.any([context.signal, AbortSignal.timeout(5_000)]),
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return { status: response.status, error: "INVALID_API_RESPONSE" };
    }
  }
  const identity = context.identity;
  if (response.ok && identity && (action.name === "API_12" || action.name === "API_13")) {
    const records = (Array.isArray(data) ? data : [data]).filter(isObject);
    const supplied = context.customerText ?? "";
    const phones = [...supplied.matchAll(/\b0\d{1,2}[- ]\d{3,4}[- ]\d{4}\b/g)].map((match) => match[0]);
    const withoutPhones = phones.reduce((text, phone) => text.replaceAll(phone, ""), supplied);
    const suffixes = [...phones.map((phone) => phone.replaceAll(/[^0-9]/g, "").slice(-4)),
      ...[...withoutPhones.matchAll(/\b\d{4}\b/g)].map((match) => match[0])];
    const matched = records.filter((member) => typeof member.name === "string" && supplied.includes(member.name) &&
      typeof member.phone === "string" && suffixes.includes(member.phone.replaceAll(/[^0-9]/g, "").slice(-4)) &&
      (args.member_id === undefined || args.member_id === member.member_id));
    const member = matched.length === 1 ? matched[0] : undefined;
    if (member && typeof member.member_id === "string") {
      if (identity.verifiedMemberId && identity.verifiedMemberId !== member.member_id) {
        identity.stopped = true;
        return { error: "IDENTITY_SWITCH_BLOCKED" };
      }
      identity.verifiedMemberId = member.member_id;
      return { status: response.status, ok: true, data: {
        verified_member_id: member.member_id, verification: "CUSTOMER_DETAILS_MATCHED",
        member_type: member.member_type, grade: member.grade,
      }, instruction: "고객 제시 정보 대조 완료. 계정 인증과는 별개입니다. 대상 주문 API_07의 귀속을 대조하세요. 저장 개인정보는 안내하지 마세요." };
    }
    identity.failedAttempts++;
    if (identity.failedAttempts >= 3) identity.stopped = true;
    return { error: identity.stopped ? "IDENTITY_CHECK_STOPPED" : "IDENTITY_NOT_VERIFIED",
      instruction: "성함과 연락처 뒷자리 4자리를 고객이 직접 제시하도록 요청하세요. 일치 여부나 저장값을 읽지 마세요." };
  }
  if (action.name === "API_07" && isObject(data)) {
    // Stored recipient details are not needed to establish order ownership.
    const { recipient_name, shipping_address, ...order } = data;
    if (response.ok && identity && typeof args.order_no === "string") {
      identity.orders.set(args.order_no, order);
      if (!identity.verifiedMemberId) return { status: response.status, ok: true,
        data: { ownership: "UNVERIFIED" }, instruction: "주문 상태·회원ID를 공개하지 말고 고객의 성함과 연락처 뒷자리로 API_12/API_13 대조를 먼저 하세요." };
      if (order.member_id !== identity.verifiedMemberId) return { status: response.status, ok: true,
        data: { ownership: "MISMATCH" }, instruction: "타 계정 주문입니다. 배송·부분주소 공개 및 처리를 중단하고 즉시 API_35 LANE2_HANDOFF로 개인정보 확인 요청을 접수하세요." };
    }
    return {
      status: response.status, ok: response.ok, data: order,
      instruction: "대화에서 대조된 회원ID와 주문 귀속을 확인한 결과입니다. 계정 인증과는 별개입니다. 저장된 수령인·주소는 공개하지 않습니다.",
    };
  }
  if (response.ok && identity && action.name === "API_11" && Array.isArray(data)) {
    for (const shipment of data) if (isObject(shipment) && typeof shipment.shipment_id === "string") {
      identity.shipments.set(shipment.shipment_id, shipment);
    }
    return { status: response.status, ok: true, data: data.map((shipment: unknown) => {
      if (!isObject(shipment)) return shipment;
      const { delivered_location, ...safe } = shipment;
      return safe;
    }) };
  }
  if (response.ok && identity && action.name === "API_06" && Array.isArray(data)) {
    return { status: response.status, ok: true, data: { report_count: data.length,
      reports: data.filter(isObject).map((ticket) => ({ lot_id: ticket.lot_id, created_at: ticket.created_at })) } };
  }
  if (response.ok && identity && action.name === "API_08" && Array.isArray(data)) {
    return { status: response.status, ok: true, data: data.filter(isObject).map((order) => {
      const { recipient_name, shipping_address, ...safe } = order;
      return safe;
    }) };
  }
  return { status: response.status, ok: response.ok, data };
}
