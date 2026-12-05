import type { ActiveMode, AdminCustomModalConfig, UserProfile } from '@/types';
import { detectClientOrderContext } from './clientPlatform';

export type NormalizedModalFrequency =
  | 'ONCE_EVER'
  | 'ONCE_PER_SESSION'
  | 'DAILY'
  | 'ALWAYS';

export const STICKY_MODAL_TRIGGERS = new Set<string>([
  'FIRST_VISIT',
  'TIME_DELAY_5S',
  'TIME_DELAY_10S',
  'SCROLL_50',
  'EXIT_INTENT',
]);

export const ACTION_MODAL_FRESHNESS_MS = 15_000;

export function formatLocalDateStr(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses "HH:mm" (24h) or "hh:mm AM/PM" (12h) into minutes from midnight [0..1439].
 * Returns null for empty or invalid strings so missing times are never mistaken for 08:00.
 */
export function parseModalTimeToMinutes(tStr?: string): number | null {
  if (!tStr || typeof tStr !== 'string') return null;
  const trimmed = tStr.trim().toUpperCase();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/);
  if (!match) return null;

  let hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const ampm = match[3];

  if (isNaN(hour) || isNaN(minute) || minute < 0 || minute > 59) return null;

  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    if (ampm === 'AM') {
      if (hour === 12) hour = 0;
    } else if (hour !== 12) {
      hour += 12;
    }
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  return hour * 60 + minute;
}

export function normalizeModalTrigger(trigger?: string): string {
  return (trigger || 'FIRST_VISIT').trim().toUpperCase();
}

export function normalizeModalFrequency(
  modal: Pick<AdminCustomModalConfig, 'displayFrequency' | 'repeatedDaily'>
): NormalizedModalFrequency {
  if (modal.repeatedDaily) return 'DAILY';
  const raw = (modal.displayFrequency || 'ONCE_PER_SESSION').trim().toUpperCase();
  if (raw === 'ONCE_EVER') return 'ONCE_EVER';
  if (raw === 'DAILY') return 'DAILY';
  if (raw === 'ALWAYS' || raw === 'EVERY_TIME') return 'ALWAYS';
  return 'ONCE_PER_SESSION';
}

export function isModalEnabled(modal: AdminCustomModalConfig): boolean {
  const enabled =
    modal.isEnabled !== undefined ? modal.isEnabled : modal.enabled !== false;
  return Boolean(enabled && modal.imageUrl && modal.imageUrl.trim());
}

function buildLocalDateTimeMs(
  dateStr: string,
  minutesFromMidnight: number,
  endOfMinute = false
): number | null {
  const parts = dateStr.split('-').map((p) => parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return null;
  const [year, month, day] = parts;
  const hours = Math.floor(minutesFromMidnight / 60);
  const mins = minutesFromMidnight % 60;
  const d = new Date(
    year,
    month - 1,
    day,
    hours,
    mins,
    endOfMinute ? 59 : 0,
    endOfMinute ? 999 : 0
  );
  return isNaN(d.getTime()) ? null : d.getTime();
}

/**
 * Evaluates whether a modal is currently within its admin-configured date & time window.
 */
export function isModalInSchedule(
  modal: AdminCustomModalConfig,
  now: Date = new Date()
): boolean {
  if (modal.expiresAt) {
    const expMs = new Date(modal.expiresAt).getTime();
    if (!isNaN(expMs) && now.getTime() > expMs) return false;
  }

  const startDate = modal.startDate?.trim() || '';
  const endDate = modal.endDate?.trim() || '';
  const startMin = parseModalTimeToMinutes(modal.startTime || modal.scheduledTime);
  const endMin = parseModalTimeToMinutes(modal.endTime || modal.expiryTime);

  const todayStr = formatLocalDateStr(now);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const isDaily = Boolean(
    modal.repeatedDaily || normalizeModalFrequency(modal) === 'DAILY'
  );

  if (startDate && endDate && startDate > endDate) {
    return false;
  }

  if (isDaily) {
    if (startDate && todayStr < startDate) return false;
    if (endDate && todayStr > endDate) return false;

    if (startMin !== null && endMin !== null) {
      if (startMin <= endMin) {
        return currentMinutes >= startMin && currentMinutes <= endMin;
      }
      // Overnight daily window (e.g. 22:00 to 02:00)
      if (startDate && todayStr === startDate && currentMinutes < startMin) {
        return false;
      }
      if (endDate && todayStr === endDate && currentMinutes > endMin) {
        return false;
      }
      return currentMinutes >= startMin || currentMinutes <= endMin;
    }

    if (startMin !== null) return currentMinutes >= startMin;
    if (endMin !== null) return currentMinutes <= endMin;
    return true;
  }

  // Non-daily: continuous date+time window when both dates exist
  if (startDate && endDate) {
    const startMs = buildLocalDateTimeMs(startDate, startMin ?? 0, false);
    const endMs = buildLocalDateTimeMs(endDate, endMin ?? 23 * 60 + 59, true);
    if (startMs === null || endMs === null || startMs > endMs) return false;
    const nowMs = now.getTime();
    return nowMs >= startMs && nowMs <= endMs;
  }

  if (startDate) {
    if (todayStr < startDate) return false;
    if (startMin !== null && endMin !== null && startMin > endMin) {
      if (todayStr === startDate) return currentMinutes >= startMin;
      return currentMinutes <= endMin;
    }
    if (todayStr === startDate && startMin !== null && currentMinutes < startMin) {
      return false;
    }
    if (endMin !== null && currentMinutes > endMin) {
      return false;
    }
    return true;
  }

  if (endDate) {
    if (todayStr > endDate) return false;
    if (startMin !== null && endMin !== null && startMin > endMin) {
      if (todayStr === endDate && currentMinutes > endMin) return false;
      return currentMinutes >= startMin || currentMinutes <= endMin;
    }
    if (todayStr === endDate && endMin !== null && currentMinutes > endMin) {
      return false;
    }
    if (startMin !== null && currentMinutes < startMin) {
      return false;
    }
    return true;
  }

  // Neither startDate nor endDate set -> time-of-day window
  if (startMin !== null && endMin !== null) {
    if (startMin <= endMin) {
      return currentMinutes >= startMin && currentMinutes <= endMin;
    }
    return currentMinutes >= startMin || currentMinutes <= endMin;
  }
  if (startMin !== null) return currentMinutes >= startMin;
  if (endMin !== null) return currentMinutes <= endMin;
  return true;
}

export function isCurrentClientMobileApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (detectClientOrderContext().orderPlatform === 'MOBILE_APP') return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return (
    /wv|TWA|AndroidApp|JamanotApp|Jamanot/i.test(ua) ||
    /(iPhone|iPod|iPad).*AppleWebKit(?!.*Safari)/i.test(ua)
  );
}

export function doesModalMatchPlatform(
  modal: AdminCustomModalConfig,
  isMobileAppUser: boolean
): boolean {
  const audienceUpper = (modal.targetAudience || '').trim().toUpperCase();
  const platform = (
    modal.targetPlatform ||
    (audienceUpper === 'WEBSITE_USERS' || audienceUpper === 'WEBSITE'
      ? 'WEB'
      : audienceUpper === 'MOBILE_APP_USERS' || audienceUpper === 'MOBILE_APP'
      ? 'MOBILE_APP'
      : 'ALL')
  )
    .trim()
    .toUpperCase();

  if (platform === 'MOBILE_APP' && !isMobileAppUser) return false;
  if (platform === 'WEB' && isMobileAppUser) return false;
  return true;
}

export function doesModalMatchAudience(
  modal: AdminCustomModalConfig,
  user: UserProfile | null,
  activeMode?: ActiveMode,
  doesUserMatchSegment?: (u: UserProfile, segment: string) => boolean
): boolean {
  const audience = (modal.targetAudience || 'ALL').trim().toUpperCase();

  if (
    audience === 'ALL' ||
    audience === 'WEBSITE_USERS' ||
    audience === 'MOBILE_APP_USERS' ||
    audience === 'WEBSITE' ||
    audience === 'MOBILE_APP'
  ) {
    return true;
  }
  if (audience === 'LOGGED_OUT') {
    return !user;
  }
  if (audience === 'LOGGED_IN') {
    return Boolean(user);
  }
  if (!user) return false;

  const isStoreAccount = Boolean(
    user.isStoreApproved ||
      user.role === 'store' ||
      user.isStore ||
      Boolean(user.storeId) ||
      activeMode === 'store'
  );
  const isAdminAccount = Boolean(
    user.isAdmin || user.role === 'admin' || activeMode === 'admin'
  );
  const isActiveHelper = Boolean(
    !isStoreAccount &&
      !isAdminAccount &&
      (activeMode === 'helper' || (user.isHelper && activeMode !== 'customer'))
  );
  const isActiveCustomer = Boolean(
    !isStoreAccount && !isAdminAccount && !isActiveHelper
  );

  if (audience === 'CUSTOMERS' || audience === 'CUSTOMER') {
    return isActiveCustomer;
  }
  if (audience === 'HELPERS' || audience === 'HELPER') {
    return isActiveHelper;
  }
  if (audience === 'COMMUTER_HELPERS') {
    return isActiveHelper && user.helperType !== 'dedicated';
  }
  if (audience === 'DEDICATED_HELPERS' || audience === 'DEDICATED_HELPER') {
    return isActiveHelper && user.helperType === 'dedicated';
  }

  const customSegments = [
    'MULTIPLE_ORDERS',
    'WEEKLY_2_ORDERS',
    'WEEKLY_1_ORDERS',
    'INACTIVE_1_WEEK',
    'INACTIVE_2_WEEKS',
    'NEVER_ORDERED',
    'RARE_ORDERS_WEEK',
    'RARE_ORDERS_MONTH',
    'NEW_REGISTERED',
  ];
  if (customSegments.includes(audience)) {
    return doesUserMatchSegment ? doesUserMatchSegment(user, audience) : false;
  }

  return true;
}

/**
 * Returns milliseconds until the next minute boundary when any enabled modal has
 * a time/date schedule, so scheduled modals open or expire right on time.
 */
export function getNextModalScheduleCheckDelayMs(
  modals: AdminCustomModalConfig[],
  now: Date = new Date()
): number | null {
  const hasScheduledModal = modals.some((m) => {
    if (!isModalEnabled(m)) return false;
    return Boolean(
      m.startDate ||
        m.endDate ||
        m.startTime ||
        m.scheduledTime ||
        m.endTime ||
        m.expiryTime ||
        m.expiresAt
    );
  });
  if (!hasScheduledModal) return null;

  const msIntoMinute = now.getSeconds() * 1000 + now.getMilliseconds();
  return Math.max(1000, 60_000 - msIntoMinute + 150);
}
