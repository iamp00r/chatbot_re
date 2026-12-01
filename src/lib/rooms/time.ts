/**
 * 채팅방 목록의 "마지막 대화" 시각(M1-11). 한국 시간 기준.
 * 오늘이면 "14:05", 올해면 "11월 30일", 그 전이면 "2025. 11. 30.".
 */
const TZ = "Asia/Seoul";

function kstParts(d: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { y: get("year"), md: `${get("month")}-${get("day")}` };
}

export function formatRoomTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const a = kstParts(d);
  const b = kstParts(now);
  if (a.y === b.y && a.md === b.md) {
    return new Intl.DateTimeFormat("ko-KR", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }
  if (a.y === b.y) {
    return new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, month: "long", day: "numeric" }).format(
      d,
    );
  }
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: TZ,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(d);
}
