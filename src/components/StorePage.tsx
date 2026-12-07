'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Shop, StoreProduct, OrderItem, Order, LocationData } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { useAuth, isUserAuthenticated } from '@/context/AuthContext';
import { useModal } from './CustomModal';
import { isShopOpenNow } from './StoreGrid';
import { AddCustomItemModal } from './AddCustomItemModal';
import { AddressAutocompleteInput } from './AddressAutocompleteInput';
import { ProductVariantSelectorModal } from './ProductVariantSelectorModal';
import { hapticFeedback } from '@/lib/native';
import { calculateEstimatedFee, calculateDistanceKm } from '@/lib/pricing';
import { useCart } from '@/context/CartContext';
import { CartSummaryDrawer } from './CartSummaryDrawer';
import { triggerCustomModal } from './CustomModalInjector';
import { useHelperLabel } from '@/hooks/useHelperLabel';
import {
  ArrowLeft,
  Store,
  Plus,
  Minus,
  ShoppingBag,
  Search,
  X,
  Trash2,
  Sparkles,
  GripVertical,
  Send,
  Check,
  Package,
  AlertCircle,
  Phone,
  Receipt,
  ArrowRight,
  Scale,
  MapPin,
  Calculator,
  Tag,
  ChevronLeft,
  ChevronRight,
  Layers,
} from 'lucide-react';

interface StorePageProps {
  shop: Shop;
  onBack: () => void;
  onOrderCreated?: (order: Order) => void;
}

export const StorePage: React.FC<StorePageProps> = ({
  shop,
  onBack,
  onOrderCreated,
}) => {
  const { label: helperLabel } = useHelperLabel();
  const { user, openAuthModal } = useAuth();
  const { showAlert } = useModal();

  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Horizontal category slider refs & drag/scroll state
  const categoryScrollRef = useRef<HTMLDivElement>(null);
  const [isCatDragging, setIsCatDragging] = useState(false);
  const [catStartX, setCatStartX] = useState(0);
  const [catScrollLeftStart, setCatScrollLeftStart] = useState(0);
  const [catDragged, setCatDragged] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  // Cart state from CartContext (synced to localStorage)
  const {
    cartItems,
    cartShop,
    addToCart,
    updateQuantity,
    removeFromCart,
    addCustomItem,
    openCartDrawer,
    totalCartCount,
    subtotal,
  } = useCart();
  const [showAddCustomModal, setShowAddCustomModal] = useState(false);
  const [variantModalProduct, setVariantModalProduct] = useState<StoreProduct | null>(null);

  const isOpen = isShopOpenNow(shop);

  // Guard against blocked shops
  useEffect(() => {
    triggerCustomModal('STORE_VIEW');
  }, [shop.id]);

  useEffect(() => {
    const checkBlocked = () => {
      const live = fallbackStore.shops.get(shop.id) || shop;
      if (live.isBlocked || live.status === 'Rejected' || live.status === 'REJECTED') {
        showAlert('দোকানটি পাওয়া যায়নি', 'এই দোকানটি বর্তমানে বন্ধ বা অনুপলব্ধ রয়েছে।', 'error');
        onBack();
      }
    };
    checkBlocked();
    const unsub = fallbackStore.subscribe(checkBlocked);
    return () => unsub();
  }, [shop, onBack, showAlert]);

  // Progressive / Infinite scroll pagination
  const INITIAL_PAGE_SIZE = 12;
  const PAGE_INCREMENT = 12;
  const [displayLimit, setDisplayLimit] = useState(INITIAL_PAGE_SIZE);
  const observerTargetRef = useRef<HTMLDivElement | null>(null);

  // Sync products for this store with immediate targeted fetch
  useEffect(() => {
    let isMounted = true;
    const sync = () => {
      const all = fallbackStore.getProductsForShop(shop.id, shop.ownerUserId);
      if (isMounted) {
        setProducts(all);
        if (all.length > 0 || fallbackStore.isShopProductsFetched(shop.id)) {
          setIsLoading(false);
        }
      }
    };

    // Instant local memory sync
    sync();

    // Directly load products for this shop from Firestore without waiting for 5m cache
    fallbackStore
      .loadStoreProductsForShop(shop.id, shop.ownerUserId)
      .finally(() => {
        if (isMounted) {
          sync();
          setIsLoading(false);
        }
      });

    // Also trigger global store products cache update in background if needed
    fallbackStore.loadStoreProducts();

    const unsub = fallbackStore.subscribe(sync);
    return () => {
      isMounted = false;
      unsub();
    };
  }, [shop.id, shop.ownerUserId]);

  // Reset pagination whenever category or search filter changes
  useEffect(() => {
    setDisplayLimit(INITIAL_PAGE_SIZE);
  }, [selectedCategory, searchQuery]);

  // Extract categories with item counts
  const { categoriesWithCount, uncategorizedCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    let uncat = 0;
    products.forEach((p) => {
      const cat = p.category?.trim();
      if (cat) {
        counts[cat] = (counts[cat] || 0) + 1;
      } else {
        uncat++;
      }
    });
    return {
      categoriesWithCount: Object.entries(counts).map(([name, count]) => ({ name, count })),
      uncategorizedCount: uncat,
    };
  }, [products]);

  // Update horizontal category slider arrow visibility / enabled state
  const updateCategoryScrollButtons = useCallback(() => {
    const el = categoryScrollRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setCanScrollLeft(scrollLeft > 4);
    setCanScrollRight(scrollLeft < scrollWidth - clientWidth - 4);
  }, []);

  useEffect(() => {
    updateCategoryScrollButtons();
    const timer = setTimeout(updateCategoryScrollButtons, 150);
    window.addEventListener('resize', updateCategoryScrollButtons);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', updateCategoryScrollButtons);
    };
  }, [categoriesWithCount, uncategorizedCount, updateCategoryScrollButtons]);

  // Auto-scroll selected category chip into horizontal center without scrolling page
  useEffect(() => {
    const el = categoryScrollRef.current;
    if (!el) return;
    const activeChip = el.querySelector('[data-active="true"]') as HTMLElement | null;
    if (!activeChip) return;
    const targetLeft = activeChip.offsetLeft - el.clientWidth / 2 + activeChip.offsetWidth / 2;
    el.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: 'smooth',
    });
    const t = setTimeout(updateCategoryScrollButtons, 280);
    return () => clearTimeout(t);
  }, [selectedCategory, updateCategoryScrollButtons]);

  const handleCatMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = categoryScrollRef.current;
    if (!el || e.button !== 0) return;
    setIsCatDragging(true);
    setCatStartX(e.pageX - el.offsetLeft);
    setCatScrollLeftStart(el.scrollLeft);
    setCatDragged(false);
  };

  const handleCatMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isCatDragging) return;
    const el = categoryScrollRef.current;
    if (!el) return;
    const x = e.pageX - el.offsetLeft;
    const walk = (x - catStartX) * 1.4;
    if (Math.abs(walk) > 6) {
      setCatDragged(true);
    }
    el.scrollLeft = catScrollLeftStart - walk;
    updateCategoryScrollButtons();
  };

  const handleCatMouseUpOrLeave = () => {
    setIsCatDragging(false);
    updateCategoryScrollButtons();
  };

  const handleCatClickCapture = (e: React.MouseEvent) => {
    if (catDragged) {
      e.stopPropagation();
      e.preventDefault();
      setCatDragged(false);
    }
  };

  const handleCatWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = categoryScrollRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
      el.scrollLeft += e.deltaY * 0.9;
      updateCategoryScrollButtons();
    }
  };

  const scrollCategoriesBy = (amount: number) => {
    const el = categoryScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: amount, behavior: 'smooth' });
    setTimeout(updateCategoryScrollButtons, 280);
  };

  // Filtered products — stockout items are always ordered at the very bottom
  const filteredProducts = useMemo(() => {
    const matched = products.filter((p) => {
      if (selectedCategory !== 'all') {
        if (selectedCategory === '__uncategorized__') {
          if (p.category && p.category.trim()) return false;
        } else {
          if ((p.category || '').trim() !== selectedCategory) return false;
        }
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.unit?.toLowerCase().includes(q) ||
          p.category?.toLowerCase().includes(q)
        );
      }
      return true;
    });
    const inStock = matched.filter((p) => Boolean(p.inStock));
    const outOfStock = matched.filter((p) => !p.inStock);
    return [...inStock, ...outOfStock];
  }, [products, selectedCategory, searchQuery]);

  // Progressive slice of products for infinite scroll
  const visibleProducts = useMemo(() => {
    return filteredProducts.slice(0, displayLimit);
  }, [filteredProducts, displayLimit]);

  const hasMore = visibleProducts.length < filteredProducts.length;

  // IntersectionObserver to auto-load next batch on scroll
  useEffect(() => {
    if (!hasMore || isLoading) return;
    const target = observerTargetRef.current;
    if (!target) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setDisplayLimit((prev) => Math.min(prev + PAGE_INCREMENT, filteredProducts.length));
        }
      },
      {
        root: null,
        rootMargin: '250px',
        threshold: 0.05,
      }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, isLoading, filteredProducts.length, PAGE_INCREMENT]);

  // Quantity in cart helper
  const getItemQty = (product: StoreProduct): number => {
    if (product.priceOptions && product.priceOptions.length > 0) {
      return cartItems
        .filter((item) => item.id === product.id || item.id.startsWith(`${product.id}_`))
        .reduce((sum, item) => sum + (item.quantity || 1), 0);
    }
    const found = cartItems.find((item) => item.id === product.id);
    return found?.quantity || 0;
  };

  // Add / increase product in cart
  const handleIncrease = (product: StoreProduct) => {
    if (product.priceOptions && product.priceOptions.length > 0) {
      setVariantModalProduct(product);
      return;
    }
    hapticFeedback('selection');
    const hasDiscount = Boolean(product.discountRate && product.discountRate > 0);
    const effectivePrice = hasDiscount
      ? Math.round(product.price * (1 - (product.discountRate || 0) / 100))
      : product.price;

    const newItem: OrderItem = {
      id: product.id,
      name: product.name,
      unit: product.unit,
      price: effectivePrice,
      photoUrl: product.photoUrl,
      quantity: 1,
      qty: '1',
      storeId: shop.id,
      storeName: shop.name,
      discountRate: product.discountRate,
    };
    addToCart(newItem, shop);
  };

  // Decrease / remove product in cart
  const handleDecrease = (productId: string) => {
    hapticFeedback('selection');
    updateQuantity(productId, -1);
  };

  // Remove single item completely
  const handleRemoveItem = (itemId: string) => {
    hapticFeedback('selection');
    removeFromCart(itemId);
  };

  // Add custom item
  const handleAddCustomItem = (customItem: OrderItem) => {
    hapticFeedback('medium');
    const enrichedItem: OrderItem = {
      ...customItem,
      storeId: shop.id,
      storeName: shop.name,
      buyFrom: customItem.buyFrom || shop.name,
    };
    addCustomItem(enrichedItem, shop);
  };

  return (
    <div className="min-h-screen pb-36 animate-in fade-in duration-200">
      {/* ── Top Bar with Back Navigation & Store Name ── */}
      <div className="bg-white border border-gray-100 rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2 shadow-xs mb-3">
        {/* Left: Back button */}
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-xs font-bold text-gray-700 hover:text-emerald-700 bg-gray-100 hover:bg-gray-200/80 px-3 py-1.5 rounded-full transition-all cursor-pointer tap-spring shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back</span>
        </button>

        {/* Middle: Store name */}
        <div className="flex-1 text-center min-w-0 px-1">
          <h1 className="text-sm sm:text-base font-black text-gray-900 truncate">
            {shop.name}
          </h1>
        </div>

        {/* Right: Cart or placeholder spacer to keep middle centered */}
        <div className="flex items-center justify-end shrink-0 min-w-[70px]">
          {totalCartCount > 0 ? (
            <button
              type="button"
              onClick={() => openCartDrawer()}
              className="flex items-center gap-1.5 bg-emerald-50 text-emerald-800 border border-emerald-200 font-extrabold text-xs px-3 py-1.5 rounded-full hover:bg-emerald-100 transition-all cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>{totalCartCount}</span>
              <span className="text-[10px] text-emerald-600">৳{subtotal}</span>
            </button>
          ) : (
            <div className="w-[70px]" aria-hidden="true" />
          )}
        </div>
      </div>

      {/* Notice if store is closed */}
      {!isOpen && (
        <div className="mb-3 p-3.5 rounded-2xl bg-amber-50 border-2 border-amber-300/90 flex items-start gap-3 shadow-xs">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 space-y-1 text-amber-900">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-black uppercase tracking-wider text-amber-800 bg-amber-200/80 px-2 py-0.5 rounded-md">
                দোকান বন্ধ
              </span>
              <p className="text-sm font-black text-amber-950">{shop.name}</p>
            </div>
            <p className="text-xs sm:text-[13px] font-bold text-amber-800 leading-snug">
              পছন্দের পণ্য কার্টে যোগ করে এখনই অর্ডার করতে পারেন — {helperLabel} অন্য কোনো বিশ্বস্ত দোকান থেকে পণ্যগুলো সংগ্রহ করে পৌঁছে দেবে।
            </p>
          </div>
        </div>
      )}

      {/* Notice if cart has items from another shop */}
      {cartShop && cartShop.id !== shop.id && cartItems.length > 0 && (
        <div className="mb-3 p-3 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <ShoppingBag className="w-4 h-4 text-amber-700 shrink-0" />
            <span className="text-amber-900 font-bold truncate">
              কার্টে {cartShop.name}-এর {totalCartCount}টি পণ্য আছে
            </span>
          </div>
          <button
            type="button"
            onClick={() => openCartDrawer()}
            className="px-2.5 py-1 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-[11px] shrink-0 cursor-pointer shadow-xs"
          >
            কার্ট দেখুন
          </button>
        </div>
      )}

      {/* ── Search & Horizontal Category Slider ── */}
      <div className="space-y-3 px-1">
        {/* Big & Highlighted Search Input */}
        <div className="relative flex items-center bg-white rounded-2xl border-2 border-emerald-500/80 shadow-md shadow-emerald-600/10 ring-4 ring-emerald-500/10 hover:border-emerald-600 focus-within:border-emerald-600 focus-within:ring-emerald-500/20 focus-within:shadow-lg transition-all min-h-[52px] sm:min-h-[56px]">
          <div className="pl-2.5 pr-2 py-2 flex items-center pointer-events-none shrink-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200/80 text-emerald-600 flex items-center justify-center shadow-2xs">
              <Search className="w-4.5 h-4.5 stroke-[2.5]" />
            </div>
          </div>
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`${shop.name}-এর পণ্য খুঁজুন...`}
            className="w-full py-3.5 pr-2 bg-transparent text-sm sm:text-base font-semibold text-gray-900 placeholder:text-gray-400 placeholder:font-medium outline-none flex-1 min-w-0"
            aria-label={`${shop.name}-এর পণ্য খুঁজুন`}
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="p-2 mr-1.5 rounded-xl text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => searchInputRef.current?.focus()}
              className="mr-2 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-extrabold transition-all shadow-xs cursor-pointer shrink-0"
            >
              খুঁজুন
            </button>
          )}
        </div>

        {/* Horizontal Movable & Draggable Category Slider with Left/Right Arrows */}
        {(categoriesWithCount.length > 0 || uncategorizedCount > 0) && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-gray-600">
                <Tag className="w-3.5 h-3.5 text-emerald-600" />
                <span>ক্যাটাগরি বেছে নিন</span>
              </div>
              {selectedCategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    hapticFeedback('selection');
                    setSelectedCategory('all');
                  }}
                  className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer"
                >
                  সবগুলো দেখুন
                </button>
              )}
            </div>

            <div className="relative flex items-center gap-1.5">
              {/* Left Arrow Button */}
              <button
                type="button"
                onClick={() => {
                  hapticFeedback('selection');
                  scrollCategoriesBy(-200);
                }}
                disabled={!canScrollLeft}
                className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 transition-all shadow-2xs ${
                  canScrollLeft
                    ? 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50 hover:border-emerald-400 active:scale-90 cursor-pointer'
                    : 'bg-gray-50 border-gray-200/70 text-gray-300 cursor-default'
                }`}
                aria-label="পূর্ববর্তী ক্যাটাগরি"
              >
                <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
              </button>

              {/* Draggable & Touch-Swipeable Category Track */}
              <div
                ref={categoryScrollRef}
                onMouseDown={handleCatMouseDown}
                onMouseMove={handleCatMouseMove}
                onMouseUp={handleCatMouseUpOrLeave}
                onMouseLeave={handleCatMouseUpOrLeave}
                onClickCapture={handleCatClickCapture}
                onWheel={handleCatWheel}
                onScroll={updateCategoryScrollButtons}
                className={`flex-1 flex items-center gap-2 overflow-x-auto no-scrollbar py-1 px-0.5 select-none touch-pan-x ${
                  isCatDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
                style={{
                  WebkitOverflowScrolling: 'touch',
                  scrollbarWidth: 'none',
                  msOverflowStyle: 'none',
                }}
              >
                {/* All Categories Pill */}
                <button
                  type="button"
                  data-active={selectedCategory === 'all' ? 'true' : 'false'}
                  onClick={() => {
                    hapticFeedback('selection');
                    setSelectedCategory('all');
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-extrabold whitespace-nowrap shrink-0 transition-all cursor-pointer active:scale-95 ${
                    selectedCategory === 'all'
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm shadow-emerald-600/25'
                      : 'bg-white text-gray-700 border-gray-200 hover:border-emerald-400 hover:bg-emerald-50/50'
                  }`}
                >
                  <span>সকল</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                      selectedCategory === 'all'
                        ? 'bg-white/20 text-white'
                        : 'bg-gray-100 text-gray-600'
                    }`}
                  >
                    {products.length}
                  </span>
                </button>

                {/* Individual Category Pills */}
                {categoriesWithCount.map((cat) => {
                  const isSelected = selectedCategory === cat.name;
                  return (
                    <button
                      key={cat.name}
                      type="button"
                      data-active={isSelected ? 'true' : 'false'}
                      onClick={() => {
                        hapticFeedback('selection');
                        setSelectedCategory(cat.name);
                      }}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-extrabold whitespace-nowrap shrink-0 transition-all cursor-pointer active:scale-95 ${
                        isSelected
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm shadow-emerald-600/25'
                          : 'bg-white text-gray-700 border-gray-200 hover:border-emerald-400 hover:bg-emerald-50/50'
                      }`}
                    >
                      <span>{cat.name}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {cat.count}
                      </span>
                    </button>
                  );
                })}

                {/* Uncategorized Pill */}
                {uncategorizedCount > 0 && (
                  <button
                    type="button"
                    data-active={selectedCategory === '__uncategorized__' ? 'true' : 'false'}
                    onClick={() => {
                      hapticFeedback('selection');
                      setSelectedCategory('__uncategorized__');
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-extrabold whitespace-nowrap shrink-0 transition-all cursor-pointer active:scale-95 ${
                      selectedCategory === '__uncategorized__'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm shadow-emerald-600/25'
                        : 'bg-white text-gray-700 border-gray-200 hover:border-emerald-400 hover:bg-emerald-50/50'
                    }`}
                  >
                    <span>অন্যান্য</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                        selectedCategory === '__uncategorized__'
                          ? 'bg-white/20 text-white'
                          : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {uncategorizedCount}
                    </span>
                  </button>
                )}
              </div>

              {/* Right Arrow Button */}
              <button
                type="button"
                onClick={() => {
                  hapticFeedback('selection');
                  scrollCategoriesBy(200);
                }}
                disabled={!canScrollRight}
                className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 transition-all shadow-2xs ${
                  canScrollRight
                    ? 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50 hover:border-emerald-400 active:scale-90 cursor-pointer'
                    : 'bg-gray-50 border-gray-200/70 text-gray-300 cursor-default'
                }`}
                aria-label="পরবর্তী ক্যাটাগরি"
              >
                <ChevronRight className="w-4 h-4 stroke-[2.5]" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── Product Items Grid ── */}
      <div className="mt-4 px-1">
        {isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div
                key={i}
                className="bg-white rounded-2xl p-3 border border-gray-100 space-y-2.5 animate-pulse"
              >
                <div className="w-full aspect-square bg-gray-100 rounded-xl" />
                <div className="h-3.5 bg-gray-200 rounded-md w-3/4" />
                <div className="h-3 bg-gray-100 rounded-md w-1/2" />
                <div className="h-8 bg-gray-100 rounded-xl w-full" />
              </div>
            ))}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="bg-white rounded-3xl border border-gray-100 p-8 text-center space-y-3 shadow-xs">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center mx-auto text-emerald-400">
              <Package className="w-7 h-7" />
            </div>
            <div>
              <p className="font-extrabold text-sm text-gray-800">
                {products.length === 0
                  ? 'এই দোকানে কোনো পণ্য তালিকাভুক্ত নেই'
                  : 'কোনো পণ্য পাওয়া যায়নি'}
              </p>
              <p className="text-xs text-gray-400 mt-0.5">
                {products.length === 0
                  ? 'তালিকায় না থাকলেও কাস্টম আইটেম হিসেবে রিকোয়েস্ট করতে পারেন।'
                  : 'অন্য কোনো নাম লিখে খুঁজে দেখুন।'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddCustomModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs shadow-md transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>কাস্টম আইটেম যোগ করুন</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {visibleProducts.map((product) => {
              const qty = getItemQty(product);
              const hasDiscount = Boolean(product.discountRate && product.discountRate > 0);
              const discountedPrice = hasDiscount
                ? Math.round(product.price * (1 - (product.discountRate || 0) / 100))
                : product.price;
              const hasVariants = Boolean(product.priceOptions && product.priceOptions.length > 0);
              const isOutOfStock = !product.inStock;
              const isStoreClosed = !isOpen;

              return (
                <div
                  key={product.id}
                  className={`bg-white rounded-2xl border p-2.5 sm:p-3 flex flex-col justify-between transition-all duration-200 shadow-2xs hover:shadow-md ${
                    qty > 0
                      ? 'border-emerald-500 ring-2 ring-emerald-500/10'
                      : 'border-gray-100 hover:border-emerald-200'
                  } ${isOutOfStock ? 'opacity-60' : ''}`}
                >
                  {/* Photo & Badges */}
                  <div
                    className="relative w-full aspect-square rounded-xl bg-gray-50 overflow-hidden mb-2 flex items-center justify-center cursor-pointer"
                    onClick={() => {
                      if (!isOutOfStock) {
                        if (hasVariants) setVariantModalProduct(product);
                        else handleIncrease(product);
                      }
                    }}
                  >
                    {product.photoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={product.photoUrl}
                        alt={product.name}
                        className="w-full h-full object-cover transition-transform duration-300 hover:scale-105"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <Package className="w-8 h-8 text-gray-300" />
                    )}

                    {/* Discount badge */}
                    {hasDiscount && !isOutOfStock && (
                      <span className="absolute top-1.5 left-1.5 bg-rose-500 text-white text-[9px] font-black px-1.5 py-0.5 rounded-md shadow-xs">
                        -{product.discountRate}%
                      </span>
                    )}

                    {/* Store Closed Badge Overlay (Allows ordering from other store) */}
                    {isStoreClosed && !isOutOfStock && (
                      <span className="absolute bottom-1.5 left-1.5 bg-amber-600/90 text-white text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shadow-xs backdrop-blur-2xs">
                        দোকান বন্ধ
                      </span>
                    )}

                    {/* Out of Stock overlay */}
                    {isOutOfStock && (
                      <div className="absolute inset-0 bg-black/60 backdrop-blur-2xs flex items-center justify-center">
                        <span className="text-[10px] font-extrabold text-white bg-rose-600 px-2 py-0.5 rounded-md shadow-xs">
                          স্টক শেষ
                        </span>
                      </div>
                    )}

                  </div>

                  {/* Title & Unit & Price */}
                  <div className="space-y-0.5 mb-2">
                    <p className="text-[9px] font-semibold text-emerald-700/80 truncate flex items-center gap-1">
                      <Store className="w-2.5 h-2.5 text-emerald-600/80 shrink-0" />
                      <span className="truncate">{shop.name}</span>
                    </p>
                    <h3 className="font-extrabold text-gray-900 text-xs sm:text-sm line-clamp-2 leading-tight">
                      {product.name}
                    </h3>
                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                      {product.unit && (
                        <span className="text-[10px] text-gray-500 font-semibold bg-gray-100 px-1.5 py-0.5 rounded">
                          {product.unit}
                        </span>
                      )}
                      {product.category && (
                        <span className="text-[9px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200/60 px-1.5 py-0.5 rounded truncate max-w-[130px]" title={product.category}>
                          {product.category}
                        </span>
                      )}
                    </div>
                    {hasVariants ? (
                      <div className="space-y-0.5 pt-0.5">
                        <div className="flex items-baseline gap-1.5">
                          <span className="font-black text-emerald-700 text-xs sm:text-sm">
                            ৳{Math.min(...product.priceOptions!.map((o) => o.price))} - ৳{Math.max(...product.priceOptions!.map((o) => o.price))}
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 rounded-md">
                          <Layers className="w-2.5 h-2.5" />
                          <span>{product.priceOptions!.length}টি সাইজ</span>
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-baseline gap-1.5 pt-0.5">
                        <span className="font-black text-emerald-700 text-xs sm:text-sm">
                          ৳{discountedPrice}
                        </span>
                        {hasDiscount && (
                          <span className="text-[10px] text-gray-400 line-through">
                            ৳{product.price}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right after pricing: "+ Buy" or Increment/Decrement */}
                  <div>
                    {isOutOfStock ? (
                      <button
                        type="button"
                        disabled
                        className="w-full py-2 rounded-xl bg-gray-100 text-gray-400 font-extrabold text-[11px] cursor-not-allowed"
                      >
                        অনুপলব্ধ (স্টক শেষ)
                      </button>
                    ) : hasVariants ? (
                      qty === 0 ? (
                        <button
                          type="button"
                          onClick={() => setVariantModalProduct(product)}
                          className="w-full py-2 sm:py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-emerald-600/20"
                        >
                          <Plus className="w-4 h-4 stroke-[3]" />
                          <span>Buy</span>
                        </button>
                      ) : (
                        <div className="w-full flex items-center justify-between bg-emerald-600 text-white rounded-xl p-0.5 shadow-md">
                          <button
                            type="button"
                            onClick={() => setVariantModalProduct(product)}
                            className="w-8 h-8 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center active:scale-90 transition-all cursor-pointer"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-4 h-4 stroke-[3]" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setVariantModalProduct(product)}
                            className="font-black text-xs sm:text-sm px-2 text-white text-center select-none flex-1 py-1 cursor-pointer hover:bg-emerald-700/50 rounded transition-colors"
                          >
                            {qty}
                          </button>

                          <button
                            type="button"
                            onClick={() => setVariantModalProduct(product)}
                            className="w-8 h-8 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center active:scale-90 transition-all cursor-pointer"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-4 h-4 stroke-[3]" />
                          </button>
                        </div>
                      )
                    ) : qty === 0 ? (
                      <button
                        type="button"
                        onClick={() => handleIncrease(product)}
                        className="w-full py-2 sm:py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-md shadow-emerald-600/20"
                      >
                        <Plus className="w-4 h-4 stroke-[3]" />
                        <span>Buy</span>
                      </button>
                    ) : (
                      <div className="w-full flex items-center justify-between bg-emerald-600 text-white rounded-xl p-0.5 shadow-md">
                        <button
                          type="button"
                          onClick={() => handleDecrease(product.id)}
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
                          onClick={() => handleIncrease(product)}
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
            })}

            {/* Infinite Scroll Loader & Sentinel */}
            {hasMore && (
              <div
                ref={observerTargetRef}
                className="col-span-full py-5 flex flex-col items-center justify-center gap-2"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 bg-emerald-50 px-4 py-2 rounded-full border border-emerald-100 shadow-2xs">
                  <Sparkles className="w-4 h-4 animate-spin text-emerald-600" />
                  <span>আরও পণ্য লোড হচ্ছে... ({visibleProducts.length}/{filteredProducts.length})</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDisplayLimit((prev) => Math.min(prev + PAGE_INCREMENT, filteredProducts.length));
                  }}
                  className="text-[11px] font-bold text-gray-500 hover:text-emerald-700 underline cursor-pointer"
                >
                  ক্লিক করে আরও দেখুন ({filteredProducts.length - visibleProducts.length} টি বাকি)
                </button>
              </div>
            )}

            {!hasMore && filteredProducts.length > INITIAL_PAGE_SIZE && (
              <div className="col-span-full py-4 text-center">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-500 bg-gray-50 px-3.5 py-1.5 rounded-full border border-gray-100">
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  সবগুলো {filteredProducts.length} টি পণ্য দেখানো হয়েছে
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── ADD CUSTOM ITEM MODAL ── */}
      <AddCustomItemModal
        isOpen={showAddCustomModal}
        onClose={() => setShowAddCustomModal(false)}
        onAddItem={handleAddCustomItem}
        defaultBuyFrom={shop.name}
      />

      {/* ── PRODUCT VARIANT SELECTOR MODAL ── */}
      <ProductVariantSelectorModal
        isOpen={Boolean(variantModalProduct)}
        onClose={() => setVariantModalProduct(null)}
        product={variantModalProduct}
        shop={shop}
      />
    </div>
  );
};
