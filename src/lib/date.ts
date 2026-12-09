/**
 * Leap-year-safe YYYY-MM-DD date utilities (no timezone drift).
 */

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/;

export function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } {
  const match = ISO_DATE_RE.exec(dateStr.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: "${dateStr}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month in date: "${dateStr}"`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new Error(`Invalid day in date: "${dateStr}"`);
  }
  return { year, month, day };
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if ([4, 6, 9, 11].includes(month)) return 30;
  return 31;
}

export function formatIsoDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Adds N calendar months, clamping Feb 29 -> Feb 28 in non-leap years
 * and day 31 -> 30/28/29 at shorter month boundaries.
 */
export function addMonths(dateStr: string, months: number): string {
  const { year, month, day } = parseIsoDateParts(dateStr);
  const zeroBasedMonth = month - 1 + months;
  const targetYear = year + Math.floor(zeroBasedMonth / 12);
  const normalizedMonthIndex = ((zeroBasedMonth % 12) + 12) % 12;
  const targetMonth = normalizedMonthIndex + 1;
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return formatIsoDate(targetYear, targetMonth, clampedDay);
}

export function addYears(dateStr: string, years: number): string {
  return addMonths(dateStr, years * 12);
}

export function addDays(dateStr: string, days: number): string {
  const { year, month, day } = parseIsoDateParts(dateStr);
  const utc = Date.UTC(year, month - 1, day + days);
  const d = new Date(utc);
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function daysBetween(fromDateStr: string, toDateStr: string): number {
  const a = parseIsoDateParts(fromDateStr);
  const b = parseIsoDateParts(toDateStr);
  const utcA = Date.UTC(a.year, a.month - 1, a.day);
  const utcB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((utcB - utcA) / 86_400_000);
}

export function monthsBetweenYearMonth(fromYm: string, toDateStr: string): number {
  const m = ISO_MONTH_RE.exec(fromYm.trim());
  if (!m) {
    throw new Error(`Invalid YYYY-MM value: "${fromYm}"`);
  }
  const fromYear = Number(m[1]);
  const fromMonth = Number(m[2]);
  const { year: toYear, month: toMonth } = parseIsoDateParts(toDateStr);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

/**
 * Returns current local date in IST (Asia/Kolkata, UTC+05:30) as YYYY-MM-DD.
 */
export function todayIstDateString(now: Date = new Date()): string {
  const istMs = now.getTime() + 330 * 60_000;
  const d = new Date(istMs);
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function formatDisplayDate(dateStr?: string): string {
  if (!dateStr) return '—';
  const match = ISO_DATE_RE.exec(dateStr);
  if (!match) return dateStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Number(match[2]) - 1;
  return `${Number(match[3])} ${months[monthIdx] ?? match[2]} ${match[1]}`;
}
