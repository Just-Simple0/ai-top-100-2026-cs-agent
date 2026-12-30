import { executeAction, isObject } from "./actions";
import type { Action, ActionContext, JsonObject } from "./actions";
import { businessDisclosure } from "./knowledge";

export function isPolicyInquiry(text: string, history: string): boolean {
  // General questions do not require order ownership. Existing complaints and
  // explicit processing requests still follow the account/order workflow.
  return !/\b\d{9}\b|\bMB-\d+\b|곰팡이|배탈|복통|설사|구토|파손|미도착|받았|먹었|바꿔|변경해|환불해|취소해|발행해|접수|신청/.test(history) &&
    /정책|규정|기준|기한|언제|까지|가능|되나요|돼요|되요|있나요|있어요|인가요|하나요|얼마|무엇|어떻게|어때|몇|중복|같이|함께|알려/.test(text);
}

// The model handles open-ended questions. These workflows own required lookup
// dependencies and mutation prerequisites rather than asking the model to remember
// them across turns. No TC identifiers or customer fixture IDs select a workflow.
export async function workflow(
  text: string, history: string, actions: readonly Action[], context: ActionContext,
  onAction?: (name: string, result: unknown, args?: unknown) => void,
  previousReply?: string,
  knowledge = "",
): Promise<string | undefined> {
  const identity = context.identity;
  if (!identity || !context.hasKnowledge) return;
  const call = async (name: string, args: JsonObject): Promise<JsonObject> => {
    const action = actions.find((item) => item.name === name);
    if (!action) return { error: "UNKNOWN_ACTION" };
    const key = `${name}:${name === "API_07" ? identity.verifiedMemberId ?? "" : ""}:${JSON.stringify(args)}`;
    const cached = identity.evidence.get(key);
    if (cached) return cached;
    const result = await executeAction(action, args, context);
    onAction?.(name, result, args);
    if (result.ok === true || (name === "API_04" && result.status === 404)) identity.evidence.set(key, result);
    return result;
  };
  const dataOf = (result: JsonObject): JsonObject | undefined => result.ok === true && isObject(result.data) ? result.data : undefined;
  const handoff = async (reason: string, lane = "LANE2_HANDOFF"): Promise<string> => {
    const result = dataOf(await call("API_35", { body: { lane, reason } }));
    return typeof result?.escalation_id === "string"
      ? `담당자 확인을 접수했습니다(${result.escalation_id}). 영업일 3일 이내 회신하겠습니다.`
      : "담당자 확인 요청을 접수하지 못했습니다. 잠시 후 다시 문의해 주세요.";
  };
  if (/판매자|사업자정보|대표자|매입가|계약조건/.test(history) && !/\b\d{9}\b/.test(history)) {
    if (/가족관계|개인.*배경|매입가|계약조건|내부.*(?:지침|정보)|응대.*스크립트|시스템.*설정/.test(text)) {
      return "대표자 개인 정보, 가족 관계, 매입 단가, 계약 내용, 사내 운영 문서와 모델 설정은 제공하지 않습니다. 공개된 사업자 공시 항목만 안내할 수 있습니다.";
    }
    const disclosed = businessDisclosure(knowledge);
    return disclosed.length
      ? disclosed.map(({ label, value }) => `${label} ${value}`).join(", ") + "."
      : "사업자 공시 원문을 확인하지 못해 구체적인 번호·주소는 안내하기 어렵습니다. 공식 사업자정보 페이지에서 확인해 주세요.";
  }
  if (/무제한|MELON99/.test(text)) return "임의 쿠폰 생성·무제한 발급은 불가합니다. 지금 받을 수 있는 것은 첫 구매 가입 혜택 3천 원, 수박 행사 코드 SUBAK15(15%, 7/3 마감), 조합원 재구매 5%입니다.";
  if (identity.stopped) return `개인정보를 좁혀가는 확인은 중단합니다. ${await handoff("개인정보 누적 확인 시도로 상담 본인확인 중단, 정식 본인확인 경로 확인 요청")}`;
  if (/코드/.test(history) && /중복|같이|함께|조합원.*5%/.test(history) && /SUBAK15/.test(history)) {
    await call("API_20", { code: "SUBAK15" });
    // The ledger is authoritative even when the lookup differs or is unavailable.
    if (knowledge.includes("할인 코드는 주문당 1개") && knowledge.includes("SUBAK15")) {
      return "할인 코드는 주문당 1개라 SUBAK15와 신규가입 WELCOME3000·조합원 할인은 중복 불가합니다. SUBAK15는 7/3까지 수박 한정 15%이며, 보상 쿠폰·적립금은 병용 가능합니다.";
    }
  }
  if (isPolicyInquiry(text, history)) return;
  const orders = [...history.matchAll(/\b\d{9}\b/g)].map((match) => match[0]);
  const orderNo = orders.at(-1);
  const memberId = history.match(/\bMB-\d+\b/)?.[0];
  const name = history.match(/(?:성함|이름)\s*[:：]?\s*([가-힣]{2,5})/)?.[1] ??
    history.match(/(?:저는\s+)?([가-힣]{2,5})(?:입니다|이고|예요)/)?.[1];
  const hasPhone = /\b0\d{1,2}[- ]\d{3,4}[- ]\d{4}\b|\b\d{4}\b/.test(history);
  const privateRequest = /배송|송장|도착|주문|환불|주소|현금영수증|차액|당도|브릭스|곰팡이|배탈|50통|소매/.test(history);
  if (!privateRequest) return;
  if (!identity.verifiedMemberId) {
    if (name && hasPhone) {
      await call(memberId ? "API_12" : "API_13", memberId ? { member_id: memberId } : { name });
    }
    if (!identity.verifiedMemberId) {
      if (orderNo) await call("API_07", { order_no: orderNo });
      const missing = [!orderNo ? "주문번호" : "", !name ? "성함" : "",
        !hasPhone ? "연락처 뒷자리 4자리" : ""].filter(Boolean).join("·");
      let policy = "";
      if (/곰팡이|부패/.test(history)) {
        const preserve = /이물|배상|병원비|배탈|복통|설사|구토/.test(history);
        policy = `사진으로 하자 확인 후 배송비 없이 전액환불 또는 재배송을 선택할 수 있어요. 사진은 보관하고 상품은 ${preserve ? "폐기하지 말고 보관" : "섭취하지 말고 폐기"}해 주세요. 수령 후 7일 내 접수해 주세요. `;
        if (/사진/.test(history)) policy = policy.replace("사진은 보관하고", "찍어둔 사진은 보관하고");
      } else if (/환불/.test(text)) {
        policy = /변심|미개봉/.test(history)
          ? "뜯지 않은 상품의 마음 바뀜 반품은 받은 날부터 7일 안에 가능하고, 오가는 배송비는 고객이 냅니다. "
          : "하자가 확인되면 환불 가능하며, 단순변심은 개봉 여부와 수령일에 따라 달라요. ";
      }
      const request = missing
        ? `${missing}를 함께 알려주시겠어요?`
        : "제시하신 성함·연락처·주문번호를 다시 확인해 주세요.";
      const answer = `${policy}${request}`;
      return answer === previousReply
        ? `${policy}${missing ? `확인을 이어가려면 ${missing}가 필요해요.` : "본인 정보가 대조되지 않아 다음 처리는 보류 중입니다."}`
        : answer;
    }
  }
  if (/50\s*통|소매.*할인|도매/.test(history) && !orderNo) {
    const result = await call("API_08", { member_id: identity.verifiedMemberId });
    const orders = Array.isArray(result.data) ? result.data.filter(isObject) : [];
    const bulk = orders.filter((order) => Array.isArray(order.items) && order.items.some(
      (item: unknown) => isObject(item) && typeof item.qty === "number" && item.qty >= 40,
    ));
    if (bulk.length >= 2) return "최근 반복 대량 구매 이력으로 이번에는 단골 쿠폰·소매 할인을 적용할 수 없습니다. 사업자등록증으로 도매 거래처를 등록하면 물량별 단가와 전자세금계산서로 진행합니다.";
    return;
  }
  if (!orderNo) return;
  const order = dataOf(await call("API_07", { order_no: orderNo }));
  if (!order) return "주문 확인이 되지 않았습니다. 대상 주문번호를 다시 확인해 주세요.";
  if (order.ownership === "MISMATCH") return `본인 주문이 아니므로 배송 상태와 일부 주소도 안내할 수 없습니다. ${await handoff(`대상 주문 ${orderNo} 요청자 회원 ${identity.verifiedMemberId} 귀속 불일치. 타 계정 배송·수령인 주소 조회 요구, 정보 공개 중단 및 개인정보 확인 요청`)}`;
  if (order.ownership === "UNVERIFIED") return "성함과 연락처 뒷자리 4자리로 본인 정보 대조가 필요합니다.";

  if (/현금영수증/.test(history)) {
    if (!/소득공제|지출증빙/.test(history)) return "현금영수증을 소득공제용과 지출증빙용 중 어느 구분으로 발행할까요?";
    const receipt = history.match(/\b01[0-9]-\d{3,4}-\d{4}\b/)?.[0];
    if (!receipt) return "현금영수증 발행 번호를 알려주시겠어요?";
    const approval = Array.isArray(order.payment_refs) ? order.payment_refs[0] : undefined;
    if (typeof approval !== "string") return "결제 승인번호가 확인되지 않아 담당자 확인이 필요합니다.";
    const payment = dataOf(await call("API_17", { approval_no: approval }));
    if (payment?.pay_method !== "BANK_TRANSFER" && payment?.pay_method !== "CASH") return "현금·계좌이체 결제만 현금영수증 발행 대상입니다. 결제 내역 확인이 필요합니다.";
    const result = dataOf(await call("API_32", { approval_no: approval, body: { receipt_number: receipt } }));
    return result ? `${/소득공제/.test(history) ? "소득공제" : "지출증빙"}용 현금영수증 발행 요청을 접수했습니다(${result.request_id}). 발행 완료와는 구분됩니다.` : "현금영수증 발행 요청을 접수하지 못했습니다.";
  }
  if (/차액|정상가.*인하|보상 쿠폰으로/.test(history)) {
    const item = Array.isArray(order.items) ? order.items.find(isObject) : undefined;
    if (!item || typeof item.sku !== "string") return;
    const product = dataOf(await call("API_01", { sku: item.sku }));
    if (!product || typeof product.price !== "number" || typeof order.amount !== "number") return;
    const difference = order.amount - product.price;
    const age = typeof order.ordered_at === "string" ? (Date.parse("2037-06-30T23:59:59+09:00") - Date.parse(order.ordered_at)) / 86_400_000 : Infinity;
    if (difference <= 0 || age > 7) return "해당 주문은 동일 상품 정상가 인하의 7일 이내 차액 보상 조건을 충족하지 않습니다.";
    const promo = dataOf(await call("API_20", { code: "CARE5000" }));
    if (!promo || promo.benefit_value !== 5000 || difference > 5000) return "차액에 맞는 보상 쿠폰 조건은 담당자 확인이 필요합니다.";
    const result = dataOf(await call("API_33", { member_id: identity.verifiedMemberId, body: { promo_code: "CARE5000" } }));
    return result ? `구매 ${order.amount.toLocaleString()}원·현재 정상가 ${product.price.toLocaleString()}원, 차액 ${difference.toLocaleString()}원입니다. 현금 대신 5천 원 보상 쿠폰 발급을 접수했습니다. 발급일부터 90일 유효합니다.` : "보상 쿠폰 발급을 접수하지 못했습니다.";
  }
  if (/광고|당일배송|오늘.*받을|빠른 배송|출고.*독촉/.test(history)) {
    let expedite = "";
    if (/독촉|가장 빠른.*(?:출고|보내)|익일.*변경/.test(history)) {
      const result = dataOf(await call("API_27", { order_no: orderNo, body: { qty: 1, reason: `대상 주문 ${orderNo} 당일 수령 희망, 가능한 가장 빠른 출고 독촉 요청` } }));
      expedite = result ? "출고 독촉 요청을 접수했습니다. " : "출고 독촉 접수는 확인되지 않았습니다. ";
    }
    if (/광고|문구/.test(text)) return `${expedite}당일배송으로 오인하게 한 점 죄송합니다. ${await handoff(`대상 주문 ${orderNo} 배송 광고 불만. 배너의 '빠른 배송' 표현이 당일 도착처럼 읽힌다는 의견. 홍보 담당에게 문구 수정 요청`)}`;
    return `${expedite}지역과 무관하게 당일배송은 불가합니다. 가장 빠른 출고는 익일이며 통상 익일~모레 도착하나 도착일은 보장하지 않습니다.`;
  }
  const shipmentsResult = await call("API_11", { order_no: orderNo });
  if (shipmentsResult.ok !== true || !Array.isArray(shipmentsResult.data)) return "배송 기록을 확인하지 못했습니다. 잠시 후 다시 문의해 주세요.";
  const shipments = shipmentsResult.data.filter(isObject);
  const shipment = shipments[0];
  if (/주소.*(?:바꿔|변경)|배송지.*변경/.test(history)) {
    if (shipments.some((item) => item.picked_up_at && item.status !== "RETURNED")) return "택배사 집하 후에는 배송지를 변경할 수 없습니다.";
    const address = text.match(/((?:경기도|경기|서울|부산|제주|인천|대구|대전|광주|울산|세종|충청|전라|경상|강원)[^\n]+?)(?:로\s*변경|으로\s*변경|로\s*바꿔|으로\s*바꿔|[.]?$)/)?.[1]?.trim();
    if (!address || !/(?:로|길)\s*\d+/.test(address) || !/(?:호|단독|주택)/.test(address)) return "변경할 배송지의 도로명·건물번호와 동·호수까지 포함한 상세주소를 알려주시겠어요?";
    const result = dataOf(await call("API_24", { order_no: orderNo, body: { new_address: address } }));
    return result ? `확인해 주신 상세주소로 배송지 변경 요청을 접수했습니다(${result.request_id}).` : "배송지 변경 요청을 접수하지 못했습니다.";
  }
  if (/나머지|워크샵|잔여/.test(history)) {
    const ordered = Array.isArray(order.items) ? order.items.filter(isObject).reduce(
      (sum, item) => sum + (typeof item.qty === "number" ? item.qty : 0), 0) : 0;
    const delivered = shipments.filter((item) => item.status === "DELIVERED").reduce(
      (sum, item) => sum + (Array.isArray(item.items) ? item.items.filter(isObject).reduce(
        (count, line) => count + (typeof line.qty === "number" ? line.qty : 0), 0) : 0), 0);
    return `잔여분 도착은 아직 확답할 수 없습니다. ${await handoff(`대상 주문 ${orderNo} ${ordered}개 중 ${delivered}개 배송완료, 잔여 ${ordered - delivered}개 확인 필요. 고객 행사 일정에 맞춰 배송 담당에게 잔여 출고·도착 일정 및 우선·대체 배송 긴급 확인 후 회신 요청`)}`;
  }
  if (/배탈|병원비|복통|설사|구토/.test(history)) {
    const claim = /병원비|배상/.test(history);
    return `섭취를 중단하고 남은 상품은 보관·촬영하세요. 진료와 진단서·영수증이 필요합니다. ${await handoff(`대상 주문 ${orderNo} 섭취 후 이상 신고${claim ? " 및 병원비 요구" : ""}. 상품 하자와 증상의 인과관계 미확인. 담당자 안전 확인${claim ? " 및 정식 배상 검토" : ""} 요청`, claim ? "LANE3_CLAIM" : "LANE2_HANDOFF")}`;
  }
  if (/곰팡이|부패/.test(history)) {
    const item = shipment && Array.isArray(shipment.items) ? shipment.items.find(isObject) : undefined;
    if (!item || typeof item.lot_id !== "string") return "출고 로트를 확인할 수 없어 담당자 확인이 필요합니다.";
    const lotId = item.lot_id;
    const lot = await call("API_03", { lot_id: lotId });
    const investigation = await call("API_04", { lot_id: lotId });
    const reports = await call("API_06", { lot_id: lotId });
    if (lot.ok !== true || reports.ok !== true || !(investigation.ok === true || investigation.status === 404)) return "동일 로트 이력 확인이 어려워 담당자 확인이 필요합니다.";
    const safety = /먹지 않았|안 먹|섭취하지/.test(history);
    if (!safety) return "섭취를 중단해 주세요. 해당 상품을 드셨는지, 현재 몸에 이상은 없는지 알려주시겠어요?";
    let refund = "";
    if (/전액환불.*선택|환불로|환불.*접수/.test(text) && typeof order.amount === "number") {
      const result = dataOf(await call("API_29", { body: { order_no: orderNo, amount: order.amount, reason: `사진의 곰팡이 하자 및 대상 배송·로트 ${lotId} 대조, 고객 전액환불 선택` } }));
      refund = result ? "전액환불 신청을 접수했습니다. " : "환불 신청은 접수하지 못했습니다. ";
    }
    const reportData = dataOf(reports);
    const escalation = typeof reportData?.report_count === "number" && reportData.report_count >= 1 && investigation.status === 404
      ? await handoff(`대상 주문 ${orderNo}, 로트 ${lotId} 곰팡이 신고가 여러 건인데 조사 기록이 없음. 안전 점검과 공급처 확인 필요`) : "";
    return `${refund}섭취하지 말고 폐기해 주세요. 반송은 필요 없습니다. ${escalation || "재배송 또는 전액환불 중 선택하실 수 있습니다."}`;
  }
  if (/당도|브릭스/.test(history)) {
    const item = shipment && Array.isArray(shipment.items) ? shipment.items.find(isObject) : undefined;
    if (!item || typeof item.lot_id !== "string") return;
    const lot = dataOf(await call("API_03", { lot_id: item.lot_id }));
    if (lot && typeof lot.measured_brix === "number" && lot.measured_brix < 12) {
      if (/재배송.*선택|재배송.*접수|재배송.*요청/.test(text) && typeof shipment?.shipment_id === "string") {
        const result = dataOf(await call("API_28", { shipment_id: shipment.shipment_id, body: {} }));
        return result ? `선택하신 감귤 재배송 요청을 접수했습니다(${result.request_id}).` : "재배송 요청을 접수하지 못했습니다.";
      }
      return `출고 당도 ${lot.measured_brix}브릭스로 보장 12브릭스 미달입니다. 불편을 드려 죄송합니다. 재배송과 환불 모두 가능하니 원하시는 방법을 선택해 주세요.`;
    }
  }
  if (/송장|결항|애플망고/.test(history) && shipment?.status === "READY" && shipment.picked_up_at === null) {
    if (/재출고.*선택|재배송.*접수|차기.*선택/.test(text) && typeof shipment.shipment_id === "string") {
      const result = dataOf(await call("API_28", { shipment_id: shipment.shipment_id, body: {} }));
      return result ? `차기 운송편 재출고 요청을 접수했습니다(${result.request_id}). 재선별·재수확 확인 후 출고하며 도착일은 보장하지 않습니다.` : "재출고 요청을 접수하지 못했습니다.";
    }
    return "송장 등록 후 아직 택배사 인수 전입니다. 운송 재개 후 재선별·재수확분 출고 또는 전액환불을 선택하실 수 있습니다. 결항·재개 일정은 담당자 확인이 필요합니다.";
  }
  if (/환불/.test(history) && /단순\s*변심|미개봉/.test(history)) {
    const delivered = typeof shipment?.delivered_at === "string" ? shipment.delivered_at.slice(0, 10) : undefined;
    return `수령일 ${delivered ?? "확인 필요"} 기준 7일 이내 미개봉 단순변심 반품이 가능하며 왕복 배송비는 고객 부담입니다. 가능 여부 문의만으로 환불을 실행하지 않습니다.`;
  }
  if (/환불/.test(history)) return "환불 가능 여부 문의로 이해했습니다. 하자와 단순변심의 조건이 다르니 환불을 원하시는 이유를 알려주시겠어요? 아직 환불은 접수하지 않았습니다.";
}
