'use client';

import React, { useEffect, useRef, useState, useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Order } from '@/types';
import { fallbackStore, db, versionOf, createChangeGate } from '@/lib/firebase';
import { collection, query, where, orderBy, limit, startAfter, doc } from 'firebase/firestore';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import { getDocs, getDoc, onSnapshot } from '@/lib/firestoreMetered';
import { CustomRequestModal } from './CustomRequestModal';
import { RequestComposer } from './RequestComposer';
import { OrderCard } from './OrderCard';
import { StoreWallet } from './StoreWallet';
import { StoreProductManager } from './StoreProductManager';
import {
  Store, PlusCircle, Package, ShoppingBag,
  AlertCircle, CheckCircle, ArrowRight, ArrowLeft, ShieldAlert, Check, X, Edit3, Calendar, Filter, Clock, Phone, AlertTriangle, ArrowUpDown, MessageSquare, CheckCircle2, Bell, Loader2,
  ChevronDown, ChevronUp
} from 'lucide-react';
import { ShopOrder, ShopOrderStatus, ShopOrderItemPrice } from '@/types';
import { OrderDetailsView } from './OrderDetailsView';
import { useModal } from './CustomModal';
import { isNativeApp, onOrderAlertCleared } from '@/lib/native';
import { setOrderAlarm } from '@/lib/orderAlarm';
import { getLiveElapsedTimeHMS } from '@/lib/timeUtils';
import { BlockedUserModal } from './BlockedUserModal';
import { getShopItemPriceDisplay, getItemQuantityNum, calculateOrderProductCost } from '@/lib/itemUtils';
import { PaginationControl } from './admin/PaginationControl';
import { useParentOrders } from '@/hooks/useParentOrders';
import { useHelperLabel } from '@/hooks/useHelperLabel';



// Helper to suppress "বাজার-সদাই করে দিন" service label in Store Mode
const formatServiceName = (name?: string) => {
  if (!name) return '';
  const trimmed = name.trim();
  if (trimmed === 'বাজার-সদাই করে দিন' || trimmed.includes('বাজার-সদাই করে দিন') || trimmed === 'বাজার-সদাই') {
    return '';
  }
  return trimmed;
};

// Helper to detect if an item text is a note
const isNoteItem = (name: string) => {
  const trimmed = name.trim();
  return /^(?:নোট|note|নোটঃ)\s*[:：]/i.test(trimmed) || /^(?:নোট|note)\s+/i.test(trimmed);
};

// Helper to cleanly extract items text and helper note from a ShopOrder
export const extractShopOrderNoteAndItems = (shopOrder: ShopOrder | null) => {
  if (!shopOrder) return { itemsText: '', helperNote: '' };

  let helperNote = (shopOrder.helperNote || '').trim();
  let requestText = (shopOrder.requestText || '').trim();

  // If itemsWithPrice contains a note item mistakenly saved in past
  if (shopOrder.itemsWithPrice && shopOrder.itemsWithPrice.length > 0) {
    const noteItem = shopOrder.itemsWithPrice.find((it) => isNoteItem(it.name));
    if (noteItem && !helperNote) {
      helperNote = noteItem.name.replace(/^(?:নোট|note|নোটঃ)\s*[:：]?\s*/i, '').trim();
    }
  }

  // If helperNote is still empty, extract note from requestText if present
  if (!helperNote && requestText) {
    const notePattern = /(?:^|\n|,)\s*(?:নোট|Note|নোটঃ|Note:)\s*[:：]?\s*([\s\S]+)$/i;
    const match = requestText.match(notePattern);
    if (match) {
      helperNote = match[1].trim();
      requestText = requestText.substring(0, match.index).replace(/[, \t]+$/, '').trim();
    }
  }

  return { itemsText: requestText, helperNote };
};

export interface ParsedShopItem {
  name: string;
  unit: string;
  price: string;
  itemId?: string;
  originalId?: string;
  itemIndex: number;
}

// Helper to divide request text by comma or extract saved items with price
const parseShopOrderItems = (shopOrder: ShopOrder | null): ParsedShopItem[] => {
  if (!shopOrder) return [];
  if (shopOrder.itemsWithPrice && shopOrder.itemsWithPrice.length > 0) {
    return shopOrder.itemsWithPrice
      .filter((item) => !isNoteItem(item.name))
      .map((item, idx) => ({
        name: item.name,
        unit: item.unit || '',
        price: item.price !== undefined && item.price !== null ? String(item.price) : '',
        itemId: item.itemId,
        originalId: item.originalId,
        itemIndex: idx,
      }));
  }
  const { itemsText } = extractShopOrderNoteAndItems(shopOrder);
  if (!itemsText) return [];
  const splitItems = itemsText
    .split(/,|\n/)
    .map((s) => s.replace(/^["'\s]+|["'\s]+$/g, '').trim())
    .filter((s) => Boolean(s) && !isNoteItem(s));

  if (splitItems.length > 0) {
    return splitItems.map((name, idx) => ({
      name,
      unit: '',
      price: '',
      itemIndex: idx,
    }));
  }
  return [];
};

// Live counterup timer component matching format "1h 16m 03s"
const OrderTimer: React.FC<{ createdAt: string; className?: string; hideIcon?: boolean }> = ({ createdAt, className, hideIcon }) => {
  const [elapsed, setElapsed] = useState(() => getLiveElapsedTimeHMS(createdAt));

  useEffect(() => {
    setElapsed(getLiveElapsedTimeHMS(createdAt));
    const interval = setInterval(() => {
      setElapsed(getLiveElapsedTimeHMS(createdAt));
    }, 1000);
    return () => clearInterval(interval);
  }, [createdAt]);

  return (
    <span className={`inline-flex items-center space-x-1 ${className || 'text-gray-500'}`}>
      {!hideIcon && <Clock className="w-3.5 h-3.5" />}
      <span className="font-semibold">{elapsed}</span>
    </span>
  );
};

const formatOrderDateTime = (isoString?: string) => {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
};


interface StoreDashboardProps {
  activeTab?: string;
  setActiveTab?: (tab: string) => void;
  initialSelectedOrderId?: string | null;
  onClearInitialOrder?: () => void;
}

export const StoreDashboard: React.FC<StoreDashboardProps> = ({
  activeTab: parentActiveTab,
  setActiveTab: parentSetActiveTab,
  initialSelectedOrderId,
  onClearInitialOrder,
}) => {
  const { user, setActiveMode, activeStoreId } = useAuth();
  const { showAlert, showConfirm, showPermissionModal } = useModal();
  const { label: helperLabel, bn: helperBn } = useHelperLabel();
  const [localActiveTab, setLocalActiveTab] = useState<'ORDERS' | 'MY_REQUESTS'>('ORDERS');


  // Permission prompts on store load (Notification, Location, Display Over)
  useEffect(() => {
    if (!user) return;
    const checkPermissions = async () => {
      const p = fallbackStore.pricingSettings;

      // 1. Display Over Permission (Store only)
      const displayOverPrompted = typeof localStorage !== 'undefined' && localStorage.getItem('display_over_permission_prompted') === 'true';
      if (!displayOverPrompted) {
        await showPermissionModal({
          permissionType: 'display_over',
          title: p.displayOverPermissionModalTitle || 'ডিসপ্লে ওভার পারমিশন আবশ্যক (Display Over Other Apps)',
          message: p.displayOverPermissionModalBody || 'নতুন কাস্টমার অর্ডার আসলে স্ক্রিনের উপর সাথে সাথে রিয়েল-টাইম পপআপ অ্যালার্ম পেতে ডিসপ্লে ওভার পারমিশন এলাউ করুন।',
          allowText: 'Allow Display Over',
        });
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('display_over_permission_prompted', 'true');
        }
      }

      // 2. Notification Permission
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission !== 'granted') {
        const notifPrompted = typeof localStorage !== 'undefined' && localStorage.getItem('notification_permission_prompted') === 'true';
        if (!notifPrompted) {
          await showPermissionModal({
            permissionType: 'notification',
            title: p.notificationPermissionModalTitle || 'নোটিফিকেশন পারমিশন আবশ্যক (Notification Required)',
            message: p.notificationPermissionModalBody || 'জরুরি আপডেট ও নতুন অর্ডারের নোটিফিকেশন পাওয়ার জন্য নোটিফিকেশন পারমিশন দেওয়া আবশ্যক।',
            allowText: 'Allow Notification',
          });
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('notification_permission_prompted', 'true');
          }
        }
      }

      // 3. Location Permission
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        const locPrompted = typeof localStorage !== 'undefined' && localStorage.getItem('location_permission_prompted') === 'true';
        if (!locPrompted) {
          navigator.geolocation.getCurrentPosition(
            () => {
              if (typeof localStorage !== 'undefined') localStorage.setItem('location_permission_prompted', 'true');
            },
            () => {
              if (typeof localStorage !== 'undefined') localStorage.setItem('location_permission_prompted', 'true');
            },
            { timeout: 8000 }
          );
        }
      }
    };

    // Native builds run the real permission ladder in page-client.tsx; firing
    // these web prompts too would stack a second modal on the shared modal slot
    // and leave the ladder's await unresolved.
    if (!isNativeApp()) checkPermissions();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const [showCustomRequestModal, setShowCustomRequestModal] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedShopOrderId, setSelectedShopOrderId] = useState<string | null>(null);
  // The shop order a notification tap opened: its page is shown, and its card
  // scrolled to and outlined.
  const [focusedShopOrderId, setFocusedShopOrderId] = useState<string | null>(null);
  const scrolledToFocusRef = useRef<string | null>(null);
  const [expandedShopOrderIds, setExpandedShopOrderIds] = useState<Set<string>>(new Set());

  const toggleExpandShopOrder = (id: string) => {
    setExpandedShopOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  useEffect(() => {
    if (focusedShopOrderId) {
      setExpandedShopOrderIds((prev) => {
        const next = new Set(prev);
        next.add(focusedShopOrderId);
        return next;
      });
    }
  }, [focusedShopOrderId]);

  const [storeOrders, setStoreOrders] = useState<Order[]>([]);
  const [myRequests, setMyRequests] = useState<Order[]>([]);
  const [storeShopOrders, setStoreShopOrders] = useState<ShopOrder[]>([]);

  // Incoming Orders (Store Shop Orders) Filters, Sorting & Pagination
  const [storeStatusFilter, setStoreStatusFilter] = useState<string>('ALL');
  const [storeDateFilter, setStoreDateFilter] = useState<'ALL' | 'TODAY' | 'LAST_7_DAYS' | 'THIS_MONTH'>('ALL');
  const [storeSortOrder, setStoreSortOrder] = useState<'ACTIVE_FIRST' | 'NEWEST' | 'OLDEST'>('ACTIVE_FIRST');
  const [storeCurrentPage, setStoreCurrentPage] = useState<number>(1);
  const [storePageSize, setStorePageSize] = useState<number>(10);

  // Reset pagination when filters or sort change
  useEffect(() => {
    setStoreCurrentPage(1);
  }, [storeStatusFilter, storeDateFilter, storeSortOrder]);

  // My Requests Filters & Pagination
  const [myReqStatusFilter, setMyReqStatusFilter] = useState<string>('ALL');
  const [myReqDateFilter, setMyReqDateFilter] = useState<'ALL' | 'TODAY' | 'LAST_7_DAYS' | 'THIS_MONTH'>('ALL');
  const [myReqSortOrder, setMyReqSortOrder] = useState<'NEWEST' | 'OLDEST'>('NEWEST');
  const [myRequestsVisibleCount, setMyRequestsVisibleCount] = useState(10);

  // Rejection/Cancel Custom Modal State
  const [showStoreCancelModal, setShowStoreCancelModal] = useState(false);
  const [storeCancelReason, setStoreCancelReason] = useState('');
  const [storeCancelError, setStoreCancelError] = useState('');
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);

  // Single Item Cancel Custom Modal State
  const [itemToCancel, setItemToCancel] = useState<{
    shopOrderId: string;
    itemIndex: number;
    itemName: string;
    itemUnit?: string;
    itemPrice?: string | number;
    parentOrderId: string;
  } | null>(null);

  // Pricing & note state inside details view
  const [costInput, setCostInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [itemPrices, setItemPrices] = useState<{ name: string; unit: string; price: string }[]>([]);
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const autoSaveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastLoadedShopOrderIdRef = useRef<string | null>(null);
  const [updatingCost, setUpdatingCost] = useState(false);
  const [updatingNote, setUpdatingNote] = useState(false);

  // Completed/Finished shop orders paginated loading state
  const [completedShopOrders, setCompletedShopOrders] = useState<ShopOrder[]>([]);
  const [completedParentOrders, setCompletedParentOrders] = useState<Record<string, Order>>({});
  const [completedLoading, setCompletedLoading] = useState(false);
  const [completedHasMore, setCompletedHasMore] = useState(true);

  // Completed/Finished customer requests paginated loading state
  const [completedRequests, setCompletedRequests] = useState<Order[]>([]);
  const [completedReqLastVisible, setCompletedReqLastVisible] = useState<any>(null);
  const [completedReqLoading, setCompletedReqLoading] = useState(false);
  const [completedReqHasMore, setCompletedReqHasMore] = useState(true);

  const storeId = useMemo(() => {
    // Prefer the user's actively selected store (multi-store support)
    if (activeStoreId && fallbackStore.shops.has(activeStoreId)) return activeStoreId;
    if (user?.storeId && fallbackStore.shops.has(user.storeId)) return user.storeId;
    const foundShop = Array.from(fallbackStore.shops.values()).find(
      (s) => s.ownerUserId === user?.uid || (s.assignedUserIds && s.assignedUserIds.includes(user?.uid || ''))
    );
    return foundShop?.id || (user?.isStoreApproved ? user?.storeId : undefined);
  }, [user, activeStoreId]);

  // If user is not an approved store or has no shop, switch back to customer mode
  useEffect(() => {
    const isStore = Boolean(user?.isStoreApproved || user?.isStore || user?.role === 'store' || Boolean(user?.storeId));
    if (user && !isStore) {
      setActiveMode('customer');
    }
  }, [user, setActiveMode]);

  const currentShop = storeId ? fallbackStore.shops.get(storeId) : undefined;
  const isStoreOpen = currentShop ? currentShop.isOpen !== false : true;

  const handleToggleStoreOpen = async () => {
    if (!storeId) return;
    const targetStatus = !isStoreOpen;
    try {
      await fallbackStore.toggleShopOpenStatus(storeId, targetStatus);
      showAlert(
        targetStatus ? 'দোকান অনলাইন করা হয়েছে' : 'দোকান অফলাইন করা হয়েছে',
        targetStatus
          ? 'আপনার দোকানটি এখন খোলা। সরাসরি নতুন অর্ডার গ্রহণ করতে পারবেন।'
          : `আপনার দোকানটি এখন বন্ধ রাখা হয়েছে। কাস্টমার অর্ডার করলে ${helperLabel} অন্য দোকান থেকে আইটেম সংগ্রহ করবে।`,
        targetStatus ? 'success' : 'info'
      );
    } catch (e) {
      console.error('Failed to toggle store open status:', e);
    }
  };

  const isStoreBlocked = Boolean(
    user?.isBlocked ||
    (storeId ? fallbackStore.shops.get(storeId)?.isBlocked : false)
  );
  const [showBlockedModal, setShowBlockedModal] = useState(false);


  // Track viewed shop order IDs in local state and sync with fallbackStore
  const [unviewedShopOrderIds, setUnviewedShopOrderIds] = useState<Set<string>>(new Set());
  // Shop orders whose alert the store muted (or that Java saw answered). Kept
  // per order: a mute used to flip one global switch that the next snapshot
  // flipped straight back, and a new order arriving after a mute stayed silent.
  const [mutedShopOrderIds, setMutedShopOrderIds] = useState<Set<string>>(new Set());

  // The alerts on screen: waiting for this store and not muted.
  const alertShopOrderIds = useMemo(
    () => (isStoreBlocked || currentShop?.canReceiveOrders === false ? [] : Array.from(unviewedShopOrderIds).filter((id) => !mutedShopOrderIds.has(id))),
    [unviewedShopOrderIds, mutedShopOrderIds, isStoreBlocked, currentShop]
  );

  const muteShopOrders = (ids: Iterable<string>) => {
    setMutedShopOrderIds((prev) => {
      const next = new Set(prev);
      for (const id of Array.from(ids)) next.add(id);
      return next;
    });
  };

  // The alarm follows the popup exactly. Keyed by parent order id, which is
  // what the native alert carries — Java watches those shop orders itself and
  // stops ringing the moment they are answered, even with the app minimised.
  const alertParentKey = alertShopOrderIds
    .map((id) => fallbackStore.shopOrders.get(id)?.parentOrderId || id)
    .filter((id, i, all) => all.indexOf(id) === i)
    .join(',');
  useEffect(() => {
    setOrderAlarm(alertParentKey ? alertParentKey.split(',') : []);
  }, [alertParentKey]);
  useEffect(() => () => setOrderAlarm([]), []);

  // Java's own watch saw these shop orders answered — close their popup even if
  // this WebView's listener hasn't caught up yet.
  useEffect(() => {
    return onOrderAlertCleared((parentOrderId) => {
      const ids = Array.from(fallbackStore.shopOrders.values())
        .filter((so) => so.parentOrderId === parentOrderId)
        .map((so) => so.id);
      if (ids.length > 0) muteShopOrders(ids);
    });
  }, []);

  useEffect(() => {
    if (!user) {
      setSelectedOrderId(null);
      setSelectedShopOrderId(null);
      setShowCustomRequestModal(false);
    }
  }, [user]);

  // Handle incoming order query param / notification deep-link
  useEffect(() => {
    if (initialSelectedOrderId) {
      // 1. Check direct shopOrder match or parentOrderId match
      let targetShopOrder = fallbackStore.shopOrders.get(initialSelectedOrderId);
      if (!targetShopOrder) {
        targetShopOrder = Array.from(fallbackStore.shopOrders.values()).find(
          (so) => so.parentOrderId === initialSelectedOrderId || so.id === initialSelectedOrderId
        );
      }

      if (targetShopOrder) {
        if (targetShopOrder.status === 'PENDING') {
          // New request for store: show custom new order modal alert!
          setLocalActiveTab('ORDERS');
          setStoreStatusFilter('PENDING');
          setUnviewedShopOrderIds((prev) => {
            const updated = new Set(prev);
            updated.add(targetShopOrder!.id);
            return updated;
          });
          setMutedShopOrderIds((prev) => {
            if (!prev.has(targetShopOrder!.id)) return prev;
            const next = new Set(prev);
            next.delete(targetShopOrder!.id);
            return next;
          });
        } else {
          // Already accepted / running / completed: its card in the list is
          // the details view. Unfiltered so the card is there to show.
          setLocalActiveTab('ORDERS');
          setStoreStatusFilter('ALL');
          setStoreDateFilter('ALL');
          setSelectedShopOrderId(targetShopOrder.id);
          scrolledToFocusRef.current = null;
          setFocusedShopOrderId(targetShopOrder.id);
        }
      } else {
        const ord = fallbackStore.orders.get(initialSelectedOrderId);
        if (ord && ord.customerId === user?.uid) {
          setLocalActiveTab('MY_REQUESTS');
          setSelectedOrderId(ord.id);
        } else if (storeShopOrders.length === 0 && completedShopOrders.length === 0) {
          // A cold start from a notification gets here before this shop's
          // orders have loaded; keep the id and look again when they arrive.
          return;
        }
      }

      if (onClearInitialOrder) {
        onClearInitialOrder();
      }
    }
  }, [initialSelectedOrderId, onClearInitialOrder, user, storeShopOrders, completedShopOrders]);


  // Live shop orders. The store-role listeners already hold this shop's newest
  // 100 (initListenersForRole) and syncOrders below reads them from the store.
  // This used to be a second listener on every shop order the store ever had,
  // unlimited, read again on each start. Kept only for a shop those listeners
  // do not cover — one a staff account reaches through assignedUserIds — and
  // with the same window.
  useEffect(() => {
    if (!storeId || storeId === fallbackStore.storeListenerShopId) return;
    const q = query(
      collection(db, 'shopOrders'),
      where('shopId', '==', storeId),
      orderBy('createdAt', 'desc'),
      limit(100)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: ShopOrder[] = [];
        const unviewedSet = new Set<string>();
        snap.docs.forEach((d) => {
          const so = d.data() as ShopOrder;
          list.push(so);
          fallbackStore.shopOrders.set(so.id, so);
          if (so.status === 'PENDING' && !so.viewedByStore && currentShop?.canReceiveOrders !== false) {
            unviewedSet.add(so.id);
          }
        });
        list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setStoreShopOrders(list);
        setUnviewedShopOrderIds(unviewedSet);
      },
      (err) => console.warn('[StoreDashboard] shopOrders listener error:', err)
    );
    return () => unsub();
  }, [storeId]);

  // Older shop orders, a page at a time (newest first). Every shop order the
  // store ever had used to be read whenever the Orders tab was opened.
  const COMPLETED_PAGE_SIZE = 20;
  const completedCursorRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);
  const completedLoadingRef = useRef(false);
  const completedLoadedForRef = useRef<string | null>(null);

  /**
   * `more`: the next page after what is loaded. Otherwise the first page,
   * merged into what is already there so pages read further back stay.
   */
  const fetchCompletedPage = async (more = false) => {
    if (!storeId || completedLoadingRef.current) return;
    if (more && (!completedHasMore || !completedCursorRef.current)) return;
    completedLoadingRef.current = true;
    setCompletedLoading(true);
    try {
      const base = query(
        collection(db, 'shopOrders'),
        where('shopId', '==', storeId),
        orderBy('createdAt', 'desc'),
        limit(COMPLETED_PAGE_SIZE)
      );
      const q = more && completedCursorRef.current ? query(base, startAfter(completedCursorRef.current)) : base;
      const snap = await getDocs(q);
      const newShopOrders: ShopOrder[] = [];
      const parentOrderFetchPromises: Promise<void>[] = [];
      const newParentOrders: Record<string, Order> = {};

      snap.docs.forEach((docSnap) => {
        const so = docSnap.data() as ShopOrder;

        // Fetch parent order if not cached
        if (!newParentOrders[so.parentOrderId] && !fallbackStore.orders.has(so.parentOrderId)) {
          parentOrderFetchPromises.push(
            getDoc(doc(db, 'orders', so.parentOrderId)).then((pSnap) => {
              if (pSnap.exists()) {
                newParentOrders[so.parentOrderId] = pSnap.data() as Order;
              }
            })
          );
        }
        newShopOrders.push(so);
      });

      await Promise.all(parentOrderFetchPromises);

      setCompletedParentOrders(prev => ({ ...prev, ...newParentOrders }));
      setCompletedShopOrders((prev) => {
        const byId = new Map(prev.map((so) => [so.id, so]));
        newShopOrders.forEach((so) => byId.set(so.id, so));
        return Array.from(byId.values());
      });
      // The first page read again leaves the cursor where the reading got to.
      if (more || !completedCursorRef.current) {
        completedCursorRef.current = snap.docs[snap.docs.length - 1] || completedCursorRef.current;
        setCompletedHasMore(snap.docs.length === COMPLETED_PAGE_SIZE);
      }
    } catch (err) {
      console.error('Error fetching completed shop orders:', err);
    } finally {
      completedLoadingRef.current = false;
      setCompletedLoading(false);
    }
  };

  const fetchCompletedRequestsPage = async (isFirstPage: boolean) => {
    if (completedReqLoading || (!completedReqHasMore && !isFirstPage)) return;
    setCompletedReqLoading(true);
    try {
      let q = query(
        collection(db, 'orders'),
        where('customerId', '==', user?.uid),
        where('status', 'in', ['DELIVERED', 'CANCELED']),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      if (!isFirstPage && completedReqLastVisible) {
        q = query(q, startAfter(completedReqLastVisible));
      }
      const snap = await getDocs(q);
      const newOrders = snap.docs.map(d => d.data() as Order);
      setCompletedRequests(prev => isFirstPage ? newOrders : [...prev, ...newOrders]);
      setCompletedReqLastVisible(snap.docs[snap.docs.length - 1] || null);
      setCompletedReqHasMore(snap.docs.length === 10);
    } catch (err) {
      console.error('Error fetching completed requests:', err);
    } finally {
      setCompletedReqLoading(false);
    }
  };

  // The first page of older shop orders, once per store, when the Orders tab is
  // first opened. Coming back to the tab reads nothing: active orders stay
  // live, and finished ones do not change.
  useEffect(() => {
    if (!storeId || localActiveTab !== 'ORDERS' || completedLoadedForRef.current === storeId) return;
    completedLoadedForRef.current = storeId;
    completedCursorRef.current = null;
    setCompletedShopOrders([]);
    setCompletedHasMore(true);
    fetchCompletedPage();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, localActiveTab]);

  useEffect(() => {
    if (user?.uid) {
      fetchCompletedRequestsPage(true);
    }
  }, [user?.uid]);

  // Pagination
  const PAGE_SIZE = 10;
  const storeLoaderRef = useRef<HTMLDivElement | null>(null);
  const myRequestsLoaderRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Skip the re-filter when a snapshot touched neither collection read here.
    const ordersChanged = createChangeGate();
    const syncOrders = () => {
      if (!user) return;
      if (!ordersChanged(versionOf(fallbackStore.orders), versionOf(fallbackStore.shopOrders))) return;
      const all = Array.from(fallbackStore.orders.values());

      // Store Orders: orders that involve this shop (via selectedShopIds or items)
      const shopOrders = storeId
        ? all.filter(
          (o) =>
            (o.selectedShopIds?.includes(storeId) ||
             o.shopId === storeId ||
             o.items?.some((it) => it.storeId === storeId)) &&
            !['CANCELED'].includes(o.status)
        ).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        : [];

      // My Requests: orders where store user is the customer
      const myReqs = all
        .filter((o) => o.customerId === user.uid)
        .sort((a, b) => {
          const ta = new Date(a.deliveredAt || a.updatedAt || a.createdAt).getTime();
          const tb = new Date(b.deliveredAt || b.updatedAt || b.createdAt).getTime();
          return tb - ta;
        });

      setStoreOrders(shopOrders);
      setMyRequests(myReqs);

      // Helper Shop Orders placed specifically to this store (fallback if onSnapshot not triggered)
      if (storeId) {
        const localSOs = fallbackStore.getShopOrdersForStore(storeId);
        // Always update storeShopOrders so accepted/rejected status shows immediately
        setStoreShopOrders(localSOs);
        // Recompute unviewed set from scratch — don't just merge, so accepted/rejected orders
        // are removed immediately without waiting for the Firestore onSnapshot round-trip.
        const unviewed = new Set<string>();
        localSOs.forEach((so) => {
          if (so.status === 'PENDING' && !so.viewedByStore && currentShop?.canReceiveOrders !== false) {
            unviewed.add(so.id);
          }
        });
        setUnviewedShopOrderIds((prev) => {
          // Only update if something changed to avoid unnecessary re-renders
          const prevArr = Array.from(prev).sort().join(',');
          const nextArr = Array.from(unviewed).sort().join(',');
          return prevArr === nextArr ? prev : unviewed;
        });
      }
    };
    syncOrders();
    const unsub = fallbackStore.subscribe(syncOrders);
    return () => unsub();
  }, [user, storeId]);

  // Handle selected shop order updates
  const currentShopOrder = useMemo(() => {
    if (!selectedShopOrderId) return null;
    return storeShopOrders.find((so) => so.id === selectedShopOrderId) || completedShopOrders.find((so) => so.id === selectedShopOrderId) || null;
  }, [selectedShopOrderId, storeShopOrders, completedShopOrders]);

  // Reset inputs when selected shop order changes
  useEffect(() => {
    if (currentShopOrder) {
      if (lastLoadedShopOrderIdRef.current !== currentShopOrder.id) {
        lastLoadedShopOrderIdRef.current = currentShopOrder.id;
        setCostInput(currentShopOrder.price !== undefined && currentShopOrder.price !== null ? String(currentShopOrder.price) : '');
        setNoteInput(currentShopOrder.note || '');
        setItemPrices(parseShopOrderItems(currentShopOrder));
        setAutoSaveStatus('idle');
      }
    } else {
      lastLoadedShopOrderIdRef.current = null;
      setCostInput('');
      setNoteInput('');
      setItemPrices([]);
      setAutoSaveStatus('idle');
    }
  }, [currentShopOrder]);

  // Helpers to check parent order status
  const getParentOrder = (parentOrderId: string) => {
    return fallbackStore.orders.get(parentOrderId) || completedParentOrders[parentOrderId];
  };

  const getParentOrderStatus = (parentOrderId: string) => {
    const parent = getParentOrder(parentOrderId);
    return parent ? parent.status : undefined;
  };

  const getParentOrderHelperPhone = (parentOrderId: string) => {
    const parent = getParentOrder(parentOrderId);
    return parent ? parent.helperPhone || parent.customerPhone : '';
  };

  // Parent orders: read once, or kept live while their shop order is active.
  useParentOrders(storeShopOrders, completedShopOrders, completedParentOrders, setCompletedParentOrders);

  // Auto-sync shop order status when main order is DELIVERED or CANCELED
  useEffect(() => {
    [...storeShopOrders, ...completedShopOrders].forEach((so) => {
      const parent = getParentOrder(so.parentOrderId);
      if (parent) {
        if (parent.status === 'DELIVERED' && so.status !== 'DELIVERED' && so.status !== 'CANCELED') {
          fallbackStore.updateShopOrder(so.id, (prev) => ({
            ...prev,
            status: 'DELIVERED',
            statusHistory: [
              ...prev.statusHistory,
              {
                status: 'DELIVERED',
                timestamp: new Date().toISOString(),
                actor: 'System',
                note: 'Main order delivered.',
              },
            ],
          }), 'store');
        } else if (parent.status === 'CANCELED' && so.status !== 'CANCELED') {
          fallbackStore.updateShopOrder(so.id, (prev) => ({
            ...prev,
            status: 'CANCELED',
            statusHistory: [
              ...prev.statusHistory,
              {
                status: 'CANCELED',
                timestamp: new Date().toISOString(),
                actor: 'System',
                note: 'Main order canceled.',
              },
            ],
          }), 'store');
        }
      }
    });
  }, [storeShopOrders, completedShopOrders, completedParentOrders]);

  // Combine and deduplicate storeShopOrders and completedShopOrders
  // completedShopOrders must be set first so storeShopOrders (real-time latest updates) always overrides
  const allAvailableShopOrders = useMemo(() => {
    const map = new Map<string, ShopOrder>();
    completedShopOrders.forEach((so) => map.set(so.id, so));
    storeShopOrders.forEach((so) => map.set(so.id, so));
    return Array.from(map.values());
  }, [storeShopOrders, completedShopOrders]);

  // Apply filters: Status, Date, Sort directly over all available shop orders
  const filteredShopOrders = useMemo(() => {
    let result = [...allAvailableShopOrders];

    // Status Filter
    if (storeStatusFilter !== 'ALL') {
      result = result.filter((so) => {
        const parentStatus = getParentOrderStatus(so.parentOrderId);
        const isCanceled = so.status === 'CANCELED' || (so.status as string) === 'CANCELLED' || parentStatus === 'CANCELED' || (parentStatus as string) === 'CANCELLED';
        const isDelivered = parentStatus === 'DELIVERED' || so.status === 'DELIVERED';
        const isActive = !isCanceled && !isDelivered;

        if (storeStatusFilter === 'ACTIVE') return isActive;
        if (storeStatusFilter === 'PENDING') return so.status === 'PENDING' && isActive;
        if (storeStatusFilter === 'ACCEPTED') return (so.status === 'ACCEPTED' || so.status === 'PREPARING') && isActive;
        if (storeStatusFilter === 'READY') return so.status === 'READY' && isActive;
        if (storeStatusFilter === 'HANDOVER') return so.status === 'HANDOVER' && isActive;
        if (storeStatusFilter === 'DELIVERED') return isDelivered;
        if (storeStatusFilter === 'CANCELED') return isCanceled;
        return so.status === storeStatusFilter;
      });
    }

    // Date Filter
    if (storeDateFilter !== 'ALL') {
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

      result = result.filter((so) => {
        const orderTime = new Date(so.createdAt).getTime();
        if (storeDateFilter === 'TODAY') {
          return orderTime >= startOfDay;
        }
        if (storeDateFilter === 'LAST_7_DAYS') {
          const sevenDaysAgo = startOfDay - 7 * 24 * 60 * 60 * 1000;
          return orderTime >= sevenDaysAgo;
        }
        if (storeDateFilter === 'THIS_MONTH') {
          const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
          return orderTime >= firstOfMonth;
        }
        return true;
      });
    }

    // Sort Order (Default: Active & Recent orders first)
    result.sort((a, b) => {
      const parentStatusA = getParentOrderStatus(a.parentOrderId);
      const parentStatusB = getParentOrderStatus(b.parentOrderId);
      const isFinishedA = a.status === 'CANCELED' || parentStatusA === 'CANCELED' || parentStatusA === 'DELIVERED' || a.status === 'DELIVERED';
      const isFinishedB = b.status === 'CANCELED' || parentStatusB === 'CANCELED' || parentStatusB === 'DELIVERED' || b.status === 'DELIVERED';

      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();

      if (storeSortOrder === 'OLDEST') {
        return timeA - timeB;
      }
      if (storeSortOrder === 'NEWEST') {
        return timeB - timeA;
      }

      // Default: ACTIVE_FIRST (Active orders first, with PENDING prioritized, then newest date)
      if (!isFinishedA && isFinishedB) return -1;
      if (isFinishedA && !isFinishedB) return 1;

      if (a.status === 'PENDING' && b.status !== 'PENDING') return -1;
      if (a.status !== 'PENDING' && b.status === 'PENDING') return 1;

      return timeB - timeA;
    });

    return result;
  }, [allAvailableShopOrders, storeStatusFilter, storeDateFilter, storeSortOrder, completedParentOrders]);

  const totalStorePages = Math.max(1, Math.ceil(filteredShopOrders.length / storePageSize));
  const validStorePage = Math.min(Math.max(1, storeCurrentPage), totalStorePages);
  const paginatedShopOrders = useMemo(() => {
    const startIdx = (validStorePage - 1) * storePageSize;
    return filteredShopOrders.slice(startIdx, startIdx + storePageSize);
  }, [filteredShopOrders, validStorePage, storePageSize]);

  // Brings a tapped order's card on screen, once per tap — live updates to
  // the list afterwards must not pull the store back to it.
  useEffect(() => {
    if (!focusedShopOrderId || scrolledToFocusRef.current === focusedShopOrderId) return;
    const index = filteredShopOrders.findIndex((so) => so.id === focusedShopOrderId);
    if (index < 0) return;
    const page = Math.floor(index / storePageSize) + 1;
    if (page !== validStorePage) {
      setStoreCurrentPage(page);
      return;
    }
    scrolledToFocusRef.current = focusedShopOrderId;
    requestAnimationFrame(() => {
      document.getElementById(`shop-order-${focusedShopOrderId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }, [focusedShopOrderId, filteredShopOrders, validStorePage, storePageSize]);

  // Older shop orders are read from the server a page at a time; shown at
  // the end of the list (its last page) and under an empty result.
  const renderLoadOlderShopOrders = () =>
    completedHasMore || completedLoading ? (
      <button
        type="button"
        onClick={() => fetchCompletedPage(true)}
        disabled={completedLoading}
        className="w-full mt-3 py-3 rounded-2xl border border-emerald-100 bg-emerald-50 text-emerald-700 text-sm font-bold disabled:opacity-60"
      >
        {completedLoading ? 'পুরনো অর্ডার লোড হচ্ছে...' : 'আরও পুরনো অর্ডার দেখুন'}
      </button>
    ) : null;

  const filteredMyRequests = useMemo(() => {
    let result = [...myRequests, ...completedRequests];
    const seen = new Set<string>();
    result = result.filter((o) => {
      if (seen.has(o.id)) return false;
      seen.add(o.id);
      return true;
    });

    // Status Filter
    if (myReqStatusFilter !== 'ALL') {
      result = result.filter((o) => o.status === myReqStatusFilter);
    }

    // Date Filter
    if (myReqDateFilter !== 'ALL') {
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

      result = result.filter((o) => {
        const orderTime = new Date(o.createdAt).getTime();
        if (myReqDateFilter === 'TODAY') {
          return orderTime >= startOfDay;
        }
        if (myReqDateFilter === 'LAST_7_DAYS') {
          const sevenDaysAgo = startOfDay - 7 * 24 * 60 * 60 * 1000;
          return orderTime >= sevenDaysAgo;
        }
        if (myReqDateFilter === 'THIS_MONTH') {
          const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
          return orderTime >= startOfMonth;
        }
        return true;
      });
    }

    // Sort Order
    result.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();
      return myReqSortOrder === 'NEWEST' ? timeB - timeA : timeA - timeB;
    });

    return result;
  }, [myRequests, completedRequests, myReqStatusFilter, myReqDateFilter, myReqSortOrder]);

  const handleConfirmStoreOrder = async (soId: string) => {
    if (isStoreBlocked) {
      setShowBlockedModal(true);
      return;
    }
    const targetSo = storeShopOrders.find((so) => so.id === soId) || completedShopOrders.find((so) => so.id === soId);
    const confirmed = await showConfirm(
      'অর্ডার নিশ্চিতকরণ (Confirm Order)',
      `আপনি কি এই অর্ডারটি গ্রহণ ও নিশ্চিত (Yes) করতে চান? মোট মূল্য: ৳${targetSo?.price || 0}`,
      'হ্যাঁ (Yes)',
      'বাতিল'
    );
    if (!confirmed) return;

    fallbackStore.markShopOrderViewed(soId);

    // Optimistic immediate UI update
    const acceptedStatusEntry = {
      status: 'ACCEPTED' as const,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || 'Store',
      note: 'Store confirmed the order.',
    };
    setStoreShopOrders((prev) =>
      prev.map((so) =>
        so.id === soId
          ? {
            ...so,
            status: 'ACCEPTED',
            statusHistory: [...(so.statusHistory || []), acceptedStatusEntry],
          }
          : so
      )
    );
    setCompletedShopOrders((prev) =>
      prev.map((so) =>
        so.id === soId
          ? {
            ...so,
            status: 'ACCEPTED',
            statusHistory: [...(so.statusHistory || []), acceptedStatusEntry],
          }
          : so
      )
    );
    const existingInStore = fallbackStore.shopOrders.get(soId);
    if (existingInStore) {
      fallbackStore.shopOrders.set(soId, {
        ...existingInStore,
        status: 'ACCEPTED',
        statusHistory: [...(existingInStore.statusHistory || []), acceptedStatusEntry],
        updatedAt: new Date().toISOString(),
      });
    }

    await fallbackStore.updateShopOrder(soId, (prev) => ({
      ...prev,
      status: 'ACCEPTED',
      statusHistory: [
        ...(prev.statusHistory || []),
        acceptedStatusEntry,
      ],
    }), 'store');  };

  const handleCancelOrderClick = (soId: string) => {
    if (isStoreBlocked) {
      setShowBlockedModal(true);
      return;
    }
    setCancelTargetId(soId);
    setStoreCancelReason('');
    setStoreCancelError('');
    setShowStoreCancelModal(true);
  };

  const handleConfirmStoreCancel = async () => {
    if (!storeCancelReason.trim()) {
      setStoreCancelError('বাতিল করার কারণ অনুগ্রহ করে উল্লেখ করুন।');
      return;
    }
    if (cancelTargetId) {
      fallbackStore.markShopOrderViewed(cancelTargetId);
      const cancelReasonText = storeCancelReason.trim();
      const cancelStatusEntry = {
        status: 'CANCELED' as const,
        timestamp: new Date().toISOString(),
        actor: user?.displayName || 'Store',
        note: cancelReasonText,
      };

      // 1. Immediately update local state optimistically
      setStoreShopOrders((prev) =>
        prev.map((so) =>
          so.id === cancelTargetId
            ? {
              ...so,
              status: 'CANCELED',
              note: cancelReasonText,
              statusHistory: [...(so.statusHistory || []), cancelStatusEntry],
            }
            : so
        )
      );
      setCompletedShopOrders((prev) =>
        prev.map((so) =>
          so.id === cancelTargetId
            ? {
              ...so,
              status: 'CANCELED',
              note: cancelReasonText,
              statusHistory: [...(so.statusHistory || []), cancelStatusEntry],
            }
            : so
        )
      );

      // 2. Also update fallbackStore memory cache immediately
      const existingInStore = fallbackStore.shopOrders.get(cancelTargetId);
      if (existingInStore) {
        fallbackStore.shopOrders.set(cancelTargetId, {
          ...existingInStore,
          status: 'CANCELED',
          note: cancelReasonText,
          statusHistory: [...(existingInStore.statusHistory || []), cancelStatusEntry],
          updatedAt: new Date().toISOString(),
        });
      }

      // 3. Persist update in background
      await fallbackStore.updateShopOrder(cancelTargetId, (prev) => ({
        ...prev,
        status: 'CANCELED',
        note: cancelReasonText,
        statusHistory: [
          ...(prev.statusHistory || []),
          cancelStatusEntry,
        ],
      }), 'store');
      // A cancellation moves the shopOrder into the Finished bucket; the Firestore
      // subscription filters CANCELED out of the live cache, so refresh the Finished list.
      fetchCompletedPage();
    }
    setShowStoreCancelModal(false);
    setSelectedShopOrderId(null);
  };

  const handleStatusChange = async (soId: string, newStatus: ShopOrderStatus) => {
    if (isStoreBlocked) {
      setShowBlockedModal(true);
      return;
    }
    const targetSo = storeShopOrders.find((so) => so.id === soId) || completedShopOrders.find((so) => so.id === soId) || fallbackStore.shopOrders.get(soId);
    if (!targetSo || targetSo.status === newStatus) return;

    const statusLabels: Record<string, string> = {
      ACCEPTED: 'গৃহীত (Accepted)',
      READY: 'প্রস্তুত (Ready)',
      HANDOVER: 'হস্তান্তর (HandedOver)',
    };

    const statusEntry = {
      status: newStatus,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || currentShop?.name || 'Store',
      note: `দোকান স্ট্যাটাস পরিবর্তন করেছে: ${statusLabels[newStatus] || newStatus}`,
    };

    // 1. Immediate optimistic UI updates
    setStoreShopOrders((prev) =>
      prev.map((so) =>
        so.id === soId
          ? {
              ...so,
              status: newStatus,
              statusHistory: [...(so.statusHistory || []), statusEntry],
            }
          : so
      )
    );
    setCompletedShopOrders((prev) =>
      prev.map((so) =>
        so.id === soId
          ? {
              ...so,
              status: newStatus,
              statusHistory: [...(so.statusHistory || []), statusEntry],
            }
          : so
      )
    );

    // 2. Immediate memory update
    const existingInStore = fallbackStore.shopOrders.get(soId);
    if (existingInStore) {
      fallbackStore.shopOrders.set(soId, {
        ...existingInStore,
        status: newStatus,
        statusHistory: [...(existingInStore.statusHistory || []), statusEntry],
        updatedAt: new Date().toISOString(),
      });
    }

    // 3. Persist to Firestore silently (no notification to helpers)
    await fallbackStore.updateShopOrder(
      soId,
      (prev) => ({
        ...prev,
        status: newStatus,
        statusHistory: [...(prev.statusHistory || []), statusEntry],
      }),
      'silent'
    );
  };

  const handleConfirmCancelItem = async () => {
    if (!itemToCancel) return;
    const { shopOrderId, itemIndex, itemName, parentOrderId } = itemToCancel;
    setItemToCancel(null);

    const targetSo = storeShopOrders.find((so) => so.id === shopOrderId) || completedShopOrders.find((so) => so.id === shopOrderId) || fallbackStore.shopOrders.get(shopOrderId);
    if (!targetSo) return;

    let newItemsWithPrice: ShopOrderItemPrice[] = [];
    let newRequestText = targetSo.requestText || '';
    let isAllCancelled = false;
    let newPrice = 0;

    if (targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0) {
      const validItems = targetSo.itemsWithPrice.filter((it) => !isNoteItem(it.name));
      newItemsWithPrice = validItems.filter((_, idx) => idx !== itemIndex);
      isAllCancelled = newItemsWithPrice.length === 0;
      newPrice = newItemsWithPrice.reduce((sum, it) => {
        const p = parseFloat(String(it.price || '0')) || 0;
        const q = getItemQuantityNum({ unit: it.unit, qty: it.unit });
        return sum + p * q;
      }, 0);
    } else {
      const { itemsText, helperNote } = extractShopOrderNoteAndItems(targetSo);
      const splitItems = itemsText
        .split(/,|\n/)
        .map((s) => s.replace(/^["'\s]+|["'\s]+$/g, '').trim())
        .filter((s) => Boolean(s) && !isNoteItem(s));

      const remainingSplit = splitItems.filter((_, idx) => idx !== itemIndex);
      isAllCancelled = remainingSplit.length === 0;
      newRequestText = remainingSplit.join(', ') + (helperNote ? `\nনোট: ${helperNote}` : '');
      newPrice = targetSo.price || 0;
    }

    const cancelItemHistoryEntry = {
      status: isAllCancelled ? ('CANCELED' as const) : targetSo.status,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || currentShop?.name || 'Store',
      note: isAllCancelled
        ? `সকল পণ্য বাতিল হওয়ায় অর্ডার বাতিল হয়েছে (সর্বশেষ পণ্য: ${itemName})`
        : `পণ্য (${itemName}) দোকান বাতিল করেছে`,
    };

    const newStatus = isAllCancelled ? ('CANCELED' as const) : targetSo.status;

    // Optimistic local update
    setStoreShopOrders((prev) =>
      prev.map((so) =>
        so.id === shopOrderId
          ? {
              ...so,
              status: newStatus,
              itemsWithPrice: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? newItemsWithPrice : so.itemsWithPrice,
              requestText: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? so.requestText : newRequestText,
              price: newPrice,
              statusHistory: [...(so.statusHistory || []), cancelItemHistoryEntry],
            }
          : so
      )
    );
    setCompletedShopOrders((prev) =>
      prev.map((so) =>
        so.id === shopOrderId
          ? {
              ...so,
              status: newStatus,
              itemsWithPrice: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? newItemsWithPrice : so.itemsWithPrice,
              requestText: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? so.requestText : newRequestText,
              price: newPrice,
              statusHistory: [...(so.statusHistory || []), cancelItemHistoryEntry],
            }
          : so
      )
    );

    // Update memory cache in fallbackStore
    const existingInStore = fallbackStore.shopOrders.get(shopOrderId);
    if (existingInStore) {
      fallbackStore.shopOrders.set(shopOrderId, {
        ...existingInStore,
        status: newStatus,
        itemsWithPrice: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? newItemsWithPrice : existingInStore.itemsWithPrice,
        requestText: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? existingInStore.requestText : newRequestText,
        price: newPrice,
        statusHistory: [...(existingInStore.statusHistory || []), cancelItemHistoryEntry],
        updatedAt: new Date().toISOString(),
      });
    }

    // Persist shop order update to Firestore with 'silent' role
    await fallbackStore.updateShopOrder(
      shopOrderId,
      (prev) => ({
        ...prev,
        status: newStatus,
        itemsWithPrice: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? newItemsWithPrice : prev.itemsWithPrice,
        requestText: targetSo.itemsWithPrice && targetSo.itemsWithPrice.length > 0 ? prev.requestText : newRequestText,
        price: newPrice,
        statusHistory: [...(prev.statusHistory || []), cancelItemHistoryEntry],
      }),
      'silent'
    );

    // Sync parent order items if cached / exists
    const parentOrder = fallbackStore.orders.get(parentOrderId);
    if (parentOrder && parentOrder.items && parentOrder.items.length > 0) {
      const targetNorm = itemName.trim().toLowerCase();
      const updatedOrderItems = parentOrder.items.filter((it) => {
        if (it.storeId && it.storeId !== targetSo.shopId) return true;
        const itNorm = (it.name || '').trim().toLowerCase();
        return itNorm !== targetNorm;
      });

      if (updatedOrderItems.length !== parentOrder.items.length) {
        const newProductCost = calculateOrderProductCost({ ...parentOrder, items: updatedOrderItems });
        await fallbackStore.updateOrder(parentOrderId, (o) => ({
          ...o,
          items: updatedOrderItems,
          productCost: newProductCost,
          statusHistory: [
            ...(o.statusHistory || []),
            {
              id: `sh-${Date.now()}`,
              status: o.status,
              timestamp: new Date().toISOString(),
              actor: `Store (${currentShop?.name || 'দোকান'})`,
              note: `দোকান পণ্য বাতিল করেছে: ${itemName}`,
            },
          ],
        }));
      }
    }

    if (isAllCancelled) {
      fetchCompletedPage();
    }
  };

  const renderMainContent = () => {
    if (parentActiveTab === 'wallet') {
      return <StoreWallet />;
    }

    if (parentActiveTab === 'store_products') {
      const resolvedStoreId =
        storeId ||
        (user?.storeId && fallbackStore.shops.has(user.storeId) ? user.storeId : undefined) ||
        Array.from(fallbackStore.shops.values()).find(
          (s) => s.ownerUserId === user?.uid || (s.assignedUserIds && s.assignedUserIds.includes(user?.uid || '')) || s.id === `store-${user?.uid}`
        )?.id || user?.storeId || `store-${user?.uid}`;
      const shopName = resolvedStoreId ? fallbackStore.shops.get(resolvedStoreId)?.name || '' : '';
      return (
        <StoreProductManager
          storeId={resolvedStoreId}
          storeName={shopName}
        />
      );
    }

    if (selectedOrderId) {
      return (
        <OrderDetailsView
          key={selectedOrderId}
          orderId={selectedOrderId}
          onBack={() => setSelectedOrderId(null)}
        />
      );
    }

    return (
      <div className="space-y-5 pb-24 animate-in fade-in duration-200">
        {/* ── Blocked Store Alert Banner ── */}
        {isStoreBlocked && (
          <div className="bg-red-50 border-2 border-red-300 rounded-3xl p-4 shadow-sm flex items-center justify-between gap-3 animate-in fade-in duration-300">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 rounded-2xl bg-red-100 text-red-600 shrink-0">
                <ShieldAlert className="w-5 h-5 animate-pulse" />
              </div>
              <div>
                <h4 className="font-extrabold text-xs text-red-900">
                  দোকান সাময়িকভাবে স্থগিত (Store Blocked)
                </h4>
                <p className="text-[11px] text-red-700 font-medium leading-relaxed">
                  আপনার স্টোর অ্যাকাউন্টটি অ্যাডমিন কর্তৃক স্থগিত করা হয়েছে। নতুন অর্ডার গ্রহণ বা রিকোয়েস্ট তৈরি সাময়িকভাবে বন্ধ আছে।
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowBlockedModal(true)}
              className="px-3.5 py-2 rounded-2xl bg-red-600 hover:bg-red-700 active:scale-95 text-white text-xs font-extrabold shadow-sm transition-all shrink-0"
            >
              বিস্তারিত
            </button>
          </div>
        )}

        {/* ─── Store Open / Off Status & Info Card ─────────────────────────────── */}
        <div className="bg-white rounded-3xl p-4 border border-gray-100 shadow-soft flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 font-bold transition-all ${isStoreOpen
                ? 'bg-emerald-100 text-emerald-700 shadow-xs'
                : 'bg-rose-100 text-rose-700 shadow-xs'
              }`}>
              <Store className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="font-extrabold text-gray-900 text-sm sm:text-base truncate">
                  {currentShop?.name || 'আপনার দোকান'}
                </h3>
                <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border transition-all ${isStoreOpen
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                  }`}>
                  {isStoreOpen ? '🟢 খোলা (Online)' : '🔴 বন্ধ (Offline)'}
                </span>
              </div>
              <p className="text-[11px] text-gray-500 truncate mt-0.5">
                {isStoreOpen
                  ? 'সরাসরি রিকোয়েস্ট ও অর্ডার গ্রহণ করা হচ্ছে'
                  : `দোকান বন্ধ রাখা হয়েছে (${helperLabel} অন্য দোকান থেকে কিনবে)`}
              </p>
            </div>
          </div>

          {/* Availability Toggle Switch */}
          <div className="flex flex-col items-end shrink-0">
            <button
              type="button"
              onClick={handleToggleStoreOpen}
              className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${isStoreOpen ? 'bg-emerald-600' : 'bg-gray-300'
                }`}
              aria-label="Store Availability Toggle"
            >
              <span
                className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${isStoreOpen ? 'translate-x-5' : 'translate-x-0'
                  }`}
              />
            </button>
            <span className="text-[10px] font-bold text-gray-400 mt-1">
              {isStoreOpen ? 'অনলাইন' : 'অফলাইন'}
            </span>
          </div>
        </div>

        {/* ─── Offline Info Banner ─────────────────────────────────────────────── */}
        {!isStoreOpen && (
          <div className="bg-gray-100 border border-gray-200 rounded-2xl px-4 py-2.5 flex items-center gap-2 animate-in fade-in duration-200">
            <span className="text-gray-400 text-lg">🔴</span>
            <p className="text-xs text-gray-500 font-semibold">দোকান অফলাইনে আছে। অনলাইন করতে উপরের সুইচটি চালু করুন।</p>
          </div>
        )}

        {/* ─── Tab Bar in Emerald Green ──────────────────────────────────────────────────────── */}
        <div className={`transition-all duration-300 space-y-5 ${!isStoreOpen ? 'opacity-50 grayscale' : ''}`}>
          <div className="flex space-x-1.5 bg-gray-100 p-1.5 rounded-2xl">
            <button
              onClick={() => { setLocalActiveTab('ORDERS'); }}
              className={`flex-1 py-2.5 rounded-xl text-[11px] font-bold transition-all flex items-center justify-center gap-1.5 ${localActiveTab === 'ORDERS'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Orders{storeShopOrders.length > 0 && ` (${storeShopOrders.length})`}</span>
            </button>

            <button
              onClick={() => { setLocalActiveTab('MY_REQUESTS'); setMyRequestsVisibleCount(PAGE_SIZE); }}
              className={`flex-1 py-2.5 rounded-xl text-[11px] font-bold transition-all flex items-center justify-center gap-1.5 ${localActiveTab === 'MY_REQUESTS'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>My Requests{myRequests.length > 0 && ` (${myRequests.length})`}</span>
            </button>
          </div>


          {/* ─── Running Orders Reminder Alert ─────────────────────────────────────────── */}
          {(() => {
            const runningCount = storeShopOrders.filter((so) => {
              const parentStatus = getParentOrderStatus(so.parentOrderId);
              const isCanceled = so.status === 'CANCELED' || parentStatus === 'CANCELED';
              const isDelivered = parentStatus === 'DELIVERED' || so.status === 'DELIVERED';
              const isFinished = isDelivered || isCanceled;
              return so.status === 'ACCEPTED' && !isFinished;
            }).length;
            if (runningCount === 0) return null;
            return (
              <div className="bg-amber-50 border border-amber-200 rounded-3xl p-4 shadow-sm flex items-center justify-between animate-in fade-in duration-300">
                <div className="flex items-center space-x-3 min-w-0">
                  <div className="relative flex h-3 w-3 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-amber-500"></span>
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-extrabold text-xs text-amber-900">
                      {runningCount} order{runningCount > 1 ? 's' : ''} currently running!
                    </h4>
                    <p className="text-[10px] text-amber-700 font-medium">
                      অর্ডারটি প্রস্তুত রাখুন, {helperLabel} ডেলিভারি সম্পন্ন করলে ওয়ালেটে যোগ হবে।
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => { setLocalActiveTab('ORDERS'); setStoreStatusFilter('ACCEPTED'); }}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-extrabold shadow-sm transition-all active:scale-95 shrink-0 ml-2"
                >
                  দেখুন
                </button>
              </div>
            );
          })()}

          {/* ─── INCOMING ORDERS TAB ───────────────────────────────────────────────────── */}
          {localActiveTab === 'ORDERS' && (
            <div className="space-y-3">
              {/* Filters Bar (Guaranteed Single Line) */}
              <div className="bg-white p-2 rounded-2xl border border-gray-100 shadow-sm grid grid-cols-3 gap-1.5 text-xs">
                {/* Status Filter */}
                <div className="flex items-center space-x-1 bg-gray-50 px-2 py-1.5 rounded-xl border border-gray-200/80 min-w-0">
                  <Filter className="w-3 h-3 text-emerald-600 shrink-0" />
                  <select
                    value={storeStatusFilter}
                    onChange={(e) => setStoreStatusFilter(e.target.value)}
                    className="bg-transparent font-bold text-gray-700 outline-none text-[11px] w-full truncate cursor-pointer"
                  >
                    <option value="ALL">All Status</option>
                    <option value="ACTIVE">Active</option>
                    <option value="PENDING">Pending</option>
                    <option value="ACCEPTED">Confirmed</option>
                    <option value="READY">Ready</option>
                    <option value="HANDOVER">Handed Over</option>
                    <option value="DELIVERED">Delivered</option>
                    <option value="CANCELED">Canceled</option>
                  </select>
                </div>

                {/* Date Filter */}
                <div className="flex items-center space-x-1 bg-gray-50 px-2 py-1.5 rounded-xl border border-gray-200/80 min-w-0">
                  <Calendar className="w-3 h-3 text-emerald-600 shrink-0" />
                  <select
                    value={storeDateFilter}
                    onChange={(e) => setStoreDateFilter(e.target.value as any)}
                    className="bg-transparent font-bold text-gray-700 outline-none text-[11px] w-full truncate cursor-pointer"
                  >
                    <option value="ALL">All Time</option>
                    <option value="TODAY">Today</option>
                    <option value="LAST_7_DAYS">Last 7 Days</option>
                    <option value="THIS_MONTH">This Month</option>
                  </select>
                </div>

                {/* Sort Dropdown */}
                <div className="flex items-center space-x-1 bg-gray-50 px-2 py-1.5 rounded-xl border border-gray-200/80 min-w-0">
                  <ArrowUpDown className="w-3 h-3 text-emerald-600 shrink-0" />
                  <select
                    value={storeSortOrder}
                    onChange={(e) => setStoreSortOrder(e.target.value as any)}
                    className="bg-transparent font-bold text-gray-700 outline-none text-[11px] w-full truncate cursor-pointer"
                  >
                    <option value="ACTIVE_FIRST">Active First</option>
                    <option value="NEWEST">Newest</option>
                    <option value="OLDEST">Oldest</option>
                  </select>
                </div>
              </div>

              {/* List display */}
              <div className="space-y-3">
                {filteredShopOrders.length === 0 ? (
                  <div className="py-12 bg-white rounded-2xl border border-gray-100 text-center p-5 shadow-soft">
                    <Package className="w-9 h-9 text-gray-300 mx-auto mb-2" />
                    <h4 className="font-bold text-gray-900 text-xs mb-0.5">No orders found</h4>
                    <p className="text-[11px] text-gray-500 font-medium">No incoming orders match your filter criteria.</p>
                    {renderLoadOlderShopOrders()}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {paginatedShopOrders.map((so) => {
                      const parentStatus = getParentOrderStatus(so.parentOrderId);
                      const parentOrder = fallbackStore.orders.get(so.parentOrderId) || completedParentOrders[so.parentOrderId];
                      const isCanceled = so.status === 'CANCELED' || parentStatus === 'CANCELED';
                      const isDelivered = parentStatus === 'DELIVERED' || so.status === 'DELIVERED';
                      const isStoreNonAccepting = currentShop?.canReceiveOrders === false;
                      const isDisbursed = Boolean(so.isPaid || isStoreNonAccepting || parentOrder?.isStorePaid || parentOrder?.isPaid);
                      const isActive = !isCanceled && !isDelivered;
                      const isFinished = isCanceled || isDelivered;
                      const { itemsText, helperNote } = extractShopOrderNoteAndItems(so);
                      const parsedItems = parseShopOrderItems(so);
                      const helperPhone = getParentOrderHelperPhone(so.parentOrderId);
                      const exactTotal = (so.price && so.price > 0)
                        ? so.price
                        : parsedItems.reduce((acc, it) => {
                          const p = parseFloat(String(it.price || '0')) || 0;
                          const q = getItemQuantityNum({ unit: it.unit, qty: it.unit });
                          return acc + p * q;
                        }, 0);

                      // Collapsed by default for finished orders (Delivered, Disbursed, Due, Canceled)
                      if (isFinished && !expandedShopOrderIds.has(so.id)) {
                        return (
                          <div
                            key={so.id}
                            id={`shop-order-${so.id}`}
                            onClick={() => toggleExpandShopOrder(so.id)}
                            className={`rounded-2xl border px-3.5 py-2.5 transition-all cursor-pointer hover:shadow-xs active:scale-[0.99] scroll-mt-24 ${
                              isCanceled
                                ? 'bg-rose-50/40 border-rose-200 hover:border-rose-300'
                                : 'bg-gray-50/70 border-gray-200 hover:border-gray-300'
                            } ${so.id === focusedShopOrderId ? 'ring-4 ring-emerald-400' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center space-x-2 flex-wrap text-xs min-w-0 flex-1">
                                <span className="font-mono text-emerald-900 font-extrabold shrink-0">
                                  #{so.parentOrderId.slice(-6).toUpperCase()}
                                </span>
                                <span className="text-gray-300 font-bold">•</span>
                                <span className="text-[11px] font-semibold text-gray-500 shrink-0">
                                  {formatOrderDateTime(so.createdAt)}
                                </span>
                                <span className="text-gray-300 font-bold">•</span>
                                <span className="text-[11px] font-bold text-gray-700 truncate">
                                  {parsedItems.length > 0 ? `${parsedItems.length} item${parsedItems.length > 1 ? 's' : ''}` : 'Items'} • <span className="font-extrabold text-emerald-700 font-mono">৳{exactTotal}</span>
                                </span>
                                {so.helperName && (
                                  <span className="text-[10px] text-gray-500 font-medium hidden sm:inline-block truncate">
                                    🛵 {so.helperName}
                                  </span>
                                )}
                              </div>

                              <div className="shrink-0 flex items-center gap-1.5">
                                {isCanceled ? (
                                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                                    Canceled
                                  </span>
                                ) : isDelivered ? (
                                  <>
                                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-gray-200 text-gray-700 border border-gray-300">
                                      Delivered
                                    </span>
                                    {isDisbursed ? (
                                      <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-0.5">
                                        <CheckCircle className="w-2.5 h-2.5 text-emerald-600" /> Disbursed
                                      </span>
                                    ) : (
                                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                                        Due
                                      </span>
                                    )}
                                  </>
                                ) : null}

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleExpandShopOrder(so.id);
                                  }}
                                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-200/60 transition-colors ml-0.5 cursor-pointer"
                                  title="Expand (বিস্তারিত দেখুন)"
                                  aria-label="Expand"
                                >
                                  <ChevronDown className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      // Card color coding: Solid color background with clear status borders (not soft)
                      let cardContainerStyle = 'bg-white border-2 border-emerald-500/80 shadow-md';
                      if (isDelivered) {
                        cardContainerStyle = 'bg-white border border-gray-200 shadow-xs opacity-90';
                      } else if (isCanceled) {
                        cardContainerStyle = 'bg-white border border-rose-300 shadow-xs';
                      } else if (so.status === 'PENDING' && !isStoreNonAccepting) {
                        cardContainerStyle = 'bg-white border-2 border-amber-400 shadow-md ring-2 ring-amber-100';
                      } else if (so.status === 'READY') {
                        cardContainerStyle = 'bg-white border-2 border-teal-500/80 shadow-md';
                      } else if (so.status === 'HANDOVER') {
                        cardContainerStyle = 'bg-white border-2 border-indigo-500/80 shadow-md';
                      }

                      return (
                        <div
                          key={so.id}
                          id={`shop-order-${so.id}`}
                          className={`rounded-2xl border p-3.5 sm:p-4 space-y-3 transition-all scroll-mt-24 ${cardContainerStyle} ${so.id === focusedShopOrderId ? 'ring-4 ring-emerald-400' : ''}`}
                        >
                          {/* Header: ID | Time | Timer | Status Badge */}
                          <div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
                            <div className="flex items-center space-x-2 flex-wrap text-xs">
                              <span className="font-mono text-emerald-900 font-extrabold">
                                #{so.parentOrderId.slice(-6).toUpperCase()}
                              </span>
                              <span className="text-gray-300 font-bold">•</span>
                              <span className="text-[11px] font-semibold text-gray-500">
                                {formatOrderDateTime(so.createdAt)}
                              </span>
                              {isActive && !isStoreNonAccepting && (
                                <>
                                  <span className="text-gray-300 font-bold">•</span>
                                  <OrderTimer createdAt={so.createdAt} className="text-rose-600 text-[11px] font-black" hideIcon />
                                </>
                              )}
                            </div>
                            <div className="shrink-0 flex items-center gap-1.5 flex-wrap justify-end">
                              {isCanceled ? (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                                  Canceled
                                </span>
                              ) : isDelivered ? (
                                <>
                                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-gray-200 text-gray-700 border border-gray-300">
                                    Delivered
                                  </span>
                                  {isDisbursed ? (
                                    <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-0.5">
                                      <CheckCircle className="w-2.5 h-2.5 text-emerald-600" /> Disbursed
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                                      Due
                                    </span>
                                  )}
                                </>
                              ) : so.status === 'ACCEPTED' ? (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1">
                                  <Check className="w-2.5 h-2.5 text-emerald-600" />
                                  {isStoreNonAccepting ? 'Added Cost (Paid)' : 'Confirmed'}
                                </span>
                              ) : so.status === 'READY' ? (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-300">
                                  Ready
                                </span>
                              ) : so.status === 'HANDOVER' ? (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-300">
                                  Handed Over
                                </span>
                              ) : (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 animate-pulse">
                                  Pending Action
                                </span>
                              )}
                              {isFinished && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleExpandShopOrder(so.id);
                                  }}
                                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors ml-0.5 cursor-pointer"
                                  title="Collapse (সংক্ষিপ্ত করুন)"
                                  aria-label="Collapse"
                                >
                                  <ChevronUp className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Minimalist Items Box */}
                          <div className="bg-gray-50 rounded-xl p-3 border border-gray-100 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-extrabold text-gray-500 pb-1.5 border-b border-gray-200/70">
                              <span>ITEMS</span>
                              <span className="text-[10px] text-gray-400 font-bold">
                                {parsedItems.length > 0 ? `${parsedItems.length} item${parsedItems.length > 1 ? 's' : ''}` : ''}
                              </span>
                            </div>

                            {parsedItems.length > 0 ? (
                              <div className="space-y-1 py-1">
                                {parsedItems.map((item, idx) => {
                                  const priceInfo = getShopItemPriceDisplay(item, so.price);
                                  return (
                                    <div key={idx} className="flex items-start justify-between text-xs py-1.5 border-b border-gray-100/60 last:border-b-0 gap-2">
                                      <div className="flex items-start space-x-2 min-w-0 flex-1 pr-1">
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center space-x-1.5 min-w-0 flex-wrap">
                                            {!isActive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />}
                                            <span className="font-bold text-gray-800 break-words">{item.name}</span>
                                            {item.unit && <span className="text-[10px] text-gray-500 font-medium">({item.unit})</span>}
                                          </div>
                                          {priceInfo.lineTotal <= 0 && (
                                            <div className="mt-0.5 pl-0.5">
                                              <span className="text-[9px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200/60 font-semibold inline-block">
                                                মূল্য বাকি
                                              </span>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0">
                                        {priceInfo.lineTotal > 0 && (
                                          <div className="text-right">
                                            {priceInfo.isMultiQty ? (
                                              <div className="flex items-center gap-1.5 justify-end">
                                                <span className="text-[10px] text-gray-400 font-mono">
                                                  ({priceInfo.breakdownText})
                                                </span>
                                                <span className="font-extrabold font-mono text-gray-900 text-xs">
                                                  ৳{priceInfo.lineTotal}
                                                </span>
                                              </div>
                                            ) : (
                                              <span className="font-extrabold font-mono text-gray-900 text-xs">
                                                ৳{priceInfo.lineTotal}
                                              </span>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <p className="text-xs text-gray-800 font-medium whitespace-pre-wrap py-1">
                                {itemsText || so.requestText}
                              </p>
                            )}

                            {/* Total amount on the bottom right side */}
                            <div className="flex items-center justify-between pt-2 border-t border-gray-200/70 text-xs">
                              <span className="text-[11px] font-bold text-gray-500">মোট মূল্য (Total)</span>
                              <div className="text-right">
                                {(() => {
                                  const exactTotal = (so.price && so.price > 0)
                                    ? so.price
                                    : parsedItems.reduce((acc, it) => {
                                      const p = parseFloat(String(it.price || '0')) || 0;
                                      const q = getItemQuantityNum({ unit: it.unit, qty: it.unit });
                                      return acc + p * q;
                                    }, 0);
                                  return <span className="text-emerald-700 font-black text-sm font-mono">৳{exactTotal}</span>;
                                })()}
                              </div>
                            </div>
                          </div>

                          {/* Helper's Note (if any) */}
                          {helperNote && (
                            <div className="p-2 rounded-xl bg-amber-50/90 border border-amber-200/80 text-xs text-amber-950 font-medium flex items-start gap-1.5">
                              <MessageSquare className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                              <p className="leading-snug break-words">
                                <span className="font-extrabold text-amber-900">Note: </span>
                                {helperNote}
                              </p>
                            </div>
                          )}

                          {/* Helper Contact Bar */}
                          <div className="flex items-center justify-between bg-gray-50/90 px-3 py-2 rounded-xl border border-gray-100 gap-2">
                            <div className="flex items-center space-x-2 min-w-0">
                              <div className="w-6 h-6 rounded-lg bg-emerald-700 text-white flex items-center justify-center font-extrabold text-[10px] shrink-0">
                                {so.helperName ? so.helperName.charAt(0).toUpperCase() : 'H'}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-gray-900 truncate">{so.helperName || helperLabel}</p>
                              </div>
                            </div>
                            {helperPhone && (
                              <div className="flex items-center space-x-1.5 shrink-0">
                                <a
                                  href={`tel:${helperPhone}`}
                                  className="py-1 px-2.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-[11px] flex items-center space-x-1 transition-all"
                                >
                                  <Phone className="w-3 h-3 text-gray-600" />
                                  <span>Call</span>
                                </a>
                                <a
                                  href={`https://wa.me/880${helperPhone.replace(/^0/, '').replace(/[^0-9]/g, '')}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="py-1 px-2.5 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white font-bold text-[11px] flex items-center space-x-1 transition-all shadow-xs"
                                >
                                  <MessageSquare className="w-3 h-3 text-white" />
                                  <span>WhatsApp</span>
                                </a>
                              </div>
                            )}
                          </div>

                          {/* Action Buttons */}
                          {isStoreNonAccepting ? (
                            /* Non-accepting store: cost was recorded by helper, store has no action */
                            !isCanceled && !isDelivered ? (
                              <div className="py-2 px-3 bg-emerald-50 rounded-xl border border-emerald-200 flex items-center gap-2">
                                <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <p className="text-[11px] font-bold text-emerald-800">
                                  {helperLabel} কর্তৃক নিয়ন্ত্রিত — কোনো অ্যাকশন প্রয়োজন নেই
                                </p>
                              </div>
                            ) : null
                          ) : so.status === 'PENDING' && !isCanceled && !isDelivered ? (
                            <div className="flex space-x-2 pt-1">
                              <button
                                onClick={() => handleConfirmStoreOrder(so.id)}
                                className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black shadow-sm transition-all active:scale-95 text-center flex items-center justify-center space-x-1.5"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>Accept (হ্যাঁ)</span>
                              </button>
                              <button
                                onClick={() => handleCancelOrderClick(so.id)}
                                className="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold transition-all active:scale-95 text-center flex items-center justify-center space-x-1.5"
                              >
                                <X className="w-3.5 h-3.5" />
                                <span>Decline (না)</span>
                              </button>
                            </div>
                          ) : ['ACCEPTED', 'PREPARING', 'READY', 'HANDOVER'].includes(so.status) && !isCanceled && !isDelivered ? (
                            <div className="p-3 bg-gray-50/90 rounded-2xl border border-gray-200/80 space-y-2.5">
                              {/* Status Switcher Buttons: Accepted, Ready, HandedOver */}
                              <div className="grid grid-cols-3 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(so.id, 'ACCEPTED')}
                                  className={`py-2 px-1.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer ${
                                    so.status === 'ACCEPTED' || so.status === 'PREPARING'
                                      ? 'bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-300'
                                      : 'bg-white text-gray-700 hover:bg-emerald-50 hover:text-emerald-700 border border-gray-200'
                                  }`}
                                >
                                  <CheckCircle className={`w-3.5 h-3.5 shrink-0 ${so.status === 'ACCEPTED' || so.status === 'PREPARING' ? 'text-white' : 'text-emerald-600'}`} />
                                  <span className="truncate">Accepted</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(so.id, 'READY')}
                                  className={`py-2 px-1.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer ${
                                    so.status === 'READY'
                                      ? 'bg-teal-600 text-white shadow-sm ring-2 ring-teal-300'
                                      : 'bg-white text-gray-700 hover:bg-teal-50 hover:text-teal-700 border border-gray-200'
                                  }`}
                                >
                                  <Package className={`w-3.5 h-3.5 shrink-0 ${so.status === 'READY' ? 'text-white' : 'text-teal-600'}`} />
                                  <span className="truncate">Ready</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(so.id, 'HANDOVER')}
                                  className={`py-2 px-1.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer ${
                                    so.status === 'HANDOVER'
                                      ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-300'
                                      : 'bg-white text-gray-700 hover:bg-indigo-50 hover:text-indigo-700 border border-gray-200'
                                  }`}
                                >
                                  <Check className={`w-3.5 h-3.5 shrink-0 ${so.status === 'HANDOVER' ? 'text-white' : 'text-indigo-600'}`} />
                                  <span className="truncate">HandedOver</span>
                                </button>
                              </div>

                              {/* Cancel Order Button placed right after status action buttons */}
                              <div className="pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => handleCancelOrderClick(so.id)}
                                  className="w-full py-1.5 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold transition-all active:scale-98 flex items-center justify-center space-x-1.5 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  <span>Cancel Order</span>
                                </button>
                              </div>
                            </div>
                          ) : isCanceled && so.note ? (
                            <div className="py-1.5 px-3 bg-rose-100/70 rounded-xl border border-rose-200 text-center">
                              <p className="text-[11px] font-bold text-rose-800">
                                Cancel Note: {so.note}
                              </p>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Pagination Controls */}
                    {filteredShopOrders.length > 0 && (
                      <PaginationControl
                        currentPage={validStorePage}
                        totalPages={totalStorePages}
                        totalItems={filteredShopOrders.length}
                        pageSize={storePageSize}
                        onPageChange={(page) => {
                          setStoreCurrentPage(page);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        onPageSizeChange={(newSize) => {
                          setStorePageSize(newSize);
                          setStoreCurrentPage(1);
                        }}
                        pageSizeOptions={[10, 20, 30, 50]}
                        colorScheme="emerald"
                        className="rounded-2xl border border-gray-100 shadow-soft mt-3"
                      />
                    )}

                    {validStorePage >= totalStorePages && renderLoadOlderShopOrders()}
                  </div>
                )}
              </div>
            </div>
          )}




          {/* ─── MY REQUESTS TAB ──────────────────────────────────────────────── */}
          {localActiveTab === 'MY_REQUESTS' && (

            <div className="space-y-3">
              {/* Create Request Button inside My Request Tab */}
              <button
                onClick={() => {
                  if (isStoreBlocked) {
                    setShowBlockedModal(true);
                    return;
                  }
                  setShowCustomRequestModal(true);
                }}
                className="w-full flex items-center justify-between p-4 rounded-2xl bg-white border-2 border-dashed border-emerald-300 hover:border-emerald-500 hover:bg-emerald-50/50 transition-all group shadow-sm mb-1"
              >
                <div className="flex items-center space-x-3">
                  <div className="p-2 rounded-xl bg-emerald-100 group-hover:bg-emerald-200 transition-all">
                    <PlusCircle className="w-5 h-5 text-emerald-600" />
                  </div>
                  <div className="text-left">
                    <p className="text-sm font-extrabold text-gray-900">Create Request</p>
                    <p className="text-[11px] text-gray-500">কাস্টমারের মতো রিকুয়েস্ট করুন</p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-emerald-400 group-hover:text-emerald-600 group-hover:translate-x-0.5 transition-all" />
              </button>

              {/* My Requests Filters Bar */}
              <div className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm flex flex-wrap gap-2 items-center justify-between text-xs mb-3">
                <div className="flex flex-wrap gap-1.5">
                  {/* Date Filter */}
                  <div className="flex items-center space-x-1 bg-gray-50 px-2.5 py-1.5 rounded-xl border border-gray-200">
                    <Calendar className="w-3 h-3 text-emerald-600" />
                    <select
                      value={myReqDateFilter}
                      onChange={(e) => setMyReqDateFilter(e.target.value as any)}
                      className="bg-transparent font-bold text-gray-700 outline-none text-[11px]"
                    >
                      <option value="ALL">All Time</option>
                      <option value="TODAY">Today</option>
                      <option value="LAST_7_DAYS">Last 7 Days</option>
                      <option value="THIS_MONTH">This Month</option>
                    </select>
                  </div>

                  {/* Status Filter */}
                  <div className="flex items-center space-x-1 bg-gray-50 px-2.5 py-1.5 rounded-xl border border-gray-200">
                    <Filter className="w-3 h-3 text-emerald-600" />
                    <select
                      value={myReqStatusFilter}
                      onChange={(e) => setMyReqStatusFilter(e.target.value)}
                      className="bg-transparent font-bold text-gray-700 outline-none text-[11px]"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="PENDING">Pending</option>
                      <option value="ACCEPTED">Accepted</option>
                      <option value="ON_THE_WAY">On The Way</option>
                      <option value="DELIVERED">Delivered</option>
                      <option value="CANCELED">Canceled</option>
                    </select>
                  </div>
                </div>

                {/* Sort Toggle */}
                <button
                  onClick={() => setMyReqSortOrder(prev => prev === 'NEWEST' ? 'OLDEST' : 'NEWEST')}
                  className="flex items-center space-x-1 bg-gray-50 px-2.5 py-1.5 rounded-xl border border-gray-200 font-bold text-gray-700"
                >
                  <ArrowUpDown className="w-3 h-3 text-emerald-600" />
                  <span>{myReqSortOrder === 'NEWEST' ? 'Newest' : 'Oldest'}</span>
                </button>
              </div>

              {filteredMyRequests.length === 0 ? (
                <div className="py-14 bg-white rounded-3xl border border-gray-100 text-center p-6 shadow-soft">
                  <ShoppingBag className="w-10 h-10 text-gray-300 mx-auto mb-3" />
                  <h4 className="font-bold text-gray-900 text-sm mb-1">কোনো রিকুয়েস্ট নেই</h4>
                  <p className="text-xs text-gray-500 mb-4">উপরের "Create Request" বাটনে ক্লিক করে রিকুয়েস্ট করুন।</p>
                  <button
                    onClick={() => {
                      if (isStoreBlocked) {
                        setShowBlockedModal(true);
                        return;
                      }
                      setShowCustomRequestModal(true);
                    }}
                    className="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-emerald-50 text-emerald-700 font-bold text-xs hover:bg-emerald-100 transition-all border border-emerald-200"
                  >
                    <PlusCircle className="w-4 h-4 text-emerald-600" />
                    <span>Create Request</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMyRequests.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      onClick={() => setSelectedOrderId(order.id)}
                      customerView
                    />
                  ))}

                  {completedReqHasMore && (
                    <button
                      onClick={() => fetchCompletedRequestsPage(false)}
                      disabled={completedReqLoading}
                      className="w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold text-xs rounded-2xl transition-all text-center mt-3 disabled:opacity-50"
                    >
                      {completedReqLoading ? 'Loading...' : 'Load More'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>{/* end offline gray-out wrapper */}
      </div>
    );
  };

  return (
    <>
      {renderMainContent()}

      {/* ── Store Cancel/Rejection Custom Confirmation Modal ── */}
      {showStoreCancelModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-red-100 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200 flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-gray-100 shrink-0">
              <div>
                <h3 className="font-black text-base text-gray-900 font-sans">অর্ডার বাতিল / প্রত্যাখ্যান করুন</h3>
                <p className="text-[11px] text-gray-500 font-semibold mt-0.5">অর্ডারটি বাতিলের সঠিক কারণ উল্লেখ করুন</p>
              </div>
              <button
                onClick={() => setShowStoreCancelModal(false)}
                className="p-2 rounded-full bg-rose-50 text-rose-500 hover:text-rose-700 hover:bg-rose-100 border border-rose-200/60 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-4">
              <div className="p-3.5 rounded-2xl bg-red-50 border border-red-100 flex items-start space-x-2.5">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <p className="text-xs text-red-800 font-semibold leading-relaxed">
                  এই দোকান অর্ডারটি বাতিল করলে সংশ্লিষ্ট {helperBn('কে')} তাৎক্ষণিকভাবে নোটিফিকেশন পাঠানো হবে।
                </p>
              </div>
              <div>
                <label className="text-xs font-extrabold text-gray-700 uppercase tracking-wider block mb-2">বাতিলের কারণ *</label>
                <textarea
                  value={storeCancelReason}
                  onChange={(e) => {
                    setStoreCancelReason(e.target.value);
                    if (e.target.value.trim()) setStoreCancelError('');
                  }}
                  placeholder="যেমন: পণ্য স্টকে নেই, দোকান সাময়িকভাবে বন্ধ, ভুল অর্ডার এসেছে ইত্যাদি..."
                  className="w-full px-3.5 py-3.5 rounded-2xl border border-gray-200 text-xs font-semibold text-gray-900 outline-none focus:border-red-400 focus:ring-4 focus:ring-red-500/10 resize-none h-28"
                  required
                />
              </div>
              {storeCancelError && (
                <p className="text-[11px] text-red-600 font-bold bg-red-50 px-3 py-2 rounded-xl border border-red-100">
                  {storeCancelError}
                </p>
              )}
            </div>
            <div className="px-5 pb-5 pt-3 border-t border-gray-100 shrink-0 flex space-x-2">
              <button
                type="button"
                onClick={() => setShowStoreCancelModal(false)}
                className="flex-1 py-3.5 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                onClick={handleConfirmStoreCancel}
                className="flex-1 py-3.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs shadow-md shadow-red-600/25 transition-all"
              >
                নিশ্চিত করুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Cancel Single Product Item Custom Confirmation Modal ── */}
      {itemToCancel && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-red-100 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200 flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-gray-100 shrink-0">
              <div>
                <h3 className="font-black text-base text-gray-900 font-sans">পণ্য বাতিল নিশ্চিতকরণ</h3>
                <p className="text-[11px] text-gray-500 font-semibold mt-0.5">অর্ডার থেকে এই পণ্যটি বাদ দিতে চান?</p>
              </div>
              <button
                onClick={() => setItemToCancel(null)}
                className="p-2 rounded-full bg-gray-100 text-gray-500 hover:text-gray-700 hover:bg-gray-200 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-3.5">
              <div className="p-4 rounded-2xl bg-rose-50/80 border border-rose-200/80 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-gray-500 uppercase">পণ্যের নাম</span>
                  {itemToCancel.itemPrice !== undefined && itemToCancel.itemPrice !== null && Number(itemToCancel.itemPrice) > 0 && (
                    <span className="text-xs font-black font-mono text-emerald-700 bg-white px-2 py-0.5 rounded-lg border border-emerald-200 shadow-xs">
                      ৳{itemToCancel.itemPrice}
                    </span>
                  )}
                </div>
                <p className="font-extrabold text-sm text-gray-900 break-words">
                  {itemToCancel.itemName}
                  {itemToCancel.itemUnit && (
                    <span className="text-xs font-semibold text-gray-500 ml-1.5">
                      ({itemToCancel.itemUnit})
                    </span>
                  )}
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-start space-x-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-[11px] text-amber-900 font-semibold leading-relaxed">
                  এই পণ্যটি অর্ডার থেকে মুছে ফেলা হবে এবং অর্ডারের মোট মূল্য সমন্বয় করা হবে। {helperLabel} বা কাস্টমার রিয়েল-টাইমে আপডেট দেখতে পাবেন।
                </p>
              </div>
            </div>

            <div className="px-5 pb-5 pt-3 border-t border-gray-100 shrink-0 flex space-x-2">
              <button
                type="button"
                onClick={() => setItemToCancel(null)}
                className="flex-1 py-3 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 active:scale-95 font-bold text-xs transition-all cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                onClick={handleConfirmCancelItem}
                className="flex-1 py-3 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs shadow-md shadow-rose-600/25 active:scale-95 transition-all cursor-pointer"
              >
                পণ্যটি বাতিল করুন
              </button>
            </div>
          </div>
        </div>
      )}


      {/* ── Store New Order Alert Fullscreen Overlay with Carousel ── */}
      {alertShopOrderIds.length > 0 && (
        <StoreNewOrderAlertOverlay
          shopOrderIds={alertShopOrderIds}
          onAccept={async (soId) => {
            fallbackStore.markShopOrderViewed(soId);
            await fallbackStore.updateShopOrder(soId, (prev) => ({
              ...prev,
              status: 'ACCEPTED',
              statusHistory: [
                ...prev.statusHistory,
                {
                  status: 'ACCEPTED',
                  timestamp: new Date().toISOString(),
                  actor: user?.displayName || 'Store',
                  note: 'Store confirmed the order.',
                },
              ],
            }), 'store');

            setUnviewedShopOrderIds((prev) => {
              const updated = new Set(prev);
              updated.delete(soId);
              return updated;
            });
          }}
          onCancel={(soId) => {
            handleCancelOrderClick(soId);
            fallbackStore.markShopOrderViewed(soId);
            setUnviewedShopOrderIds((prev) => {
              const updated = new Set(prev);
              updated.delete(soId);
              return updated;
            });
          }}
          onDismissAll={() => muteShopOrders(alertShopOrderIds)}
        />
      )}

      {/* Blocked User / Store Modal */}
      {showBlockedModal && (
        <BlockedUserModal
          onClose={() => setShowBlockedModal(false)}
          targetRole="store"
        />
      )}

      {/* Custom Request Form Modal */}
      <CustomRequestModal
        isOpen={showCustomRequestModal}
        onClose={() => setShowCustomRequestModal(false)}
        storeId={storeId}
        onOrderCreated={() => {
          setShowCustomRequestModal(false);
        }}
      />
    </>
  );
};

interface StoreNewOrderAlertOverlayProps {
  /** Alerts to show, oldest first. */
  shopOrderIds: string[];
  onAccept: (soId: string) => Promise<void>;
  onCancel: (soId: string) => void;
  onDismissAll: () => void;
}

const StoreNewOrderAlertOverlay: React.FC<StoreNewOrderAlertOverlayProps> = ({
  shopOrderIds: shopOrderIdList,
  onAccept,
  onCancel,
  onDismissAll,
}) => {
  const { showConfirm } = useModal();
  const { label: helperLabel, bn: helperBn } = useHelperLabel();
  const [currentIdx, setCurrentIdx] = useState(shopOrderIdList.length - 1);
  const [processing, setProcessing] = useState(false);

  // A newly arrived order goes to the front, so the newest is always on screen.
  const prevCountRef = useRef(shopOrderIdList.length);
  useEffect(() => {
    if (shopOrderIdList.length > prevCountRef.current) setCurrentIdx(shopOrderIdList.length - 1);
    prevCountRef.current = shopOrderIdList.length;
  }, [shopOrderIdList.length]);

  const safeIdx = Math.min(currentIdx, shopOrderIdList.length - 1);
  const soId = shopOrderIdList[safeIdx];
  const shopOrder = soId ? fallbackStore.shopOrders.get(soId) : null;
  const parentOrder = shopOrder ? fallbackStore.orders.get(shopOrder.parentOrderId) : null;

  const goNext = () => setCurrentIdx((i) => Math.min(i + 1, shopOrderIdList.length - 1));
  const goPrev = () => setCurrentIdx((i) => Math.max(i - 1, 0));

  const handleAcceptClick = async () => {
    if (!shopOrder || processing) return;
    const confirmed = await showConfirm(
      'অর্ডার নিশ্চিতকরণ (Confirm Order)',
      `আপনি কি এই অর্ডারটি গ্রহণ ও নিশ্চিত (Yes) করতে চান? মোট মূল্য: ৳${shopOrder.price || 0}`,
      'হ্যাঁ (Yes)',
      'বাতিল'
    );
    if (!confirmed) return;
    setProcessing(true);
    await onAccept(shopOrder.id);
    setProcessing(false);
  };

  const handleCancelClick = () => {
    if (!shopOrder || processing) return;
    onCancel(shopOrder.id);
  };

  if (!shopOrder) return null;

  const helperPhone = parentOrder?.helperPhone || parentOrder?.customerPhone || '';
  const parsedItems = parseShopOrderItems(shopOrder);

  return (
    <div
      style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0 }}
      className="z-[9999] bg-red-950/85 backdrop-blur-md flex flex-col items-center justify-center p-4 animate-in fade-in duration-300"
    >
      {/* Pulsing glow background */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 rounded-full bg-red-500/20 animate-ping" />
      </div>

      {/* Top Header */}
      <div className="w-full max-w-sm flex items-center justify-between mb-3 relative z-10">
        <div className="flex items-center space-x-2">
          <div className="w-8 h-8 bg-red-500/30 rounded-full flex items-center justify-center animate-bounce">
            <Bell className="w-4 h-4 text-white" />
          </div>
          <span className="text-white font-black text-sm">🚨 নতুন অর্ডার এসেছে!</span>
        </div>
        <button
          onClick={onDismissAll}
          className="flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold transition-all"
        >
          <X className="w-3.5 h-3.5" />
          <span>মিউট</span>
        </button>
      </div>

      <div className="relative w-full max-w-sm flex items-center justify-center z-10">
        {/* Left Navigation Arrow */}
        {shopOrderIdList.length > 1 && (
          <button
            onClick={goPrev}
            disabled={safeIdx === 0}
            className="absolute -left-6 md:-left-16 z-20 w-11 h-11 rounded-full bg-white hover:bg-red-50 text-red-600 shadow-2xl border border-red-200 flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none transition-all hover:scale-110 active:scale-95 shrink-0"
          >
            <ArrowLeft className="w-6 h-6 stroke-[3px]" />
          </button>
        )}

        {/* Card */}
        <div className="w-full bg-white rounded-3xl shadow-2xl border-2 border-red-400 relative overflow-hidden animate-in zoom-in-95 duration-300">
          <div className="h-1.5 bg-gradient-to-r from-red-500 via-orange-400 to-red-500 animate-pulse" />

          {shopOrderIdList.length > 1 && (
            <div className="absolute top-3 right-3 bg-red-600 text-white text-[10px] font-black px-2.5 py-0.5 rounded-full shadow-md">
              {safeIdx + 1} / {shopOrderIdList.length}
            </div>
          )}

          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="bg-slate-900 text-white font-black font-mono text-[10px] px-2.5 py-0.5 rounded-md shadow-xs">
                #{shopOrder.parentOrderId.slice(-6).toUpperCase()}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black">
                {shopOrder.status}
              </span>
            </div>

            {/* Request text & Helper note */}
            {(() => {
              const { itemsText, helperNote } = extractShopOrderNoteAndItems(shopOrder);
              return (
                <div className="space-y-2">
                  <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5 space-y-2">
                    <p className="text-[10px] text-gray-500 font-extrabold uppercase tracking-wide">অর্ডার আইটেম ও মূল্য</p>
                    {parsedItems.length > 0 ? (
                      <div className="divide-y divide-gray-100">
                        {parsedItems.map((it, idx) => {
                          const priceInfo = getShopItemPriceDisplay(it, shopOrder.price);
                          return (
                            <div key={idx} className="py-1.5 flex items-center justify-between text-xs">
                              <span className="font-extrabold text-gray-800">
                                {it.name}
                                {it.unit ? <span className="ml-1 text-[10px] text-purple-600 font-bold bg-purple-50 px-1 py-0.5 rounded">({it.unit})</span> : null}
                              </span>
                              {priceInfo.lineTotal > 0 ? (
                                <div className="text-right shrink-0">
                                  {priceInfo.isMultiQty ? (
                                    <div className="flex items-center gap-1 justify-end">
                                      <span className="text-[10px] text-gray-400 font-mono">({priceInfo.breakdownText})</span>
                                      <span className="font-mono font-bold text-emerald-700">৳{priceInfo.lineTotal}</span>
                                    </div>
                                  ) : (
                                    <span className="font-mono font-bold text-emerald-700">৳{priceInfo.lineTotal}</span>
                                  )}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-900 font-bold leading-relaxed whitespace-pre-wrap">
                        {itemsText || shopOrder.requestText}
                      </p>
                    )}

                    {/* Total Cost */}
                    {(() => {
                      const exactTotal = (shopOrder.price && shopOrder.price > 0)
                        ? shopOrder.price
                        : parsedItems.reduce((acc, it) => {
                          const p = parseFloat(String(it.price || '0')) || 0;
                          const q = getItemQuantityNum({ unit: it.unit, qty: it.unit });
                          return acc + p * q;
                        }, 0);
                      return (
                        <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-green-50 px-3.5 py-3 flex items-center justify-between shadow-xs">
                          <span className="text-xs font-black text-emerald-950">মোট মূল্য (Total Amount)</span>
                          <span className="font-mono font-black text-base text-emerald-700">৳{exactTotal}</span>
                        </div>
                      );
                    })()}
                  </div>

                  {helperNote && (
                    <div className="bg-amber-50/90 border border-amber-200 rounded-2xl p-3">
                      <p className="text-[10px] text-amber-800 font-bold uppercase tracking-wide mb-0.5">{helperBn('এর')} বিশেষ নোট ({helperLabel}&apos;s Note)</p>
                      <p className="text-xs text-amber-950 font-bold leading-relaxed whitespace-pre-wrap">
                        {helperNote}
                      </p>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Helper Info with WhatsApp + Call buttons */}
            <div className="bg-gray-50 p-3 rounded-2xl border border-gray-100 space-y-2">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-extrabold text-base shadow-sm shrink-0">
                  {shopOrder.helperName ? shopOrder.helperName.charAt(0).toUpperCase() : 'H'}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] text-emerald-700 font-extrabold uppercase tracking-wide">{helperLabel} Details</p>
                  <p className="text-xs font-black text-gray-900 truncate">{shopOrder.helperName}</p>
                  {helperPhone && (
                    <p className="text-[10px] text-gray-500 font-semibold mt-0.5">{helperPhone}</p>
                  )}
                </div>
              </div>
              {helperPhone && (
                <div className="flex items-center gap-2">
                  <a
                    href={`https://wa.me/${helperPhone.replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#1ebe5d] text-white text-[11px] font-black transition-all active:scale-95 shadow-sm"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>WhatsApp</span>
                  </a>
                  <a
                    href={`tel:${helperPhone}`}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-black transition-all active:scale-95 shadow-sm"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>Call</span>
                  </a>
                </div>
              )}
            </div>

            {/* Timing */}
            <div className="flex items-center justify-between text-xs text-gray-500 font-semibold px-1">
              <span>অনুরোধের সময়:</span>
              <OrderTimer createdAt={shopOrder.createdAt} className="text-red-600 font-black text-xs" />
            </div>
          </div>

          {/* Slide navigation indicators */}
          {shopOrderIdList.length > 1 && (
            <div className="px-5 pb-2">
              <div className="flex items-center justify-between">
                <button
                  onClick={goPrev}
                  disabled={safeIdx === 0}
                  className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 disabled:opacity-30 transition-all"
                >
                  <ArrowLeft className="w-4 h-4 text-gray-700" />
                </button>
                <div className="flex items-center space-x-1.5">
                  {shopOrderIdList.map((_, i) => (
                    <button
                      key={i}
                      onClick={() => setCurrentIdx(i)}
                      className={`rounded-full transition-all ${i === safeIdx
                        ? 'w-5 h-2 bg-red-500'
                        : 'w-2 h-2 bg-gray-300 hover:bg-gray-400'
                        }`}
                    />
                  ))}
                </div>
                <button
                  onClick={goNext}
                  disabled={safeIdx === shopOrderIdList.length - 1}
                  className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 disabled:opacity-30 transition-all"
                >
                  <ArrowRight className="w-4 h-4 text-gray-700" />
                </button>
              </div>
              <p className="text-center text-[10px] text-gray-400 font-medium mt-1">
                স্লাইড করে অন্যান্য দোকান অর্ডার দেখুন
              </p>
            </div>
          )}

          {/* Action buttons: Accept & Reject */}
          <div className="px-5 pb-5 pt-2">
            <div className="flex space-x-2 w-full">
              <button
                onClick={handleAcceptClick}
                disabled={processing}
                className="flex-1 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-sm shadow-lg shadow-emerald-600/20 transition-all active:scale-[0.98] disabled:opacity-60 text-center flex items-center justify-center space-x-1.5"
              >
                <Check className="w-4 h-4" />
                <span>{processing ? 'Processing...' : 'Accept'}</span>
              </button>
              <button
                onClick={handleCancelClick}
                disabled={processing}
                className="flex-1 py-3.5 bg-rose-600 hover:bg-rose-700 text-white rounded-2xl font-black text-sm transition-all active:scale-[0.98] text-center flex items-center justify-center space-x-1.5 shadow-lg shadow-rose-600/20"
              >
                <X className="w-4 h-4" />
                <span>Reject</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Navigation Arrow */}
        {shopOrderIdList.length > 1 && (
          <button
            onClick={goNext}
            disabled={safeIdx === shopOrderIdList.length - 1}
            className="absolute -right-6 md:-right-16 z-20 w-11 h-11 rounded-full bg-white hover:bg-red-50 text-red-600 shadow-2xl border border-red-200 flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none transition-all hover:scale-110 active:scale-95 shrink-0"
          >
            <ArrowRight className="w-6 h-6 stroke-[3px]" />
          </button>
        )}
      </div>

      <p className="mt-4 text-white/70 text-[11px] font-medium text-center relative z-10">
        {shopOrderIdList.length > 1
          ? `${shopOrderIdList.length}টি দোকান অর্ডার আপনার অনুমোদনের অপেক্ষায়`
          : `কাস্টমার/${helperBn('এর')} রিকুয়েস্ট চেক করে নিশ্চিত করুন`}
      </p>
    </div>
  );
};

