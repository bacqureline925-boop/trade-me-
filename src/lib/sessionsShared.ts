export type MarketSessionId = 'asian' | 'london' | 'new_york';

export type SessionWindowMode = 'institutional' | 'chart_box';

export interface MarketSessionRule {
  id: MarketSessionId;
  label: string;
  exchangeTimeZone: string;
  /** Full institutional cash / interbank window in local exchange minutes from midnight */
  institutionalOpenMin: number;
  institutionalCloseMin: number;
  /**
   * Clean, non-overlapping visual session box window in local exchange minutes from midnight.
   * London closes at 11:30 Europe/London so even during US-vs-UK DST mismatch weeks
   * (e.g. mid-March and late October), London never collides with New York 08:00 ET.
   */
  boxOpenMin: number;
  boxCloseMin: number;
}

export const MARKET_SESSION_RULES: Record<MarketSessionId, MarketSessionRule> = {
  asian: {
    id: 'asian',
    label: 'Asian',
    exchangeTimeZone: 'Asia/Tokyo',
    institutionalOpenMin: 9 * 60, // 09:00 JST
    institutionalCloseMin: 18 * 60, // 18:00 JST
    boxOpenMin: 9 * 60, // 09:00 JST
    boxCloseMin: 15 * 60, // 15:00 JST
  },
  london: {
    id: 'london',
    label: 'London',
    exchangeTimeZone: 'Europe/London',
    institutionalOpenMin: 8 * 60, // 08:00 GMT/BST
    institutionalCloseMin: 17 * 60, // 17:00 GMT/BST
    boxOpenMin: 8 * 60, // 08:00 GMT/BST
    boxCloseMin: 11 * 60 + 30, // 11:30 GMT/BST (zero overlap with NY 08:00 ET across all DST weeks)
  },
  new_york: {
    id: 'new_york',
    label: 'New York',
    exchangeTimeZone: 'America/New_York',
    institutionalOpenMin: 8 * 60, // 08:00 EST/EDT
    institutionalCloseMin: 17 * 60, // 17:00 EST/EDT
    boxOpenMin: 8 * 60, // 08:00 EST/EDT
    boxCloseMin: 16 * 60, // 16:00 EST/EDT
  },
};

export interface ZonedClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday ... 6 = Saturday */
  weekday: number;
  minuteOfDay: number;
  /** YYYY-MM-DD in the target timezone */
  dateKey: string;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();
const tzNameFormatterCache = new Map<string, Intl.DateTimeFormat>();
const validatedTzCache = new Map<string, string>();
const clockPartsCache = new Map<string, ZonedClockParts>();
const shortTzLabelCache = new Map<string, string>();
const CLOCK_CACHE_MAX = 30000;

export function sanitizeTimeZone(timeZone?: string | null, fallback = 'UTC'): string {
  const candidate = (timeZone || '').trim();
  if (!candidate) return fallback;
  const cacheKey = `${candidate}|${fallback}`;
  const cached = validatedTzCache.get(cacheKey);
  if (cached) return cached;
  let resolved = fallback;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: candidate });
    resolved = candidate;
  } catch {
    resolved = fallback;
  }
  if (validatedTzCache.size > 200) validatedTzCache.clear();
  validatedTzCache.set(cacheKey, resolved);
  return resolved;
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = partsFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getTzNameFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = tzNameFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'short',
    });
    tzNameFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function getZonedClockParts(unixSeconds: number, timeZone: string): ZonedClockParts {
  const safeTz = sanitizeTimeZone(timeZone, 'UTC');
  const minuteBucket = Math.floor(unixSeconds / 60);
  const cacheKey = `${safeTz}|${minuteBucket}`;
  const cached = clockPartsCache.get(cacheKey);
  if (cached) {
    const sec = ((Math.floor(unixSeconds) % 60) + 60) % 60;
    return cached.second === sec ? cached : { ...cached, second: sec };
  }

  const date = new Date(minuteBucket * 60 * 1000);
  const parts = getPartsFormatter(safeTz).formatToParts(date);

  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;

  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') weekday = WEEKDAY_INDEX[p.value] ?? 0;
  }

  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');

  const computed: ZonedClockParts = {
    year,
    month,
    day,
    hour,
    minute,
    second: 0,
    weekday,
    minuteOfDay: hour * 60 + minute,
    dateKey: `${year}-${mm}-${dd}`,
  };
  if (clockPartsCache.size >= CLOCK_CACHE_MAX) {
    clockPartsCache.clear();
  }
  clockPartsCache.set(cacheKey, computed);

  const sec = ((Math.floor(unixSeconds) % 60) + 60) % 60;
  return sec === 0 ? computed : { ...computed, second: sec };
}

export function getShortTimezoneLabel(timeZone: string, unixSeconds = Math.floor(Date.now() / 1000)): string {
  const safeTz = sanitizeTimeZone(timeZone, 'UTC');
  const hourBucket = Math.floor(unixSeconds / 3600);
  const cacheKey = `${safeTz}|${hourBucket}`;
  const cached = shortTzLabelCache.get(cacheKey);
  if (cached) return cached;
  const parts = getTzNameFormatter(safeTz).formatToParts(new Date(unixSeconds * 1000));
  const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value?.trim();
  const label = tzPart || safeTz.split('/').pop()?.replace(/_/g, ' ') || safeTz;
  if (shortTzLabelCache.size > 500) shortTzLabelCache.clear();
  shortTzLabelCache.set(cacheKey, label);
  return label;
}

/**
 * Global interbank FX/spot market is closed from Friday 17:00 ET until Sunday 17:00 ET.
 */
export function isInterbankWeekendClosed(unixSeconds: number): boolean {
  const ny = getZonedClockParts(unixSeconds, 'America/New_York');
  if (ny.weekday === 6) return true; // Saturday all day
  if (ny.weekday === 5 && ny.minuteOfDay >= 17 * 60) return true; // Friday >= 17:00 ET
  if (ny.weekday === 0 && ny.minuteOfDay < 17 * 60) return true; // Sunday < 17:00 ET
  return false;
}

export function getSessionMinuteWindow(
  sessionId: MarketSessionId,
  mode: SessionWindowMode = 'institutional'
): { openMin: number; closeMin: number; exchangeTimeZone: string } {
  const rule = MARKET_SESSION_RULES[sessionId];
  return {
    openMin: mode === 'chart_box' ? rule.boxOpenMin : rule.institutionalOpenMin,
    closeMin: mode === 'chart_box' ? rule.boxCloseMin : rule.institutionalCloseMin,
    exchangeTimeZone: rule.exchangeTimeZone,
  };
}

export function isTimestampInSession(
  unixSeconds: number,
  sessionId: MarketSessionId,
  mode: SessionWindowMode = 'institutional',
  allowWeekend = false
): boolean {
  if (!Number.isFinite(unixSeconds)) return false;
  if (!allowWeekend && isInterbankWeekendClosed(unixSeconds)) return false;

  const { openMin, closeMin, exchangeTimeZone } = getSessionMinuteWindow(sessionId, mode);
  const local = getZonedClockParts(unixSeconds, exchangeTimeZone);

  if (local.weekday === 0 || local.weekday === 6) return false;
  return local.minuteOfDay >= openMin && local.minuteOfDay < closeMin;
}

export function getActiveSessionsAtTime(
  unixSeconds: number,
  mode: SessionWindowMode = 'institutional',
  allowWeekend = false
): MarketSessionId[] {
  const order: MarketSessionId[] = ['asian', 'london', 'new_york'];
  return order.filter((id) => isTimestampInSession(unixSeconds, id, mode, allowWeekend));
}

export function getPrimarySessionAtTime(
  unixSeconds: number,
  mode: SessionWindowMode = 'institutional',
  allowWeekend = false
): MarketSessionId | 'off' {
  const active = getActiveSessionsAtTime(unixSeconds, mode, allowWeekend);
  if (active.includes('new_york')) return 'new_york';
  if (active.includes('london')) return 'london';
  if (active.includes('asian')) return 'asian';
  return 'off';
}

/**
 * Returns the exact UTC unix second for a specific local wall-clock time on the given
 * exchange calendar date (year/month/day/minuteOfDay), accounting for DST transitions.
 */
function zonedDateTimeToUnixSeconds(
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
  timeZone: string
): number {
  const targetHour = Math.floor(minuteOfDay / 60);
  const targetMinute = minuteOfDay % 60;
  const guessUtcMs = Date.UTC(year, month - 1, day, targetHour, targetMinute, 0);

  let guessSec = Math.floor(guessUtcMs / 1000);
  for (let i = 0; i < 3; i++) {
    const actual = getZonedClockParts(guessSec, timeZone);
    const actualUtcMs = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    const diffSec = Math.round((guessUtcMs - actualUtcMs) / 1000);
    if (diffSec === 0) break;
    guessSec += diffSec;
  }
  return guessSec;
}

export function formatClockHHMM(minuteOfDay: number): string {
  const norm = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(norm / 60)).padStart(2, '0');
  const mm = String(norm % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function convertExchangeClockToTargetClock(
  exchangeTimeZone: string,
  minuteOfDay: number,
  targetTimeZone: string,
  referenceUnixSeconds = Math.floor(Date.now() / 1000)
): string {
  const safeExchangeTz = sanitizeTimeZone(exchangeTimeZone, 'UTC');
  const safeTargetTz = sanitizeTimeZone(targetTimeZone, 'UTC');
  const refParts = getZonedClockParts(referenceUnixSeconds, safeExchangeTz);
  const eventSec = zonedDateTimeToUnixSeconds(
    refParts.year,
    refParts.month,
    refParts.day,
    minuteOfDay,
    safeExchangeTz
  );
  const targetParts = getZonedClockParts(eventSec, safeTargetTz);
  return formatClockHHMM(targetParts.minuteOfDay);
}

export function getSessionLocalWindowLabel(
  sessionId: MarketSessionId,
  traderTimeZone: string,
  mode: SessionWindowMode = 'institutional',
  referenceUnixSeconds = Math.floor(Date.now() / 1000)
): string {
  const { openMin, closeMin, exchangeTimeZone } = getSessionMinuteWindow(sessionId, mode);
  const start = convertExchangeClockToTargetClock(exchangeTimeZone, openMin, traderTimeZone, referenceUnixSeconds);
  const end = convertExchangeClockToTargetClock(exchangeTimeZone, closeMin, traderTimeZone, referenceUnixSeconds);
  return `${start}–${end}`;
}
