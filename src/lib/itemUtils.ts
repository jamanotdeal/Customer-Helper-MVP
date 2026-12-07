import { Order, OrderItem, ShopOrder } from '@/types';

/**
 * Utilities for formatting item quantity and units
 */

/**
 * Formats item quantity and unit into a clean, standard display string.
 * Prevents redundant numbers such as "5 ১ কেজি" by stripping leading 1/১
 * from units like "১ কেজি", "১ লিটার", "১ পিস", "১ প্যাকেট", "1 kg", etc.
 * 
 * Examples:
 * - (5, "১ কেজি") => "5 কেজি"
 * - (1, "১ কেজি") => "1 কেজি"
 * - (5, "কেজি") => "5 কেজি"
 * - (3, "১ পিস") => "3 পিস"
 * - (2, "১টি") => "2 টি"
 * - (2, "৫০০ গ্রাম") => "2 × ৫০০ গ্রাম"
 * - (1, "৫০০ গ্রাম") => "৫০০ গ্রাম"
 * - (5, undefined) => "5"
 */
export const formatItemQuantityUnit = (
  qty: number,
  rawUnit?: string,
  rawQty?: string | number
): string => {
  let unit = (rawUnit || '').trim();

  // If no unit provided, check if rawQty has non-numeric text (e.g. "২ কেজি")
  if (!unit && typeof rawQty === 'string') {
    const textWithoutNum = rawQty.replace(/[0-9.০-৯\s]+/g, '').trim();
    if (textWithoutNum) {
      unit = textWithoutNum;
    }
  }

  if (!unit) {
    return `${qty}`;
  }

  // Remove leading "1" or "১" with optional "টি"/"টা" and spaces (e.g. "১ কেজি" -> "কেজি", "১টি" -> "টি", "1 kg" -> "kg", "১ পিস" -> "পিস", "১ প্যাকেট" -> "প্যাকেট")
  const leadingOneRegex = /^[1১]\s*(টি|টা)?\s*/i;
  if (leadingOneRegex.test(unit)) {
    const stripped = unit.replace(leadingOneRegex, '').trim();
    if (!stripped) {
      // It was just "1" or "১" or "১টি"
      return unit.includes('টি') ? `${qty} টি` : unit.includes('টা') ? `${qty} টা` : `${qty}`;
    }
    return `${qty} ${stripped}`;
  }

  // If the unit starts with a number like "500 গ্রাম", "250 গ্রাম"
  if (/^[0-9০-৯]/.test(unit)) {
    return qty > 1 ? `${qty} × ${unit}` : unit;
  }

  // Otherwise (e.g. "কেজি", "লিটার", "পিস", "kg", "প্যাকেট")
  return `${qty} ${unit}`;
};

/**
 * Normalizes item names for loose comparison (removes (x2), x2, trailing spaces, lowercases).
 */
export const normalizeItemName = (name: string): string => {
  return (name || '')
    .toLowerCase()
    .replace(/\s*[×x]\s*\d+/g, '')
    .replace(/\s*\(\s*[×x]?\s*\d+\s*\)/g, '')
    .trim();
};

/**
 * Parses numeric quantity of an item, supporting Bengali and English digits.
 */
export const getItemQuantityNum = (item: { qty?: string | number; quantity?: number; unit?: string }): number => {
  if (typeof item.quantity === 'number' && item.quantity > 0) return item.quantity;
  if (typeof item.qty === 'number' && item.qty > 0) return item.qty;
  if (typeof item.qty === 'string') {
    const bengaliNormalized = item.qty.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
    const multMatch = bengaliNormalized.match(/^(\d+(?:\.\d+)?)\s*[×x*]/i);
    if (multMatch) {
      const mult = parseFloat(multMatch[1]);
      if (!isNaN(mult) && mult > 0) return mult;
    }
    if (/(?:গ্রাম|gm|gram|ml|মিলি)/i.test(bengaliNormalized)) {
      const parsed = parseFloat(bengaliNormalized);
      if (!isNaN(parsed) && parsed >= 20) return 1;
    }
    const parsed = parseFloat(bengaliNormalized);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  if (typeof item.unit === 'string') {
    const bengaliNormalized = item.unit.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
    const multMatch = bengaliNormalized.match(/^(\d+(?:\.\d+)?)\s*[×x*]/i);
    if (multMatch) {
      const mult = parseFloat(multMatch[1]);
      if (!isNaN(mult) && mult > 0) return mult;
    }
    if (/(?:গ্রাম|gm|gram|ml|মিলি)/i.test(bengaliNormalized)) {
      const parsed = parseFloat(bengaliNormalized);
      if (!isNaN(parsed) && parsed >= 20) return 1;
    }
    const parsed = parseFloat(bengaliNormalized);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return 1;
};

/**
 * Resolves the unit price of an order item:
 * 1. From connected active ShopOrders (via itemsWithPrice matching item ID or normalized name)
 * 2. From item.price (if set and > 0, and not unconfirmed custom item)
 */
export const getItemUnitPrice = (
  it: OrderItem,
  shopOrders: ShopOrder[] = [],
  parentOrderId?: string
): number | undefined => {
  if (!it) return undefined;

  // 1. From active ShopOrders (strictly scoped to this parent order) - shop price takes priority
  const activeSOs = shopOrders.filter((so) => {
    if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return false;
    if (parentOrderId) return so.parentOrderId === parentOrderId;
    return !so.parentOrderId;
  });
  const cleanName = (it.name || '').toLowerCase().trim();
  const itNorm = normalizeItemName(it.name || '');

  for (const so of activeSOs) {
    if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
      const match = so.itemsWithPrice.find((ip: any) => {
        if (it.id && (ip.itemId === it.id || ip.originalId === it.id)) return true;
        const ipName = (ip.name || '').toLowerCase().trim();
        const ipNorm = normalizeItemName(ip.name || '');
        if (cleanName && ipName && (cleanName === ipName || cleanName.includes(ipName) || ipName.includes(cleanName))) return true;
        if (itNorm && ipNorm && (itNorm === ipNorm || (itNorm.length > 1 && ipNorm.length > 1 && (itNorm.includes(ipNorm) || ipNorm.includes(itNorm))))) return true;
        return false;
      });
      if (match) {
        const p = typeof match.price === 'number' ? match.price : parseFloat(String(match.price || '0'));
        if (!isNaN(p) && p > 0) return p;
      }
    }

    // 1b. Single-item or matching requestText shop order without itemsWithPrice breakdown
    if ((!so.itemsWithPrice || so.itemsWithPrice.length === 0) && so.price !== undefined) {
      const soPriceNum = typeof so.price === 'number' ? so.price : parseFloat(String(so.price || '0'));
      if (!isNaN(soPriceNum) && soPriceNum > 0) {
        let isDirectMatch = false;
        if (so.requestText) {
          const rawLines = so.requestText.split(/\r?\n/).filter((l) => !l.startsWith('নোট:'));
          for (const line of rawLines) {
            const parts = line.split(/,/).map((p) => p.trim()).filter(Boolean);
            for (const p of parts) {
              const pClean = p.toLowerCase().trim();
              const pNorm = normalizeItemName(p);
              if (pClean && (cleanName === pClean || cleanName.includes(pClean) || pClean.includes(cleanName))) {
                isDirectMatch = true;
                break;
              }
              if (pNorm && (itNorm === pNorm || (itNorm.length > 1 && pNorm.length > 1 && (itNorm.includes(pNorm) || pNorm.includes(itNorm))))) {
                isDirectMatch = true;
                break;
              }
            }
            if (isDirectMatch) break;
          }
        }
        if (!isDirectMatch && it.storeId && so.shopId && it.storeId === so.shopId) {
          isDirectMatch = true;
        }
        if (isDirectMatch) {
          const qty = getItemQuantityNum(it);
          return Math.round((soPriceNum / (qty > 0 ? qty : 1)) * 100) / 100;
        }
      }
    }
  }

  // 2. Direct price on item (from product catalog, or set by helper / admin)
  const directPrice = typeof it.price === 'number' && !isNaN(it.price) && it.price > 0
    ? it.price
    : (typeof it.price === 'string' && !isNaN(parseFloat(it.price)) && parseFloat(it.price) > 0 ? parseFloat(it.price) : undefined);
  if (directPrice !== undefined && directPrice > 0) {
    if (it.purchased !== false) {
      return directPrice;
    }
  }

  return undefined;
};

/**
 * Checks whether an item was included in active ShopOrders.
 */
export const isItemInShopOrders = (
  it: OrderItem,
  shopOrders: ShopOrder[] = [],
  parentOrderId?: string
): boolean => {
  if (!it) return false;
  const activeSOs = shopOrders.filter((so) => {
    if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return false;
    if (parentOrderId) return so.parentOrderId === parentOrderId;
    return !so.parentOrderId;
  });
  if (activeSOs.length === 0) return false;

  const cleanName = (it.name || '').toLowerCase().trim();
  const itNorm = normalizeItemName(it.name || '');

  return activeSOs.some((so) => {
    if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
      const match = so.itemsWithPrice.some((ip: any) => {
        if (it.id && (ip.itemId === it.id || ip.originalId === it.id)) return true;
        const ipName = (ip.name || '').toLowerCase().trim();
        const ipNorm = normalizeItemName(ip.name || '');
        if (cleanName && ipName && (cleanName === ipName || cleanName.includes(ipName) || ipName.includes(cleanName))) return true;
        if (itNorm && ipNorm && (itNorm === ipNorm || (itNorm.length > 1 && ipNorm.length > 1 && (itNorm.includes(ipNorm) || ipNorm.includes(itNorm))))) return true;
        return false;
      });
      if (match) return true;
    }

    if (it.storeId && so.shopId && it.storeId === so.shopId) {
      return true;
    }

    if (so.requestText) {
      const rawLines = so.requestText.split(/\r?\n/).filter((l) => !l.startsWith('নোট:'));
      for (const line of rawLines) {
        const parts = line.split(/,/).map((p) => p.trim()).filter(Boolean);
        for (const p of parts) {
          const pClean = p.toLowerCase().trim();
          const pNorm = normalizeItemName(p);
          if (pClean && (cleanName === pClean || cleanName.includes(pClean) || pClean.includes(cleanName))) return true;
          if (pNorm && (itNorm === pNorm || (itNorm.length > 1 && pNorm.length > 1 && (itNorm.includes(pNorm) || pNorm.includes(itNorm))))) return true;
        }
      }
    }

    return false;
  });
};

/**
 * Determines helper fulfillment status for an order item:
 * - If explicitly unchecked/marked unpurchased: NOT added
 * - If in an active shop order: ADDED
 * - If explicitly marked purchased: ADDED
 * - If helper confirmed price/source: ADDED
 * - If helper placed shop orders for the order, but omitted this unpriced item: NOT added
 * - If order reached late status (PURCHASED_EXECUTED / ON_THE_WAY / ARRIVED / DELIVERED) and item wasn't purchased: NOT added
 * - Otherwise in planning/initial phase: pending
 */
export const isItemAddedByHelper = (
  it: OrderItem,
  shopOrders: ShopOrder[] = [],
  orderStatus?: string,
  parentOrderId?: string
): { isAdded: boolean; reason: 'in_shop_order' | 'marked_purchased' | 'not_purchased' | 'excluded_from_shop' | 'pending' } => {
  if (!it) return { isAdded: false, reason: 'not_purchased' };

  // 1. Explicitly marked not purchased
  if (it.purchased === false) {
    return { isAdded: false, reason: 'not_purchased' };
  }

  // 2. Explicitly marked purchased
  if (it.purchased === true) {
    return { isAdded: true, reason: 'marked_purchased' };
  }

  // 3. Included in active shop order
  const inSO = isItemInShopOrders(it, shopOrders, parentOrderId);
  if (inSO) {
    return { isAdded: true, reason: 'in_shop_order' };
  }

  // 4. If the item has a confirmed unit price resolved from shop orders or direct price set by helper/admin,
  // and helper hasn't marked it unpurchased, consider it added
  const unitPrice = getItemUnitPrice(it, shopOrders, parentOrderId);
  if (unitPrice !== undefined && unitPrice > 0 && (it.buyFrom || it.storeId || !it.isCustom || (typeof it.price === 'number' && it.price > 0))) {
    return { isAdded: true, reason: 'marked_purchased' };
  }

  const activeSOs = shopOrders.filter((so) => {
    if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return false;
    if (parentOrderId) return so.parentOrderId === parentOrderId;
    return !so.parentOrderId;
  });

  // 5. Helper created active shop orders for other items, but left this item out (and no price was confirmed for it)
  if (activeSOs.length > 0) {
    return { isAdded: false, reason: 'excluded_from_shop' };
  }

  // 6. Order is in processing or later, and item was never confirmed/purchased
  const isLatePhase = ['PURCHASED_EXECUTED', 'ON_THE_WAY', 'ARRIVED', 'DELIVERED'].includes(orderStatus || '');
  if (isLatePhase) {
    return { isAdded: false, reason: 'not_purchased' };
  }

  // 7. Initial / pending phase before helper completes purchasing
  return { isAdded: true, reason: 'pending' };
};

/**
 * Calculates display price breakdown for an item in a shop order or order card.
 * Handles cases where item.price was stored as unit price or as total line price.
 */
export const getShopItemPriceDisplay = (
  item: { name: string; unit?: string; price?: string | number },
  shopOrderTotalPrice?: number
): {
  unitPrice: number;
  qtyNum: number;
  lineTotal: number;
  isMultiQty: boolean;
  breakdownText: string;
} => {
  const rawPrice = typeof item.price === 'number' ? item.price : parseFloat(String(item.price || '0'));
  const qtyNum = getItemQuantityNum({ qty: item.unit, unit: item.unit });
  if (isNaN(rawPrice) || rawPrice <= 0) {
    return { unitPrice: 0, qtyNum, lineTotal: 0, isMultiQty: qtyNum > 1, breakdownText: '' };
  }

  if (qtyNum <= 1) {
    return {
      unitPrice: rawPrice,
      qtyNum: 1,
      lineTotal: rawPrice,
      isMultiQty: false,
      breakdownText: `৳${rawPrice}`,
    };
  }

  // If quantity > 1: determine whether rawPrice was unit price or line total
  let unitPrice = rawPrice;
  let lineTotal = Math.round(rawPrice * qtyNum * 100) / 100;

  if (shopOrderTotalPrice && shopOrderTotalPrice > 0) {
    // 1. If rawPrice * qtyNum strictly exceeds the entire shop order total, rawPrice must be line total
    if (lineTotal > shopOrderTotalPrice + 0.05) {
      lineTotal = rawPrice;
      unitPrice = Math.round((rawPrice / qtyNum) * 100) / 100;
    } else if (Math.abs(rawPrice - shopOrderTotalPrice) < 0.01 && Math.abs(lineTotal - shopOrderTotalPrice) > 0.01) {
      // 2. If rawPrice exactly matches the whole shop order total, rawPrice is line total
      lineTotal = rawPrice;
      unitPrice = Math.round((rawPrice / qtyNum) * 100) / 100;
    }
  }

  return {
    unitPrice,
    qtyNum,
    lineTotal,
    isMultiQty: true,
    breakdownText: `${qtyNum} × ৳${unitPrice}`,
  };
};

/**
 * Accurately calculates total product cost for an order across all items
 * (multiplying each item's unit price by its current quantity) without double-counting.
 * Strictly guarantees that only ShopOrders belonging to this order (so.parentOrderId === order.id) are counted,
 * and EXCLUDES items that the helper did not add or purchase.
 */
export const calculateOrderProductCost = (order: Order, shopOrders: ShopOrder[] = []): number => {
  if (!order) return 0;
  const activeSOs = shopOrders.filter((so) => {
    if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return false;
    if (order.id) return so.parentOrderId === order.id;
    return !so.parentOrderId;
  });
  const items = order.items || [];

  // If order has no structured items, cost is simply the sum of active shop orders for this order
  if (items.length === 0) {
    const totalSOs = activeSOs.reduce((sum, so) => sum + (Number(so.price) || 0), 0);
    if (totalSOs > 0) return Math.round(totalSOs * 100) / 100;
    return Number(order.productCost) || 0;
  }

  let itemsSum = 0;
  let hasAtLeastOnePricedItem = false;
  let hasExcludedItems = false;

  // 1. Calculate cost from structured items (unitPrice * quantity)
  for (const it of items) {
    const status = isItemAddedByHelper(it, activeSOs, order.status, order.id);
    if (!status.isAdded) {
      hasExcludedItems = true;
      continue; // Skip items the helper did not add / purchase
    }

    const unitPrice = getItemUnitPrice(it, activeSOs, order.id);
    if (unitPrice !== undefined && unitPrice > 0) {
      const qty = getItemQuantityNum(it);
      itemsSum += unitPrice * qty;
      hasAtLeastOnePricedItem = true;
    }
  }

  // 2. Also check for active shop orders that are not itemized into itemsWithPrice
  // and whose requestText didn't match any structured item
  let unassignedShopOrdersTotal = 0;
  for (const so of activeSOs) {
    const soPrice = Number(so.price) || 0;
    if (soPrice <= 0) continue;

    const hasItemsBreakdown = so.itemsWithPrice && so.itemsWithPrice.length > 0;
    if (!hasItemsBreakdown) {
      const anyItemMatched = items.some((it) => {
        if (it.storeId && so.shopId && it.storeId === so.shopId) return true;
        const cleanName = (it.name || '').toLowerCase().trim();
        const itNorm = normalizeItemName(it.name || '');
        if (so.requestText) {
          const rawLines = so.requestText.split(/\r?\n/).filter((l) => !l.startsWith('নোট:'));
          for (const line of rawLines) {
            const parts = line.split(/,/).map((p) => p.trim()).filter(Boolean);
            for (const p of parts) {
              const pClean = p.toLowerCase().trim();
              const pNorm = normalizeItemName(p);
              if (pClean && (cleanName === pClean || cleanName.includes(pClean) || pClean.includes(cleanName))) return true;
              if (pNorm && (itNorm === pNorm || (itNorm.length > 1 && pNorm.length > 1 && (itNorm.includes(pNorm) || pNorm.includes(itNorm))))) return true;
            }
          }
        }
        return false;
      });

      if (!anyItemMatched) {
        unassignedShopOrdersTotal += soPrice;
      }
    }
  }

  const grandTotal = itemsSum + unassignedShopOrdersTotal;
  if (grandTotal > 0) {
    return Math.round(grandTotal * 100) / 100;
  }

  // If items were present and some were explicitly excluded by helper, do NOT fall back to old order.productCost
  if (hasExcludedItems) {
    return 0;
  }

  return Number(order.productCost) || 0;
};

/**
 * Determines whether an order item has already been processed (and should be
 * locked from customer edits).
 *
 * Locking rules:
 * - Always locked: item.purchased === true
 * - Customer can edit freely throughout early phases (PENDING, ACCEPTED, SCHEDULED
 *   and any status before PURCHASED_EXECUTED).
 * - From PURCHASED_EXECUTED onward:
 *   - Custom items marked purchased
 *   - Items already fulfilled in active shop orders
 */
export const isItemInProcess = (
  item: OrderItem,
  shopOrders: ShopOrder[] = [],
  parentOrderId?: string,
  orderStatus?: string,
): boolean => {
  if (!item) return false;

  // 1. If explicitly marked as purchased/completed — always locked regardless of status
  if (item.purchased) return true;

  // Statuses before physical purchase execution (PENDING, ACCEPTED, SCHEDULED or any status before PURCHASED_EXECUTED).
  // The customer should still be allowed to edit items in these early phases.
  const normStatus = String(orderStatus || '').toUpperCase().trim();
  const isPostProcessing = ['PURCHASED_EXECUTED', 'ON_THE_WAY', 'ARRIVED', 'DELIVERED', 'CANCELED', 'CANCELLED'].includes(normStatus);
  const isEarlyPhase = !isPostProcessing;

  // In early phases, only the explicit `purchased` flag (checked above) locks items.
  if (isEarlyPhase) return false;

  // From PURCHASED_EXECUTED onward, apply the full set of locking rules:

  // 2. Custom item with price confirmed and purchased
  const numericPrice = typeof item.price === 'number' && !isNaN(item.price) && item.price > 0
    ? item.price
    : (typeof item.price === 'string' && !isNaN(parseFloat(item.price)) && parseFloat(item.price) > 0 ? parseFloat(item.price) : 0);
  if (item.isCustom && numericPrice > 0 && item.purchased) return true;

  // 3. Check active shop orders strictly belonging to this order
  const activeSOs = shopOrders.filter((so) => {
    if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return false;
    if (parentOrderId) return so.parentOrderId === parentOrderId;
    return !so.parentOrderId;
  });
  if (activeSOs.length === 0) return false;

  const targetNorm = normalizeItemName(item.name || '');
  const cleanTarget = (item.name || '').toLowerCase().trim();

  for (const so of activeSOs) {
    // If item is assigned to a store and a shopOrder exists for that store
    if (item.storeId && so.shopId && item.storeId === so.shopId) {
      return true;
    }

    // If item is in itemsWithPrice of shopOrder
    if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
      const match = so.itemsWithPrice.some((ip: any) => {
        if (item.id && (ip.itemId === item.id || ip.originalId === item.id)) return true;
        const ipNorm = normalizeItemName(ip.name || '');
        const ipName = (ip.name || '').toLowerCase().trim();
        return (cleanTarget && ipName && cleanTarget === ipName) || (targetNorm && ipNorm && targetNorm === ipNorm);
      });
      if (match) return true;
    }
  }

  return false;
};

export interface ShopMatchHints {
  targetShopId?: string;
  storeUserId?: string;
  effectiveShopId?: string;
  storeName?: string;
}

function buildShopIdSet(so?: ShopOrder, hints?: ShopMatchHints): Set<string> {
  const ids = new Set<string>();
  const add = (id?: string) => {
    if (!id || id === 'myself') return;
    ids.add(id);
    if (id.startsWith('store-')) {
      ids.add(id.slice('store-'.length));
    } else {
      ids.add(`store-${id}`);
    }
  };
  if (so) {
    add(so.shopId);
    add(so.matchedShopId);
  }
  if (hints) {
    add(hints.effectiveShopId);
    add(hints.targetShopId);
    add(hints.storeUserId);
  }
  return ids;
}

/**
 * Matches a ShopOrder's `itemsWithPrice` entry back to its corresponding item on
 * `parentOrder.items` (skipping comma-split sub-items where `itemId !== originalId`).
 */
export function findParentOrderItemMatch(
  ip: { name?: string; itemId?: string; originalId?: string },
  parentOrder?: Order
): OrderItem | undefined {
  const parentItems = parentOrder?.items || [];
  if (parentItems.length === 0) return undefined;
  if (ip.itemId) {
    const exactIdMatch = parentItems.find((it) => it.id === ip.itemId);
    if (exactIdMatch) return exactIdMatch;
  }
  const isSubSplitItem = Boolean(ip.itemId && ip.originalId && ip.itemId !== ip.originalId);
  if (!isSubSplitItem && ip.originalId) {
    const origMatch = parentItems.find((it) => it.id === ip.originalId);
    if (origMatch) return origMatch;
  }
  if (!isSubSplitItem && ip.name) {
    const ipNorm = normalizeItemName(ip.name);
    if (ipNorm) {
      return parentItems.find((it) => normalizeItemName(it.name) === ipNorm);
    }
  }
  return undefined;
}

/**
 * Computes a shop's gross amount from a main Order when no ShopOrder exists.
 */
export function getOrderStoreFallbackPrice(mo: Order, hints: ShopMatchHints): number {
  const targetIds = buildShopIdSet(undefined, hints);
  const storeName = hints.storeName || '';
  const ownsWholeOrder = Boolean(mo.shopId && targetIds.has(mo.shopId));

  if (mo.items && mo.items.length > 0) {
    const storeItems = mo.items.filter(
      (it) => (it.storeId && targetIds.has(it.storeId)) || (storeName && it.storeName === storeName)
    );
    if (storeItems.length > 0) {
      const itemsSum = storeItems.reduce((sum, it) => sum + ((Number(it.price) || 0) * getItemQuantityNum(it)), 0);
      if (itemsSum > 0) return Math.round(itemsSum * 100) / 100;
      if (ownsWholeOrder) return Number(mo.productCost) || 0;
      return 0;
    }
    if (ownsWholeOrder) {
      return Number(mo.productCost) || 0;
    }
    return 0;
  }

  if (ownsWholeOrder) {
    return Number(mo.productCost) || 0;
  }
  return 0;
}

/**
 * Resolves the accurate gross price of a ShopOrder.
 *
 * Normally returns `so.price`, but also corrects historical records where `so.price`
 * mistakenly counted only 1 quantity per item (e.g. when `quantity` was dropped
 * during cart-to-shop-order creation or item edits summed unit prices without
 * multiplying by quantity) while `itemsWithPrice` / `parentOrder.items` carry the
 * full multi-quantity total. Preserves legacy line-total records where `so.price`
 * and `parentOrder.productCost` already match the total.
 */
export function getShopOrderEffectivePrice(
  so: ShopOrder,
  parentOrder?: Order,
  hints?: ShopMatchHints
): number {
  const soPrice = Number(so.price) || 0;
  const parentItems = parentOrder?.items || [];
  const targetIds = buildShopIdSet(so, hints);
  const targetStoreName = hints?.storeName || so.shopName;

  const parentStoreItems = parentItems.filter(
    (it) =>
      (it.storeId && targetIds.has(it.storeId)) ||
      (targetStoreName && it.storeName && it.storeName === targetStoreName)
  );
  const parentStoreRawSum = parentStoreItems.reduce((sum, it) => sum + (Number(it.price) || 0), 0);
  const parentStoreWeightedSum = parentStoreItems.reduce(
    (sum, it) => sum + ((Number(it.price) || 0) * getItemQuantityNum(it)),
    0
  );
  const parentOrderCost = Number(parentOrder?.productCost) || 0;

  if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
    let weightedItemsSum = 0;
    let hasParentHigherQty = false;

    for (const ip of so.itemsWithPrice) {
      const parentMatch = findParentOrderItemMatch(ip, parentOrder);
      const uPrice =
        Number(ip.price) > 0
          ? Number(ip.price)
          : parentMatch && Number(parentMatch.price) > 0
            ? Number(parentMatch.price)
            : 0;
      const soQty = getItemQuantityNum({ unit: ip.unit, qty: ip.unit });
      const parentQty = parentMatch ? getItemQuantityNum(parentMatch) : undefined;
      if (parentQty !== undefined && parentQty > soQty) {
        hasParentHigherQty = true;
      }
      const effectiveQty = parentQty !== undefined ? parentQty : soQty;
      weightedItemsSum += uPrice * effectiveQty;
    }

    weightedItemsSum = Math.round(weightedItemsSum * 100) / 100;

    if (soPrice <= 0) {
      if (weightedItemsSum > 0) return weightedItemsSum;
    } else {
      const isUnderstatedComparedToWeighted =
        weightedItemsSum > soPrice + 0.05 &&
        (hasParentHigherQty ||
          parentStoreWeightedSum >= weightedItemsSum - 0.05 ||
          (parentOrderCost > soPrice + 0.05 && parentOrderCost >= weightedItemsSum - 0.05));

      if (isUnderstatedComparedToWeighted) {
        return weightedItemsSum;
      }
      return soPrice;
    }
  }

  if (soPrice > 0) {
    if (
      parentStoreItems.length > 0 &&
      parentStoreWeightedSum > soPrice + 0.05 &&
      Math.abs(soPrice - parentStoreRawSum) < 0.05 &&
      parentOrderCost >= parentStoreWeightedSum - 0.05
    ) {
      return Math.round(parentStoreWeightedSum * 100) / 100;
    }
    return soPrice;
  }

  if (parentStoreItems.length > 0 && parentStoreWeightedSum > 0) {
    return Math.round(parentStoreWeightedSum * 100) / 100;
  }

  if (parentOrder && parentOrder.shopId && targetIds.has(parentOrder.shopId)) {
    return parentOrderCost;
  }

  return 0;
}

