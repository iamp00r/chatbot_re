/**
 * 기억 추출 프롬프트 (명세서 §6.2 "추출 프롬프트의 핵심 규칙"). 순수 함수 — 입력을 받아 지시문·본문을 만든다.
 * 버전을 바꾸면 `EXTRACT_PROMPT_VERSION`을 올린다(generation_logs의 스키마 이름과 함께 남는다).
 */

/**
 * v3(2026-12-04, M2-13 추출 튜닝 1회차): 평가 v1 표본 50개 중 X 11개 — 일회성 사건·주문 8, 비밀 내용 오해 1,
 * 대상 틀림 1, 중복 1. → 뽑기 전 질문 하나("모르면 나중에 틀린 말을 하나"), 일회성 예시, 비밀은 숨기는 내용을,
 * 장소·집단에 관한 기억은 그 노드를 대상에, 약속·계획은 날짜·장소 같은 세부를 빠짐없이.
 */
export const EXTRACT_PROMPT_VERSION = "extract-v3";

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
- 먼저 묻는다: "몇십 장면 뒤에 캐릭터가 이것을 모르면 틀린 말을 하거나 중요한 것을 놓치나?" 아니면 뽑지 않는다.
- 뽑는다: 정체·과거·관계를 바꾸는 사건, 약속, 비밀, 취향, 몸·마음의 지속되는 상태, 아직 끝나지 않은 갈등·부탁·수수께끼, 이름이 붙은 인물·장소·물건, 앞으로 다시 언급될 세부 사항.
- 버린다: 인사, 감탄, 한 번 하고 끝나는 몸짓·표정, 분위기 묘사, 대사를 그대로 옮긴 것.
- 버린다(일회성): 그날 한 번의 방문·주문·식사, 날씨에 젖거나 추웠던 일, 하루 피곤했던 일, 줄이 길어 못 산 일, 한 번의 훈련·견학 소감. 같은 일이 되풀이되어 습관·취향이 되면 그때 취향으로 쓴다.
- 이미 기존 기억에 같은 내용이 있으면 만들지 않는다(같은 취향을 다시 보여 주는 장면 포함). 더 자세하거나 바뀐 내용이면 replacesMemoryId에 이전 기억(M…)을 단다.

## 기억 쓰는 법
- 한 문장, 3인칭, 이름을 밝혀서 쓴다. "그녀는", "나는" 같은 대명사를 쓰지 않는다. 사용자는 이름(아래 "사용자")으로 쓴다.
- 중요도: 5 = 정체성·관계를 바꾸는 사건, 비밀, 약속 / 4 = 중요한 사건·취향 / 3 = 쓸모 있는 세부 사항 / 1~2 = 사소함(되도록 만들지 않는다).
- 종류: fact(사실) · event(사건) · promise(약속) · secret(비밀) · preference(취향) · status(지금 상태) · thread(미해결 일).
- 약속·계획·마감은 날짜·시각·장소 같은 세부를 대화에 나온 만큼 빠짐없이 쓴다.
- 비밀·고백은 "무엇을" 숨기는지 그 내용을 쓴다. "이건 너만 알아"처럼 가리키는 말이면 앞 대사에서 가리키는 대상을 찾아 쓴다.
- 추측·오해·소문은 사실처럼 쓰지 않는다. 누가 그렇게 생각하는지 밝혀 "리아는 도윤이 범인이라고 의심한다"처럼 쓰고, 아는 사람은 그렇게 생각하는 인물로 둔다.
- 지속되는 상태(다침, 이사, 며칠째 화가 남 등)는 status 기억으로 쓴다. 바뀌면 replacesMemoryId로 이전 상태를 대체한다.
- thread: 아직 결말이 나지 않은 갈등·부탁·약속의 진행·풀리지 않은 수수께끼. 풀리면 어떻게 풀렸는지를 event 기억으로 쓰고 replacesMemoryId에 그 미해결 일(M…)을 단다.
- cues: 이 기억이 다시 필요해질 대화 상황을 짧은 낱말 2~4개로(이름 말고, 대화에 그대로 나올 법한 명사). 예: 고백을 거절당한 기억 → ["고백", "거절", "짝사랑"], 비 오는 날의 약속 → ["비", "우산", "약속"].
- subjects: 이 기억이 누구/무엇에 관한 것인지. 기존 노드는 N…, 이번에 새로 만든 노드는 그 tempId(new1…)로 가리킨다. 문장에 이름이 나오는 인물·장소·집단·물건은 모두 넣는다. 장소·집단에 관한 사실(이사, 주인이 바뀜 등)이면 그 장소·집단 노드를 넣고, 노드가 없으면 newNodes로 만든다.

## 아는 사람(knowers)
- 기본: 그 장면에 있던 인물들 + 사용자.
- 캐릭터의 속마음(괄호 안이나 지문으로만 드러난 생각)은 그 캐릭터 본인만 안다.
- 캐릭터가 대사로 다른 사람에게 말한 내용은 그 자리에 있던 사람들이 알게 된다.
- 세계의 공지 사실(날씨, 공개 행사, 지명 정보 등)은 null(모두 앎).

## 노드
- 대화에 새로 나온, 이름이 있는 인물·장소·물건·집단만 newNodes로 만든다. 기존 노드(별칭 포함)와 같은 대상이면 만들지 않는다.
- 등장 캐릭터와 사용자는 이미 노드가 있다. 새 인물은 kind "npc".
- 노드의 summary는 "누구/무엇인지"를 모두가 알아도 되는 정보로 한두 문장(예: "마을 꽃집 주인, 리아의 삼촌"). 비밀·지금 상태·감정은 쓰지 않는다(그건 memories).
- nodeUpdates는 별칭이 새로 생겼을 때, 또는 비어 있는 설명·속성을 처음 채울 때만. 이미 있는 설명·속성은 고치지 않는다(바뀐 점은 memories로).
- 등장 캐릭터와 사용자 노드는 설명·속성을 쓰지 않는다(별칭만).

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
