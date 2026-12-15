'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ShopPhoto } from './ShopPhoto';
import { AllowedAreaPolygon, Shop, StoreProduct } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { isShopVisibleForCustomerZones } from '@/lib/geofenceUtils';
import { Clock, Store, CircleDot, X, Package, ArrowLeft, Plus, Minus, Check, Search, ChevronLeft, ChevronRight, Sparkles, Layers, LayoutGrid } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useCart } from '@/context/CartContext';
import { StoreProductManager } from './StoreProductManager';
import { DEFAULT_SERVICES, isShopMatchingService, parseStoreTypes, resolveShopStoreType } from '@/lib/pricing';
import { hapticFeedback } from '@/lib/native';
import { sortShopsByFeedbackAndNew } from '@/utils/storeRanking';

import { ServiceSelectPopup } from './ServiceSelectPopup';
import { getServiceIconInfo } from './ServiceIcon';
import { triggerCustomModal } from './CustomModalInjector';

interface StoreGridProps {
  onStoreClick?: (shop: Shop) => void;
  onOpenCustomRequest?: (serviceHint?: string) => void;
  selectedService?: string;
  onSelectService?: (service: string) => void;
  resetTrigger?: number;
  customerZoneIds?: string[] | null;
  allowedAreas?: AllowedAreaPolygon[];
  suppressInitialPopup?: boolean;
}

const INITIAL_COUNT = 8;
const LOAD_MORE = 8;

export type TimeFilter = 'all' | 'open' | 'closed';

/**
 * Helper to check if a shop is currently open based on isOpen flag and operating hours.
 */
export function isShopOpenNow(shop: Shop): boolean {
  if (shop.isOpen === false || shop.isActive === false) return false;

  if (shop.openingTime && shop.closingTime) {
    const parseTimeToMinutes = (tStr: string): number | null => {
      if (!tStr) return null;
      const clean = tStr
        .trim()
        .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
        .toUpperCase();
      const match12 = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/);
      if (match12) {
        let h = parseInt(match12[1], 10);
        const m = match12[2] ? parseInt(match12[2], 10) : 0;
        const ampm = match12[3];
        if (ampm === 'PM' && h < 12) h += 12;
        if (ampm === 'AM' && h === 12) h = 0;
        return h * 60 + m;
      }
      const match24 = clean.match(/^(\d{1,2}):(\d{2})$/);
      if (match24) {
        const h = parseInt(match24[1], 10);
        const m = parseInt(match24[2], 10);
        return h * 60 + m;
      }
      return null;
    };

    const startMinutes = parseTimeToMinutes(shop.openingTime);
    const endMinutes = parseTimeToMinutes(shop.closingTime);

    if (startMinutes !== null && endMinutes !== null) {
      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();

      if (startMinutes <= endMinutes) {
        return currentMinutes >= startMinutes && currentMinutes <= endMinutes;
      } else {
        // Overnight range (e.g. 8 PM to 2 AM)
        return currentMinutes >= startMinutes || currentMinutes <= endMinutes;
      }
    }
  }

  return true;
}

export const StoreGrid: React.FC<StoreGridProps> = ({
  onStoreClick,
  onOpenCustomRequest,
  selectedService: propSelectedService,
  onSelectService,
  resetTrigger,
  customerZoneIds,
  allowedAreas,
  suppressInitialPopup = false,
}) => {
  const [shops, setShops] = useState<Shop[]>(() => {
    return Array.from(fallbackStore.shops.values()).filter(
      (s) => !s.isBlocked && s.status !== 'Rejected' && s.status !== 'REJECTED' && (!s.status || s.status === 'Approved' || s.status === 'APPROVED')
    );
  });
  const [isLoading, setIsLoading] = useState(() => fallbackStore.shops.size === 0);
  const [servicesList, setServicesList] = useState<string[]>(() => {
    return fallbackStore.pricingSettings?.services || DEFAULT_SERVICES;
  });
  const [serviceStoreTypeMap, setServiceStoreTypeMap] = useState<Record<string, string[]> | undefined>(() => {
    return fallbackStore.pricingSettings?.serviceStoreTypeMap;
  });
  const [configuredStoreTypes, setConfiguredStoreTypes] = useState<string[]>(() => {
    return parseStoreTypes(fallbackStore.pricingSettings?.storeTypes);
  });

  // Default no service selected
  const [internalSelectedService, setInternalSelectedService] = useState<string>('');
  const currentService = propSelectedService !== undefined ? propSelectedService : internalSelectedService;

  const [visibleCount, setVisibleCount] = useState(INITIAL_COUNT);
  const [selectedShop, setSelectedShop] = useState<Shop | null>(null);
  const [isServicePopupOpen, setIsServicePopupOpen] = useState(false);
  const [isHighlighted, setIsHighlighted] = useState(false);

  const serviceStripRef = useRef<HTMLDivElement | null>(null);
  const serviceScrollRef = useRef<HTMLDivElement | null>(null);
  const tileRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const loaderRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasOpenedInitialPopupRef = useRef(false);
  const { user } = useAuth();

  // Horizontal service slider drag & arrow visibility state
  const [isSvcDragging, setIsSvcDragging] = useState(false);
  const [svcStartX, setSvcStartX] = useState(0);
  const [svcScrollLeftStart, setSvcScrollLeftStart] = useState(0);
  const [svcDragged, setSvcDragged] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateServiceScrollButtons = useCallback(() => {
    const el = serviceScrollRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setCanScrollLeft(scrollLeft > 4);
    setCanScrollRight(scrollLeft < scrollWidth - clientWidth - 4);
  }, []);

  useEffect(() => {
    updateServiceScrollButtons();
    const timer = setTimeout(updateServiceScrollButtons, 120);
    const el = serviceScrollRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateServiceScrollButtons);
      resizeObserver.observe(el);
    }
    window.addEventListener('resize', updateServiceScrollButtons);
    return () => {
      clearTimeout(timer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updateServiceScrollButtons);
    };
  }, [servicesList, currentService, updateServiceScrollButtons]);

  // Smoothly scroll the selected service tile into horizontal center without scrolling page
  useEffect(() => {
    if (!currentService) return;
    const el = serviceScrollRef.current;
    const tile = tileRefs.current[currentService];
    if (!el || !tile) return;
    const targetLeft = tile.offsetLeft - el.clientWidth / 2 + tile.offsetWidth / 2;
    el.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: 'smooth',
    });
    const t = setTimeout(updateServiceScrollButtons, 320);
    return () => clearTimeout(t);
  }, [currentService, updateServiceScrollButtons]);

  const handleSvcMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = serviceScrollRef.current;
    if (!el || e.button !== 0) return;
    setIsSvcDragging(true);
    setSvcStartX(e.pageX - el.offsetLeft);
    setSvcScrollLeftStart(el.scrollLeft);
    setSvcDragged(false);
  };

  const handleSvcMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSvcDragging) return;
    const el = serviceScrollRef.current;
    if (!el) return;
    const x = e.pageX - el.offsetLeft;
    const walk = (x - svcStartX) * 1.4;
    if (Math.abs(walk) > 6) {
      setSvcDragged(true);
    }
    el.scrollLeft = svcScrollLeftStart - walk;
    updateServiceScrollButtons();
  };

  const handleSvcMouseUp = () => {
    setIsSvcDragging(false);
    updateServiceScrollButtons();
  };

  const handleSvcMouseLeave = () => {
    setIsSvcDragging(false);
    setSvcDragged(false);
    updateServiceScrollButtons();
  };

  const handleSvcClickCapture = (e: React.MouseEvent) => {
    if (svcDragged) {
      e.stopPropagation();
      e.preventDefault();
      setSvcDragged(false);
    }
  };

  const handleSvcWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = serviceScrollRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
      el.scrollLeft += e.deltaY * 0.9;
      updateServiceScrollButtons();
    }
  };

  const scrollServicesBy = (amount: number) => {
    const el = serviceScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: amount, behavior: 'smooth' });
    setTimeout(updateServiceScrollButtons, 320);
  };

  // Open initial popup directly on first visit ONLY if customer hasn't selected any service
  useEffect(() => {
    if (suppressInitialPopup) return;
    let savedService = '';
    try {
      savedService = localStorage.getItem('customer_selected_service') || '';
    } catch { }

    const hasService = Boolean(currentService || savedService);

    if (!hasService && !hasOpenedInitialPopupRef.current) {
      hasOpenedInitialPopupRef.current = true;
      setIsServicePopupOpen(true);
    }
  }, [currentService, suppressInitialPopup]);

  // Cleanup highlight timer on unmount
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const triggerHighlight = () => {
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    setIsHighlighted(true);

    setTimeout(() => {
      const el = serviceScrollRef.current;
      const tile = currentService ? tileRefs.current[currentService] : null;
      if (el && tile) {
        const targetLeft = tile.offsetLeft - el.clientWidth / 2 + tile.offsetWidth / 2;
        el.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
        setTimeout(updateServiceScrollButtons, 320);
      }
    }, 100);

    highlightTimerRef.current = setTimeout(() => {
      setIsHighlighted(false);
    }, 2200);
  };

  const handleSelectService = (svc: string) => {
    try {
      if (svc) {
        localStorage.setItem('customer_selected_service', svc);
      } else {
        localStorage.removeItem('customer_selected_service');
      }
    } catch (e) {
      console.warn('Failed to save customer_selected_service to localStorage:', e);
    }
    if (onSelectService) {
      onSelectService(svc);
    } else {
      setInternalSelectedService(svc);
    }
    setVisibleCount(INITIAL_COUNT);
  };

  const handleSelectServiceFromPopup = (svc: string) => {
    handleSelectService(svc);
    setIsServicePopupOpen(false);
    triggerHighlight();
  };

  const handleCloseServicePopup = () => {
    setIsServicePopupOpen(false);
  };

  useEffect(() => {
    const sync = () => {
      const all = Array.from(fallbackStore.shops.values()).filter(
        (s) => !s.isBlocked && s.status !== 'Rejected' && s.status !== 'REJECTED' && (!s.status || s.status === 'Approved' || s.status === 'APPROVED')
      );
      setShops(all);
      setIsLoading(false);
      const adminServices = fallbackStore.pricingSettings?.services;
      const svcs = adminServices && adminServices.length > 0 ? adminServices : DEFAULT_SERVICES;
      setServicesList(svcs);
      setServiceStoreTypeMap(fallbackStore.pricingSettings?.serviceStoreTypeMap);
      setConfiguredStoreTypes(parseStoreTypes(fallbackStore.pricingSettings?.storeTypes));
      if (propSelectedService === undefined) {
        setInternalSelectedService((prev) => {
          if (prev && !svcs.includes(prev)) {
            return '';
          }
          return prev;
        });
      }
    };
    sync();
    fallbackStore.loadShops();
    fallbackStore.loadStoreProducts();
    fallbackStore.getAllOrderFeedbacks().catch(() => { });
    const unsub = fallbackStore.subscribe(sync);
    return () => unsub();
  }, [propSelectedService]);

  const filteredShops = useMemo(() => {
    if (!currentService) return [];
    const matched = shops.filter((s) => {
      if (
        customerZoneIds !== undefined &&
        !isShopVisibleForCustomerZones(s, customerZoneIds, allowedAreas)
      ) {
        return false;
      }
      return isShopMatchingService(
        s,
        currentService,
        serviceStoreTypeMap,
        configuredStoreTypes
      );
    });
    const sorted = sortShopsByFeedbackAndNew(
      matched,
      fallbackStore.orderFeedbacks,
      fallbackStore.orders
    );

    // Deduplicate duplicate shops with identical normalized name and contact,
    // prioritizing the shop entry that actually has products loaded in storeProducts
    const deduplicated: Shop[] = [];

    for (const shop of sorted) {
      const normName = (shop.name || '').replace(/\s+/g, '').toLowerCase();
      const shopPhones = [shop.managerWhatsapp, shop.whatsapp]
        .map((p) => (p || '').replace(/\D/g, ''))
        .filter(Boolean);

      const existingIdx = deduplicated.findIndex((s) => {
        const sNormName = (s.name || '').replace(/\s+/g, '').toLowerCase();
        if (sNormName !== normName) return false;
        const sPhones = [s.managerWhatsapp, s.whatsapp]
          .map((p) => (p || '').replace(/\D/g, ''))
          .filter(Boolean);
        return (
          shopPhones.length === 0 ||
          sPhones.length === 0 ||
          shopPhones.some((p) => sPhones.includes(p))
        );
      });

      if (existingIdx === -1) {
        deduplicated.push(shop);
      } else {
        const existing = deduplicated[existingIdx];
        const existingCount = fallbackStore.getProductsForShop(existing.id, existing.ownerUserId).length;
        const currentCount = fallbackStore.getProductsForShop(shop.id, shop.ownerUserId).length;
        if (currentCount > existingCount) {
          deduplicated[existingIdx] = shop;
        }
      }
    }

    return deduplicated.filter(
      (shop) => fallbackStore.getProductsForShop(shop.id, shop.ownerUserId).length > 0
    );
  }, [shops, currentService, serviceStoreTypeMap, configuredStoreTypes, customerZoneIds, allowedAreas]);

  const visible = filteredShops.slice(0, visibleCount);
  const hasMore = filteredShops.length > visibleCount;

  // Infinite scroll
  useEffect(() => {
    if (!hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) setVisibleCount((p) => p + LOAD_MORE); },
      { threshold: 0.1, rootMargin: '120px' }
    );
    if (loaderRef.current) observer.observe(loaderRef.current);
    return () => observer.disconnect();
  }, [hasMore, visible.length]);

  const handleStoreClick = (shop: Shop) => {
    if (onStoreClick) {
      onStoreClick(shop);
    } else {
      setSelectedShop(shop);
    }
  };

  // Check if the current logged-in user is the owner of the selected shop
  const isOwnerOfSelectedShop = Boolean(
    selectedShop &&
    user &&
    (selectedShop.ownerUserId === user.uid ||
      selectedShop.assignedUserIds?.includes(user.uid) ||
      (user.isStoreApproved && user.storeId === selectedShop.id))
  );

  return (
    <>
      <div className="space-y-3.5">
        {/* 1-Tap Horizontal Service Strip (shown when a service is active) */}
        {currentService && (
          <div className="space-y-2" ref={serviceStripRef}>
            <div className="flex items-center justify-between px-0.5">
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-xs font-extrabold text-gray-700">
                  সার্ভিস পরিবর্তন করুন
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  hapticFeedback('selection');
                  setIsServicePopupOpen(true);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100/80 px-2.5 py-1 rounded-full transition-colors cursor-pointer"
              >
                <LayoutGrid className="w-3 h-3" />
                <span>সব দেখুন</span>
              </button>
            </div>

            <div className="relative">
              {/* Left Arrow — shown only when more services exist on the left */}
              {canScrollLeft && (
                <div className="absolute left-0 top-0 bottom-0 z-20 flex items-center pr-4 bg-gradient-to-r from-white via-white/90 to-transparent pointer-events-none">
                  <button
                    type="button"
                    onClick={() => {
                      hapticFeedback('selection');
                      scrollServicesBy(-220);
                    }}
                    className="pointer-events-auto w-9 h-9 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white border-2 border-white shadow-lg shadow-emerald-900/25 flex items-center justify-center active:scale-90 transition-all cursor-pointer"
                    aria-label="পূর্ববর্তী সার্ভিস"
                  >
                    <ChevronLeft className="w-5 h-5 stroke-[2.75]" />
                  </button>
                </div>
              )}

              {/* Draggable, Mouse-Wheel & Touch-Swipeable Service Track */}
              <div
                ref={serviceScrollRef}
                onMouseDown={handleSvcMouseDown}
                onMouseMove={handleSvcMouseMove}
                onMouseUp={handleSvcMouseUp}
                onMouseLeave={handleSvcMouseLeave}
                onClickCapture={handleSvcClickCapture}
                onWheel={handleSvcWheel}
                onScroll={updateServiceScrollButtons}
                className={`flex items-stretch gap-2 overflow-x-auto no-scrollbar py-0.5 px-0.5 select-none touch-pan-x ${
                  isSvcDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
                style={{
                  WebkitOverflowScrolling: 'touch',
                  scrollbarWidth: 'none',
                  msOverflowStyle: 'none',
                }}
              >
                {servicesList.map((svc) => {
                  const isSelected = svc === currentService;
                  const info = getServiceIconInfo(svc);
                  const SvcIcon = info.icon;

                  return (
                    <button
                      key={svc}
                      ref={(el) => {
                        tileRefs.current[svc] = el;
                      }}
                      type="button"
                      onClick={() => {
                        hapticFeedback('selection');
                        setIsHighlighted(false);
                        handleSelectService(svc);
                      }}
                      className={`group w-[88px] sm:w-[94px] shrink-0 flex flex-col items-center justify-start text-center gap-1.5 p-2 rounded-2xl border transition-all duration-150 active:scale-95 cursor-pointer ${
                        isSelected
                          ? `bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-600/20 ${
                              isHighlighted ? 'ring-4 ring-amber-300/80' : ''
                            }`
                          : 'bg-white border-gray-200/85 hover:border-emerald-300 hover:bg-emerald-50/40 text-gray-700 shadow-sm'
                      }`}
                      aria-pressed={isSelected}
                    >
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-transform duration-150 ${
                          isSelected
                            ? `bg-white shadow-sm ${info.colorClass}`
                            : `border group-hover:scale-105 ${info.bgClass} ${info.borderClass} ${info.colorClass}`
                        }`}
                      >
                        <SvcIcon className="w-[18px] h-[18px]" />
                      </div>
                      <span
                        className={`text-[11px] leading-tight line-clamp-2 ${
                          isSelected
                            ? 'font-extrabold text-white'
                            : 'font-bold text-gray-800 group-hover:text-emerald-800'
                        }`}
                      >
                        {svc}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Right Arrow — shown only when more services exist on the right */}
              {canScrollRight && (
                <div className="absolute right-0 top-0 bottom-0 z-20 flex items-center pl-4 bg-gradient-to-l from-white via-white/90 to-transparent pointer-events-none">
                  <button
                    type="button"
                    onClick={() => {
                      hapticFeedback('selection');
                      scrollServicesBy(220);
                    }}
                    className="pointer-events-auto w-9 h-9 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white border-2 border-white shadow-lg shadow-emerald-900/25 flex items-center justify-center active:scale-90 transition-all cursor-pointer"
                    aria-label="পরবর্তী সার্ভিস"
                  >
                    <ChevronRight className="w-5 h-5 stroke-[2.75]" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Loading skeleton or prompt state or empty state or 2-column grid */}
        {!currentService ? (
          <div className="space-y-2.5 animate-fade-in-up p-3 rounded-2xl border-2 border-emerald-400/75 bg-emerald-50/35 ring-4 ring-emerald-500/10">
            <div className="flex items-center justify-between px-0.5">
              <div className="flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-emerald-600" />
                <h3 className="text-xs sm:text-sm font-black text-emerald-950">
                  কোন সার্ভিসটি নিতে চান?
                </h3>
              </div>
              <span className="text-[11px] font-extrabold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full">
                ট্যাপ করে বেছে নিন
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              {servicesList.map((svc) => {
                const info = getServiceIconInfo(svc);
                const SvcIcon = info.icon;

                return (
                  <button
                    key={svc}
                    type="button"
                    onClick={() => {
                      hapticFeedback('selection');
                      handleSelectService(svc);
                      triggerHighlight();
                    }}
                    className="group relative flex items-center justify-between gap-2.5 sm:gap-3 p-3 sm:p-3.5 rounded-2xl border border-gray-200/90 bg-white hover:border-emerald-500 hover:bg-emerald-50/40 shadow-sm hover:shadow-md hover:-translate-y-0.5 text-left transition-all duration-150 active:scale-[0.98] cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                      <div
                        className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center shrink-0 border transition-all duration-200 group-hover:scale-110 shadow-sm ${info.bgClass} ${info.borderClass} ${info.colorClass}`}
                      >
                        <SvcIcon className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <h4 className="text-xs sm:text-[13px] font-black text-gray-900 group-hover:text-emerald-700 leading-snug line-clamp-2 transition-colors">
                        {svc}
                      </h4>
                    </div>

                    <div className="w-6 h-6 rounded-full bg-gray-100 group-hover:bg-emerald-600 text-gray-400 group-hover:text-white flex items-center justify-center shrink-0 transition-all duration-200 group-hover:translate-x-0.5">
                      <ChevronRight className="w-3.5 h-3.5 stroke-[2.5]" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : isLoading && shops.length === 0 ? (
          <div className="grid grid-cols-2 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm animate-pulse">
                <div className="w-full h-28 bg-emerald-50/50" />
                <div className="p-2.5 space-y-2">
                  <div className="h-3 bg-gray-100 rounded-md w-3/4" />
                  <div className="h-2.5 bg-gray-50 rounded-md w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredShops.length === 0 ? (
          <div className="py-7 px-4 text-center bg-gray-50/80 rounded-2xl border border-dashed border-gray-200 space-y-2.5">
            <Store className="w-7 h-7 text-gray-400 mx-auto" />
            <p className="text-xs sm:text-sm font-bold text-gray-800 max-w-xs mx-auto leading-relaxed">
              Sorry! কোনো কিছু পাওয়া যায়নি, But আপনি Custom Request করলে আমরা Manage করে দেবো!
            </p>
            <div className="flex items-center justify-center pt-1">
              <button
                type="button"
                onClick={() => onOpenCustomRequest?.(currentService)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-95"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>Custom Request করুন</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {visible.map((shop) => (
              <StoreCard
                key={shop.id}
                shop={shop}
                storeTypes={configuredStoreTypes}
                onClick={handleStoreClick}
              />
            ))}
          </div>
        )}

        {/* Infinite scroll sentinel */}
        {hasMore && (
          <div ref={loaderRef} className="py-3 text-center flex items-center justify-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50/50 rounded-2xl border border-emerald-100">
            <div className="w-4 h-4 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin" />
            <span>আরও দোকান লোড হচ্ছে...</span>
          </div>
        )}
      </div>

      {/* Service Selection Initial/On-demand Popup */}
      <ServiceSelectPopup
        isOpen={isServicePopupOpen}
        services={servicesList}
        selectedService={currentService}
        onSelect={handleSelectServiceFromPopup}
        onClose={handleCloseServicePopup}
      />

      {/* Store Detail / Product Modal */}
      {selectedShop && (
        <StoreDetailModal
          shop={selectedShop}
          storeTypes={configuredStoreTypes}
          isOwner={isOwnerOfSelectedShop}
          onClose={() => setSelectedShop(null)}
        />
      )}
    </>
  );
};

interface StoreCardProps {
  shop: Shop;
  storeTypes: string[];
  onClick?: (shop: Shop) => void;
}

const StoreCard: React.FC<StoreCardProps> = ({ shop, storeTypes, onClick }) => {
  const isOpen = isShopOpenNow(shop);
  const displayCategory = resolveShopStoreType(shop, storeTypes);

  return (
    <button
      type="button"
      onClick={() => onClick?.(shop)}
      className="relative bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm hover:shadow-md hover:border-emerald-200 active:scale-98 transition-all text-left group"
    >
      {/* Store Image */}
      <div className="w-full h-28 bg-gradient-to-br from-emerald-50 to-teal-50 overflow-hidden relative">
        <ShopPhoto
          src={shop.photoUrl}
          alt={shop.name}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          fallback={
            <div className="w-full h-full flex items-center justify-center">
              <Store className="w-10 h-10 text-emerald-300" />
            </div>
          }
        />

        {/* Only show badge when store is CLOSED */}
        {!isOpen && (
          <div className="absolute top-2 right-2 flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-extrabold border shadow-sm backdrop-blur-sm bg-gray-800/80 text-gray-200 border-gray-700">
            <CircleDot className="w-2.5 h-2.5" />
            Closed
          </div>
        )}
      </div>

      {/* Store Info */}
      <div className="p-2.5 space-y-1">
        <h4 className="font-extrabold text-xs text-gray-900 leading-tight line-clamp-2 group-hover:text-emerald-700 transition-colors">
          {shop.name}
        </h4>

        {/* Store hours if available */}
        {(shop.openingTime || shop.closingTime) && (
          <div className="flex items-center gap-1 text-[10px] text-gray-500 font-semibold">
            <Clock className="w-3 h-3 shrink-0 text-gray-400" />
            <span className="truncate">
              {shop.openingTime && shop.closingTime
                ? `${shop.openingTime} – ${shop.closingTime}`
                : shop.openingTime || shop.closingTime}
            </span>
          </div>
        )}

        {/* Category or type */}
        {displayCategory && (
          <p className="text-[10px] text-gray-400 truncate">
            {displayCategory}
          </p>
        )}
      </div>
    </button>
  );
};

// ─── Store Detail Modal ───────────────────────────────────────────────────────
interface StoreDetailModalProps {
  shop: Shop;
  storeTypes: string[];
  isOwner: boolean;
  onClose: () => void;
}

const StoreDetailModal: React.FC<StoreDetailModalProps> = ({ shop, storeTypes, isOwner, onClose }) => {
  const isOpen = isShopOpenNow(shop);
  const displayCategory = resolveShopStoreType(shop, storeTypes);
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'products' | 'manage'>('products');

  useEffect(() => {
    triggerCustomModal('STORE_VIEW');
  }, [shop.id]);

  useEffect(() => {
    let isMounted = true;
    const sync = () => {
      const all = fallbackStore.getProductsForShop(shop.id, shop.ownerUserId);
      if (isMounted) setProducts(all);
    };
    sync();
    fallbackStore
      .loadStoreProductsForShop(shop.id, shop.ownerUserId)
      .finally(() => {
        if (isMounted) sync();
      });
    const unsub = fallbackStore.subscribe(sync);
    return () => {
      isMounted = false;
      unsub();
    };
  }, [shop.id, shop.ownerUserId]);

  const matchedProducts = products.filter((p) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.unit?.toLowerCase().includes(q) ||
      p.category?.toLowerCase().includes(q)
    );
  });
  const filteredProducts = [
    ...matchedProducts.filter((p) => Boolean(p.inStock)),
    ...matchedProducts.filter((p) => !p.inStock),
  ];

  // Group products by category
  const categories = Array.from(new Set(filteredProducts.map((p) => p.category || 'অন্যান্য')));

  return (
    <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-sm flex flex-col animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mt-auto bg-white rounded-t-3xl w-full max-h-[90vh] flex flex-col shadow-2xl animate-in slide-in-from-bottom-4 duration-300">
        {/* Header */}
        <div className="flex items-start gap-3 p-4 pb-3 border-b border-gray-100">
          <ShopPhoto
            src={shop.photoUrl}
            alt={shop.name}
            className="w-14 h-14 rounded-2xl object-cover shrink-0 border border-gray-100"
            fallback={
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 flex items-center justify-center shrink-0 border border-emerald-100">
                <Store className="w-7 h-7 text-emerald-400" />
              </div>
            }
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-extrabold text-base text-gray-900 truncate">{shop.name}</h2>
              {!isOpen && (
                <span className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-gray-100 text-gray-600 border border-gray-200">
                  <CircleDot className="w-2.5 h-2.5" /> বন্ধ
                </span>
              )}
            </div>
            {displayCategory && (
              <p className="text-xs text-gray-500 font-medium mt-0.5">{displayCategory}</p>
            )}
            {(shop.openingTime || shop.closingTime) && (
              <p className="text-[11px] text-gray-400 flex items-center gap-1 mt-0.5">
                <Clock className="w-3 h-3" />
                {shop.openingTime && shop.closingTime
                  ? `${shop.openingTime} – ${shop.closingTime}`
                  : shop.openingTime || shop.closingTime}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4 text-gray-600" />
          </button>
        </div>

        {/* Tabs — only visible to store owners */}
        {isOwner && (
          <div className="flex items-center gap-1 px-4 pt-3 pb-0">
            <button
              type="button"
              onClick={() => setActiveTab('products')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${activeTab === 'products'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
            >
              পণ্য তালিকা
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('manage')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${activeTab === 'manage'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
            >
              পণ্য ব্যবস্থাপনা
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 overscroll-contain">
          {/* Owner: Manage Tab */}
          {isOwner && activeTab === 'manage' ? (
            <StoreProductManager storeId={shop.id} storeName={shop.name} />
          ) : (
            /* Products display (all users + owner's Products tab) */
            <>
              {/* Search */}
              {products.length > 4 && (
                <div className="relative flex items-center bg-white rounded-2xl border-2 border-emerald-500/75 shadow-sm ring-2 ring-emerald-500/10 focus-within:border-emerald-600 focus-within:ring-emerald-500/20 transition-all">
                  <div className="pl-2.5 pr-2 py-2 flex items-center pointer-events-none shrink-0">
                    <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <Search className="w-4 h-4 stroke-[2.5]" />
                    </div>
                  </div>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="পণ্য খুঁজুন..."
                    className="w-full py-3 pr-4 bg-transparent text-sm font-semibold text-gray-900 placeholder:text-gray-400 outline-none"
                  />
                </div>
              )}

              {filteredProducts.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <div className="w-14 h-14 rounded-2xl bg-gray-50 border border-gray-100 flex items-center justify-center mx-auto">
                    <Package className="w-7 h-7 text-gray-300" />
                  </div>
                  <p className="text-sm font-extrabold text-gray-700">
                    {products.length === 0 ? 'এখনো কোনো পণ্য যোগ করা হয়নি' : 'কোনো পণ্য পাওয়া যায়নি'}
                  </p>
                  <p className="text-xs text-gray-400">
                    {products.length === 0
                      ? 'শীঘ্রই পণ্যের তালিকা আসছে।'
                      : 'ভিন্ন শব্দ দিয়ে খুঁজুন।'}
                  </p>
                  {isOwner && products.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('manage')}
                      className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs shadow-sm transition-all cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      পণ্য যোগ করুন
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {categories.map((cat) => {
                    const catProducts = filteredProducts.filter(
                      (p) => (p.category || 'অন্যান্য') === cat
                    );
                    if (catProducts.length === 0) return null;
                    return (
                      <div key={cat} className="space-y-2">
                        {categories.length > 1 && (
                          <h4 className="text-[11px] font-extrabold text-gray-500 uppercase tracking-wide px-0.5">
                            {cat}
                          </h4>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          {catProducts.map((p) => (
                            <ProductCard
                              key={p.id}
                              product={p}
                              isStoreOpen={isOpen}
                              shopName={shop.name}
                              shop={shop}
                            />
                          ))}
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
    </div>
  );
};

// ─── Product Card with + and Quantity Controls on Image ─────────────────────────
interface ProductCardProps {
  product: StoreProduct;
  isStoreOpen: boolean;
  shopName?: string;
  shop?: Shop;
}

const ProductCard: React.FC<ProductCardProps> = ({ product: p, isStoreOpen, shopName, shop }) => {
  const { cartItems, addToCart, updateQuantity } = useCart();
  const cartItem = cartItems.find((item) => item.id === p.id);
  const qty = cartItem?.quantity ?? 0;

  const hasDiscount = Boolean(p.discountRate && p.discountRate > 0);
  const discountedPrice = hasDiscount
    ? Math.round(p.price * (1 - (p.discountRate || 0) / 100))
    : p.price;
  const unavailable = !p.inStock;

  const handleIncrease = () => {
    hapticFeedback('selection');
    const storeObj = shop || (p.storeId ? fallbackStore.shops.get(p.storeId) : undefined) || ({
      id: p.storeId || 'unknown',
      name: shopName || p.storeName || 'Store',
      type: 'অন্যান্য',
      address: '',
      phone: '',
      photoUrl: '',
      status: 'Approved',
      isActive: true,
      isOpen: isStoreOpen,
      createdAt: new Date().toISOString(),
    } as unknown as Shop);

    addToCart(
      {
        id: p.id,
        name: p.name,
        unit: p.unit,
        price: discountedPrice,
        photoUrl: p.photoUrl,
        quantity: 1,
        qty: '1',
        storeId: storeObj.id,
        storeName: storeObj.name,
        discountRate: p.discountRate,
      },
      storeObj
    );
  };

  const handleDecrease = () => {
    hapticFeedback('selection');
    updateQuantity(p.id, -1);
  };

  return (
    <div
      className={`bg-white rounded-2xl border p-2.5 sm:p-3 flex flex-col justify-between transition-all shadow-xs ${qty > 0
        ? 'border-emerald-500 ring-2 ring-emerald-500/10'
        : unavailable
          ? 'opacity-60 border-gray-100'
          : 'border-gray-100 hover:border-emerald-200'
        }`}
    >
      {/* Photo & Badges */}
      <div className="relative w-full aspect-square rounded-xl bg-gray-50 overflow-hidden mb-2 flex items-center justify-center">
        {p.photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.photoUrl} alt={p.name} className="w-full h-full object-cover" loading="lazy" decoding="async" />
        ) : (
          <Package className="w-8 h-8 text-gray-300" />
        )}
        {/* Discount badge */}
        {hasDiscount && !unavailable && (
          <span className="absolute top-1 left-1 bg-rose-500 text-white text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shadow-xs">
            -{p.discountRate}%
          </span>
        )}
        {/* Out of stock overlay */}
        {!p.inStock && (
          <div className="absolute inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center">
            <span className="text-[10px] font-extrabold text-white bg-rose-600 px-2 py-0.5 rounded-md">
              স্টক শেষ
            </span>
          </div>
        )}
        {/* Store closed badge */}
        {p.inStock && !isStoreOpen && (
          <span className="absolute bottom-1.5 left-1.5 bg-amber-600 text-white text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shadow-xs">
            দোকান বন্ধ
          </span>
        )}

      </div>

      {/* Info */}
      <div className="flex-1 space-y-0.5 mb-2">
        {(shopName || p.storeName) && (
          <p className="text-[9px] font-semibold text-emerald-700/80 truncate flex items-center gap-1">
            <Store className="w-2.5 h-2.5 text-emerald-600/80 shrink-0" />
            <span className="truncate">{shopName || p.storeName}</span>
          </p>
        )}
        <h4 className="font-extrabold text-gray-900 text-xs truncate">{p.name}</h4>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] text-gray-500 font-medium">{p.unit}</span>
          {p.category && (
            <span className="text-[9px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-100/70 px-1.5 py-0.2 rounded truncate max-w-[110px]" title={p.category}>
              {p.category}
            </span>
          )}
        </div>
        <div className="flex items-baseline gap-1">
          <span className="font-extrabold text-emerald-700 text-xs">৳{discountedPrice}</span>
          {hasDiscount && (
            <span className="text-[10px] text-gray-400 line-through">৳{p.price}</span>
          )}
        </div>
      </div>

      {/* Right after pricing: "+ Buy" or Increment/Decrement */}
      <div>
        {unavailable ? (
          <button
            type="button"
            disabled
            className="w-full py-2 rounded-xl bg-gray-100 text-gray-400 font-extrabold text-[11px] cursor-not-allowed"
          >
            অনুপলব্ধ (স্টক শেষ)
          </button>
        ) : qty === 0 ? (
          <button
            type="button"
            onClick={() => handleIncrease()}
            className="w-full py-2 sm:py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-emerald-600/20"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Buy</span>
          </button>
        ) : (
          <div className="w-full flex items-center justify-between bg-emerald-600 text-white rounded-xl p-0.5 shadow-md">
            <button
              type="button"
              onClick={() => handleDecrease()}
              className="w-8 h-8 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center active:scale-90 transition-all cursor-pointer"
              aria-label="Decrease quantity"
            >
              <Minus className="w-4 h-4 stroke-[3]" />
            </button>

            <span className="font-black text-xs sm:text-sm px-2 text-white text-center select-none flex-1">
              {qty}
            </span>

            <button
              type="button"
              onClick={() => handleIncrease()}
              className="w-8 h-8 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center active:scale-90 transition-all cursor-pointer"
              aria-label="Increase quantity"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
