import type { Order, OrderItem } from '@/types';

declare global {
  interface Window {
    fbq?: (...args: any[]) => void;
    _fbq?: any;
  }
}

const RAW_META_PIXEL_ID = (process.env.NEXT_PUBLIC_META_PIXEL_ID || '').trim();
export const META_PIXEL_ID = /^\d+$/.test(RAW_META_PIXEL_ID) ? RAW_META_PIXEL_ID : '';
export const META_PIXEL_CURRENCY = 'BDT';

/**
 * Returns true when running inside the Capacitor native Android/iOS shell.
 * Browser Meta Pixel is skipped inside the native app so website traffic
 * metrics remain clean.
 */
export function isNativeMetaPixelExcluded(): boolean {
  if (typeof window === 'undefined') return true;
  const cap = (window as any).Capacitor;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return Boolean(
    (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) ||
      (cap && typeof cap.getPlatform === 'function' && cap.getPlatform() !== 'web') ||
      (window as any).isNativeApp === true ||
      (window as any).isApp === true ||
      (typeof document !== 'undefined' && document.documentElement.classList.contains('capacitor')) ||
      (typeof window.location !== 'undefined' &&
        (window.location.protocol === 'capacitor:' || window.location.protocol === 'ionic:')) ||
      /Capacitor|JamanotApp/i.test(ua)
  );
}

export function isMetaPixelEnabled(): boolean {
  return Boolean(META_PIXEL_ID) && typeof window !== 'undefined' && !isNativeMetaPixelExcluded();
}

export function trackMetaEvent(
  eventName: string,
  params?: Record<string, any>,
  options?: { eventID?: string }
): void {
  if (!isMetaPixelEnabled()) return;
  const fbq = window.fbq;
  if (typeof fbq !== 'function') return;
  try {
    if (options?.eventID) {
      fbq('track', eventName, params || {}, { eventID: options.eventID });
    } else if (params) {
      fbq('track', eventName, params);
    } else {
      fbq('track', eventName);
    }
  } catch (err) {
    console.warn(`[MetaPixel] Failed to track ${eventName}:`, err);
  }
}

export function trackMetaPageView(): void {
  trackMetaEvent('PageView');
}

function summarizeItems(items: OrderItem[]) {
  const safeItems = Array.isArray(items) ? items : [];
  let numItems = 0;
  let totalValue = 0;
  const contentIds: string[] = [];
  const contents: Array<{ id: string; quantity: number; item_price?: number }> = [];

  for (const item of safeItems) {
    if (!item) continue;
    const qty = typeof item.quantity === 'number' && item.quantity > 0 ? item.quantity : 1;
    const price =
      typeof item.price === 'number' && Number.isFinite(item.price) && item.price >= 0
        ? item.price
        : undefined;
    const id = String(item.id || item.name || 'item');

    numItems += qty;
    if (price !== undefined) {
      totalValue += price * qty;
    }
    contentIds.push(id);
    contents.push(price !== undefined ? { id, quantity: qty, item_price: price } : { id, quantity: qty });
  }

  return {
    numItems,
    totalValue: Math.round(totalValue * 100) / 100,
    contentIds,
    contents,
  };
}

export function trackMetaAddToCart(items: OrderItem[], shopName?: string): void {
  if (!Array.isArray(items) || items.length === 0) return;
  const { numItems, totalValue, contentIds, contents } = summarizeItems(items);
  const firstName = items[0]?.name;

  trackMetaEvent('AddToCart', {
    content_ids: contentIds,
    contents,
    content_type: 'product',
    content_name: shopName || firstName || 'Cart Item',
    num_items: numItems,
    value: totalValue,
    currency: META_PIXEL_CURRENCY,
  });
}

export function trackMetaPurchase(order: Order): void {
  if (!order || order.isBlockedUserOrder) return;
  const { numItems, totalValue: itemsTotal, contentIds, contents } = summarizeItems(order.items);
  const baseProductCost =
    typeof order.productCost === 'number' && Number.isFinite(order.productCost) && order.productCost >= 0
      ? order.productCost
      : itemsTotal;
  const deliveryFee =
    typeof order.deliveryFee === 'number' && Number.isFinite(order.deliveryFee) && order.deliveryFee > 0
      ? order.deliveryFee
      : 0;
  const processingFee =
    typeof order.processingFee === 'number' && Number.isFinite(order.processingFee) && order.processingFee > 0
      ? order.processingFee
      : 0;
  const orderValue = Math.round((baseProductCost + deliveryFee + processingFee) * 100) / 100;

  // Deduplicate per order ID on this browser in case of retry
  if (typeof window !== 'undefined' && order.id) {
    try {
      const key = `jamanot_meta_purchase_${order.id}`;
      if (window.localStorage.getItem(key) === '1') return;
      window.localStorage.setItem(key, '1');
    } catch {
      // ignore storage errors
    }
  }

  trackMetaEvent(
    'Purchase',
    {
      order_id: order.id,
      content_ids: contentIds,
      contents,
      content_type: 'product',
      content_name: order.title || order.service || 'Order',
      num_items: numItems || 1,
      value: orderValue,
      currency: META_PIXEL_CURRENCY,
    },
    order.id ? { eventID: `order_${order.id}` } : undefined
  );
}

export function trackMetaCompleteRegistration(method: 'google' | 'email', uid?: string): void {
  if (!isMetaPixelEnabled()) return;

  if (uid) {
    try {
      const key = `jamanot_meta_reg_${uid}`;
      if (window.localStorage.getItem(key) === '1') return;
      window.localStorage.setItem(key, '1');
    } catch {
      // ignore storage errors
    }
  }

  trackMetaEvent(
    'CompleteRegistration',
    {
      content_name: method === 'google' ? 'Google Sign Up' : 'Email Sign Up',
      registration_method: method,
      status: true,
    },
    uid ? { eventID: `reg_${uid}` } : undefined
  );
}
