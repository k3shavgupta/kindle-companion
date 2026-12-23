// Local time helpers. The "ist" in the names is historical: this started as an
// India-only app. They all use READER_TIMEZONE (default Asia/Kolkata).
import { TIMEZONE } from './place.js';

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

// How far local time is ahead of UTC at this instant (daylight saving included).
function offsetMs(ms: number): number {
  const p = Object.fromEntries(clock.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

// "IST", "GMT", "EST"… at this instant
export function zoneName(ms = Date.now()): string {
  if (TIMEZONE === 'Asia/Kolkata') return 'IST';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, timeZoneName: 'short' }).formatToParts(ms);
  return parts.find((x) => x.type === 'timeZoneName')?.value ?? '';
}

// Calendar parts of an instant as seen where the reader lives.
export function istParts(ms = Date.now()) {
  const d = new Date(ms + offsetMs(ms));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}

// YYYY-MM-DD in local time
export function istDate(ms = Date.now()): string {
  const p = istParts(ms);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

// The UTC instant for a given local date and time.
export function istToUtc(date: string, hour: number, minute: number): number {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  // The offset depends on the answer, so guess once and correct (clock changes)
  return wall - offsetMs(wall - offsetMs(wall));
}

export function greeting(ms = Date.now()): string {
  const h = istParts(ms).hour;
  if (h < 5) return 'Good night';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "Wednesday, 23 December 2026"
export function longDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[wd]}, ${d} ${MONTHS[m - 1]} ${y}`;
}

// "23 Dec, 14:05 IST"
export function shortDateTime(ms: number): string {
  const p = istParts(ms);
  return `${p.day} ${MONTHS[p.month - 1].slice(0, 3)}, ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${zoneName(ms)}`;
}

export function shortDate(ms: number): string {
  const p = istParts(ms);
  return `${p.day} ${MONTHS[p.month - 1].slice(0, 3)} ${p.year}`;
}

export const DAY_MS = 86_400_000;
