import { z } from "zod";

/**
 * 기억 추출 결과 스키마 (명세서 §6.2, M2 묶음 A).
 *
 * 명세의 `ops` 하나(discriminated union) 대신 **연산 종류별 배열**로 받는다. 구조화 출력에서 공급사마다
 * anyOf 지원이 달라 평평한 모양이 더 안정적이고, 모델이 종류마다 채울 칸을 헷갈리지 않는다.
 * 문자열 길이·숫자 범위는 스키마에 걸지 않고 적용 단계(`plan.ts`)에서 자르고 맞춘다.
 * — 200자를 조금 넘긴 기억 하나 때문에 결과 전체를 버리고 다시 부르지 않으려고.
 *
 * id는 프롬프트에서 짧은 참조로 준다: 기존 노드 `N1`…, 관계 `E1`…, 기억 `M1`…, 새 노드는 `new1`… (`tempId`).
 * 실제 uuid는 모델에 보여 주지 않는다(길고 틀리기 쉽다). 없는 참조는 적용 단계에서 버린다.
 */

export const EXTRACT_NODE_KINDS = ["npc", "place", "item", "event", "group", "concept"] as const;
export const EXTRACT_MEMORY_KINDS = [
  "fact",
  "event",
  "promise",
  "secret",
  "preference",
  "status",
  "thread",
] as const;

const seqs = z.array(z.number()).describe("근거가 된 메시지 seq 목록");

export const extractResultSchema = z.object({
  newNodes: z
    .array(
      z.object({
        tempId: z.string().describe('"new1"처럼. 같은 응답의 관계·기억에서 이 값으로 가리킨다'),
        kind: z.enum(EXTRACT_NODE_KINDS),
        name: z.string(),
        aliases: z.array(z.string()),
        summary: z.string().describe("한두 문장, 200자 이내"),
        sourceSeqs: seqs,
      }),
    )
    .describe("새로 등장한 인물·장소·물건 등. 이미 목록에 있으면 만들지 않는다"),
  nodeUpdates: z
    .array(
      z.object({
        id: z.string().describe("기존 노드 참조(N…)"),
        summary: z.string().nullable().describe("설명이 비어 있는 노드에만. 이미 있으면 null"),
        attributes: z
          .array(z.object({ key: z.string(), value: z.string() }))
          .describe('아직 없는 속성만(잘 안 바뀌는 것). 예: {"key":"외형","value":"짧은 수염"}'),
        addAliases: z.array(z.string()),
        sourceSeqs: seqs,
      }),
    )
    .describe("기존 노드에 별칭이 새로 생겼거나, 비어 있는 설명·속성을 처음 채울 때만"),
  relations: z
    .array(
      z.object({
        src: z.string().describe("느끼는 쪽(N… 또는 new…)"),
        dst: z.string().describe("대상(N… 또는 new…)"),
        relation: z.string().describe("짧은 관계 이름, 30자 이내. 예: 소꿉친구, 라이벌, 짝사랑"),
        description: z.string().describe("150자 이내"),
        affinity: z
          .number()
          .nullable()
          .describe("src가 dst에게 느끼는 호감 -100~100. src가 사용자(나)면 null"),
        replacesEdgeId: z
          .string()
          .nullable()
          .describe("관계 자체가 바뀌었으면(적 → 동료) 이전 관계 참조(E…), 아니면 null"),
        sourceSeqs: seqs,
      }),
    )
    .describe("새 관계 또는 바뀐 관계. 기존 관계와 같으면 넣지 않는다"),
  memories: z
    .array(
      z.object({
        content: z.string().describe("한 문장, 3인칭, 이름을 밝혀서. 200자 이내"),
        kind: z.enum(EXTRACT_MEMORY_KINDS),
        importance: z.number().describe("1~5"),
        subjects: z.array(z.string()).describe("이 기억이 누구/무엇에 관한 것인지(N… 또는 new…)"),
        knowers: z
          .array(z.string())
          .nullable()
          .describe("이 사실을 아는 인물(N… 또는 new…). 세계의 공지 사실이면 null(모두 앎)"),
        replacesMemoryId: z
          .string()
          .nullable()
          .describe("더 자세하거나 바뀐 내용이면 이전 기억(M…)"),
        storyTime: z.string().nullable().describe('이야기 속 시점. 예: "축제 이틀 전"'),
        cues: z
          .array(z.string())
          .describe(
            '이 기억이 다시 필요해질 대화 상황을 나타내는 짧은 낱말 2~4개(이름 말고). 예: ["고백", "거절", "짝사랑"]',
          ),
        sourceSeqs: seqs,
      }),
    )
    .describe("나중에 다시 필요한 사실·사건·약속·비밀·취향·상태·미해결 일"),
  invalidations: z
    .array(
      z.object({
        target: z.string().describe("더 이상 맞지 않는 기억(M…) 또는 관계(E…)"),
        reason: z.string(),
      }),
    )
    .describe("이야기 속에서 틀린 것으로 밝혀진 기억·관계"),
});

export type ExtractResult = z.infer<typeof extractResultSchema>;

export const EXTRACT_SCHEMA_NAME = "extract_ops_v2";
