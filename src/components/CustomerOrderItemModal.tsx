'use client';

import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Order, OrderItem, Shop, ShopOrder } from '@/types';
import { fallbackStore, db } from '@/lib/firebase';
import { doc } from 'firebase/firestore';
import { getDoc } from '@/lib/firestoreMetered';
import {
  X,
  Store,
  Phone,
  MessageSquare,
  MapPin,
  ShoppingBag,
  UserCheck,
  Clock,
  Sparkles,
} from 'lucide-react';
import { formatItemQuantityUnit } from '@/lib/itemUtils';
import { useHelperLabel } from '@/hooks/useHelperLabel';

interface CustomerOrderItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  item: OrderItem | null;
  order: Order;
  validShopOrders?: ShopOrder[];
}

export const CustomerOrderItemModal: React.FC<CustomerOrderItemModalProps> = ({
  isOpen,
  onClose,
  item,
  order,
  validShopOrders = [],
}) => {
  const { label: helperLabel, bn: helperBn } = useHelperLabel();
  const [fetchedShop, setFetchedShop] = useState<Shop | null>(null);

  // Close on Escape key press
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Prevent background scrolling while open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  // Preload the products this item may take its photo and price from
  useEffect(() => {
    fallbackStore.loadProductsForItems(item ? [item] : []);
  }, [item?.storeId]);

  const normalizeItemName = (name: string): string => {
    return (name || '')
      .toLowerCase()
      .replace(/\s*[×x]\s*\d+/g, '') // remove "x2", "×2"
      .replace(/\s*\(\s*[×x]?\s*\d+\s*\)/g, '') // remove "(x2)", "(2)"
      .trim();
  };

  // Find connected ShopOrder for this item
  const connectedShopOrder = useMemo<ShopOrder | null>(() => {
    if (!item) return null;
    const targetNorm = normalizeItemName(item.name);
    if (!targetNorm) return null;

    for (const so of validShopOrders) {
      if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') continue;

      // 1. Check inside itemsWithPrice by itemId or name
      if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
        const found = so.itemsWithPrice.find((ip: any) => {
          if (item.id && (ip.itemId === item.id || ip.originalId === item.id)) return true;
          const ipNorm = normalizeItemName(ip.name || '');
          return ipNorm === targetNorm || targetNorm.includes(ipNorm) || ipNorm.includes(targetNorm);
        });
        if (found) return so;
      }

      // 2. Check in requestText
      if (so.requestText) {
        const rawLines = so.requestText.split(/\r?\n/).filter((l) => !l.startsWith('নোট:'));
        for (const line of rawLines) {
          const parts = line.split(/,/).map((p) => normalizeItemName(p)).filter(Boolean);
          if (parts.some((p) => p === targetNorm || targetNorm.includes(p) || p.includes(targetNorm))) {
            return so;
          }
        }
      }

      // 3. Check if shopId matches item.storeId
      if (item.storeId && so.shopId === item.storeId) {
        return so;
      }
    }

    return null;
  }, [item, validShopOrders]);

  // Determine target shop ID to fetch or look up
  const targetShopId = useMemo<string | null>(() => {
    if (!item) return null;
    if (connectedShopOrder) {
      if (connectedShopOrder.shopId && connectedShopOrder.shopId !== 'myself') {
        return connectedShopOrder.shopId;
      }
      if (connectedShopOrder.matchedShopId) {
        return connectedShopOrder.matchedShopId;
      }
      // If connectedShopOrder is 'myself' without matchedShopId, it's an unlisted custom store
      return null;
    }
    if (item.storeId && item.storeId !== 'myself') {
      return item.storeId;
    }
    if (order.shopId && order.shopId !== 'myself') {
      return order.shopId;
    }
    if (order.selectedShopIds && order.selectedShopIds.length > 0) {
      const first = order.selectedShopIds[0];
      if (first && first !== 'myself') return first;
    }
    return null;
  }, [item, connectedShopOrder, order]);

  // Fetch shop document if not in fallbackStore cache
  useEffect(() => {
    if (!isOpen || !targetShopId) {
      setFetchedShop(null);
      return;
    }

    const cached = fallbackStore.shops.get(targetShopId);
    if (cached) {
      setFetchedShop(cached);
      return;
    }

    let isMounted = true;
    if (db) {
      getDoc(doc(db, 'shops', targetShopId))
        .then((snap) => {
          if (!isMounted) return;
          if (snap.exists()) {
            const data = { ...snap.data(), id: snap.id } as Shop;
            fallbackStore.shops.set(snap.id, data);
            setFetchedShop(data);
          }
        })
        .catch((e) => {
          console.warn('[CustomerOrderItemModal] fetch shop error:', e);
        });
    }

    return () => {
      isMounted = false;
    };
  }, [isOpen, targetShopId]);

  // Compute resolved price, store info, contact numbers & product photo
  const details = useMemo(() => {
    if (!item) return null;

    const targetNorm = normalizeItemName(item.name);

    // 0. Resolve Product Photo
    let resolvedPhotoUrl = item.photoUrl;
    if (!resolvedPhotoUrl && item.id) {
      const prod = fallbackStore.storeProducts.get(item.id);
      if (prod?.photoUrl) resolvedPhotoUrl = prod.photoUrl;
    }
    if (!resolvedPhotoUrl && targetNorm) {
      const allStoreProducts = Array.from(fallbackStore.storeProducts.values());
      const exactMatch = allStoreProducts.find((prod) => {
        if (!prod.photoUrl) return false;
        if (item.storeId && prod.storeId !== item.storeId) return false;
        return normalizeItemName(prod.name) === targetNorm;
      });
      if (exactMatch?.photoUrl) {
        resolvedPhotoUrl = exactMatch.photoUrl;
      } else {
        const partialMatch = allStoreProducts.find((prod) => {
          if (!prod.photoUrl) return false;
          if (item.storeId && prod.storeId !== item.storeId) return false;
          const pNorm = normalizeItemName(prod.name);
          return pNorm.includes(targetNorm) || targetNorm.includes(pNorm);
        });
        if (partialMatch?.photoUrl) {
          resolvedPhotoUrl = partialMatch.photoUrl;
        }
      }
    }

    // 1. Resolve Price
    let resolvedPrice: number | undefined = undefined;
    let priceLabel = '';

    if (item.price !== undefined && !isNaN(Number(item.price)) && Number(item.price) > 0) {
      resolvedPrice = Number(item.price);
      priceLabel = 'তালিকাভুক্ত মূল্য';
    }

    if (connectedShopOrder) {
      if (connectedShopOrder.itemsWithPrice && connectedShopOrder.itemsWithPrice.length > 0) {
        const found = connectedShopOrder.itemsWithPrice.find((ip: any) => {
          if (item.id && (ip.itemId === item.id || ip.originalId === item.id)) return true;
          const ipNorm = normalizeItemName(ip.name || '');
          return ipNorm === targetNorm || targetNorm.includes(ipNorm) || ipNorm.includes(targetNorm);
        });
        if (found && found.price !== undefined && !isNaN(Number(found.price))) {
          resolvedPrice = Number(found.price);
          priceLabel = 'দোকান নির্ধারিত মূল্য';
        }
      } else if (connectedShopOrder.price !== undefined && !isNaN(Number(connectedShopOrder.price))) {
        // If single item shop order
        const partsCount = (connectedShopOrder.requestText || '').split(/\r?\n/).filter(Boolean).length;
        if (partsCount <= 1) {
          resolvedPrice = Number(connectedShopOrder.price);
          priceLabel = 'দোকান মূল্য';
        }
      }
    }

    // 2. Resolve Store Info
    let storeName = '';
    let storeType: string | undefined = undefined;
    let storeAddress: string | undefined = undefined;

    interface PhoneItem {
      label: string;
      number: string;
      personName?: string;
      isManager?: boolean;
    }
    const phones: PhoneItem[] = [];

    const activeShop = fetchedShop || (targetShopId ? fallbackStore.shops.get(targetShopId) : null);

    if (connectedShopOrder) {
      if (connectedShopOrder.shopId === 'myself') {
        const isListed = !!(connectedShopOrder.isListedStore || connectedShopOrder.matchedShopId || activeShop);
        storeName = activeShop?.name || connectedShopOrder.sellerName || item.storeName || item.buyFrom || 'সরাসরি ক্রয়';
        if (activeShop) {
          storeType = activeShop.type || activeShop.category;
          storeAddress = activeShop.location?.address || activeShop.location?.details;
        }
        if (connectedShopOrder.sellerPhone || activeShop?.whatsapp) {
          phones.push({
            label: isListed ? 'দোকান' : 'বিক্রেতা',
            number: connectedShopOrder.sellerPhone || activeShop?.whatsapp || '',
            personName: connectedShopOrder.sellerName || activeShop?.contactPerson,
          });
        }
      } else {
        storeName = activeShop?.name || connectedShopOrder.shopName || item.storeName || 'দোকান';
        storeType = activeShop?.type || activeShop?.category;
        storeAddress = activeShop?.location?.address || activeShop?.location?.details;

        if (activeShop?.whatsapp) {
          phones.push({
            label: 'দোকান',
            number: activeShop.whatsapp,
            personName: activeShop.contactPerson,
          });
        }
        if (activeShop?.managerWhatsapp && activeShop.managerWhatsapp !== activeShop.whatsapp) {
          phones.push({
            label: 'ম্যানেজার',
            number: activeShop.managerWhatsapp,
            personName: activeShop.managerName,
            isManager: true,
          });
        }
        if (connectedShopOrder.sellerPhone && !phones.some((p) => p.number === connectedShopOrder.sellerPhone)) {
          phones.push({
            label: 'বিক্রেতা',
            number: connectedShopOrder.sellerPhone,
            personName: connectedShopOrder.sellerName,
          });
        }
      }
    }

    // If still not resolved via connectedShopOrder, check activeShop
    if (!storeName && activeShop) {
      storeName = activeShop.name;
      storeType = activeShop.type || activeShop.category;
      storeAddress = activeShop.location?.address || activeShop.location?.details;
      if (activeShop.whatsapp) {
        phones.push({
          label: 'দোকান',
          number: activeShop.whatsapp,
          personName: activeShop.contactPerson,
        });
      }
      if (activeShop.managerWhatsapp && activeShop.managerWhatsapp !== activeShop.whatsapp) {
        phones.push({
          label: 'ম্যানেজার',
          number: activeShop.managerWhatsapp,
          personName: activeShop.managerName,
          isManager: true,
        });
      }
    }

    // Check item.storeName
    if (!storeName && item.storeName) {
      storeName = item.storeName;
    }

    // Check matching shop by name from fallbackStore if no phones yet
    if (phones.length === 0 && storeName) {
      const matchShop = Array.from(fallbackStore.shops.values()).find(
        (s) => s.name.toLowerCase().trim() === storeName.toLowerCase().trim()
      );
      if (matchShop) {
        storeType = matchShop.type || matchShop.category;
        storeAddress = matchShop.location?.address || matchShop.location?.details;
        if (matchShop.whatsapp) {
          phones.push({
            label: 'দোকান',
            number: matchShop.whatsapp,
            personName: matchShop.contactPerson,
          });
        }
        if (matchShop.managerWhatsapp && matchShop.managerWhatsapp !== matchShop.whatsapp) {
          phones.push({
            label: 'ম্যানেজার',
            number: matchShop.managerWhatsapp,
            personName: matchShop.managerName,
            isManager: true,
          });
        }
      }
    }

    // Check item.buyFrom if still empty
    if (!storeName && item.buyFrom) {
      storeName = item.buyFrom;
    }

    // Fallback if none found
    if (!storeName) {
      storeName = 'দোকান এখনো নির্দিষ্ট নয়';
    }

    // Parse numeric quantity & unit if available
    let quantityNum = 1;
    if (typeof item.quantity === 'number' && item.quantity > 0) {
      quantityNum = item.quantity;
    } else if (item.qty) {
      const parsed = parseFloat(String(item.qty).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))));
      if (!isNaN(parsed) && parsed > 0) {
        quantityNum = parsed;
      }
    }

    const unitDisplay = formatItemQuantityUnit(quantityNum, item.unit, item.qty);
    const totalPrice = resolvedPrice !== undefined ? Math.round((resolvedPrice * quantityNum) * 100) / 100 : undefined;

    return {
      resolvedPhotoUrl,
      resolvedPrice,
      totalPrice,
      unitDisplay,
      priceLabel,
      storeName,
      storeType,
      storeAddress,
      phones,
      quantityNum,
    };
  }, [item, connectedShopOrder, fetchedShop, targetShopId]);

  if (!isOpen || !item || typeof document === 'undefined') {
    return null;
  }

  const cleanPhoneForTel = (phone: string) => phone.replace(/[^\d+]/g, '');

  const cleanPhoneForWa = (phone: string) => {
    let clean = phone.replace(/[^\d]/g, '');
    if (clean.startsWith('01')) {
      clean = '880' + clean.slice(1);
    }
    return clean;
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-gray-100 overflow-hidden relative max-h-[85vh] flex flex-col animate-in zoom-in-95 duration-200"
        role="dialog"
        aria-modal="true"
        aria-labelledby="item-modal-title"
      >
        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between bg-gray-50/70">
          <div className="flex items-center gap-2 min-w-0">
            <ShoppingBag className="w-4 h-4 text-emerald-600 shrink-0" />
            <h3 id="item-modal-title" className="text-sm font-extrabold text-gray-900 truncate">
              আইটেমের বিস্তারিত
            </h3>
            <span className="text-[10px] font-bold text-gray-500 bg-white border border-gray-200 px-1.5 py-0.5 rounded-md shrink-0">
              #{order.id.slice(-6).toUpperCase()}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full bg-gray-200/70 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors shrink-0"
            aria-label="Close modal"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-3.5 sm:p-4 overflow-y-auto space-y-2.5 flex-1">
          {/* ── 1. ITEM SUMMARY (PHOTO + NAME + QTY) ── */}
          <div className="flex items-start gap-3">
            {details?.resolvedPhotoUrl && (
              <div className="w-14 h-14 rounded-xl bg-gray-50 border border-gray-200 overflow-hidden shrink-0 flex items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={details.resolvedPhotoUrl}
                  alt={item.name}
                  className="w-full h-full object-contain p-1"
                  loading="eager"
                />
              </div>
            )}

            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-sm sm:text-base font-black text-gray-900 leading-snug break-words">
                  {item.name}
                </h4>
                {(item.qty || details?.unitDisplay) && (
                  <span className="shrink-0 text-[11px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-lg">
                    {item.qty || details?.unitDisplay}
                  </span>
                )}
              </div>

              {(item.isCustom || item.buyFrom) && (
                <div className="flex items-center gap-2 flex-wrap mt-1">
                  {item.isCustom && (
                    <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-md inline-flex items-center gap-1">
                      <Sparkles className="w-2.5 h-2.5 text-amber-600" />
                      কাস্টম
                    </span>
                  )}
                  {item.buyFrom && (
                    <span className="text-[11px] text-gray-500 truncate">
                      কেনার স্থান: <span className="font-medium text-gray-700">{item.buyFrom}</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ── 2. PRODUCT COST ── */}
          {details?.resolvedPrice !== undefined && details.totalPrice !== undefined ? (
            <div className="bg-gradient-to-r from-emerald-600 to-teal-600 text-white px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 shadow-sm">
              <div className="min-w-0">
                <p className="text-xs font-bold font-mono text-emerald-50">
                  {details.unitDisplay} × ৳{details.resolvedPrice}
                </p>
                {details.priceLabel && (
                  <p className="text-[10px] text-emerald-100/90 font-medium truncate">
                    {details.priceLabel}
                  </p>
                )}
              </div>
              <span className="text-xl font-black font-mono tracking-tight shrink-0">
                ৳{details.totalPrice}
              </span>
            </div>
          ) : (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80 flex items-center gap-2 text-xs text-amber-900">
              <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span className="font-semibold">মূল্য অপেক্ষমাণ — {helperLabel} ক্রয়ের সময় যুক্ত করবেন</span>
            </div>
          )}

          {/* ── 3. STORE & CONTACT ── */}
          <div className="bg-gray-50/80 p-3 rounded-xl border border-gray-200/80 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <Store className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h5 className="font-extrabold text-xs sm:text-sm text-gray-900 leading-snug break-words">
                      {details?.storeName}
                    </h5>
                    {details?.storeType && (
                      <span className="text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200 px-1.5 py-0.5 rounded">
                        {details.storeType}
                      </span>
                    )}
                  </div>
                  {details?.storeAddress && (
                    <p className="flex items-start gap-1 text-[11px] text-gray-500 mt-0.5">
                      <MapPin className="w-3 h-3 text-gray-400 shrink-0 mt-0.5" />
                      <span className="leading-snug break-words">{details.storeAddress}</span>
                    </p>
                  )}
                </div>
              </div>
            </div>

            {details?.phones && details.phones.length > 0 ? (
              <div className="pt-2 border-t border-gray-200/70 space-y-1.5">
                {details.phones.map((p, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold text-gray-500 truncate">
                        {p.label}{p.personName ? ` • ${p.personName}` : ''}
                      </p>
                      <p className="font-mono font-bold text-xs text-gray-900">
                        {p.number}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <a
                        href={`tel:${cleanPhoneForTel(p.number)}`}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1 transition-all active:scale-95"
                        title="সরাসরি কল করুন"
                      >
                        <Phone className="w-3 h-3 shrink-0" />
                        <span>কল</span>
                      </a>
                      <a
                        href={`https://wa.me/${cleanPhoneForWa(p.number)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white font-bold text-[11px] flex items-center gap-1 transition-all active:scale-95"
                        title="WhatsApp এ বার্তা পাঠান"
                      >
                        <MessageSquare className="w-3 h-3 shrink-0" />
                        <span>WA</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-gray-500 pt-1.5 border-t border-gray-200/70">
                দোকানের সরাসরি যোগাযোগ নম্বর নেই
              </p>
            )}
          </div>

          {/* ── 4. HELPER CONTACT ── */}
          {order.helperPhone && (
            <div className="px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200/70 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <p className="font-bold text-gray-900 truncate">
                  {helperLabel}: {order.helperName || helperLabel}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={`tel:${cleanPhoneForTel(order.helperPhone)}`}
                  className="p-1.5 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 transition-all active:scale-95 flex items-center justify-center"
                  title={`${helperBn('কে')} কল করুন`}
                >
                  <Phone className="w-3.5 h-3.5" />
                </a>
                <a
                  href={`https://wa.me/${cleanPhoneForWa(order.helperPhone)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 rounded-lg bg-[#25D366] text-white hover:bg-[#1ebe5d] transition-all active:scale-95 flex items-center justify-center"
                  title={`${helperBn('কে')} WhatsApp করুন`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
