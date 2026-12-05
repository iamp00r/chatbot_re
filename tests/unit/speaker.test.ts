import { describe, expect, it } from "vitest";

import { callNames, mentionIndex, selectSpeaker, type SpeakerCandidate } from "@/lib/chat/speaker";

const SEOYUN: SpeakerCandidate = { id: "s", name: "한서윤", talkativeness: 0.5 };
const DOHYUN: SpeakerCandidate = { id: "d", name: "강도현", talkativeness: 0.5 };
const RIA: SpeakerCandidate = { id: "r", name: "리아", talkativeness: 0.5 };
const ALL = [SEOYUN, DOHYUN, RIA];

/** 정해진 값을 차례로 돌려주는 난수 */
const seq =
  (...values: number[]) =>
  () =>
    values.shift() ?? 0;

describe("이름 찾기", () => {
  it("한글 세 글자 이름은 성을 뗀 이름으로도 부른다", () => {
    expect(callNames("한서윤")).toEqual(["한서윤", "서윤"]);
    expect(callNames("리아")).toEqual(["리아"]);
    expect(callNames("Ria Kim")).toEqual(["Ria Kim", "Ria", "Kim"]);
  });

  it("조사가 붙어도 찾고, 다른 글자에 붙은 이름은 세지 않는다", () => {
    expect(mentionIndex("서윤아, 이거 봐", "한서윤")).toBe(0);
    expect(mentionIndex("근데 도현이는?", "강도현")).toBe(3);
    expect(mentionIndex("이서윤 씨가 왔어", "한서윤")).toBe(-1);
    expect(mentionIndex("아무도 안 불렀다", "리아")).toBe(-1);
  });
});

describe("화자 선택 (M3-2, 명세 §7.1)", () => {
  it("이름을 부르면 그 캐릭터가 답한다(여럿이면 먼저 부른 쪽)", () => {
    const pick = (text: string) =>
      selectSpeaker({ candidates: ALL, text, lastSpeakerId: "s", random: () => 0 })?.id;
    expect(pick("도현아 손전등 줘")).toBe("d");
    expect(pick("리아랑 도현 중에 누가 먼저 갈래?")).toBe("r");
    // 방금 말한 캐릭터라도 이름을 부르면 그 캐릭터(보내기)
    expect(pick("서윤 씨, 다시 말해 줘요")).toBe("s");
  });

  it("고른 화자(아바타)가 이름보다 먼저", () => {
    const r = selectSpeaker({
      candidates: ALL,
      text: "도현아",
      lastSpeakerId: null,
      explicitSpeakerId: "r",
    });
    expect(r).toEqual({ id: "r", reason: "explicit" });
  });

  it("장면에 없는 캐릭터는 고르지 않는다(고른 화자·이름 모두)", () => {
    const inScene = [SEOYUN, RIA];
    const r = selectSpeaker({
      candidates: inScene,
      text: "도현아 어디 있어?",
      lastSpeakerId: null,
      explicitSpeakerId: "d",
      random: () => 0.99,
    });
    expect(r?.id).not.toBe("d");
    expect(r?.reason).toBe("random");
  });

  it("후보가 한 명이면 그 캐릭터(1:1)", () => {
    expect(selectSpeaker({ candidates: [RIA], text: "안녕", lastSpeakerId: "r" })).toEqual({
      id: "r",
      reason: "only",
    });
  });

  it("이름이 없으면 방금 대화한 캐릭터가 더 자주(보내기), 다른 캐릭터도 끼어든다", () => {
    const two = [SEOYUN, DOHYUN];
    // 가중치 서윤 1.5(대화 상대) : 도현 0.5 → [0, 0.75) 서윤, [0.75, 1) 도현
    const at = (r: number) =>
      selectSpeaker({ candidates: two, text: "같이 가요", lastSpeakerId: "s", random: () => r })
        ?.id;
    expect(at(0.7)).toBe("s");
    expect(at(0.8)).toBe("d");
  });

  it("수다 정도가 높을수록 자주 뽑힌다", () => {
    const chatty = [
      { ...SEOYUN, talkativeness: 0.1 },
      { ...DOHYUN, talkativeness: 0.9 },
    ];
    let d = 0;
    for (let i = 0; i < 100; i++) {
      const r = selectSpeaker({
        candidates: chatty,
        text: "",
        lastSpeakerId: null,
        random: () => i / 100,
      });
      if (r?.id === "d") d++;
    }
    expect(d).toBe(90);
  });

  describe("이어 말하기", () => {
    it("방금 말한 캐릭터는 고르지 않는다(이름이 나와도)", () => {
      const r = selectSpeaker({
        candidates: ALL,
        text: "나 한서윤은 3번 서가로 간다. 도현 씨도 와요.",
        lastSpeakerId: "s",
        continuing: true,
      });
      expect(r).toEqual({ id: "d", reason: "mentioned" });
      for (let i = 0; i < 10; i++) {
        const x = selectSpeaker({
          candidates: ALL,
          text: "",
          lastSpeakerId: "s",
          continuing: true,
          random: seq(i / 10),
        });
        expect(x?.id).not.toBe("s");
      }
    });

    it("남은 후보가 없으면 이어 말하지 않는다", () => {
      expect(
        selectSpeaker({ candidates: [RIA], text: "", lastSpeakerId: "r", continuing: true }),
      ).toBeNull();
      // 사용자 다음(방금 말한 캐릭터 없음)이면 한 명이라도 말한다
      expect(
        selectSpeaker({ candidates: [RIA], text: "", lastSpeakerId: null, continuing: true })?.id,
      ).toBe("r");
    });
  });
});
