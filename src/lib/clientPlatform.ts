import type { Order, OrderClientOs, OrderSourcePlatform } from '@/types';

export interface ClientEnvironmentSnapshot {
  userAgent?: string;
  navigatorPlatform?: string;
  maxTouchPoints?: number;
  referrer?: string;
  protocol?: string;
  capacitorPlatform?: string;
  capacitorIsNative?: boolean;
  isNativeFlag?: boolean;
  hasCapacitorClass?: boolean;
  displayModeStandalone?: boolean;
  displayModeFullscreen?: boolean;
  displayModeTwa?: boolean;
  navigatorStandalone?: boolean;
}

export interface DetectedClientOrderContext {
  orderPlatform: OrderSourcePlatform;
  clientOs: OrderClientOs;
}

/**
 * Pure detection of client OS and channel (Mobile App vs Website) from a browser/Capacitor snapshot.
 * Accepts an explicit snapshot for deterministic unit testing.
 */
export function detectClientOrderContextFromSnapshot(
  snap: ClientEnvironmentSnapshot
): DetectedClientOrderContext {
  const ua = snap.userAgent || '';
  const navPlatform = snap.navigatorPlatform || '';
  const maxTouchPoints = snap.maxTouchPoints ?? 0;
  const referrer = snap.referrer || '';
  const capPlat = (snap.capacitorPlatform || '').toLowerCase();

  let clientOs: OrderClientOs = 'other';
  if (capPlat === 'android') {
    clientOs = 'android';
  } else if (capPlat === 'ios') {
    clientOs = 'ios';
  } else if (
    /Android/i.test(ua) ||
    /AndroidApp/i.test(ua) ||
    referrer.includes('android-app://')
  ) {
    clientOs = 'android';
  } else if (
    /iPhone|iPad|iPod/i.test(ua) ||
    (navPlatform === 'MacIntel' && maxTouchPoints > 1)
  ) {
    clientOs = 'ios';
  }

  const isCapacitorShell = Boolean(
    snap.capacitorIsNative ||
      capPlat === 'android' ||
      capPlat === 'ios' ||
      snap.hasCapacitorClass ||
      snap.protocol === 'capacitor:' ||
      snap.protocol === 'ionic:' ||
      snap.isNativeFlag ||
      /Capacitor|JamanotApp|AndroidApp/i.test(ua)
  );

  const isTwa = Boolean(
    snap.displayModeTwa ||
      referrer.includes('android-app://com.jamanot.app') ||
      referrer.includes('com.jamanot.app')
  );

  const isMobileInstalledPwa = Boolean(
    (clientOs === 'android' || clientOs === 'ios') &&
      (snap.displayModeStandalone ||
        snap.displayModeFullscreen ||
        snap.navigatorStandalone)
  );

  const orderPlatform: OrderSourcePlatform =
    isCapacitorShell || isTwa || isMobileInstalledPwa ? 'MOBILE_APP' : 'WEB';

  return { orderPlatform, clientOs };
}

/** Captures the live browser / Capacitor environment and detects platform + OS. */
export function detectClientOrderContext(): DetectedClientOrderContext {
  if (typeof window === 'undefined') {
    return { orderPlatform: 'WEB', clientOs: 'other' };
  }

  const cap = (window as any).Capacitor;
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const match = (query: string) =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false;

  return detectClientOrderContextFromSnapshot({
    userAgent: nav?.userAgent || nav?.vendor || '',
    navigatorPlatform: nav?.platform || '',
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    referrer: typeof document !== 'undefined' ? document.referrer || '' : '',
    protocol: typeof window.location !== 'undefined' ? window.location.protocol : '',
    capacitorPlatform:
      cap && typeof cap.getPlatform === 'function' ? cap.getPlatform() : undefined,
    capacitorIsNative: Boolean(
      cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()
    ),
    isNativeFlag: Boolean((window as any).isNativeApp === true || (window as any).isApp === true),
    hasCapacitorClass: Boolean(
      typeof document !== 'undefined' && document.documentElement.classList.contains('capacitor')
    ),
    displayModeStandalone: match('(display-mode: standalone)'),
    displayModeFullscreen: match('(display-mode: fullscreen)'),
    displayModeTwa: match('(display-mode: twa)'),
    navigatorStandalone: Boolean((nav as any)?.standalone === true),
  });
}

export function formatOrderPlatformLabel(platform?: OrderSourcePlatform | string): string {
  if (platform === 'MOBILE_APP') return 'Mobile App';
  if (platform === 'WEB') return 'Website';
  return 'Untracked';
}

export function formatClientOsLabel(os?: OrderClientOs | string): string {
  if (os === 'android') return 'Android';
  if (os === 'ios') return 'iOS';
  if (os === 'other') return 'Desktop / Other';
  return 'Untracked';
}

export interface OrderPlatformStats {
  totalOrders: number;
  trackedPlatformCount: number;
  mobileAppCount: number;
  websiteCount: number;
  mobileAppPercent: number;
  websitePercent: number;
  trackedOsCount: number;
  androidCount: number;
  iosCount: number;
  otherOsCount: number;
  androidPercent: number;
  iosPercent: number;
  otherOsPercent: number;
  mobileOsCombinedCount: number;
  mobileOsCombinedPercent: number;
}

/**
 * Computes Mobile App vs Website and iOS / Android OS percentages over tracked orders.
 */
export function computeOrderPlatformStats(orders: Iterable<Order>): OrderPlatformStats {
  let totalOrders = 0;
  let mobileAppCount = 0;
  let websiteCount = 0;
  let androidCount = 0;
  let iosCount = 0;
  let otherOsCount = 0;

  for (const o of orders) {
    if (!o) continue;
    totalOrders += 1;
    if (o.orderPlatform === 'MOBILE_APP') mobileAppCount += 1;
    else if (o.orderPlatform === 'WEB') websiteCount += 1;

    if (o.clientOs === 'android') androidCount += 1;
    else if (o.clientOs === 'ios') iosCount += 1;
    else if (o.clientOs === 'other') otherOsCount += 1;
  }

  const trackedPlatformCount = mobileAppCount + websiteCount;
  const mobileAppPercent =
    trackedPlatformCount > 0 ? Math.round((mobileAppCount / trackedPlatformCount) * 100) : 0;
  const websitePercent = trackedPlatformCount > 0 ? 100 - mobileAppPercent : 0;

  const trackedOsCount = androidCount + iosCount + otherOsCount;
  const androidPercent =
    trackedOsCount > 0 ? Math.round((androidCount / trackedOsCount) * 100) : 0;
  const iosPercent =
    trackedOsCount > 0 ? Math.round((iosCount / trackedOsCount) * 100) : 0;
  const otherOsPercent =
    trackedOsCount > 0 ? Math.max(0, 100 - androidPercent - iosPercent) : 0;

  const mobileOsCombinedCount = androidCount + iosCount;
  const mobileOsCombinedPercent =
    trackedOsCount > 0 ? Math.round((mobileOsCombinedCount / trackedOsCount) * 100) : 0;

  return {
    totalOrders,
    trackedPlatformCount,
    mobileAppCount,
    websiteCount,
    mobileAppPercent,
    websitePercent,
    trackedOsCount,
    androidCount,
    iosCount,
    otherOsCount,
    androidPercent,
    iosPercent,
    otherOsPercent,
    mobileOsCombinedCount,
    mobileOsCombinedPercent,
  };
}
