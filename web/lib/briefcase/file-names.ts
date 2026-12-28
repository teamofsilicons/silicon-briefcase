/** Apps that save many files put a code of their own before each name, so that no two are the same: Silicon DM the time
 *  and six letters, others 24 hex digits. People know the file by what comes after it. */
const CODE = /^(?:\d{8}-\d{6}-[a-z0-9]{6}|[0-9a-f]{24})-(?=.*\S)/;

/** A file's name without that code. Only for showing: the stored name stays in its details, links and downloads. */
export const clearName = (name: string) => name.replace(CODE, "");

/** A name in two parts, for a place that may be too narrow: the first may be cut short, the end always shows. The end is
 *  the file's type and the few letters before it, which often tell two files apart. */
export function nameParts(name: string): [string, string] {
  const letters = [...name];
  if (letters.length < 24) return [name, ""];
  const dot = name.lastIndexOf(".");
  const type = dot > 0 && name.length - dot <= 6 ? [...name.slice(dot)].length : 0;
  let end = letters.length - type - 10;
  // Start at a whole word when one starts close by, so 10.36 never reads as 0.36.
  for (let back = 0; back < 6; back++) if (/[\s_-]/.test(letters[end - back - 1] ?? "")) { end -= back; break; }
  return [letters.slice(0, end).join(""), letters.slice(end).join("")];
}

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const thisYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const anyYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

const daysAgo = (at: Date, now: Date) => Math.round((midnight(now) - midnight(at)) / 86_400_000);

/** A time as people say it: the hour today, then Yesterday, then the day, with the year only when it is another one.
 *  Under a heading that already says Yesterday, it is the hour. */
export function saidDate(value: string, now: Date, grouped = false) {
  const at = new Date(value), days = daysAgo(at, now);
  if (days === 0 || (grouped && days === 1)) return clock.format(at);
  if (days === 1) return "Yesterday";
  return (at.getFullYear() === now.getFullYear() ? thisYear : anyYear).format(at);
}

/** The heading a file sits under when a list is told by time. */
export function dayGroup(value: string, now: Date) {
  const days = daysAgo(new Date(value), now);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "Last 7 days" : days < 30 ? "Last 30 days" : "Older";
}
