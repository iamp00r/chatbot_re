import { describe, expect, it } from "vitest";

import { normalizeSupabaseUrl } from "@/lib/supabase/env";

describe("normalizeSupabaseUrl", () => {
  it.each([
    ["https://abc.supabase.co", "https://abc.supabase.co"],
    ["https://abc.supabase.co/", "https://abc.supabase.co"],
    ["https://abc.supabase.co/rest/v1", "https://abc.supabase.co"],
    ["https://abc.supabase.co/rest/v1/", "https://abc.supabase.co"],
    ["  https://abc.supabase.co  ", "https://abc.supabase.co"],
    ["http://127.0.0.1:54321", "http://127.0.0.1:54321"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeSupabaseUrl(input)).toBe(expected);
  });

  it.each([undefined, "", "   ", "abc.supabase.co", "ftp://abc.supabase.co"])(
    "잘못된 값은 null: %j",
    (input) => {
      expect(normalizeSupabaseUrl(input)).toBeNull();
    },
  );
});
