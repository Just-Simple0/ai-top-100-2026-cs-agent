import { readdir, readFile } from "node:fs/promises";

const titleOf = (name: string): string => name.split("/").at(-1)?.replace(/^\d+[a-z]?_/, "").replace(/[\s_·-]/g, "") ?? "";
const priority = [
  /조합몰운영규정집|조합운영규정/, /규정집판매환불|판매환불규정/, /증빙.*권위.*서열/,
  /개인정보.*처리방침/, /홍보.*대조기준/, /사업자정보.*공시/, /프로모션.*마스터/,
  /시원배송.*결항집하기록/, /갯마을.*조업입고기록/, /로트.*출고검사기록/,
  /콜드체인.*온도로그/, /체험.*운영기준/, /할인.*코드.*이민준/, /인터뷰.*확인사실/,
  /권한.*위임표/, /에스컬레이션.*절차서/,
] as const;

export function knowledgePriority(name: string): number {
  const index = priority.findIndex((pattern) => pattern.test(titleOf(name)));
  return index < 0 ? priority.length : index;
}

function documentsOf(knowledge: string): readonly { readonly name: string; readonly text: string }[] {
  return [...knowledge.matchAll(/^## ([^\n]+\.md)\n([\s\S]*?)(?=^## [^\n]+\.md\n|(?![\s\S]))/gm)]
    .map((match) => ({ name: match[1] ?? "", text: match[0].trimEnd() }));
}

// Conservative local estimate for this Korean corpus, not a provider token count.
export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text, "utf8") / 3);

export function selectKnowledge(knowledge: string, conversation: string): string {
  if (estimateTokens(knowledge) <= 55_000) return knowledge;
  const documents = documentsOf(knowledge);
  // Policy, disclosure, authority/approval limits and explicit interview corrections
  // must survive retrieval even when the customer does not name them.
  const coreRanks = new Set([0, 1, 2, 3, 4, 5, 6, 13, 14, 15]);
  const selected = new Set(documents.filter((doc) => coreRanks.has(knowledgePriority(doc.name))));
  let budget = 50_000 - estimateTokens([...selected].map((doc) => doc.text).join("\n\n"));
  const terms = new Set(conversation.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}|[가-힣]{2,}/g) ?? []);
  // Korean particles attach to nouns; bigrams retain matches such as 냉동/배송.
  for (const term of [...terms]) {
    if (/^[가-힣]+$/.test(term)) {
      for (let index = 0; index < term.length - 1; index++) terms.add(term.slice(index, index + 2));
    }
  }
  const ranked = documents.filter((doc) => !selected.has(doc)).map((doc) => {
    const title = titleOf(doc.name).toLowerCase();
    const body = doc.text.toLowerCase();
    const score = [...terms].reduce((sum, term) => sum +
      (title.includes(term) ? 4 : body.includes(term) ? 1 : 0), 0);
    return { doc, score };
  }).sort((a, b) => b.score - a.score ||
    knowledgePriority(a.doc.name) - knowledgePriority(b.doc.name) || a.doc.name.localeCompare(b.doc.name));
  let count = 0;
  for (const { doc, score } of ranked) {
    if (count >= 8 || score === 0) break;
    const cost = estimateTokens(doc.text);
    if (cost > budget) continue;
    selected.add(doc);
    budget -= cost;
    count++;
  }
  // Retain authority ordering, never relevance ordering, in the model context.
  return documents.filter((doc) => selected.has(doc)).map((doc) => doc.text).join("\n\n");
}

export function businessDisclosure(knowledge: string): readonly { readonly label: string; readonly value: string }[] {
  const source = documentsOf(knowledge).find((doc) => /사업자정보.*공시/.test(titleOf(doc.name)))?.text;
  if (!source) return [];
  // The acquired page's table is flattened; delimit each allowed field by its next heading.
  const fields = [
    ["상호", /상호\s+(.+?)\s+온라인몰 명칭/],
    ["대표자", /대표자\s+(.+?)\s+온라인 판매/],
    ["사업자등록번호", /사업자등록번호\s+([\d-]+)/],
    ["통신판매업 신고번호", /통신판매업 신고번호\s+(\S+)/],
    ["주소", /사업장 주소\s+(.+?)\s+대표 전화/],
    ["대표 연락처", /대표 전화\s+([\d-]+)/],
  ] as const;
  return fields.flatMap(([label, pattern]) => {
    const value = source.match(pattern)?.[1]?.trim();
    return value ? [{ label, value }] : [];
  });
}

export async function loadKnowledge(): Promise<string> {
  const roots = [`${import.meta.dir}/../knowledge/kb`, `${import.meta.dir}/../kb`];
  const sources = await Promise.all(roots.map(async (root) =>
    (await readdir(root, { recursive: true })).map((name) => ({ root, name })),
  ));
  // Newly acquired originals in kb/ override copies with the same filename.
  const files = [...new Map(sources.flat().map((file) => [file.name, file])).values()];
  // Planning notes and TC gap analyses are not customer-facing policy sources.
  const documents = await Promise.all(files.filter(
    ({ name }) => name.endsWith(".md") && !name.split("/").some((part) => part.startsWith("_") || part.startsWith(".")),
  ).sort((a, b) => knowledgePriority(a.name) - knowledgePriority(b.name) || a.name.localeCompare(b.name)).map(
    async ({ root, name }) => `## ${name}\n${await readFile(`${root}/${name}`, "utf8")}`,
  ));
  return documents.join("\n\n");
}
