import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { validateCharacter } from "@/lib/characters/fields";
import { OFFICIAL_CHARACTERS, OFFICIAL_STORIES, officialSeedSql } from "@/lib/official/content";
import { validateStory } from "@/lib/stories/fields";

// 내용을 바꿀 때마다 새 마이그레이션에 넣으므로 가장 최근 것과 비교한다(M3-A에서 합친 작품 추가)
const MIGRATION = join(process.cwd(), "supabase/migrations/20261205000001_multi_character.sql");

describe("기본(공식) 작품·캐릭터 (M2.5-1)", () => {
  it("캐릭터는 사용자가 만드는 캐릭터와 같은 검증을 통과하고, 저장 형식 그대로다", () => {
    for (const c of OFFICIAL_CHARACTERS) {
      const r = validateCharacter({ ...c });
      expect(r.ok, c.name).toBe(true);
      if (r.ok) {
        // 정리(cleanValue)해도 바뀌지 않아야 DB 값과 폼 값이 같다
        for (const k of Object.keys(r.data) as (keyof typeof r.data)[]) {
          expect(r.data[k], `${c.name}.${k}`).toBe(c[k]);
        }
      }
    }
  });

  it("작품은 사용자가 만드는 작품과 같은 검증을 통과한다", () => {
    for (const s of OFFICIAL_STORIES) {
      const r = validateStory({
        title: s.title,
        description: s.description,
        worldSetting: s.worldSetting,
        scenario: s.scenario,
        intro: s.intro,
        tags: s.tags.join(", "),
        cast: s.cast,
        visibility: "private",
      });
      expect(r.ok, s.title).toBe(true);
      if (r.ok) {
        expect(r.data.intro).toBe(s.intro);
        expect(r.data.tags).toEqual(s.tags);
      }
      for (const c of s.cast) {
        expect(OFFICIAL_CHARACTERS.some((x) => x.id === c.characterId)).toBe(true);
      }
    }
  });

  it("여·남 캐릭터가 하나씩, 홈에는 둘이 함께 나오는 작품 하나(M3-A)", () => {
    expect(OFFICIAL_CHARACTERS.map((c) => c.appearance.slice(0, 12))).toEqual([
      expect.stringContaining("여성"),
      expect.stringContaining("남성"),
    ]);
    const listed = OFFICIAL_STORIES.filter((s) => s.listed);
    expect(listed).toHaveLength(1);
    expect(listed[0].cast.map((c) => c.characterId)).toEqual(OFFICIAL_CHARACTERS.map((c) => c.id));
    // 인트로에 두 캐릭터가 모두 말한다
    expect(listed[0].intro).toContain("{{char}}:");
    expect(listed[0].intro).toContain("{{char2}}:");
  });

  it("마이그레이션의 seed 구간은 officialSeedSql() 결과와 같다(내용을 바꾸면 새 마이그레이션)", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const m = /-- BEGIN official seed\n([\s\S]*?)\n-- END official seed/.exec(sql);
    expect(m?.[1]).toBe(officialSeedSql());
  });
});
