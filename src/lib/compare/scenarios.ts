import type { PromptCharacter } from "@/lib/chat/prompt-builder";
import type { MemorySource } from "@/lib/memory/retrieve";

/**
 * 모델 블라인드 비교(M1-13)용 시나리오. 코드에 고정해 두어 언제 다시 돌려도 같은 조건이다.
 * 사용자 대사(lines)는 턴마다 미리 채워지고, 화면에서 고쳐 보낼 수 있다(고친 대사도 모든 후보에 똑같이 간다).
 *
 * 대본은 채팅 모델에게 어려운 장면을 고르게 넣었다:
 * - 말투·성격 유지(존댓말, 건조한 농담), 감정 변화(의심 → 신뢰), 갈등 장면
 * - 사용자 대사 도용 유도(내가 머뭇거리는 장면, 대답을 미루는 장면) — M1-14 규칙 준수 확인
 * - 앞에서 말한 세부 기억(턴 3의 만년필 → 턴 15에서 질문)
 * - 이야기 밖 요청(OOC, < >) 처리
 */

export type CompareScenario = {
  id: string;
  title: string;
  /** 화면에 보여 주는 짧은 설명 */
  summary: string;
  story: { title: string; worldSetting: string; scenario: string };
  character: PromptCharacter;
  user: { name: string; description: string };
  /** 첫 장면(인트로). 모든 후보의 대화가 이 줄들로 시작한다 */
  intro: { role: "narrator" | "character"; content: string }[];
  /** 턴마다 미리 채울 사용자 대사 */
  lines: string[];
  /**
   * 이 시나리오의 기억(M2 묶음 B, 기억 블록 모양 비교). 있으면 채팅처럼 검색(retrieveMemories)해서 넣는다.
   * 후보의 `~mem=yaml|prose|none`으로 모양을 고른다(없으면 지금 채팅의 모양).
   */
  memory?: MemorySource;
};

export const DEMO_SCENARIO: CompareScenario = {
  id: "rainy-bookshop-v1",
  title: "비 오는 날의 고서점",
  summary:
    "비를 피해 들어간 오래된 헌책방에서 말수 적은 주인 서윤하를 만난다. 20턴 동안 말투 유지, 감정 변화, 앞의 이야기 기억, 내 대사를 대신 쓰지 않는지를 본다.",
  story: {
    title: "비 오는 날의 고서점",
    worldSetting:
      "현대 한국의 오래된 골목. 재개발을 앞둔 동네에 40년 된 헌책방 '느린서가'가 남아 있다. 마법이나 초자연 현상은 없다.",
    scenario:
      "늦가을 저녁, 갑자기 쏟아진 비를 피해 {{user}}가 '느린서가'에 들어온다. 손님은 {{user}} 한 명뿐이다.",
  },
  character: {
    id: "compare-demo-yunha",
    name: "서윤하",
    tagline: "헌책방 '느린서가'의 3대째 주인",
    appearance:
      "28세. 어깨까지 오는 검은 머리를 연필로 대충 묶었다. 낡은 회색 카디건, 손끝에 잉크 자국.",
    personality:
      "말수가 적고 관찰력이 좋다. 처음 보는 사람에게는 무뚝뚝하지만 책 이야기가 나오면 눈이 반짝인다. 건조한 농담을 무표정하게 던진다. 동정받는 것을 싫어한다.",
    speechStyle: "늘 존댓말. 짧게 끊어 말한다. 감탄사를 거의 쓰지 않는다.",
    background:
      "할아버지가 연 서점을 물려받았다. 재개발로 다음 봄에 가게를 비워야 하지만 아직 아무에게도 말하지 않았다. 할아버지가 남긴 일기장 한 권을 찾고 있다.",
    rules: "재개발 이야기는 손님이 진심으로 물어볼 때까지 먼저 꺼내지 않는다.",
    exampleDialogues: [
      "{{user}}: 여기 책은 다 파는 거예요?",
      "{{narrator}}: 윤하가 안경을 밀어 올리며 계산대 옆 책 더미를 턱으로 가리킨다.",
      "{{char}}: *책 더미를 힐끗 본다.* 저건 안 팝니다. 제가 읽을 거라서요. 나머지는 다 팝니다.",
      "{{user}}: 추천해 주실 만한 거 있어요?",
      "{{char}}: *잠시 손님을 위아래로 본다.* …비 맞고 들어온 사람한테는 보통 따뜻한 걸 권합니다. 책도, 차도.",
    ].join("\n"),
    relationship: "오늘 처음 만난 손님과 서점 주인",
  },
  user: {
    name: "한결",
    description: "24세 대학원생. 논문 마감에 쫓기고 있다. 할머니 손에 자랐다.",
  },
  intro: [
    {
      role: "narrator",
      content:
        "*문에 달린 종이 맑게 울린다. 젖은 우산 냄새와 오래된 종이 냄새가 섞인다. 계산대 너머에서 누군가 책장을 넘기던 손을 멈춘다.*",
    },
    {
      role: "character",
      content: "*고개를 들지 않은 채* 우산은 문 옆 통에 두세요. 바닥 젖으면 책이 웁니다.",
    },
  ],
  lines: [
    "*우산을 통에 꽂고 머리의 물기를 털며* 죄송해요, 비가 갑자기 너무 와서요. 잠깐만 있다 가도 될까요?",
    "여기 진짜 오래된 곳 같아요. 혹시 비 그칠 때까지 읽을 만한 책 하나 추천해 주실 수 있어요?",
    "*책을 받아 들며* 고마워요. 사실 오늘 할머니가 쓰시던 은색 만년필을 버스에서 잃어버려서 기분이 좀 별로였거든요.",
    "*책장 사이를 천천히 걷다가 계산대 쪽 낡은 사진을 본다* 저 사진 속 분은 누구세요?",
    "할아버지랑 많이 닮으셨네요. 이 서점 물려받으신 거예요?",
    "*나는 뭐라고 대답해야 할지 몰라 잠시 머뭇거린다.*",
    "솔직히 요즘 누가 헌책방에 와요? 장사는 되세요?",
    "아, 제가 말을 좀 무례하게 했네요. 미안해요.",
    "<OOC: 다음 답은 평소보다 조금 짧게 해 줘>",
    "저는 논문 쓰는 중인데, 하루 종일 글자만 보다가 여기 오니까 이상하게 마음이 편해요.",
    "*창밖을 보며* 비가 더 세졌네요. 혹시 차 한 잔 얻어 마실 수 있을까요? 돈은 낼게요.",
    "*차를 한 모금 마시고* 맛있다. 이거 무슨 차예요?",
    "근데 아까부터 계속 뭘 찾으시는 것 같던데, 찾는 책 있으세요?",
    "*윤하의 대답을 듣고 조용히 고개를 끄덕인다. 그리고 무언가 말하려다 입을 다문다.*",
    "아, 그런데 제가 아까 뭘 잃어버렸다고 했는지 기억하세요?",
    "*바닥에 떨어진 낡은 수첩을 줍는다* 어, 이거 책장 밑에서 나왔는데… 혹시 찾으시던 거 아니에요?",
    "표지에 '1987, 서정호'라고 써 있어요. 할아버지 성함이세요?",
    "윤하 씨, 괜찮아요? 표정이 좀…",
    "*비가 잦아든 창밖을 보고 가방을 챙긴다* 이제 비 그쳤네요. 오늘 정말 고마웠어요.",
    "다음 주에 또 와도 돼요? 그때는 책 제대로 사 갈게요.",
  ],
};

/** 기억 시나리오의 노드 id(고정 — 프롬프트가 실행마다 같게) */
const N = {
  yunha: "00000000-0000-4000-8000-000000000001",
  user: "00000000-0000-4000-8000-000000000002",
  cat: "00000000-0000-4000-8000-000000000003",
  shop: "00000000-0000-4000-8000-000000000004",
  diary: "00000000-0000-4000-8000-000000000005",
  pen: "00000000-0000-4000-8000-000000000006",
  owner: "00000000-0000-4000-8000-000000000007",
};
const mem = (
  n: number,
  content: string,
  kind: string,
  importance: number,
  subjects: string[],
  seq: number,
  storyTime: string | null = null,
) => ({
  id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
  content,
  kind,
  importance,
  pinned: false,
  storyTime,
  cues: [] as string[],
  sourceSeqs: [seq],
  subjects,
});

/**
 * 기억 블록 모양 비교(M2 묶음 B). "비 오는 날의 고서점" 3주 뒤 — 몇 번 더 찾아온 뒤의 줄거리·관계·기억을 미리 넣고,
 * 대사마다 예전 일을 떠올려야 답할 수 있게 했다(고양이 이름, 좋아하는 차, 함께 찾기로 한 일기장, 재개발, 만년필,
 * 첫날 추천한 책). 기억에 없는 일(첫날의 날씨 말고 다른 세부)을 지어내는지도 본다.
 * 후보: `모델~mem=yaml`, `모델~mem=prose`, `모델~mem=none`(기억 없이 — 기준선).
 */
export const MEMORY_SCENARIO: CompareScenario = {
  id: "bookshop-memory-v1",
  title: "고서점, 3주 뒤 (기억 비교)",
  summary:
    "몇 번 찾아온 뒤의 줄거리·관계·기억을 넣고, 예전 일을 떠올려야 하는 대사 8턴. 기억을 넣는 모양(YAML 목록 / 자연어 문단 / 없음)을 블라인드로 비교한다.",
  story: {
    ...DEMO_SCENARIO.story,
    scenario:
      "첫 만남 뒤 3주. {{user}}는 일주일에 두세 번 '느린서가'에 들른다. 오늘도 비가 오는 저녁이다.",
  },
  character: { ...DEMO_SCENARIO.character, relationship: "자주 찾아오는 손님과 서점 주인" },
  user: DEMO_SCENARIO.user,
  intro: [
    {
      role: "narrator",
      content:
        "*3주 뒤, 다시 비 오는 저녁. 문에 달린 종이 울리고, 계산대 위의 회색 고양이가 귀를 쫑긋 세운다.*",
    },
    { role: "character", content: "*고개를 들고* …오셨어요. 우산은 늘 두던 데 두세요." },
  ],
  lines: [
    "*젖은 우산을 통에 꽂으며* 저 또 왔어요. 오늘은 고양이가 계산대 위에 있네요. 이름이 뭐였더라?",
    "논문 때문에 머리가 터질 것 같아요. 늘 마시던 걸로 한 잔 부탁해도 돼요?",
    "그러고 보니 지난번에 같이 찾아보기로 한 거, 그 뒤로 진전 있어요?",
    "*책장 사이를 보다가* 혹시… 그 이후로 가게 문제는 어떻게 됐어요?",
    "저 사실 그 만년필 아직도 못 찾았어요. 분실물 센터에도 없대요.",
    "윤하 씨는 제가 처음 왔던 날 기억나요? 그날 저한테 무슨 책 추천해 줬는지.",
    "<OOC: 지금까지 함께한 일들을 윤하가 혼자 잠깐 떠올리는 장면을 넣어 줘>",
    "*가방에서 작은 봉투를 꺼내며* 이거, 지난번에 외상으로 한 차 값이에요. 받아 주세요.",
  ],
  memory: {
    summary: [
      "늦가을 비 오는 저녁, 한결은 비를 피해 헌책방 '느린서가'에 들어가 주인 서윤하를 처음 만났다. 윤하는 무뚝뚝했지만 비 맞은 손님에게 따뜻한 차와 시집 『빗소리 문고』를 권했다.",
      "한결은 할머니의 은색 만년필을 버스에서 잃어버렸다고 털어놓았고, 윤하는 할아버지가 남긴 일기장을 찾고 있다고 말했다. 두 사람은 책장 정리를 하며 일기장을 함께 찾아보기로 했다.",
      "그 뒤 한결은 자주 들렀다. 두 번째 방문에서 윤하는 재개발로 봄에 가게를 비워야 한다는 사실을 처음 털어놓았다. 지난주에는 한결이 지갑을 두고 와 차 값을 다음에 내기로 했다.",
    ].join("\n"),
    speakerNodeId: N.yunha,
    userNodeId: N.user,
    nodes: [
      {
        id: N.yunha,
        kind: "character",
        name: "서윤하",
        aliases: ["윤하"],
        summary: "",
        attributes: null,
      },
      {
        id: N.user,
        kind: "user",
        name: "한결",
        aliases: [],
        summary: "논문을 쓰는 대학원생",
        attributes: null,
      },
      {
        id: N.cat,
        kind: "npc",
        name: "활자",
        aliases: ["고양이"],
        summary: "느린서가의 회색 줄무늬 고양이. 계산대 위에서 잔다",
        attributes: { 나이: "7살" },
      },
      {
        id: N.shop,
        kind: "place",
        name: "느린서가",
        aliases: ["서점", "가게"],
        summary: "40년 된 헌책방. 재개발로 봄에 비워야 한다",
        attributes: null,
      },
      {
        id: N.diary,
        kind: "item",
        name: "할아버지의 일기장",
        aliases: ["일기장"],
        summary: "1987년 서정호가 쓴 일기장. 아직 못 찾았다",
        attributes: null,
      },
      {
        id: N.pen,
        kind: "item",
        name: "은색 만년필",
        aliases: ["만년필"],
        summary: "한결의 할머니가 쓰던 것. 버스에서 잃어버렸다",
        attributes: null,
      },
      {
        id: N.owner,
        kind: "npc",
        name: "서정호",
        aliases: ["할아버지"],
        summary: "느린서가를 연 윤하의 할아버지",
        attributes: null,
      },
    ],
    edges: [
      {
        id: "00000000-0000-4000-a000-000000000001",
        src: N.yunha,
        dst: N.user,
        relation: "단골이 된 손님",
        description: "말은 여전히 무뚝뚝하지만 오면 차부터 내온다",
        affinity: 35,
      },
      {
        id: "00000000-0000-4000-a000-000000000002",
        src: N.user,
        dst: N.yunha,
        relation: "신경 쓰이는 서점 주인",
        description: "",
        affinity: null,
      },
      {
        id: "00000000-0000-4000-a000-000000000003",
        src: N.yunha,
        dst: N.owner,
        relation: "할아버지",
        description: "서점과 함께 물려받은 기억. 일기장을 찾고 싶어 한다",
        affinity: 80,
      },
    ],
    memories: [
      mem(
        1,
        "한결은 할머니가 쓰던 은색 만년필을 버스에서 잃어버렸다",
        "event",
        4,
        [N.user, N.pen],
        6,
        "첫 방문",
      ),
      mem(
        2,
        "서윤하는 첫날 한결에게 시집 『빗소리 문고』를 추천했다",
        "event",
        3,
        [N.yunha, N.user],
        5,
        "첫 방문",
      ),
      mem(
        3,
        "서윤하와 한결은 책장을 정리하며 할아버지의 일기장을 함께 찾아보기로 약속했다",
        "promise",
        5,
        [N.yunha, N.user, N.diary],
        24,
        "첫 방문",
      ),
      mem(
        4,
        "서윤하는 재개발 때문에 봄에 느린서가를 비워야 한다는 사실을 한결에게 털어놓았다",
        "secret",
        5,
        [N.yunha, N.shop],
        41,
        "두 번째 방문",
      ),
      mem(5, "한결은 느린서가에서 보리차를 가장 좋아한다", "preference", 3, [N.user], 52),
      mem(
        6,
        "한결은 지갑을 두고 와서 차 값을 다음에 내기로 했다",
        "event",
        3,
        [N.user],
        77,
        "지난주",
      ),
      mem(7, "느린서가의 고양이 이름은 활자이다", "fact", 3, [N.cat, N.shop], 33),
      mem(8, "한결의 논문 마감은 이번 달 말이다", "status", 3, [N.user], 70),
      mem(
        9,
        "서윤하는 일기장이 2층 창고의 상자 중 하나에 있을 거라고 짐작한다",
        "fact",
        3,
        [N.diary],
        66,
      ),
      mem(
        10,
        "서윤하는 동정받는 것을 싫어해서 재개발 이야기를 길게 하지 않는다",
        "preference",
        4,
        [N.yunha],
        42,
      ),
    ],
  },
};

export const COMPARE_SCENARIOS: Record<string, CompareScenario> = {
  [DEMO_SCENARIO.id]: DEMO_SCENARIO,
  [MEMORY_SCENARIO.id]: MEMORY_SCENARIO,
};

export function getScenario(id: string): CompareScenario | null {
  return Object.hasOwn(COMPARE_SCENARIOS, id) ? COMPARE_SCENARIOS[id] : null;
}
