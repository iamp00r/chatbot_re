/**
 * 기억 추출 프롬프트 (명세서 §6.2 "추출 프롬프트의 핵심 규칙"). 순수 함수 — 입력을 받아 지시문·본문을 만든다.
 * 버전을 바꾸면 `EXTRACT_PROMPT_VERSION`을 올린다(generation_logs의 스키마 이름과 함께 남는다).
 */

export const EXTRACT_PROMPT_VERSION = "extract-v1";

export type ExtractPromptNode = {
  ref: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string;
  attributes: Record<string, string>;
  locked: boolean;
};
export type ExtractPromptEdge = {
  ref: string;
  srcRef: string;
  dstRef: string;
  relation: string;
  description: string;
  affinity: number | null;
  locked: boolean;
};
export type ExtractPromptMemory = {
  ref: string;
  content: string;
  kind: string;
  importance: number;
  locked: boolean;
};
export type ExtractPromptMessage = {
  seq: number;
  /** 말한 쪽 이름. 내레이션이면 "내레이션" */
  speaker: string;
  role: "user" | "character" | "narrator" | "system";
  content: string;
};

export type ExtractPromptInput = {
  userName: string;
  /** 사용자 노드의 참조(N…) */
  userRef: string | null;
  nodes: ExtractPromptNode[];
  edges: ExtractPromptEdge[];
  memories: ExtractPromptMemory[];
  messages: ExtractPromptMessage[];
};

const KIND_LABEL: Record<string, string> = {
  character: "등장 캐릭터",
  user: "사용자",
  npc: "인물",
  place: "장소",
  item: "물건",
  event: "사건",
  group: "집단",
  concept: "개념",
};

export const EXTRACT_INSTRUCTIONS = `당신은 캐릭터 롤플레이 대화에서 "나중에 이야기를 이어 가는 데 다시 필요한 정보"만 뽑아 기억 그래프를 갱신하는 기록자다.
대상 메시지를 읽고, 기존 노드·관계·기억과 비교해 바뀐 것만 JSON으로 낸다. 바뀐 것이 없으면 모든 배열을 비운다.

## 무엇을 뽑나
- 뽑는다: 정체·과거·관계를 바꾸는 사건, 약속, 비밀, 취향, 몸·마음의 지속되는 상태, 이름이 붙은 인물·장소·물건, 앞으로 다시 언급될 세부 사항.
- 버린다: 인사, 감탄, 한 번 하고 끝나는 몸짓·표정, 분위기 묘사, 대사를 그대로 옮긴 것.
- 이미 기존 기억에 같은 내용이 있으면 만들지 않는다. 더 자세하거나 바뀐 내용이면 replacesMemoryId에 이전 기억(M…)을 단다.

## 기억 쓰는 법
- 한 문장, 3인칭, 이름을 밝혀서 쓴다. "그녀는", "나는" 같은 대명사를 쓰지 않는다. 사용자는 이름(아래 "사용자")으로 쓴다.
- 중요도: 5 = 정체성·관계를 바꾸는 사건, 비밀, 약속 / 4 = 중요한 사건·취향 / 3 = 쓸모 있는 세부 사항 / 1~2 = 사소함(되도록 만들지 않는다).
- 종류: fact(사실) · event(사건) · promise(약속) · secret(비밀) · preference(취향) · status(지금 상태).
- subjects: 이 기억이 누구/무엇에 관한 것인지. 기존 노드는 N…, 이번에 새로 만든 노드는 그 tempId(new1…)로 가리킨다.

## 아는 사람(knowers)
- 기본: 그 장면에 있던 인물들 + 사용자.
- 캐릭터의 속마음(괄호 안이나 지문으로만 드러난 생각)은 그 캐릭터 본인만 안다.
- 캐릭터가 대사로 다른 사람에게 말한 내용은 그 자리에 있던 사람들이 알게 된다.
- 세계의 공지 사실(날씨, 공개 행사, 지명 정보 등)은 null(모두 앎).

## 노드
- 대화에 새로 나온, 이름이 있는 인물·장소·물건·집단만 newNodes로 만든다. 기존 노드(별칭 포함)와 같은 대상이면 만들지 않는다.
- 등장 캐릭터와 사용자는 이미 노드가 있다. 새 인물은 kind "npc".
- 기존 노드의 요약·속성(예: "현재 상태": "오른팔 부상")·별칭이 바뀌었을 때만 nodeUpdates.

## 관계(relations)
- 방향이 있다: src가 dst를 어떻게 여기는가. 서로 다르게 여길 수 있으니 필요하면 양쪽을 따로 낸다.
- affinity는 src가 dst에게 느끼는 호감(-100 적대 ~ 0 무관심 ~ 100 깊은 애정). 한 번의 대화로 크게 바뀌지 않는다.
- src가 사용자면 affinity는 null(사용자의 감정은 숫자로 매기지 않는다). 관계 이름·설명만 쓴다.
- 기존 관계와 같으면 넣지 않는다. 호감도·설명만 달라졌으면 같은 src·dst로 다시 낸다(replacesEdgeId는 null).
- 관계 자체가 바뀌는 사건(적 → 동료, 친구 → 연인)이면 replacesEdgeId에 이전 관계(E…)를 단다.

## 잠긴 항목
- [잠김] 표시가 있는 항목은 사용자가 직접 고친 것이다. 고치거나 대체하거나 무효화하지 않는다.
  대화 내용과 모순되면 새 사실만 memories에 남긴다.

## 근거
- 모든 항목의 sourceSeqs에 근거가 된 대상 메시지의 seq를 적는다. 대상 메시지 밖의 seq는 쓰지 않는다.`;

function nodeLine(n: ExtractPromptNode): string {
  const bits = [`${n.ref} ${n.name}`, `(${KIND_LABEL[n.kind] ?? n.kind})`];
  if (n.aliases.length) bits.push(`별칭: ${n.aliases.join(", ")}`);
  if (n.summary) bits.push(`— ${n.summary}`);
  const attrs = Object.entries(n.attributes);
  if (attrs.length) bits.push(`[${attrs.map(([k, v]) => `${k}: ${v}`).join(" / ")}]`);
  if (n.locked) bits.push("[잠김]");
  return `- ${bits.join(" ")}`;
}

function edgeLine(e: ExtractPromptEdge, names: Map<string, string>): string {
  const aff = e.affinity === null ? "" : `, 호감 ${e.affinity > 0 ? "+" : ""}${e.affinity}`;
  const desc = e.description ? ` · ${e.description}` : "";
  const lock = e.locked ? " [잠김]" : "";
  return `- ${e.ref} ${e.srcRef}(${names.get(e.srcRef) ?? "?"}) → ${e.dstRef}(${names.get(e.dstRef) ?? "?"}): ${e.relation}${aff}${desc}${lock}`;
}

function memoryLine(m: ExtractPromptMemory): string {
  return `- ${m.ref} [${m.kind}·${m.importance}] ${m.content}${m.locked ? " [잠김]" : ""}`;
}

function messageLine(m: ExtractPromptMessage): string {
  return `[seq ${m.seq}] ${m.speaker}: ${m.content}`;
}

export function buildExtractPrompt(input: ExtractPromptInput): {
  instructions: string;
  prompt: string;
} {
  const names = new Map(input.nodes.map((n) => [n.ref, n.name]));
  const seqs = input.messages.map((m) => m.seq);
  const parts = [
    `## 사용자\n${input.userName}${input.userRef ? ` (${input.userRef})` : ""}`,
    `## 기존 노드\n${input.nodes.map(nodeLine).join("\n") || "(없음)"}`,
    `## 기존 관계\n${input.edges.map((e) => edgeLine(e, names)).join("\n") || "(없음)"}`,
    `## 관련 기존 기억\n${input.memories.map(memoryLine).join("\n") || "(없음)"}`,
    `## 대상 메시지 (seq ${Math.min(...seqs)}~${Math.max(...seqs)})\n${input.messages.map(messageLine).join("\n\n")}`,
    "위 대상 메시지에서 새로 알게 된 것·바뀐 것만 JSON으로 내라.",
  ];
  return { instructions: EXTRACT_INSTRUCTIONS, prompt: parts.join("\n\n") };
}
