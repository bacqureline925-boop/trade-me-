import type {
  MarketCategory,
  MarketHourStatus,
  SessionStatusSnapshot,
  SessionWindowInfo,
  TradingSessionId,
} from '../src/types/trading';
import {
  MARKET_SESSION_RULES,
  convertExchangeClockToTargetClock,
  getActiveSessionsAtTime,
  getPrimarySessionAtTime,
  getSessionLocalWindowLabel,
  getShortTimezoneLabel,
  sanitizeTimeZone,
} from '../src/lib/sessionsShared';

export interface RegionPreset {
  region: string;
  timezone: string;
  defaultSessions: TradingSessionId[];
}

export const REGION_PRESETS: RegionPreset[] = [
  { region: 'North America — East (New York)', timezone: 'America/New_York', defaultSessions: ['london', 'new_york'] },
  { region: 'North America — Central (Chicago)', timezone: 'America/Chicago', defaultSessions: ['london', 'new_york'] },
  { region: 'North America — West (Los Angeles)', timezone: 'America/Los_Angeles', defaultSessions: ['asian', 'new_york'] },
  { region: 'Europe — UK (London)', timezone: 'Europe/London', defaultSessions: ['london', 'new_york'] },
  { region: 'Europe — Central (Frankfurt)', timezone: 'Europe/Berlin', defaultSessions: ['london', 'new_york'] },
  { region: 'Middle East (Dubai)', timezone: 'Asia/Dubai', defaultSessions: ['asian', 'london'] },
  { region: 'Africa — East (Nairobi)', timezone: 'Africa/Nairobi', defaultSessions: ['london', 'new_york'] },
  { region: 'Africa — West (Lagos)', timezone: 'Africa/Lagos', defaultSessions: ['london', 'new_york'] },
  { region: 'Africa — South (Johannesburg)', timezone: 'Africa/Johannesburg', defaultSessions: ['london', 'new_york'] },
  { region: 'Asia — East (Tokyo)', timezone: 'Asia/Tokyo', defaultSessions: ['asian', 'london'] },
  { region: 'Asia — Southeast (Singapore)', timezone: 'Asia/Singapore', defaultSessions: ['asian', 'london'] },
  { region: 'Oceania (Sydney)', timezone: 'Australia/Sydney', defaultSessions: ['asian'] },
  { region: 'Global Standard (UTC)', timezone: 'Etc/UTC', defaultSessions: ['asian', 'london', 'new_york'] },
];

// Canonical institutional session definitions (DST-aware in exchange local timezones)
// Asian (Tokyo): 09:00 - 18:00 Asia/Tokyo
// London: 08:00 - 17:00 Europe/London
// New York: 08:00 - 17:00 America/New_York
export const SESSION_LABELS: Record<TradingSessionId, string> = {
  asian: 'Asian Session (Tokyo)',
  london: 'London Session',
  new_york: 'New York Session',
};

function safeTimeZone(tz: string): string {
  return sanitizeTimeZone(tz, 'Etc/UTC');
}

function formatUtcHourInTimezone(utcHour: number, timeZone: string, refDate: Date): string {
  const safeTz = safeTimeZone(timeZone);
  const d = new Date(Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate(), utcHour, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function getNewYorkParts(date: Date): { weekday: number; hour: number; minute: number; minutesOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const wdStr = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  return {
    weekday: map[wdStr] ?? 1,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

function formatDateInTimezone(date: Date, timeZone: string): string {
  const safeTz = safeTimeZone(timeZone);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(date);
}

/**
 * Finds the next UTC timestamp where New York wall clock matches targetDay & targetHour:targetMin.
 */
function findNextNyWallTime(refMs: number, targetWeekday: number | null, targetHour: number, targetMinute: number): Date {
  const stepMs = 15 * 60 * 1000;
  // Align to nearest minute slightly ahead
  let cursor = refMs + 60 * 1000;
  const maxSteps = 8 * 24 * 4;
  for (let i = 0; i < maxSteps; i++) {
    const d = new Date(cursor);
    const ny = getNewYorkParts(d);
    const dayMatch = targetWeekday === null || ny.weekday === targetWeekday;
    const minMatch = ny.hour === targetHour && Math.abs(ny.minute - targetMinute) < 15;
    if (dayMatch && minMatch) {
      // Refine to exact minute
      const deltaMin = targetMinute - ny.minute;
      return new Date(cursor + deltaMin * 60 * 1000);
    }
    cursor += stepMs;
  }
  return new Date(refMs + 86400 * 1000);
}

function formatEtTimeInUserTz(etHour: number, etMinute: number, userTz: string, refMs: number): string {
  const safeTz = safeTimeZone(userTz);
  const d = findNextNyWallTime(refMs, null, etHour, etMinute);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function getMarketHoursSnapshot(
  userTimezone: string,
  nowMs = Date.now(),
): Record<MarketCategory, MarketHourStatus> {
  const safeTz = safeTimeZone(userTimezone);
  const nowDate = new Date(nowMs);
  const ny = getNewYorkParts(nowDate);
  const isWeekendAllDay = ny.weekday === 6; // Saturday

  // 1. CRYPTO: 24/7
  const crypto: MarketHourStatus = {
    market: 'crypto',
    label: 'Crypto Spot',
    isOpen: true,
    state: 'OPEN',
    reason: '24/7 continuous global market (never closes).',
    regularHoursLocal: 'Open 24/7',
    nextChangeLabel: 'Continuous',
  };

  const fmtWeekdayTime = (d: Date) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);

  // 2. FOREX: Sun 17:00 ET -> Fri 17:00 ET
  const fxClosed =
    isWeekendAllDay ||
    (ny.weekday === 0 && ny.minutesOfDay < 17 * 60) ||
    (ny.weekday === 5 && ny.minutesOfDay >= 17 * 60);
  const fxSunOpenDate = findNextNyWallTime(nowMs, 0, 17, 0);
  const fxFriCloseDate = findNextNyWallTime(nowMs, 5, 17, 0);
  const fxNextDate = fxClosed ? fxSunOpenDate : fxFriCloseDate;
  const forex: MarketHourStatus = {
    market: 'forex',
    label: 'Forex (FX)',
    isOpen: !fxClosed,
    state: fxClosed ? 'CLOSED' : 'OPEN',
    reason: fxClosed
      ? 'Closed for weekend (reopens Sunday 17:00 ET).'
      : 'Open 24/5 interbank market.',
    regularHoursLocal: `${fmtWeekdayTime(fxSunOpenDate)} – ${fmtWeekdayTime(fxFriCloseDate)} (${safeTz})`,
    nextChangeLabel: fxClosed
      ? `Opens ${formatDateInTimezone(fxNextDate, safeTz)}`
      : `Closes ${formatDateInTimezone(fxNextDate, safeTz)}`,
  };

  // 3. METALS & FUTURES (CME/COMEX/NYMEX): Sun 18:00 ET -> Fri 17:00 ET, daily break 17:00–18:00 ET
  const dailyBreak = ny.minutesOfDay >= 17 * 60 && ny.minutesOfDay < 18 * 60;
  const cmeClosed =
    isWeekendAllDay ||
    (ny.weekday === 0 && ny.minutesOfDay < 18 * 60) ||
    (ny.weekday === 5 && ny.minutesOfDay >= 17 * 60) ||
    dailyBreak;
  const cmeOpenLocal = formatEtTimeInUserTz(18, 0, safeTz, nowMs);
  const cmeCloseLocal = formatEtTimeInUserTz(17, 0, safeTz, nowMs);
  const cmeSunOpenDate = findNextNyWallTime(nowMs, 0, 18, 0);
  const cmeNextDate = isWeekendAllDay || (ny.weekday === 0 && ny.minutesOfDay < 18 * 60) || (ny.weekday === 5 && ny.minutesOfDay >= 17 * 60)
    ? cmeSunOpenDate
    : dailyBreak
      ? findNextNyWallTime(nowMs, null, 18, 0)
      : findNextNyWallTime(nowMs, null, 17, 0);

  const metals: MarketHourStatus = {
    market: 'metals',
    label: 'Metals (Gold / Silver)',
    isOpen: !cmeClosed,
    state: cmeClosed ? 'CLOSED' : 'OPEN',
    reason: dailyBreak && !isWeekendAllDay && ny.weekday !== 5
      ? 'Daily CME maintenance break (17:00–18:00 ET).'
      : cmeClosed
        ? 'Closed for weekend (reopens Sunday 18:00 ET).'
        : 'Open (CME Globex session).',
    regularHoursLocal: `${fmtWeekdayTime(cmeSunOpenDate)} – ${fmtWeekdayTime(fxFriCloseDate)} (daily break ${cmeCloseLocal}–${cmeOpenLocal})`,
    nextChangeLabel: cmeClosed
      ? `Opens ${formatDateInTimezone(cmeNextDate, safeTz)}`
      : `Next break/close ${formatDateInTimezone(cmeNextDate, safeTz)}`,
  };

  const futures: MarketHourStatus = {
    ...metals,
    market: 'futures',
    label: 'Futures (ES / NQ / CL)',
  };

  // 4. US STOCKS / INDICES: Mon-Fri 09:30–16:00 ET regular, 04:00–09:30 pre, 16:00–20:00 after
  const isStockWeekend = ny.weekday === 0 || ny.weekday === 6;
  const isRegularStock =
    !isStockWeekend && ny.minutesOfDay >= 9 * 60 + 30 && ny.minutesOfDay < 16 * 60;
  const isPreMarket =
    !isStockWeekend && ny.minutesOfDay >= 4 * 60 && ny.minutesOfDay < 9 * 60 + 30;
  const isAfterHours =
    !isStockWeekend && ny.minutesOfDay >= 16 * 60 && ny.minutesOfDay < 20 * 60;
  const nyOpenLocal = formatEtTimeInUserTz(9, 30, safeTz, nowMs);
  const nyCloseLocal = formatEtTimeInUserTz(16, 0, safeTz, nowMs);

  let nextStockDate: Date;
  if (isRegularStock) {
    nextStockDate = findNextNyWallTime(nowMs, null, 16, 0);
  } else if (isPreMarket) {
    nextStockDate = findNextNyWallTime(nowMs, null, 9, 30);
  } else if (ny.weekday === 5 && ny.minutesOfDay >= 16 * 60) {
    nextStockDate = findNextNyWallTime(nowMs, 1, 9, 30);
  } else if (isStockWeekend) {
    nextStockDate = findNextNyWallTime(nowMs, 1, 9, 30);
  } else if (ny.minutesOfDay < 9 * 60 + 30) {
    nextStockDate = findNextNyWallTime(nowMs, null, 9, 30);
  } else {
    nextStockDate = findNextNyWallTime(nowMs, null, 9, 30);
  }

  const stocks: MarketHourStatus = {
    market: 'stocks',
    label: 'US Stocks & Indices',
    isOpen: isRegularStock,
    state: isRegularStock
      ? 'OPEN'
      : isPreMarket
        ? 'PRE_MARKET'
        : isAfterHours
          ? 'AFTER_HOURS'
          : 'CLOSED',
    reason: isRegularStock
      ? 'Regular US equity market session is live.'
      : isPreMarket
        ? 'Pre-market extended hours (regular open at 09:30 ET).'
        : isAfterHours
          ? 'After-hours extended trading (regular close was 16:00 ET).'
          : isStockWeekend
            ? 'Closed for weekend (reopens Monday 09:30 ET).'
            : 'Closed overnight (regular hours 09:30–16:00 ET).',
    regularHoursLocal: `Mon–Fri ${nyOpenLocal}–${nyCloseLocal} (${safeTz})`,
    nextChangeLabel: isRegularStock
      ? `Closes ${formatDateInTimezone(nextStockDate, safeTz)}`
      : `Opens ${formatDateInTimezone(nextStockDate, safeTz)}`,
  };

  return { stocks, crypto, forex, metals, futures };
}

export function getActiveSessionsAtTimestamp(unixSeconds: number): TradingSessionId[] {
  return getActiveSessionsAtTime(unixSeconds, 'institutional', false);
}

export function getPrimarySessionAtTimestamp(unixSeconds: number): TradingSessionId | 'off_hours' {
  const primary = getPrimarySessionAtTime(unixSeconds, 'institutional', false);
  return primary === 'off' ? 'off_hours' : primary;
}

export function getLocalDateString(unixSeconds: number, timeZone: string): string {
  const safeTz = safeTimeZone(timeZone);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(unixSeconds * 1000));
}

export function getSessionStatusSnapshot(
  timezone: string,
  region: string,
  userSelectedSessions: TradingSessionId[],
  nowMs = Date.now(),
): SessionStatusSnapshot {
  const safeTz = safeTimeZone(timezone);
  const nowDate = new Date(nowMs);
  const nowSec = Math.floor(nowMs / 1000);
  const activeNow = getActiveSessionsAtTimestamp(nowSec);
  const marketHours = getMarketHoursSnapshot(safeTz, nowMs);

  const shortTz = getShortTimezoneLabel(safeTz, nowSec);
  const windows: SessionWindowInfo[] = (['asian', 'london', 'new_york'] as TradingSessionId[]).map((id) => {
    const rule = MARKET_SESSION_RULES[id];
    const startUtc = convertExchangeClockToTargetClock(
      rule.exchangeTimeZone,
      rule.institutionalOpenMin,
      'UTC',
      nowSec,
    );
    const endUtc = convertExchangeClockToTargetClock(
      rule.exchangeTimeZone,
      rule.institutionalCloseMin,
      'UTC',
      nowSec,
    );
    const localRange = getSessionLocalWindowLabel(id, safeTz, 'institutional', nowSec);
    return {
      id,
      label: SESSION_LABELS[id],
      utcRange: `${startUtc}–${endUtc} UTC`,
      localRange: `${localRange} ${shortTz}`,
      isActiveNow: activeNow.includes(id),
      isSelectedByUser: userSelectedSessions.includes(id),
    };
  });

  const localTimeFormatted = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(nowDate);

  const isWithinUserSchedule = activeNow.some((s) => userSelectedSessions.includes(s));

  return {
    timezone: safeTz,
    region,
    localTimeFormatted,
    tradeDateLocal: getLocalDateString(nowSec, safeTz),
    activeSessionIds: activeNow,
    currentPrimarySession: getPrimarySessionAtTimestamp(nowSec),
    isWithinUserSchedule,
    windows,
    marketHours,
  };
}
