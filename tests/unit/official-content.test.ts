import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { validateCharacter } from "@/lib/characters/fields";
import { OFFICIAL_CHARACTERS, OFFICIAL_STORIES, officialSeedSql } from "@/lib/official/content";
import { validateStory } from "@/lib/stories/fields";

const MIGRATION = join(process.cwd(), "supabase/migrations/20261204000002_official_stories.sql");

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
        relationship: s.relationship,
        intro: s.intro,
        tags: s.tags.join(", "),
        characterId: s.characterId,
        visibility: "private",
      });
      expect(r.ok, s.title).toBe(true);
      if (r.ok) {
        expect(r.data.intro).toBe(s.intro);
        expect(r.data.tags).toEqual(s.tags);
      }
      expect(OFFICIAL_CHARACTERS.some((c) => c.id === s.characterId)).toBe(true);
    }
  });

  it("여·남 캐릭터가 하나씩, 작품마다 1명", () => {
    expect(OFFICIAL_CHARACTERS.map((c) => c.appearance.slice(0, 12))).toEqual([
      expect.stringContaining("여성"),
      expect.stringContaining("남성"),
    ]);
    expect(new Set(OFFICIAL_STORIES.map((s) => s.characterId)).size).toBe(2);
  });

  it("마이그레이션의 seed 구간은 officialSeedSql() 결과와 같다(내용을 바꾸면 새 마이그레이션)", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const m = /-- BEGIN official seed\n([\s\S]*?)\n-- END official seed/.exec(sql);
    expect(m?.[1]).toBe(officialSeedSql());
  });
});
