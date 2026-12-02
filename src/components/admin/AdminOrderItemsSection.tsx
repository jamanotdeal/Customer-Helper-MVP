import React from 'react';
import { Order, OrderItem, ShopOrder } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import {
  formatItemQuantityUnit,
  getItemQuantityNum,
  getItemUnitPrice,
  isItemAddedByHelper,
  normalizeItemName,
} from '@/lib/itemUtils';
import { ServiceIcon } from '../ServiceIcon';
import { useHelperLabel } from '@/hooks/useHelperLabel';
import {
  Check,
  CheckCircle2,
  Clock,
  Edit2,
  ExternalLink,
  MapPin,
  Phone,
  ShoppingBag,
  Sparkles,
  Store,
  X,
} from 'lucide-react';

interface AdminOrderItemsSectionProps {
  order: Order;
  shopOrders: ShopOrder[];
  onEditItems: () => void;
  onManageShopOrder?: (shopOrderId: string) => void;
}

const getItemQtyDisplay = (item: { qty?: string | number; quantity?: number; unit?: string }): string => {
  const num = getItemQuantityNum(item);
  if (num > 1) {
    return ` ×${num}`;
  }
  if (typeof item.qty === 'string') {
    const trimmed = item.qty.trim();
    if (trimmed && trimmed !== '1' && trimmed !== '১' && trimmed !== '১টি') {
      const parsed = parseFloat(trimmed);
      if (!isNaN(parsed) && parsed > 1) {
        return ` ×${parsed}`;
      }
      return ` (${trimmed})`;
    }
  }
  return '';
};

const getBlockStyle = (status?: string | null) => {
  if (status === 'PENDING') {
    return {
      wrapBorder: 'border-amber-400 shadow-sm shadow-amber-100 ring-1 ring-amber-300',
      hdrBg: 'bg-amber-100 border-b-amber-300',
      hdrText: 'text-amber-950',
      tagBg: 'bg-amber-200 text-amber-900 border border-amber-300',
      bodyBg: 'bg-amber-50/50 divide-amber-200/80',
    };
  }
  if (
    status === 'ACCEPTED' ||
    status === 'PREPARING' ||
    status === 'READY' ||
    status === 'HANDOVER' ||
    status === 'DELIVERED'
  ) {
    return {
      wrapBorder: 'border-emerald-400 shadow-sm shadow-emerald-100 ring-1 ring-emerald-300',
      hdrBg: 'bg-emerald-100 border-b-emerald-300',
      hdrText: 'text-emerald-950',
      tagBg: 'bg-emerald-200 text-emerald-900 border border-emerald-300',
      bodyBg: 'bg-emerald-50/50 divide-emerald-200/80',
    };
  }
  if (status === 'CANCELED' || status === 'CANCELLED') {
    return {
      wrapBorder: 'border-rose-300 shadow-sm shadow-rose-100',
      hdrBg: 'bg-rose-100 border-b-rose-200',
      hdrText: 'text-rose-950',
      tagBg: 'bg-rose-200 text-rose-900 border border-rose-300',
      bodyBg: 'bg-rose-50/50 divide-rose-200/80',
    };
  }
  return {
    wrapBorder: 'border-slate-700',
    hdrBg: 'bg-slate-900 border-b-slate-700',
    hdrText: 'text-white',
    tagBg: 'bg-slate-700 text-slate-200',
    bodyBg: 'bg-slate-900 divide-slate-700',
  };
};

const renderStatusBadge = (status?: string | null) => {
  if (!status) return null;
  const isPending = status === 'PENDING';
  const isPositive =
    status === 'ACCEPTED' ||
    status === 'PREPARING' ||
    status === 'READY' ||
    status === 'HANDOVER' ||
    status === 'DELIVERED';
  const isCanceled = status === 'CANCELED' || status === 'CANCELLED';

  const colorClass = isPending
    ? 'bg-amber-200 text-amber-900 border border-amber-300'
    : isPositive
      ? 'bg-emerald-200 text-emerald-900 border border-emerald-300'
      : isCanceled
        ? 'bg-rose-200 text-rose-900 border border-rose-300'
        : 'bg-gray-200 text-gray-700';

  const label =
    status === 'PENDING'
      ? '⏳ Pending'
      : status === 'ACCEPTED'
        ? '✓ Accepted'
        : status === 'PREPARING'
          ? '🍳 Preparing'
          : status === 'READY'
            ? '✅ Ready'
            : status === 'HANDOVER'
              ? 'Handover'
              : status === 'DELIVERED'
                ? '✓ Delivered'
                : isCanceled
                  ? '✕ Cancelled'
                  : status;

  return (
    <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-full shrink-0 ${colorClass}`}>
      {label}
    </span>
  );
};

const resolveItemPhoto = (it: OrderItem): string | undefined => {
  if (it.photoUrl) return it.photoUrl;
  if (it.id) {
    const prod = fallbackStore.storeProducts.get(it.id);
    if (prod?.photoUrl) return prod.photoUrl;
  }
  const clean = (it.name || '').toLowerCase().trim();
  if (!clean) return undefined;
  for (const prod of fallbackStore.storeProducts.values()) {
    if (!prod.photoUrl) continue;
    if ((prod.name || '').toLowerCase().trim() === clean) {
      if (!it.storeId || prod.storeId === it.storeId) {
        return prod.photoUrl;
      }
    }
  }
  return undefined;
};

export const AdminOrderItemsSection: React.FC<AdminOrderItemsSectionProps> = ({
  order,
  shopOrders,
  onEditItems,
  onManageShopOrder,
}) => {
  const { label: helperLabel } = useHelperLabel();
  const allItems = order.items || [];

  const getItemConnectedOrder = (
    itemName: string,
    itemId?: string,
    storeId?: string
  ): ShopOrder | null => {
    const targetNorm = normalizeItemName(itemName);
    if (!targetNorm && !itemId) return null;

    const activeSOs = shopOrders.filter(
      (so) =>
        (!so.parentOrderId || so.parentOrderId === order.id) &&
        so.status !== 'CANCELED' &&
        (so.status as string) !== 'CANCELLED'
    );

    if (itemId) {
      for (const so of activeSOs) {
        if (storeId && so.shopId !== storeId && so.matchedShopId !== storeId) continue;
        if (so.itemsWithPrice?.some((ip: any) => ip.itemId === itemId || ip.originalId === itemId)) {
          return so;
        }
      }
      for (const so of activeSOs) {
        if (so.itemsWithPrice?.some((ip: any) => ip.itemId === itemId || ip.originalId === itemId)) {
          return so;
        }
      }
    }

    if (!targetNorm) return null;
    const matchByName = (so: ShopOrder) => {
      if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
        if (so.itemsWithPrice.some((ip: any) => normalizeItemName(ip.name) === targetNorm)) {
          return true;
        }
      }
      const rawLines = (so.requestText || '').split(/\r?\n/).filter((l) => !l.startsWith('নোট:'));
      for (const line of rawLines) {
        for (const p of line.split(/,/)) {
          if (normalizeItemName(p) === targetNorm) return true;
        }
      }
      return false;
    };

    if (storeId) {
      for (const so of activeSOs) {
        if ((so.shopId === storeId || so.matchedShopId === storeId) && matchByName(so)) {
          return so;
        }
      }
    }
    for (const so of activeSOs) {
      if (storeId && so.shopId !== 'myself' && so.shopId !== storeId) continue;
      if (matchByName(so)) return so;
    }
    return null;
  };

  const getGroupShopOrder = (sid: string): ShopOrder | undefined => {
    const storeOrders = shopOrders.filter(
      (so) =>
        so.shopId === sid &&
        so.shopId !== 'myself' &&
        (!so.parentOrderId || so.parentOrderId === order.id)
    );
    if (storeOrders.length === 0) return undefined;
    const activeSO = storeOrders.find(
      (so) => so.status !== 'CANCELED' && (so.status as string) !== 'CANCELLED'
    );
    if (activeSO) return activeSO;
    return [...storeOrders].sort(
      (a, b) =>
        new Date(b.updatedAt || b.createdAt || 0).getTime() -
        new Date(a.updatedAt || a.createdAt || 0).getTime()
    )[0];
  };

  // Fallback items when order.items is empty but additionalNote exists
  const fallbackNoteItems: OrderItem[] =
    allItems.length === 0 && order.additionalNote
      ? order.additionalNote
          .split(/,|\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((part, idx) => ({
            id: `note-item-${idx}`,
            name: part,
            qty: '1',
            quantity: 1,
            isCustom: false,
          }))
      : [];

  const displaySourceItems = allItems.length > 0 ? allItems : fallbackNoteItems;
  const confirmedCount = displaySourceItems.filter(
    (it) =>
      Boolean(getItemConnectedOrder(it.name, it.id, it.storeId)) ||
      (it.purchased === true && typeof it.price === 'number' && it.price > 0)
  ).length;

  const byStore: Record<string, OrderItem[]> = {};
  const customItems: OrderItem[] = [];

  allItems.forEach((it) => {
    const isCustom = it.isCustom || !it.storeId || !!order.isStoreClosedAtOrder;
    if (isCustom) {
      customItems.push(it);
    } else {
      const s = fallbackStore.shops.get(it.storeId!);
      if (s && (s.isOpen === false || s.isBlocked === true)) {
        customItems.push(it);
      } else {
        const sid = it.storeId!;
        if (!byStore[sid]) byStore[sid] = [];
        byStore[sid].push(it);
      }
    }
  });

  const storeEntries = Object.entries(byStore);
  const isStoreEntryOrdered = (sid: string) => {
    const g = getGroupShopOrder(sid);
    return Boolean(g && g.status !== 'CANCELED' && (g.status as string) !== 'CANCELLED');
  };
  const unorderedStoreEntries = storeEntries.filter(([sid]) => !isStoreEntryOrdered(sid));
  const orderedStoreEntries = storeEntries.filter(([sid]) => isStoreEntryOrdered(sid));

  const getCustomSO = (it: OrderItem) => getItemConnectedOrder(it.name, it.id, it.storeId);

  const confirmedCustomItems = customItems.filter((it) => {
    const so = getCustomSO(it);
    return Boolean(so && so.status !== 'CANCELED' && (so.status as string) !== 'CANCELLED');
  });

  const unconfirmedOnlyItems = customItems.filter((it) => {
    const so = getCustomSO(it);
    return !so || so.status === 'CANCELED' || (so.status as string) === 'CANCELLED';
  });

  const groupedByStore: {
    key: string;
    storeName: string;
    sellerPhone?: string;
    isListedStore?: boolean;
    isMyself: boolean;
    status?: string | null;
    shopOrder?: ShopOrder;
    items: OrderItem[];
  }[] = [];

  confirmedCustomItems.forEach((it) => {
    const so = getCustomSO(it)!;
    const isMyself = so.shopId === 'myself';
    const shop = !isMyself && so.shopId ? fallbackStore.shops.get(so.shopId) : undefined;
    const storeName = isMyself
      ? so.sellerName?.trim() || it.buyFrom || 'Custom Store'
      : shop?.name || so.shopName || so.shopId;
    const key = isMyself
      ? `myself::${storeName.toLowerCase()}::${(so.sellerPhone || '').trim()}`
      : `store::${so.shopId}`;
    let group = groupedByStore.find((g) => g.key === key);
    if (!group) {
      group = {
        key,
        storeName,
        sellerPhone: isMyself ? so.sellerPhone : shop?.whatsapp || shop?.managerWhatsapp,
        isListedStore: isMyself ? so.isListedStore : true,
        isMyself,
        status: so.status,
        shopOrder: so,
        items: [],
      };
      groupedByStore.push(group);
    }
    group.items.push(it);
  });

  const renderItem = (
    it: OrderItem,
    key: string,
    groupSO?: ShopOrder,
    isCustomBlock: boolean = false,
    isStoreBlock: boolean = false
  ) => {
    const connectedSO = getItemConnectedOrder(it.name, it.id, it.storeId);
    const effectiveSO = connectedSO || groupSO || undefined;
    const addedStatus = isItemAddedByHelper(it, shopOrders, order.status, order.id);
    const unitPrice = getItemUnitPrice(it, shopOrders, order.id);
    const qtyNum = getItemQuantityNum(it);
    const linePrice =
      unitPrice !== undefined ? Math.round(unitPrice * qtyNum * 100) / 100 : undefined;

    const itemPhoto = resolveItemPhoto(it);
    const isPurchased = !!it.purchased;
    const soStatus = effectiveSO?.status;

    const targetShopId =
      effectiveSO?.shopId && effectiveSO.shopId !== 'myself' ? effectiveSO.shopId : it.storeId;
    const shop = targetShopId ? fallbackStore.shops.get(targetShopId) : undefined;
    const sName = shop?.name || effectiveSO?.shopName || it.storeName;
    const sAddr = shop?.location?.address;
    const customPlace =
      effectiveSO?.shopId === 'myself' ? effectiveSO.sellerName || it.buyFrom : it.buyFrom;

    const isClosedStore =
      !!order.isStoreClosedAtOrder ||
      (!!shop && (shop.isOpen === false || shop.isBlocked === true));
    const isCustomItem =
      it.isCustom || !it.storeId || isCustomBlock || !!order.isStoreClosedAtOrder;

    const groupSOActive =
      groupSO && groupSO.status !== 'CANCELED' && (groupSO.status as string) !== 'CANCELLED';
    const groupSOAccepted =
      groupSOActive &&
      (groupSO.status === 'ACCEPTED' ||
        groupSO.status === 'PREPARING' ||
        groupSO.status === 'READY' ||
        groupSO.status === 'HANDOVER' ||
        groupSO.status === 'DELIVERED');
    const isLockedChecked = Boolean(
      (isCustomItem && connectedSO) || (isStoreBlock && groupSOAccepted)
    );
    const hasPrice =
      (linePrice !== undefined && linePrice > 0) ||
      (effectiveSO?.price && Number(effectiveSO.price) > 0) ||
      (it.price && Number(it.price) > 0);

    return (
      <div
        key={key}
        className={`flex items-center gap-3 p-3 rounded-2xl border transition-all ${
          !addedStatus.isAdded
            ? 'bg-rose-50/85 border-rose-200'
            : 'bg-white/95 border-gray-200/80'
        }`}
      >
        {/* Thumbnail matching HelperActiveOrderView */}
        <div
          className={`relative w-12 h-12 rounded-xl flex items-center justify-center shrink-0 border overflow-hidden ${
            !addedStatus.isAdded
              ? 'border-rose-300 bg-rose-100'
              : isPurchased || isLockedChecked
                ? 'border-emerald-500 shadow-xs'
                : 'bg-gray-100 border-gray-200'
          }`}
        >
          {itemPhoto ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={itemPhoto} alt={it.name} className="w-full h-full object-cover" />
          ) : isCustomItem ? (
            <Sparkles className="w-5 h-5 text-amber-600" />
          ) : isPurchased ? (
            <Check className="w-5 h-5 text-emerald-600" />
          ) : (
            <ServiceIcon service={order.service} className="w-6 h-6 text-emerald-600" />
          )}

          {!addedStatus.isAdded ? (
            <div
              title={
                addedStatus.reason === 'not_purchased'
                  ? 'Not Added / Purchased'
                  : 'Excluded from Store Order'
              }
              className="absolute inset-0 w-full h-full rounded-xl bg-rose-600/80 text-white flex items-center justify-center shadow-inner"
            >
              <X className="w-6 h-6 stroke-[3] drop-shadow-xs" />
            </div>
          ) : (isPurchased || isLockedChecked) ? (
            <div
              title="Added / Purchased"
              className="absolute inset-0 w-full h-full rounded-xl bg-emerald-600/85 text-white flex items-center justify-center shadow-inner"
            >
              <Check className="w-6 h-6 stroke-[3] drop-shadow-xs" />
            </div>
          ) : isStoreBlock && !groupSOAccepted ? (
            <div
              title="Waiting for store acceptance"
              className="absolute inset-0 w-full h-full rounded-xl bg-amber-900/15 border border-amber-300 flex items-center justify-center"
            >
              <Clock className="w-5 h-5 text-amber-700 drop-shadow-xs" />
            </div>
          ) : null}
        </div>

        {/* Item Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`text-xs sm:text-[13px] font-bold leading-snug break-words ${
                !addedStatus.isAdded ? 'line-through text-gray-500' : 'text-gray-900'
              }`}
            >
              {it.name}
              {getItemQtyDisplay(it)}
            </span>
            {isCustomItem && (
              <span className="bg-amber-100 text-amber-800 text-[9px] font-black px-1.5 py-0.5 rounded-full shrink-0">
                Custom
              </span>
            )}
          </div>

          {!hasPrice && isCustomItem && addedStatus.isAdded && (
            <div className="mt-1">
              <span className="font-extrabold text-amber-800 font-mono bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200 text-[10px] inline-block">
                মূল্য বাকি
              </span>
            </div>
          )}

          {!addedStatus.isAdded ? (
            <div className="mt-1 flex items-center gap-2 flex-wrap">
              {linePrice !== undefined && linePrice > 0 && (
                <span className="text-[11px] font-mono line-through text-gray-400 font-bold">
                  ৳{linePrice}
                </span>
              )}
              <span className="text-[10px] font-black text-rose-600 uppercase">
                ৳0 (Excluded)
              </span>
            </div>
          ) : unitPrice !== undefined && unitPrice > 0 && linePrice !== undefined ? (
            <p className="text-[11px] font-mono text-gray-600 font-medium mt-1">
              {formatItemQuantityUnit(qtyNum, it.unit, it.qty)} × ৳{unitPrice} ={' '}
              <span className="font-black text-gray-950">৳{linePrice}</span>
            </p>
          ) : effectiveSO?.price && Number(effectiveSO.price) > 0 ? (
            <p className="text-[11px] font-mono text-gray-600 font-medium mt-1">
              <span className="font-black text-gray-950">৳{Number(effectiveSO.price)}</span>
            </p>
          ) : null}

          {/* Store / buyFrom subtitle */}
          {isCustomItem ? (
            it.buyFrom ? (
              <div className="flex items-center gap-1 text-[10px] text-gray-500 mt-0.5 flex-wrap">
                <Store className="w-2.5 h-2.5 text-gray-400 shrink-0" />
                <span>পছন্দের দোকান: {it.buyFrom}</span>
              </div>
            ) : null
          ) : !isStoreBlock && !isClosedStore && (sName || sAddr) ? (
            <div className="flex items-center gap-1 text-[10px] text-gray-500 mt-0.5 flex-wrap">
              <MapPin className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
              {sName && <span className="font-bold text-gray-700">দোকান: {sName}</span>}
              {sAddr && <span className="text-gray-400 truncate">({sAddr})</span>}
            </div>
          ) : !isStoreBlock && !isClosedStore && customPlace ? (
            <div className="flex items-center gap-1 text-[10px] text-amber-700 mt-0.5">
              <Store className="w-2.5 h-2.5 text-amber-600 shrink-0" />
              <span>কোথা থেকে: {customPlace}</span>
            </div>
          ) : null}

          {/* Fulfillment & ShopOrder Status Row */}
          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            {!addedStatus.isAdded ? (
              <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-200">
                <X className="w-2.5 h-2.5 text-rose-600" />
                {addedStatus.reason === 'not_purchased'
                  ? 'Not Added / Purchased'
                  : 'Excluded from Store Order'}
              </span>
            ) : addedStatus.reason === 'pending' ? (
              <span className="inline-flex items-center gap-1 text-[9px] font-bold text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full border border-gray-200">
                <Clock className="w-2.5 h-2.5 text-gray-400" />
                Pending {helperLabel}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                {addedStatus.reason === 'in_shop_order'
                  ? 'Added to Store Order'
                  : `Purchased by ${helperLabel}`}
              </span>
            )}

            {!isStoreBlock && soStatus && renderStatusBadge(soStatus)}
          </div>
        </div>
      </div>
    );
  };

  const renderStoreBlock = ([sid, items]: [string, OrderItem[]], isOrdered: boolean) => {
    const shop = fallbackStore.shops.get(sid);
    const groupSO = getGroupShopOrder(sid);
    const storeName =
      shop?.name || groupSO?.shopName || items.find((i) => i.storeName)?.storeName || sid;
    const storeAddress = shop?.location?.address || (shop as any)?.address;
    const groupStatus = groupSO?.status;
    const isCancelledGroup =
      groupStatus === 'CANCELED' || (groupStatus as string) === 'CANCELLED';
    const style = getBlockStyle(isOrdered ? groupStatus : isCancelledGroup ? null : groupStatus);

    return (
      <div
        key={sid}
        className={isOrdered ? 'overflow-hidden' : `rounded-2xl border overflow-hidden ${style.wrapBorder}`}
      >
        <div className={`px-3 py-2.5 border-b space-y-1.5 ${style.hdrBg}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <Store className="w-4 h-4 shrink-0 opacity-80" />
                <span
                  className={`text-xs font-black uppercase tracking-wide break-words ${style.hdrText}`}
                >
                  {storeName}
                </span>
              </div>
              {storeAddress && (
                <div
                  className={`flex items-center gap-1 text-[10px] ${style.hdrText} opacity-85 pl-5.5 mt-0.5`}
                >
                  <MapPin className="w-2.5 h-2.5 shrink-0 text-emerald-500" />
                  <span className="truncate">{storeAddress}</span>
                </div>
              )}
            </div>

            {groupSO && onManageShopOrder && (
              <button
                type="button"
                onClick={() => onManageShopOrder(groupSO.id)}
                className="px-2 py-1 rounded-lg bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-[10px] flex items-center gap-1 shrink-0 shadow-xs transition-all cursor-pointer"
                title="Manage Store Order"
              >
                <span>Manage</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap pt-0.5">
            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-full shrink-0 ${style.tagBg}`}>
              Listed
            </span>
            {groupStatus && !isCancelledGroup && renderStatusBadge(groupStatus)}
            {shop?.isOpen === false && (
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-rose-200 text-rose-900 border border-rose-300 shrink-0">
                বন্ধ (Closed)
              </span>
            )}
          </div>
        </div>

        <div className={`p-2 space-y-1.5 ${style.bodyBg}`}>
          {items.map((it) =>
            renderItem(it, it.id, isCancelledGroup ? undefined : groupSO || undefined, false, true)
          )}
        </div>
      </div>
    );
  };

  const renderUnorderedCustomBlock = () => {
    if (unconfirmedOnlyItems.length === 0) return null;
    const customStyle = getBlockStyle(null);

    return (
      <div className={`rounded-2xl border overflow-hidden ${customStyle.wrapBorder}`}>
        <div className={`flex items-center justify-between gap-2 px-3 py-2 border-b ${customStyle.hdrBg}`}>
          <div className="flex items-center gap-1.5 flex-wrap">
            <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className={`text-[11px] font-black uppercase tracking-wide ${customStyle.hdrText}`}>
              {order.isStoreClosedAtOrder ? 'দোকান বন্ধ ছিল / Custom' : 'Custom / Any Store'}
            </span>
          </div>
          <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-slate-700 text-slate-200">
            Unconfirmed ({unconfirmedOnlyItems.length})
          </span>
        </div>

        <div className={`divide-y px-2 py-1.5 space-y-1.5 ${customStyle.bodyBg}`}>
          {unconfirmedOnlyItems.map((it) => renderItem(it, it.id, undefined, true, false))}
        </div>
      </div>
    );
  };

  const hasOrderedOrCostedItems = orderedStoreEntries.length > 0 || groupedByStore.length > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="text-gray-500 font-bold text-[11px] flex items-center gap-1">
            <ShoppingBag className="w-3.5 h-3.5 text-emerald-600" />
            <span>Items:</span>
          </span>
          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-100">
            {confirmedCount}/{displaySourceItems.length} Cost Confirmed
          </span>
        </div>
        <button
          type="button"
          onClick={onEditItems}
          className="px-2.5 py-1 rounded-xl bg-purple-100 hover:bg-purple-200 text-purple-900 font-extrabold text-[10px] flex items-center space-x-1 transition-all cursor-pointer"
          title="Edit Customer Order Items"
        >
          <Edit2 className="w-3 h-3" />
          <span>Edit Order Items</span>
        </button>
      </div>

      <div className="space-y-2">
        {storeEntries.length === 0 && customItems.length === 0 ? (
          fallbackNoteItems.length > 0 ? (
            <div className="space-y-2">
              {fallbackNoteItems.map((it) => renderItem(it, it.id))}
            </div>
          ) : (
            <div className="p-4 rounded-2xl border border-dashed border-gray-200 bg-gray-50 text-center text-xs text-gray-400 font-semibold">
              No items listed in this order.
            </div>
          )
        ) : (
          <>
            {/* Unordered custom & store blocks at the top */}
            {renderUnorderedCustomBlock()}
            {unorderedStoreEntries.map((entry) => renderStoreBlock(entry, false))}

            {/* Ordered / cost-added items grouped by store */}
            {hasOrderedOrCostedItems && (
              <div className="rounded-2xl border border-emerald-300 bg-emerald-50/30 overflow-hidden divide-y divide-emerald-200/80 shadow-xs">
                {orderedStoreEntries.map((entry) => renderStoreBlock(entry, true))}

                {groupedByStore.map((group) => {
                  const grpStyle = getBlockStyle(group.status);
                  return (
                    <div key={group.key} className="overflow-hidden">
                      <div
                        className={`flex items-center justify-between gap-2 px-3 py-2 border-b ${grpStyle.hdrBg}`}
                      >
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <Store className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          <span
                            className={`text-[11px] font-black uppercase tracking-wide truncate ${grpStyle.hdrText}`}
                          >
                            {group.storeName}
                          </span>

                          {group.sellerPhone && (() => {
                            const cleanDigits = group.sellerPhone.replace(/\D/g, '');
                            const waNumber = cleanDigits.startsWith('880')
                              ? cleanDigits
                              : cleanDigits.startsWith('0')
                                ? `88${cleanDigits}`
                                : `880${cleanDigits}`;
                            return (
                              <span className="inline-flex items-center gap-1 shrink-0">
                                <a
                                  href={`tel:${group.sellerPhone}`}
                                  title={`Call ${group.sellerPhone}`}
                                  className="w-5 h-5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center shadow-xs transition-all active:scale-90"
                                >
                                  <Phone className="w-2.5 h-2.5" />
                                </a>
                                <a
                                  href={`https://wa.me/${waNumber}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={`WhatsApp ${group.sellerPhone}`}
                                  className="w-5 h-5 rounded-md bg-[#25D366] hover:bg-[#1ebe5d] text-white inline-flex items-center justify-center shadow-xs transition-all active:scale-90"
                                >
                                  <svg className="w-3 h-3 fill-current" viewBox="0 0 24 24">
                                    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                                  </svg>
                                </a>
                              </span>
                            );
                          })()}

                          {group.isMyself ? (
                            <span
                              className={`text-[9px] font-black px-1.5 py-0.5 rounded-full shrink-0 ${
                                group.isListedStore
                                  ? 'bg-emerald-200 text-emerald-900 border border-emerald-300'
                                  : 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                              }`}
                            >
                              {group.isListedStore ? 'Listed Store' : 'Custom Store'}
                            </span>
                          ) : (
                            <span
                              className={`text-[9px] font-black px-1.5 py-0.5 rounded-full shrink-0 ${grpStyle.tagBg}`}
                            >
                              Listed
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!group.isMyself && group.status && renderStatusBadge(group.status)}
                          {group.shopOrder && onManageShopOrder && (
                            <button
                              type="button"
                              onClick={() => onManageShopOrder(group.shopOrder!.id)}
                              className="px-2 py-0.5 rounded-lg bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-[10px] flex items-center gap-1 shadow-xs transition-all cursor-pointer"
                              title="Manage Store Order"
                            >
                              <span>Manage</span>
                              <ExternalLink className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className={`p-2 space-y-1.5 ${grpStyle.bodyBg}`}>
                        {group.items.map((it) => renderItem(it, it.id, group.shopOrder, true, false))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
