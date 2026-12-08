'use client';

import React, { useEffect, useState, useMemo } from 'react';
import { Order, OrderItem, OrderStatus, OrderEditChange, OrderEditHistoryItem, ShopOrder, Shop } from '@/types';
import { fallbackStore, db } from '@/lib/firebase';
import { collection, doc, query, where } from 'firebase/firestore';
import { onSnapshot, getDocs } from '@/lib/firestoreMetered';
import { useAuth } from '@/context/AuthContext';
import {
  ArrowLeft, CheckCircle2, Clock, MapPin, Phone, XCircle,
  UserCheck, MessageSquare, Package, Truck, Navigation,
  AlertTriangle, Check, ChevronRight, Edit2, X, ChevronDown,
  Star, Sparkles, FileText, ShieldCheck, DollarSign, Trash2, Plus,
  Store, AlertCircle, UserX, Copy, CreditCard, Wallet, ChevronLeft, Landmark,
} from 'lucide-react';
import { DEFAULT_SERVICES, getServiceDescriptionHint, calculateEstimatedFee, calculateCustomStoreFee, resolveBaseDeliveryFee, resolveOrderDistanceKm, roundWeightKg } from '@/lib/pricing';
import { ServiceIcon } from './ServiceIcon';
import { getStatusBadgeInfo } from './OrderCard';
import { formatPlacedDateTime } from '@/lib/timeUtils';
import { OrderFeedbackModal } from './OrderFeedbackModal';
import { EditOrderDetailsModal } from './EditOrderDetailsModal';
import { CustomerOrderItemModal } from './CustomerOrderItemModal';
import { formatItemQuantityUnit, calculateOrderProductCost, getItemUnitPrice } from '@/lib/itemUtils';
import { formatScheduledTime, removeScheduledOrder } from '@/utils/scheduledOrders';
import { useHelperLabel } from '@/hooks/useHelperLabel';

// ── Payment Brand Logos (Crisp, High-DPI Vectors) ──
export const BkashLogo: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <div className={`relative flex items-center justify-center shrink-0 rounded-2xl overflow-hidden bg-[#E2136E] shadow-sm select-none ${className}`}>
    <svg viewBox="0 0 100 100" className="w-[72%] h-[72%]" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M54 12L88 48L54 55L54 12Z" fill="#FFFFFF" fillOpacity="0.95" />
      <path d="M54 12L16 43L54 55L54 12Z" fill="#FFFFFF" fillOpacity="0.80" />
      <path d="M16 43L8 78L38 66L16 43Z" fill="#FFFFFF" fillOpacity="0.90" />
      <path d="M38 66L54 90L54 55L38 66Z" fill="#FFFFFF" fillOpacity="0.75" />
      <path d="M54 55L82 82L88 48L54 55Z" fill="#FFFFFF" fillOpacity="0.88" />
    </svg>
  </div>
);

export const NagadLogo: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <div className={`relative flex items-center justify-center shrink-0 rounded-2xl overflow-hidden bg-gradient-to-br from-[#F97316] via-[#EA580C] to-[#DC2626] shadow-sm select-none ${className}`}>
    <svg viewBox="0 0 100 100" className="w-[72%] h-[72%]" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="nagadFlameGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="50%" stopColor="#FEF08A" />
          <stop offset="100%" stopColor="#FFFFFF" />
        </linearGradient>
      </defs>
      <path
        d="M50 12C53 23 46 32 40 39C34 46 30 55 34 64C38 73 47 80 58 80C70 80 80 70 80 57C80 43 70 32 61 25C61 32 57 39 52 43C50 36 52 21 50 12Z"
        fill="url(#nagadFlameGrad)"
      />
      <circle cx="58" cy="57" r="7.5" fill="#DC2626" />
    </svg>
  </div>
);

export const BankLogo: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <div className={`relative flex items-center justify-center shrink-0 rounded-2xl overflow-hidden bg-gradient-to-br from-blue-700 via-indigo-700 to-blue-900 shadow-sm text-white select-none ${className}`}>
    <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 21h18" />
      <path d="M3 10h18" />
      <path d="M5 6l7-3 7 3" />
      <path d="M4 10v11" />
      <path d="M20 10v11" />
      <path d="M8 14v4" />
      <path d="M12 14v4" />
      <path d="M16 14v4" />
    </svg>
  </div>
);

export const DirectPayLogo: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <div className={`relative flex items-center justify-center shrink-0 rounded-2xl overflow-hidden bg-gradient-to-br from-emerald-600 to-teal-700 shadow-sm text-white select-none ${className}`}>
    <Wallet className="w-5 h-5" />
  </div>
);

interface OrderDetailsViewProps {
  orderId: string;
  onBack: () => void;
}

export const OrderDetailsView: React.FC<OrderDetailsViewProps> = ({ orderId, onBack }) => {
  const { user } = useAuth();
  const { label: helperLabel, lower: helperLower } = useHelperLabel();

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('order-details-visibility', { detail: { delta: 1 } }));
    return () => {
      window.dispatchEvent(new CustomEvent('order-details-visibility', { detail: { delta: -1 } }));
    };
  }, []);
  const [order, setOrder] = useState<Order | null>(() => {
    const cached = fallbackStore.orders.get(orderId);
    return cached ? fallbackStore.resolveOrderLocations({ ...cached }) : null;
  });
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(() => !fallbackStore.orders.get(orderId));
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  // Whether to show the "Admin Accepted" reassurance banner (customer-only, PENDING + no helper + N minutes passed)
  const [showAdminAccepted, setShowAdminAccepted] = useState(false);
  const calculationSummaryRef = React.useRef<HTMLDivElement>(null);

  const scrollToCalculationSummary = () => {
    calculationSummaryRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // Edit modal state
  const [showEditModal, setShowEditModal] = useState(false);

  // Edit history accordion (collapsed by default)
  const [showEditHistory, setShowEditHistory] = useState(false);

  // Cancellation modal state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState('');

  // Item details modal state (customer can click an item to see cost, store name & phone numbers)
  const [selectedItemForModal, setSelectedItemForModal] = useState<OrderItem | null>(null);

  // Pay Now flow state (customer paying helper)
  const [showPayModal, setShowPayModal] = useState(false);
  const [payStep, setPayStep] = useState<'SELECT_METHOD' | 'DETAILS_TXID'>('SELECT_METHOD');
  const [selectedPayMethod, setSelectedPayMethod] = useState<'bKash' | 'Nagad' | 'Bank' | 'Direct'>('bKash');
  const [payTxId, setPayTxId] = useState('');
  const [payTxError, setPayTxError] = useState('');
  const [isSubmittingPay, setIsSubmittingPay] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);



  useEffect(() => {
    let isCancelled = false;
    const syncOrder = () => {
      const current = fallbackStore.orders.get(orderId);
      if (current) {
        setOrder(fallbackStore.resolveOrderLocations({ ...current }));
        setIsInitialLoading(false);
      }
    };
    syncOrder();
    const unsub = fallbackStore.subscribe(syncOrder);

    // If not in cache, actively trigger fallback getOrder
    if (!fallbackStore.orders.get(orderId)) {
      fallbackStore.getOrder(orderId).then((ord) => {
        if (!isCancelled) {
          if (ord) setOrder(fallbackStore.resolveOrderLocations({ ...ord }));
          setIsInitialLoading(false);
        }
      }).catch(() => {
        if (!isCancelled) setIsInitialLoading(false);
      });
    }

    // Direct realtime document listener for immediate status update (e.g. Delivered by Helper/Admin)
    let unsubDoc: (() => void) | undefined;
    if (orderId && db) {
      try {
        unsubDoc = onSnapshot(
          doc(db, 'orders', orderId),
          (docSnap) => {
            if (isCancelled) return;
            setIsInitialLoading(false);
            if (docSnap.exists()) {
              const updated = docSnap.data() as Order;
              if (updated && updated.id) {
                const resolved = fallbackStore.resolveOrderLocations(updated);
                fallbackStore.orders.set(orderId, resolved);
                setOrder({ ...resolved });
              }
            } else {
              setOrder(null);
            }
          },
          (err) => {
            console.warn('[OrderDetailsView] live order doc listener note:', err);
            if (!isCancelled) setIsInitialLoading(false);
          }
        );
      } catch (e) {
        console.warn('[OrderDetailsView] live order doc listener setup error:', e);
        if (!isCancelled) setIsInitialLoading(false);
      }
    }

    return () => {
      isCancelled = true;
      unsub();
      if (unsubDoc) unsubDoc();
    };
  }, [orderId]);

  // Products the items take their photos from: only their shops', for the
  // roles that do not hold every product (see loadProductsForItems).
  const itemShopIds = (order?.items || []).map((it) => it.storeId || '').join(',');
  useEffect(() => {
    fallbackStore.loadProductsForItems(order?.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemShopIds]);

  const [shopOrders, setShopOrders] = useState<ShopOrder[]>([]);

  useEffect(() => {
    setShopOrders(fallbackStore.getShopOrdersForOrder(orderId));
    const sync = () => setShopOrders(fallbackStore.getShopOrdersForOrder(orderId));
    const unsubStore = fallbackStore.subscribe(sync);

    // Preload shops if not yet cached (products: see the effect below)
    if (fallbackStore.shops.size === 0 && db) {
      getDocs(collection(db, 'shops'))
        .then((snap) => {
          snap.forEach((docSnap) => {
            fallbackStore.shops.set(docSnap.id, docSnap.data() as Shop);
          });
          setShopOrders(fallbackStore.getShopOrdersForOrder(orderId));
        })
        .catch((e) => console.warn('[OrderDetailsView] load shops note:', e));
    }

    let unsubFirestore: (() => void) | undefined;
    if (orderId && db) {
      try {
        const q = query(collection(db, 'shopOrders'), where('parentOrderId', '==', orderId));
        unsubFirestore = onSnapshot(
          q,
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                fallbackStore.shopOrders.delete(change.doc.id);
              } else {
                const so = change.doc.data() as ShopOrder;
                fallbackStore.shopOrders.set(so.id, so);
              }
            });
            setShopOrders(fallbackStore.getShopOrdersForOrder(orderId));
          },
          (err) => console.warn('[Firestore] ShopOrders realtime sync note:', err)
        );
      } catch (e) {
        console.warn('[Firestore] ShopOrders listener setup error:', e);
      }
      fallbackStore.fetchShopOrdersForOrder(orderId, order?.helperId, order?.helperName);
    }

    return () => {
      unsubStore();
      if (unsubFirestore) unsubFirestore();
    };
  }, [orderId, order?.helperId, order?.helperName]);

  const validShopOrders = shopOrders.filter(so => (!orderId || so.parentOrderId === orderId) && so.status !== 'CANCELED' && (so.status as string) !== 'CANCELLED');
  const resolvedDistInfo = resolveOrderDistanceKm(order, validShopOrders, fallbackStore.shops);
  const rawDistanceKm = resolvedDistInfo.rawDistanceKm;
  const distanceKm = resolvedDistInfo.distanceKm;
  const rawWeightKg = Number(order?.weightKg) || 0;
  const weightKg = roundWeightKg(rawWeightKg);
  const effectiveProductCost = order ? calculateOrderProductCost(order, validShopOrders) : 0;
  const customStoreEnabled = fallbackStore.pricingSettings?.customStorePricingEnabled !== false;
  const customStorePricing = calculateCustomStoreFee(order, validShopOrders, fallbackStore.pricingSettings, fallbackStore.shops);
  const effectiveCustomStoreFee = customStoreEnabled
    ? (customStorePricing.totalFee > 0 ? customStorePricing.totalFee : (order?.customStoreFee || 0))
    : 0;
  const effectiveCustomStoreCount = customStoreEnabled
    ? (customStorePricing.count > 0 ? customStorePricing.count : (effectiveCustomStoreFee > 0 ? Math.max(1, Math.round(effectiveCustomStoreFee / (customStorePricing.unitFee || 15))) : 0))
    : 0;
  const unpricedItems = useMemo(() => {
    if (!order?.items) return [];
    return order.items.filter((it) => {
      const p = getItemUnitPrice(it, validShopOrders, orderId);
      return p === undefined || p <= 0;
    });
  }, [order?.items, validShopOrders, orderId]);

  const estdPricing = order ? calculateEstimatedFee({
    distanceKm,
    weightKg,
    isReturnRequested: !!order.needReturnItems || !!order.needDeliveryBack,
    productPrice: effectiveProductCost,
    customStoreItemCount: effectiveCustomStoreCount,
  }, fallbackStore.pricingSettings) : null;

  // Auto-sync productCost in the database if item prices or quantities updated
  useEffect(() => {
    if (!order?.id || effectiveProductCost <= 0) return;
    const hasOnlyOwnShopOrders = validShopOrders.every((so) => so.parentOrderId === order.id);
    if (!hasOnlyOwnShopOrders) return;
    if (order.productCost !== effectiveProductCost) {
      fallbackStore.updateOrder(order.id, (o) => ({
        ...o,
        productCost: effectiveProductCost,
      }));
    }
  }, [order?.id, order?.productCost, effectiveProductCost, validShopOrders]);

  // Timer: check every 30s if the customer should see "Admin Accepted" banner.
  // For blocked user orders: after 5 minutes of placing order, always show "No available Helper found"
  const [isBlocked5MinsPassed, setIsBlocked5MinsPassed] = useState<boolean>(() => {
    const current = fallbackStore.orders.get(orderId);
    if (!current?.isBlockedUserOrder || !current?.createdAt) return false;
    return (Date.now() - new Date(current.createdAt).getTime()) >= 5 * 60 * 1000;
  });

  useEffect(() => {
    const checkBlockedStatus = () => {
      const current = fallbackStore.orders.get(orderId);
      if (!current?.isBlockedUserOrder || !current?.createdAt) {
        setIsBlocked5MinsPassed(false);
        return;
      }
      const passed = (Date.now() - new Date(current.createdAt).getTime()) >= 5 * 60 * 1000;
      setIsBlocked5MinsPassed(passed);
    };
    checkBlockedStatus();
    const interval = setInterval(checkBlockedStatus, 10000);
    return () => clearInterval(interval);
  }, [orderId, order?.createdAt, order?.isBlockedUserOrder]);

  // Also re-checked the moment the order changes: a helper accepting it used to
  // leave "Admin finding helper for you..." up until the next tick.
  useEffect(() => {
    const checkAdminAccepted = () => {
      const current = fallbackStore.orders.get(orderId);
      if (!current || current.helperId || current.status !== 'PENDING' || current.isBlockedUserOrder) {
        setShowAdminAccepted(false);
        return;
      }
      const delayMins = fallbackStore.pricingSettings.adminAcceptedDelayMinutes ?? 5;
      if (delayMins === 0) { setShowAdminAccepted(false); return; }
      const minutesPending = (Date.now() - new Date(current.createdAt).getTime()) / 60000;
      setShowAdminAccepted(minutesPending >= delayMins);
    };
    checkAdminAccepted(); // run immediately
    const interval = setInterval(checkAdminAccepted, 30000);
    return () => clearInterval(interval);
  }, [orderId, order?.status, order?.helperId, order?.isBlockedUserOrder]);

  // If user is not logged in or logs out, automatically close all modals and exit details view
  useEffect(() => {
    if (!user) {
      setShowEditModal(false);
      setShowCancelModal(false);
      setShowFeedbackModal(false);
      onBack();
    }
  }, [user, onBack]);

  if (!user) {
    return null;
  }

  if (isInitialLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-4 p-8 text-center bg-white rounded-3xl border border-gray-100 shadow-sm my-4">
        <div className="w-10 h-10 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
        <h3 className="font-extrabold text-gray-700 text-base">অর্ডারের বিবরণ লোড করা হচ্ছে...</h3>
        <p className="text-xs text-gray-400">অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন</p>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="p-8 text-center text-gray-500">
        <p>Order not found.</p>
        <button onClick={onBack} className="mt-4 px-4 py-2 bg-emerald-600 text-white rounded-xl">Back</button>
      </div>
    );
  }

  const isOwnerCustomer = Boolean(user && order && user.uid === order.customerId);
  const isAdminUser = Boolean(user && (user.isAdmin || user.role === 'admin' || user.email?.toLowerCase().includes('admin') || user.email === 'ajnasim72@gmail.com' || user.email === 'contact.jamanot@gmail.com'));
  const isAssignedHelper = Boolean(user && order && order.helperId && user.uid === order.helperId);
  const isPendingHelper = Boolean(user && order && !order.helperId && (user.isHelper || user.role === 'helper'));

  // If logged in as customer/helper but not owner/assigned/admin, disallow view
  if (!isOwnerCustomer && !isAdminUser && !isAssignedHelper && !isPendingHelper) {
    return (
      <div className="max-w-xl mx-auto px-4 py-8 space-y-6">
        <button
          onClick={onBack}
          className="flex items-center space-x-2 text-gray-600 hover:text-gray-900 transition-colors py-2 font-bold text-sm"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>ফিরে যান (Back)</span>
        </button>

        <div className="flex flex-col items-center justify-center min-h-[50vh] space-y-4 p-8 text-center bg-white rounded-3xl border border-amber-100 shadow-sm my-4">
          <div className="w-16 h-16 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center shadow-inner">
            <ShieldCheck className="w-10 h-10" />
          </div>
          <h3 className="font-extrabold text-gray-900 text-lg">অ্যাক্সেস অনুমোদিত নয় (Access Denied)</h3>
          <p className="text-sm text-gray-500 max-w-xs leading-relaxed">
            আপনি এই অর্ডারের বিবরণ দেখার জন্য অনুমোদিত নন।
          </p>
          <button
            onClick={onBack}
            className="mt-4 px-6 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold shadow-md transition-all active:scale-95"
          >
            হোমে ফিরে যান
          </button>
        </div>
      </div>
    );
  }

  const isCanceled =
    (order.status as string) === 'CANCELED' ||
    (order.status as string) === 'CANCELLED' ||
    order.cancellationRequest?.status === 'APPROVED';

  const badge = isCanceled
    ? { label: 'Cancelled', color: 'bg-red-100 text-red-700 border-red-200', icon: XCircle }
    : getStatusBadgeInfo(order.status);
  const BadgeIcon = badge.icon;

  // Helper contact info
  const helperInfo = order.helperId ? fallbackStore.users.get(order.helperId) : null;
  const helperAppEntry = order.helperId
    ? Array.from(fallbackStore.helperApplications.values()).find((a) => a.userId === order.helperId && a.status === 'APPROVED')
    : null;
  const helperName = helperInfo?.displayName || helperAppEntry?.legalName || order.helperName || `Your ${helperLabel}`;
  const helperPhone = helperInfo?.alternativePhone || helperInfo?.phoneNumber || helperAppEntry?.whatsapp || order.helperPhone || null;

  const getWhatsAppUrl = (phone: string) => {
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const formatted = cleanPhone.startsWith('0') ? `880${cleanPhone.slice(1)}` : cleanPhone;
    return `https://wa.me/${formatted}`;
  };

  const isHelperAssigned = Boolean(order.helperId || order.helperName);

  // Simplified progress steps
  const steps: { status: OrderStatus; label: string; icon: React.ElementType; desc: string }[] = [
    {
      status: 'PENDING',
      label: order.status === 'SCHEDULED' ? 'Scheduled' : 'Order Placed',
      icon: order.status === 'SCHEDULED' ? Clock : Check,
      desc: order.status === 'SCHEDULED'
        ? `Will activate at ${formatScheduledTime(order.scheduledAt)}`
        : 'Order Placed Successfully',
    },
    {
      status: 'ACCEPTED',
      label: order.isBlockedUserOrder && isBlocked5MinsPassed
        ? `No ${helperLabel}`
        : showAdminAccepted
          ? 'Admin Accepted'
          : `${helperLabel} Assigned`,
      icon: order.isBlockedUserOrder && isBlocked5MinsPassed ? UserX : UserCheck,
      desc: order.isBlockedUserOrder && isBlocked5MinsPassed
        ? `No available ${helperLabel} found`
        : showAdminAccepted
          ? `Admin finding ${helperLower} for you...`
          : `${helperLabel} is heading to pickup`,
    },
    { status: 'PURCHASED_EXECUTED', label: 'Processing', icon: Package, desc: 'Items collected from shop' },
    { status: 'ON_THE_WAY', label: 'On The Way', icon: Truck, desc: 'Coming to your location' },
    { status: 'ARRIVED', label: 'Arrived', icon: Navigation, desc: `${helperLabel} is at your door` },
    { status: 'DELIVERED', label: 'Delivered!', icon: CheckCircle2, desc: 'All done. Enjoy!' },
  ];

  const getStepState = (stepStatus: OrderStatus) => {
    if (isCanceled) return 'CANCELED';

    // When admin accepted (but order status is still PENDING without helper assigned), step ACCEPTED is active current step
    if (showAdminAccepted && order.status === 'PENDING') {
      if (stepStatus === 'PENDING') return 'COMPLETED';
      if (stepStatus === 'ACCEPTED') return 'CURRENT';
      return 'UPCOMING';
    }

    const orderIndex = steps.findIndex((s) => s.status === order.status);
    const stepIndex = steps.findIndex((s) => s.status === stepStatus);
    if (stepIndex < orderIndex) return 'COMPLETED';
    if (stepIndex === orderIndex) return 'CURRENT';
    return 'UPCOMING';
  };

  const handleCancelOrder = () => {
    if (!canCancel) return;
    setCancelReason('');
    setCancelError('');
    setShowCancelModal(true);
  };

  const handleConfirmCancel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelReason.trim()) {
      setCancelError('অর্ডারটি বাতিল করার কারণ অনুগ্রহ করে উল্লেখ করুন।');
      return;
    }
    const reasonText = cancelReason.trim();
    const cancelHistoryEntry = {
      id: `sh-${Date.now()}`,
      status: 'CANCELED' as const,
      timestamp: new Date().toISOString(),
      actor: user?.role === 'store' || user?.isStoreApproved ? 'Store' : 'Customer',
      note: `Cancelled. Reason: ${reasonText}`,
    };

    // Optimistically update view state immediately
    setOrder((prev) =>
      prev
        ? {
          ...prev,
          status: 'CANCELED',
          cancelledAt: new Date().toISOString(),
          cancellationRequest: {
            requestedBy: 'customer',
            reason: reasonText,
            status: 'APPROVED',
            createdAt: new Date().toISOString(),
          },
          statusHistory: [...(prev.statusHistory || []), cancelHistoryEntry],
        }
        : null
    );

    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      status: 'CANCELED',
      cancelledAt: new Date().toISOString(),
      cancellationRequest: {
        requestedBy: 'customer',
        reason: reasonText,
        status: 'APPROVED',
        createdAt: new Date().toISOString(),
      },
      statusHistory: [
        ...(o.statusHistory || []),
        cancelHistoryEntry,
      ],
    }));
    removeScheduledOrder(order.id);
    setShowCancelModal(false);
  };

  // Open edit modal
  const openEditModal = () => {
    if (!canEdit) return;
    if (
      order.status === 'PURCHASED_EXECUTED' ||
      order.status === 'ON_THE_WAY' ||
      order.status === 'ARRIVED' ||
      order.status === 'DELIVERED' ||
      (order.status as string) === 'CANCELED' ||
      (order.status as string) === 'CANCELLED'
    )
      return;
    setShowEditModal(true);
  };

  const canCancel = Boolean(
    user &&
    (order.status === 'PENDING' || order.status === 'ACCEPTED' || order.status === 'SCHEDULED') &&
    user.uid === order.customerId &&
    !isCanceled
  );
  const canEdit = Boolean(
    user &&
    (isOwnerCustomer || isAdminUser) &&
    order.status !== 'PURCHASED_EXECUTED' &&
    order.status !== 'ON_THE_WAY' &&
    order.status !== 'ARRIVED' &&
    order.status !== 'DELIVERED' &&
    !isCanceled
  );
  const isDelivered = order.status === 'DELIVERED';
  const isArrivedOrDelivered = order.status === 'ARRIVED' || order.status === 'DELIVERED';

  const feeMaxLimit = fallbackStore.pricingSettings.feeCalculatorMaxLimit ?? 70;
  const computedDeliverySubtotal = estdPricing
    ? Math.max(estdPricing.distanceFee + estdPricing.weightFee, estdPricing.minFee) + effectiveCustomStoreFee
    : 0;
  const effectiveProcessingFee = ((fallbackStore.pricingSettings.feeCalculatorProcessingFee ?? 0) > 0 && estdPricing) ? estdPricing.processingFee : (order?.processingFee || 0);
  const effectiveReturnFee = (estdPricing && estdPricing.returnFee > 0) ? estdPricing.returnFee : 0;
  const isManualFeeOverride = order?.feeAdjustment?.status === 'APPROVED' && typeof order?.deliveryFee === 'number';
  const calculatedDeliveryFee = resolveBaseDeliveryFee(order, computedDeliverySubtotal, effectiveProcessingFee, effectiveReturnFee);
  const totalDeliveryFeeForLimit = order.isFreeDelivery ? 0 : (calculatedDeliveryFee + effectiveProcessingFee + effectiveReturnFee);
  const isDeliveryFeePendingConfirmation = !order.isFreeDelivery && feeMaxLimit > 0 && totalDeliveryFeeForLimit > feeMaxLimit && !order.exceededFeeConfirmed;
  const effectiveDeliveryFee = isDeliveryFeePendingConfirmation ? 0 : calculatedDeliveryFee;
  const effectiveDuePayment = order.appliedDuePayment?.amount || 0;
  const grandTotalPayable = effectiveProductCost + effectiveDeliveryFee + effectiveProcessingFee + effectiveReturnFee + effectiveDuePayment;

  const isCompletedOrder = Boolean(
    order.status === 'DELIVERED' ||
    (order.status as string) === 'COMPLETED'
  );
  const isCanceledOrder = Boolean(
    isCanceled ||
    (order.status as string) === 'CANCELED' ||
    (order.status as string) === 'CANCELLED'
  );

  const isProcessingOrActive = Boolean(
    order.status === 'PURCHASED_EXECUTED' ||
    order.status === 'ON_THE_WAY' ||
    order.status === 'ARRIVED'
  );
  const canShowPayNowButton = Boolean(
    isOwnerCustomer &&
    !order.customerPayment?.transactionId &&
    !order.isPaid &&
    !isCanceledOrder &&
    !isCompletedOrder &&
    isProcessingOrActive
  );

  // Helper payment accounts & methods
  const helperBkashNumber = helperInfo?.bkashNumber || helperAppEntry?.bkashNumber || '';
  const helperBkashType = helperInfo?.bkashType || helperAppEntry?.bkashType || 'Personal';
  const helperNagadNumber = helperInfo?.nagadNumber || helperAppEntry?.nagadNumber || '';
  const helperNagadType = helperInfo?.nagadType || helperAppEntry?.nagadType || 'Personal';
  const helperBankName = helperInfo?.bankName || helperAppEntry?.bankName || '';
  const helperBankAccountName = helperInfo?.bankAccountName || helperAppEntry?.bankAccountName || '';
  const helperBankAccountNumber = helperInfo?.bankAccountNumber || helperAppEntry?.bankAccountNumber || '';
  const helperBankBranch = helperInfo?.bankBranch || helperAppEntry?.bankBranch || '';
  const helperBankRouting = helperInfo?.bankRouting || helperAppEntry?.bankRouting || '';

  const hasHelperBkash = Boolean(helperBkashNumber && helperBkashNumber.trim());
  const hasHelperNagad = Boolean(helperNagadNumber && helperNagadNumber.trim());
  const hasHelperBank = Boolean(helperBankAccountNumber && helperBankAccountNumber.trim());
  const hasAnyHelperPaymentMethod = hasHelperBkash || hasHelperNagad || hasHelperBank;

  const openPayNowModal = () => {
    if (order?.customerPayment?.transactionId) {
      setPayTxId(order.customerPayment.transactionId);
      if (order.customerPayment.method) {
        setSelectedPayMethod(order.customerPayment.method as any);
      }
    } else {
      setPayTxId('');
    }
    setPayTxError('');
    // Always show available options list first (Step 1)
    setPayStep('SELECT_METHOD');
    setShowPayModal(true);
  };

  const handleCopy = (text: string, key: string) => {
    if (!text) return;
    try {
      navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch (e) {
      console.warn('Clipboard copy failed:', e);
    }
  };

  const handleConfirmPaymentDone = async () => {
    if (!order) return;
    const cleanTxId = payTxId.trim();
    if (!cleanTxId) {
      setPayTxError('Please enter the Transaction ID (TxID)');
      return;
    }

    setIsSubmittingPay(true);
    setPayTxError('');

    try {
      let detailsSummary = '';
      if (selectedPayMethod === 'bKash') {
        detailsSummary = `bKash (${helperBkashType}): ${helperBkashNumber}`;
      } else if (selectedPayMethod === 'Nagad') {
        detailsSummary = `Nagad (${helperNagadType}): ${helperNagadNumber}`;
      } else if (selectedPayMethod === 'Bank') {
        detailsSummary = `${helperBankName} | A/C: ${helperBankAccountNumber} (${helperBankAccountName})`;
      } else {
        detailsSummary = `Direct / Contact: ${helperPhone || helperLabel}`;
      }

      const nowIso = new Date().toISOString();
      const paymentData = {
        method: selectedPayMethod,
        amount: grandTotalPayable,
        transactionId: cleanTxId,
        paidAt: nowIso,
        accountDetails: detailsSummary,
        status: 'SUBMITTED' as const,
      };

      await fallbackStore.updateOrder(order.id, (o) => ({
        ...o,
        customerPayment: paymentData,
        isPaid: true,
        paidAt: nowIso,
      }));

      setOrder((prev) => prev ? {
        ...prev,
        customerPayment: paymentData,
        isPaid: true,
        paidAt: nowIso,
      } : null);

      if (order.helperId) {
        fallbackStore.addNotification({
          id: `notif-${Date.now()}-pay-${order.id}`,
          userId: order.helperId,
          title: 'Customer Payment Submitted',
          body: `Customer submitted payment of ৳${grandTotalPayable} via ${selectedPayMethod} for Order #${order.id}. TxID: ${cleanTxId}`,
          orderId: order.id,
          read: false,
          createdAt: nowIso,
        });
      }

      setShowPayModal(false);
    } catch (err: any) {
      console.error('Failed to submit customer payment:', err);
      setPayTxError('Failed to record payment. Please try again.');
    } finally {
      setIsSubmittingPay(false);
    }
  };

  return (
    <div
      className={`w-full bg-gray-50 min-h-screen ${canShowPayNowButton ? 'pb-36' : 'pb-10'} animate-in fade-in duration-200`}
      style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 4.75rem)' }}
    >

      {/* Fixed Top Bar */}
      <div className="fixed top-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-b border-gray-100 pt-safe shadow-xs">
        <div className="max-w-[480px] mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <button
            onClick={onBack}
            className="p-2 rounded-2xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors flex items-center space-x-1 shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
            <span className="text-xs font-bold">Back</span>
          </button>
          <span className="font-extrabold text-sm text-gray-800 truncate min-w-0">Order-#{order.id}</span>
          {canEdit ? (
            <button
              onClick={openEditModal}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs flex items-center space-x-1.5 shadow-sm transition-all active:scale-95 shrink-0 whitespace-nowrap"
            >
              <Edit2 className="w-3.5 h-3.5" />
              <span>Edit Order</span>
            </button>
          ) : (
            <div className="w-12 shrink-0" />
          )}
        </div>
      </div>

      <div className="w-full mx-auto px-4 pt-5 space-y-4">

        {/* ── HERO STATUS CARD ── */}
        <div className={`rounded-3xl p-5 text-white shadow-lg ${isDelivered
          ? 'bg-gradient-to-br from-emerald-600 to-teal-700'
          : isCanceled
            ? 'bg-gradient-to-br from-red-600 to-red-700'
            : 'bg-gradient-to-br from-gray-900 to-gray-800'
          }`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="p-2.5 rounded-xl bg-white/20 shrink-0 flex items-center justify-center shadow-xs">
                <ServiceIcon service={order.service} className="w-6 h-6 text-white" />
              </span>
              <div className="min-w-0">
                <h2 className="text-lg font-black leading-tight">{order.service || order.title || 'Your Order'}</h2>
                <div className="flex items-center gap-1.5 text-xs text-white/70 mt-1">
                  <Clock className="w-3 h-3 text-white/60 shrink-0" />
                  <span>{formatPlacedDateTime(order.createdAt)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Quick cost summary */}
          {(effectiveProductCost > 0 || order.deliveryFee > 0 || order.isFreeDelivery) && (
            <div className="mt-4 flex items-center space-x-3">
              {effectiveProductCost > 0 && (
                <div
                  onClick={scrollToCalculationSummary}
                  className="bg-white/10 rounded-2xl px-3 py-2 text-center cursor-pointer hover:bg-white/20 transition-all"
                >
                  <p className="text-[10px] text-white/60 font-semibold">Product</p>
                  <p className="text-sm font-black">৳{effectiveProductCost}</p>
                </div>
              )}
              {order.isFreeDelivery ? (
                <div
                  onClick={scrollToCalculationSummary}
                  className="bg-amber-400/20 border border-amber-300/40 rounded-2xl px-3 py-2 text-center cursor-pointer hover:bg-amber-400/30 transition-all"
                >
                  <p className="text-[10px] text-amber-200 font-semibold">Delivery</p>
                  <p className="text-sm font-black text-amber-300">Free (🎁)</p>
                </div>
              ) : calculatedDeliveryFee > 0 ? (
                <div
                  onClick={scrollToCalculationSummary}
                  className="bg-white/10 rounded-2xl px-3 py-2 text-center cursor-pointer hover:bg-white/20 transition-all"
                >
                  <p className="text-[10px] text-white/60 font-semibold">Delivery</p>
                  <p className="text-sm font-black">{isDeliveryFeePendingConfirmation ? 'N/A' : `৳${effectiveDeliveryFee}`}</p>
                </div>
              ) : null}
              {grandTotalPayable > 0 && (
                <div
                  onClick={scrollToCalculationSummary}
                  className="bg-white/20 border border-white/30 rounded-2xl px-3 py-2 text-center cursor-pointer hover:bg-white/30 transition-all"
                >
                  <p className="text-[10px] text-white/70 font-semibold">Total</p>
                  <p className="text-sm font-black">৳{grandTotalPayable}</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── CUSTOMER EDIT ALERT BANNER (HELPER / ADMIN ONLY - MINIMALIST YELLOW THEME) ── */}
        {order.updatedByCustomer && (user?.role === 'helper' || user?.lastActiveMode === 'helper' || user?.isAdmin) && (
          <div className="p-3.5 rounded-2xl bg-amber-50/90 border border-amber-200 text-amber-950 shadow-sm flex items-center justify-between gap-2 animate-in slide-in-from-top duration-200">
            <div className="flex items-center space-x-1.5 min-w-0">
              <Edit2 className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="font-extrabold text-xs text-amber-950 truncate">গ্রাহক অর্ডার তথ্য আপডেট করেছেন</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {order.editHistory && order.editHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowEditHistory((v) => !v)}
                  className="flex items-center gap-1 px-2.5 py-1 bg-amber-200/60 hover:bg-amber-200 text-amber-950 rounded-xl text-[10px] font-extrabold border border-amber-300/60 transition-all active:scale-95 cursor-pointer"
                >
                  <span>{showEditHistory ? 'লুকান' : 'বিবরণ'}</span>
                  <ChevronDown className={`w-3 h-3 transition-transform duration-200 ${showEditHistory ? 'rotate-180' : ''}`} />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  fallbackStore.updateOrder(order.id, (o) => ({ ...o, updatedByCustomer: false }));
                }}
                className="px-2.5 py-1 bg-amber-200/80 hover:bg-amber-300 text-amber-950 rounded-xl text-[10px] font-extrabold border border-amber-300/80 transition-all active:scale-95 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ── SCHEDULED ORDER BANNER ── */}
        {order.status === 'SCHEDULED' && !isCanceled && (
          <div className="p-4 rounded-3xl bg-gradient-to-r from-purple-50 via-indigo-50 to-purple-50 border border-purple-200 shadow-xs space-y-2.5 animate-in fade-in duration-200">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <Clock className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-purple-600 text-white shadow-xs">
                    শিডিউল অর্ডার (Scheduled)
                  </span>
                </div>
                <h4 className="font-extrabold text-sm text-purple-950 mt-1">
                  নির্ধারিত সময়: {formatScheduledTime(order.scheduledAt)}
                </h4>
              </div>
            </div>
            <div className="text-xs text-purple-900 bg-white/80 p-3 rounded-2xl border border-purple-100/80 leading-relaxed space-y-1">
              <p className="font-medium">
                {order.scheduledNote || 'দোকান বা সার্ভিস খোলার সময়ে এই অর্ডারটি স্বয়ংক্রিয়ভাবে সার্ভার থেকে সক্রিয় হবে।'}
              </p>
              <p className="text-[11px] text-purple-700 font-semibold">
                ✓ আপনার উপস্থিতি বা অ্যাপ খোলা রাখার প্রয়োজন নেই — সঠিক সময়ে সার্ভার থেকে অর্ডারটি কার্যকর হবে।
              </p>
            </div>
          </div>
        )}

        {isCanceled && (
          <div className="p-4 rounded-3xl bg-red-50 border border-red-200 flex items-start space-x-3">
            <XCircle className="w-7 h-7 text-red-500 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-extrabold text-red-900 text-sm">Order Cancelled</p>
              <p className="text-xs text-red-600 font-medium mt-0.5">This order has been cancelled.</p>
              {(order.cancellationReason || order.cancellationRequest?.reason) && (
                <div className="mt-2.5 p-2.5 rounded-xl bg-red-100/70 border border-red-200/80 text-xs text-red-800">
                  <span className="font-bold">Reason: </span>
                  <span>{order.cancellationReason || order.cancellationRequest?.reason}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── PROGRESS TRACKER (not shown for cancelled) ── */}
        {!isCanceled && (() => {
          const helperStepState = getStepState('ACCEPTED');
          const showHelperDetails = (helperStepState === 'CURRENT' || helperStepState === 'COMPLETED') && Boolean(order.helperId || order.helperName || showAdminAccepted);
          const showBlockedBadge = Boolean(order.isBlockedUserOrder) && isBlocked5MinsPassed && order.status === 'PENDING';

          return (
            <div className="bg-white rounded-3xl border border-gray-100 px-2.5 sm:px-4 py-3 shadow-soft">
              {/* Inline step bar */}
              <div className="flex items-start justify-between relative">
                {steps.map((step, idx) => {
                  const state = getStepState(step.status);
                  const StepIcon = step.icon;
                  const isLast = idx === steps.length - 1;
                  return (
                    <div key={step.status} className="flex-1 flex flex-col items-center relative min-w-0">
                      {/* Connector line behind status icons */}
                      {!isLast && (
                        <div className={`absolute top-[13px] left-[50%] w-full h-[2px] transition-all ${state === 'COMPLETED'
                          ? 'bg-emerald-500'
                          : 'bg-gray-200'
                          }`} />
                      )}

                      {/* Step circle */}
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center relative z-10 ring-2 ring-white transition-all ${state === 'COMPLETED'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : state === 'CURRENT'
                          ? 'bg-emerald-500 text-white ring-2 ring-emerald-200 shadow-md'
                          : 'bg-gray-100 text-gray-400 border border-gray-200'
                        }`}>
                        {state === 'COMPLETED'
                          ? <Check className="w-3.5 h-3.5" />
                          : <StepIcon className={`w-3.5 h-3.5 ${state === 'CURRENT' ? 'animate-pulse' : ''}`} />
                        }
                      </div>

                      {/* Step label */}
                      <p className={`text-[8.5px] sm:text-[9px] font-bold mt-1.5 text-center leading-tight break-normal w-full px-0.5 ${state === 'CURRENT' ? 'text-emerald-600' : state === 'COMPLETED' ? 'text-gray-700' : 'text-gray-400'
                        }`}>
                        {step.label}
                      </p>

                      {/* Indicator pointing towards helper info or blocked badge */}
                      {step.status === 'ACCEPTED' && (showHelperDetails || showBlockedBadge) && (
                        <div className={`flex items-center justify-center mt-0.5 ${showBlockedBadge ? 'text-red-500' : 'text-emerald-600'}`}>
                          <ChevronDown className="w-3 h-3" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Blocked customer: "No available Helper found" badge (only after 5 minutes) */}
              {showBlockedBadge && (
                <div className="mt-2.5 relative animate-in fade-in duration-300">
                  <div className="absolute -top-1.5 left-[25%] -translate-x-1/2 w-3 h-3 bg-red-50 border-t border-l border-red-200 rotate-45 z-10" />
                  <div className="flex items-center gap-2.5 p-2.5 rounded-2xl bg-red-50 border border-red-200 relative z-0">
                    <div className="w-8 h-8 rounded-full bg-red-100 border border-red-300 text-red-600 flex items-center justify-center shrink-0">
                      <UserX className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[10px] font-bold text-red-700 uppercase tracking-wider leading-none mb-1">{helperLabel} Search</p>
                      <p className="font-extrabold text-xs text-red-900 leading-tight">No available {helperLabel} found</p>
                      <p className="text-[10px] text-red-600 font-medium mt-0.5">আপনার এলাকায় এই মুহূর্তে কোনো {helperLabel} পাওয়া যাচ্ছে না</p>
                    </div>
                    <span className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-500 text-white text-[10px] font-extrabold shadow-xs">
                      <AlertCircle className="w-3 h-3" />
                      <span>Not Found</span>
                    </span>
                  </div>
                </div>
              )}

              {/* Helper detail card (shown when helper assigned and not a blocked order) */}
              {showHelperDetails && !showBlockedBadge && (
                <div className="mt-2.5 relative">
                  {/* Indicator caret pointing to Helper Assigned step */}
                  <div className="absolute -top-1.5 left-[25%] -translate-x-1/2 w-3 h-3 bg-gray-50 border-t border-l border-gray-200/80 rotate-45 z-10" />

                  <div className="flex-1 min-w-0 p-2.5 rounded-2xl bg-gray-50 border border-gray-100 flex items-center justify-between gap-2.5 relative z-0 animate-in fade-in duration-150">
                    <div className="flex items-center space-x-2.5 min-w-0">
                      {order.helperId && helperInfo?.photoURL ? (
                        <img
                          src={helperInfo.photoURL}
                          alt={helperName}
                          className="w-8 h-8 rounded-full object-cover shrink-0 border border-emerald-200 shadow-2xs"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-xs shadow-2xs shrink-0">
                          {order.helperId ? helperName.charAt(0).toUpperCase() : 'A'}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider leading-none mb-1">
                          Your {helperLabel}
                        </p>
                        <p className="font-extrabold text-xs text-gray-900 truncate leading-tight">
                          {order.helperId ? helperName : 'Jamanot Admin'}
                        </p>
                        {(helperPhone || (!order.helperId && (fallbackStore.pricingSettings.helperCenterPhone1 || fallbackStore.pricingSettings.helperCenterPhone2))) && (
                          <p className="text-[11px] text-gray-500 truncate font-medium">
                            {order.helperId ? helperPhone : (fallbackStore.pricingSettings.helperCenterPhone1 || fallbackStore.pricingSettings.helperCenterPhone2)}
                          </p>
                        )}
                      </div>
                    </div>
                    {(helperPhone || (!order.helperId && (fallbackStore.pricingSettings.helperCenterPhone1 || fallbackStore.pricingSettings.helperCenterPhone2))) && (
                      <div className="flex items-center space-x-1.5 shrink-0">
                        <a
                          href={`tel:${order.helperId ? helperPhone : (fallbackStore.pricingSettings.helperCenterPhone1 || fallbackStore.pricingSettings.helperCenterPhone2)}`}
                          aria-label="Call"
                          className="p-2 rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 active:scale-95 transition-all shadow-2xs flex items-center justify-center"
                          title="Call"
                        >
                          <Phone className="w-3.5 h-3.5 text-gray-700" />
                        </a>
                        <a
                          href={getWhatsAppUrl(order.helperId ? helperPhone! : (fallbackStore.pricingSettings.helperCenterPhone1 || fallbackStore.pricingSettings.helperCenterPhone2 || ''))}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="WhatsApp"
                          className="p-2 rounded-xl bg-[#25D366] text-white hover:bg-[#1ebe5d] active:scale-95 transition-all shadow-2xs flex items-center justify-center"
                          title="WhatsApp"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* ── ORDER EDIT HISTORY ACCORDION (CUSTOMER & HELPER GENERAL) ── */}
        {order.editHistory && order.editHistory.length > 0 && (
          <div className="rounded-2xl bg-amber-50/90 border border-amber-200 text-amber-950 shadow-2xs overflow-hidden transition-all">
            <button
              type="button"
              onClick={() => setShowEditHistory((v) => !v)}
              className="w-full p-3 flex items-center justify-between text-left hover:bg-amber-100/60 transition-colors cursor-pointer"
            >
              <div className="flex items-center space-x-2 min-w-0">
                <Edit2 className="w-4 h-4 text-amber-700 shrink-0" />
                <span className="font-extrabold text-xs text-amber-950 truncate">
                  অর্ডারের পরিবর্তনের ইতিহাস ({order.editHistory.length})
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 px-2.5 py-1 bg-amber-200/60 hover:bg-amber-200 text-amber-950 rounded-xl text-[10px] font-extrabold border border-amber-300/60 transition-all">
                <span>{showEditHistory ? 'লুকান' : 'বিবরণ'}</span>
                <ChevronDown className={`w-3 h-3 transition-transform duration-200 ${showEditHistory ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {showEditHistory && (
              <div className="p-3 pt-0 border-t border-amber-200/60 space-y-2 animate-in slide-in-from-top-2 duration-150">
                {[...order.editHistory].reverse().map((item, hIdx) => {
                  const getHistoryEditorLabel = (entry: OrderEditHistoryItem) => {
                    const by = (entry.editedBy || '').toLowerCase();
                    const name = (entry.editedByName || '').toLowerCase();
                    if (by === 'admin' || name.includes('admin')) {
                      return 'Admin';
                    }
                    if (
                      by === 'helper' ||
                      (order.helperId && by === order.helperId.toLowerCase()) ||
                      name.includes('helper')
                    ) {
                      return helperLabel;
                    }
                    if (
                      by === 'customer' ||
                      (order.customerId && by === order.customerId.toLowerCase()) ||
                      (user?.uid && by === user.uid.toLowerCase()) ||
                      name === 'you'
                    ) {
                      return 'Me';
                    }
                    return 'Me';
                  };
                  const editorLabel = getHistoryEditorLabel(item);
                  return (
                  <div key={hIdx} className="bg-amber-100/60 rounded-xl p-2.5 text-xs space-y-1.5 border border-amber-200/70">
                    <div className="flex items-center justify-between border-b border-amber-200/60 pb-1 text-[10px] text-amber-800 font-bold">
                      <span>আপডেট #{order.editHistory!.length - hIdx} ({editorLabel})</span>
                      {item.timestamp && <span>{formatPlacedDateTime(item.timestamp)}</span>}
                    </div>
                    {item.changes.map((c, idx) => (
                      <div key={idx} className="text-left space-y-1 text-[11px]">
                        {c.field && c.field !== 'Items / Details' && c.field !== 'Details / Items' && (
                          <span className="font-bold text-amber-900 block">{c.field}:</span>
                        )}
                        <div className="text-left flex flex-wrap items-center gap-2">
                          {c.oldValue && c.oldValue !== 'None' && (
                            <span className="line-through text-amber-700/60 text-[10px]">{c.oldValue}</span>
                          )}
                          <span className="text-amber-950 font-black bg-white border border-amber-300 px-2 py-0.5 rounded-md inline-block">
                            {c.newValue}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── ORDER ITEMS ── */}
        <div className="bg-white rounded-3xl border border-gray-100 p-4 shadow-soft">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-xs font-extrabold text-gray-400 uppercase tracking-wider">
                Items Ordered ({(order.items || []).length})
              </h3>
              <p className="text-[10px] text-gray-400 font-medium">
                পণ্যের দাম ও দোকানের তথ্য দেখতে আইটেমে ক্লিক করুন
              </p>
            </div>
            {canEdit && (
              <button
                onClick={openEditModal}
                className="flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-[11px] border border-emerald-200 transition-all active:scale-95"
              >
                <Edit2 className="w-3 h-3" />
                <span>Edit Order</span>
              </button>
            )}
          </div>

          <div className="space-y-2">
            {(order.items || []).map((it) => {
              const unitPrice = getItemUnitPrice(it, validShopOrders, order.id);
              const isCalculatedInTotal = unitPrice !== undefined && unitPrice > 0;

              const itemPhoto = (() => {
                if (it.photoUrl) return it.photoUrl;
                if (it.id) {
                  const p = fallbackStore.storeProducts.get(it.id);
                  if (p?.photoUrl) return p.photoUrl;
                }
                const clean = (it.name || '').toLowerCase().trim();
                const allProds = Array.from(fallbackStore.storeProducts.values());
                const found = allProds.find((p) => {
                  if (!p.photoUrl) return false;
                  if ((p.name || '').toLowerCase().trim() === clean) {
                    return !it.storeId || p.storeId === it.storeId;
                  }
                  return false;
                });
                return found?.photoUrl;
              })();

              const costBreakdown = (() => {
                if (!isCalculatedInTotal || unitPrice === undefined) return null;

                let qtyNum = 1;
                if (typeof it.quantity === 'number' && it.quantity > 0) {
                  qtyNum = it.quantity;
                } else if (it.qty) {
                  const parsed = parseFloat(String(it.qty).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))));
                  if (!isNaN(parsed) && parsed > 0) {
                    qtyNum = parsed;
                  }
                }

                const totalPrice = Math.round((unitPrice * qtyNum) * 100) / 100;
                const unitDisplay = formatItemQuantityUnit(qtyNum, it.unit, it.qty);

                return {
                  unitPrice,
                  qtyNum,
                  unitDisplay,
                  totalPrice,
                };
              })();

              const isUnpriced = !isCalculatedInTotal;

              return (
                <div
                  key={it.id}
                  onClick={() => setSelectedItemForModal({ ...it, photoUrl: itemPhoto || it.photoUrl })}
                  className={`flex items-center justify-between p-3 rounded-2xl text-xs cursor-pointer transition-all active:scale-[0.99] group shadow-2xs gap-3 border ${isUnpriced
                    ? 'bg-rose-50/80 hover:bg-rose-100/80 border-rose-200 hover:border-rose-300 ring-1 ring-rose-200/60'
                    : 'bg-gray-50 hover:bg-emerald-50/50 hover:border-emerald-200/80 border-gray-100'
                    }`}
                  title="আইটেমের দাম ও দোকানের তথ্য দেখতে ক্লিক করুন"
                >
                  {/* Product Image Thumbnail */}
                  <div className={`w-12 h-12 rounded-xl bg-white border shrink-0 overflow-hidden flex items-center justify-center shadow-2xs transition-colors ${isUnpriced
                    ? 'border-rose-200 group-hover:border-rose-300'
                    : 'border-gray-200/90 group-hover:border-emerald-300'
                    }`}>
                    {itemPhoto ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={itemPhoto}
                        alt={it.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        loading="lazy"
                      />
                    ) : (
                      <div className={`w-full h-full flex items-center justify-center ${isUnpriced ? 'bg-rose-100/60 text-rose-500' : 'bg-emerald-50/70 text-emerald-600'
                        }`}>
                        <ServiceIcon service={order.service} className="w-6 h-6 opacity-100" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 pr-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-xs sm:text-[13px] font-semibold leading-snug transition-colors break-words ${isUnpriced ? 'text-rose-950 group-hover:text-rose-900' : 'text-gray-800 group-hover:text-emerald-950'
                        }`}>
                        {it.name}
                      </span>

                      {it.isCustom && (
                        <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-extrabold">
                          Custom Item
                        </span>
                      )}
                    </div>

                    {/* Unpriced item badge underneath the heading */}
                    {isUnpriced && (
                      <div className="mt-1">
                        <span className="font-bold text-rose-700 text-[10px] sm:text-[11px] bg-white px-2 py-0.5 rounded-lg border border-rose-200 shadow-2xs inline-flex items-center gap-1">
                          <AlertCircle className="w-3 h-3 text-rose-500 shrink-0" />
                          <span>মূল্য বাকি</span>
                        </span>
                      </div>
                    )}

                    {costBreakdown && (
                      <p className="text-[11px] font-mono text-gray-600 font-medium mt-1">
                        {costBreakdown.unitDisplay} × ৳{costBreakdown.unitPrice} = <span className="font-black text-gray-950">৳{costBreakdown.totalPrice}</span>
                      </p>
                    )}

                    {it.storeName && (
                      <p className={`text-[10px] font-medium mt-0.5 ${isUnpriced ? 'text-rose-700' : 'text-emerald-700'}`}>
                        দোকান: {it.storeName}
                      </p>
                    )}

                  </div>
                  <div className="flex items-center shrink-0">
                    <ChevronRight className={`w-3.5 h-3.5 transition-colors ${isUnpriced ? 'text-rose-400 group-hover:text-rose-600' : 'text-gray-400 group-hover:text-emerald-600'
                      }`} />
                  </div>
                </div>
              );
            })}

          </div>

          {order.additionalNote && (
            <div className="mt-3 p-3 rounded-2xl bg-amber-50/70 border border-amber-100 text-xs text-amber-900">
              <span className="font-extrabold block mb-0.5">Your Note:</span>
              <span>{order.additionalNote}</span>
            </div>
          )}
          {order.helperNote && (user?.role === 'helper' || user?.role === 'admin' || user?.lastActiveMode === 'helper' || user?.lastActiveMode === 'admin' || user?.isAdmin) && (
            <div className="mt-3 p-3 rounded-2xl bg-purple-50 border border-purple-200 text-xs text-purple-950 space-y-1">
              <span className="font-extrabold flex items-center space-x-1.5 text-purple-900">
                <FileText className="w-3.5 h-3.5 text-purple-700" />
                <span>{helperLabel} Private Note (🔒 Hidden from customer):</span>
              </span>
              <p className="font-semibold text-purple-950 leading-relaxed">{order.helperNote}</p>
            </div>
          )}
        </div>

        {/* ── CALCULATION SUMMARY ── */}
        {estdPricing && (
          <div ref={calculationSummaryRef} className="bg-white rounded-3xl border border-gray-100 p-4 shadow-soft space-y-3 animate-in fade-in duration-200">
            <h3 className="text-xs font-extrabold text-gray-400 uppercase tracking-wider flex items-center space-x-1">
              <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
              <span>Calculation Summary</span>
            </h3>
            <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200/80 space-y-2.5 text-xs font-semibold text-gray-700">

              <div className="flex items-center justify-between">
                <div>
                  <span className="text-gray-500 font-bold">Product cost</span>
                  {unpricedItems.length > 0 && (
                    <span className="block text-[10px] text-amber-700 font-bold">
                      ({(order.items || []).length - unpricedItems.length}/{(order.items || []).length} items priced)
                    </span>
                  )}
                </div>
                <span className="text-sm font-black text-gray-900">
                  ৳{effectiveProductCost}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-gray-500 font-bold">
                  Distance ({distanceKm > 0
                    ? (rawDistanceKm > 0 && Number(rawDistanceKm.toFixed(1)) !== distanceKm
                      ? `${rawDistanceKm.toFixed(1)} → ${distanceKm} km`
                      : `${distanceKm} km`)
                    : 'No GPS'})
                </span>
                <span className="font-bold text-gray-900">৳{estdPricing.distanceFee}</span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-gray-500 font-bold">
                  Approximate Weight ({weightKg > 0
                    ? (rawWeightKg > 0 && rawWeightKg !== weightKg
                      ? `${rawWeightKg} → ${weightKg} kg`
                      : `${weightKg} kg`)
                    : 'Not set'})
                </span>
                <span className="font-bold text-gray-900">{weightKg > 0 ? `৳${estdPricing.weightFee}` : '৳0'}</span>
              </div>

              {estdPricing.isBaseFeeApplied && (
                <div className="flex items-center justify-between text-emerald-800">
                  <span className="font-bold">Minimum Base Fee (min ৳{estdPricing.minFee})</span>
                  <span className="font-bold">৳{estdPricing.baseDeliveryFee}</span>
                </div>
              )}

              {isManualFeeOverride && !order.isFreeDelivery && (
                <div className="flex items-center justify-between text-amber-800">
                  <span className="font-bold">
                    Fee Override{order.feeAdjustment?.reason ? ` (${order.feeAdjustment.reason})` : ''}
                  </span>
                  <span className="font-bold">৳{calculatedDeliveryFee}</span>
                </div>
              )}

              {!isManualFeeOverride && !order.isFreeDelivery && order.status === 'DELIVERED' && calculatedDeliveryFee !== computedDeliverySubtotal && (
                <div className="flex items-center justify-between text-slate-700">
                  <span className="font-bold">Settled Fee Adjustment</span>
                  <span className="font-bold">
                    {calculatedDeliveryFee > computedDeliverySubtotal ? '+' : ''}৳{calculatedDeliveryFee - computedDeliverySubtotal}
                  </span>
                </div>
              )}

              {effectiveProcessingFee > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 font-bold">Processing Fee</span>
                  <span className="font-bold text-gray-900">৳{effectiveProcessingFee}</span>
                </div>
              )}


              {estdPricing.returnFee > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 font-bold">
                    {order.needDeliveryBack ? 'Two-Way Fee' : 'Return Fee'} ({estdPricing.returnPercent}%)
                  </span>
                  <span className="font-bold text-gray-900">৳{estdPricing.returnFee}</span>
                </div>
              )}

              {(() => {
                if (effectiveCustomStoreFee <= 0) return null;
                const unitFee = customStorePricing.unitFee || 15;
                const unlistedNames = (validShopOrders || [])
                  .filter((so) => so.shopId === 'myself' && !so.isListedStore && !so.matchedShopId)
                  .map((so) => (so.sellerName || so.shopName || '').trim())
                  .filter(Boolean);
                const uniqueNames = Array.from(new Set(unlistedNames));

                return (
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between text-indigo-900 font-bold">
                      <span className="flex items-center space-x-1.5">
                        <Store className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                        <span>
                          {effectiveCustomStoreCount} {effectiveCustomStoreCount > 1 ? 'unlisted stores' : 'unlisted store'} × ৳{unitFee}
                        </span>
                      </span>
                      <span className="font-extrabold text-sm text-indigo-700 font-mono">+৳{effectiveCustomStoreFee}</span>
                    </div>
                    {uniqueNames.length > 0 && (
                      <div className="text-[10px] text-indigo-600/90 font-medium pl-5 truncate">
                        {uniqueNames.join(', ')}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Previous Order Due Payment Line Item */}
              {order.appliedDuePayment && order.appliedDuePayment.amount > 0 && (
                <div className="border-t border-amber-200 pt-2 space-y-1">
                  <div className="flex items-center justify-between text-amber-950 font-bold">
                    <span className="flex items-center space-x-1 text-amber-900">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>Previous Order Due (পূর্বের বাকি)</span>
                    </span>
                    <span className="font-extrabold text-sm text-red-600">+৳{order.appliedDuePayment.amount}</span>
                  </div>
                  {order.appliedDuePayment.note && (
                    <div className="bg-amber-50 p-2.5 rounded-xl border border-amber-200/70 text-[11px] text-amber-950 font-medium leading-relaxed">
                      <strong>বাকি নোট:</strong> {order.appliedDuePayment.note}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col items-start gap-0.5">
                  <div className="flex items-center space-x-1.5 flex-wrap">
                    <span className="text-gray-500 font-bold">Delivery Fee</span>
                    {order.isFreeDelivery && (
                      <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                        🎁 ফ্রি ডেলিভারি (Reward Claimed)
                      </span>
                    )}
                  </div>
                  {!order.isFreeDelivery && estdPricing.isBaseFeeApplied && !order.feeAdjustment && (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-emerald-100/80 text-emerald-800 border border-emerald-200/80 leading-none">
                      Base fee counted
                    </span>
                  )}
                </div>
                <span className="font-bold text-gray-900">
                  {isDeliveryFeePendingConfirmation ? 'N/A' : `৳${effectiveDeliveryFee}`}
                </span>
              </div>

              <div className="border-t border-gray-200 pt-2.5 flex items-center justify-between bg-emerald-50/50 -mx-3.5 px-3.5 py-1.5 mt-1 rounded-b-2xl">
                <div>
                  <span className="font-bold text-gray-900 text-sm block">Total Payable Amount (মোট বিল)</span>
                  {unpricedItems.length > 0 && (
                    <span className="text-[10px] text-amber-800 font-semibold block">
                      * বাকি {unpricedItems.length} টি পণ্যের মূল্য ডেলিভারির সময় যোগ হবে
                    </span>
                  )}
                </div>
                <span className="text-base font-black text-emerald-800">
                  ৳{grandTotalPayable}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* ── CUSTOMER PAYMENT ACTION / STATUS (FULL WIDTH UNDER CALCULATION SUMMARY) ── */}
        {order.customerPayment?.transactionId && (
          <div className="bg-emerald-50/90 border border-emerald-200/90 rounded-3xl p-4 shadow-soft space-y-2.5 animate-in fade-in duration-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                {order.customerPayment.method === 'bKash' ? (
                  <BkashLogo className="w-8 h-8 !rounded-xl" />
                ) : order.customerPayment.method === 'Nagad' ? (
                  <NagadLogo className="w-8 h-8 !rounded-xl" />
                ) : order.customerPayment.method === 'Bank' ? (
                  <BankLogo className="w-8 h-8 !rounded-xl" />
                ) : (
                  <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-sm shrink-0">
                    <Check className="w-4 h-4" />
                  </span>
                )}
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-emerald-800 block">
                    Payment Recorded
                  </span>
                  <p className="text-xs font-bold text-gray-900">
                    {order.customerPayment.method} • ৳{order.customerPayment.amount}
                  </p>
                </div>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="text-[11px] font-mono font-bold bg-white px-2.5 py-1 rounded-xl border border-emerald-200 text-emerald-950">
                  TxID: {order.customerPayment.transactionId}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(order.customerPayment!.transactionId, 'order-summary-txid')}
                  title="Copy TxID"
                  className="p-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 transition-colors"
                >
                  {copiedKey === 'order-summary-txid' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
            {order.customerPayment.accountDetails && (
              <p className="text-[11px] font-semibold text-emerald-900 bg-emerald-100/60 px-3 py-1.5 rounded-xl">
                {order.customerPayment.accountDetails}
              </p>
            )}
            <div className="flex items-center justify-between pt-1 border-t border-emerald-200/60 text-[11px]">
              <span className="text-gray-500 font-medium">
                {order.customerPayment.paidAt ? formatPlacedDateTime(order.customerPayment.paidAt) : ''}
              </span>
              {isOwnerCustomer && !isCompletedOrder && !isCanceledOrder && (
                <button
                  type="button"
                  onClick={openPayNowModal}
                  className="text-emerald-700 hover:text-emerald-900 font-extrabold text-[11px] underline"
                >
                  Edit / Re-enter TxID
                </button>
              )}
            </div>
          </div>
        )}


        {/* ── ADDRESSES & LOCATION ── */}
        <div className="bg-white rounded-3xl border border-gray-100 p-4 shadow-soft space-y-3">
          <div>
            <div className="flex items-center space-x-2.5 p-3 rounded-2xl bg-gray-50 border border-gray-100 min-w-0">
              <Store className="w-4 h-4 text-gray-500 shrink-0" />
              <p className="text-sm font-bold text-gray-900 truncate flex-1 min-w-0" title={order.pickupLocation?.address || `Local ${helperLabel} Area (No specific pickup set)`}>
                {order.pickupLocation?.address || `Local ${helperLabel} Area (No specific pickup set)`}
              </p>
            </div>
          </div>
          <div>
            <div className="flex items-center space-x-2.5 p-3 rounded-2xl bg-emerald-50/60 border border-emerald-100 min-w-0">
              <MapPin className="w-4 h-4 text-emerald-600 shrink-0" />
              <p className="text-sm font-bold text-gray-900 truncate flex-1 min-w-0" title={order.deliveryLocation?.address || 'N/A'}>
                {order.deliveryLocation?.address || 'N/A'}
              </p>
            </div>
          </div>
          {(order.alternativePhone || order.customerPhone) && (
            <div>
              <div className="p-3 rounded-2xl bg-gray-50 border border-gray-100 text-xs text-gray-700 flex items-center justify-between">
                <div className="flex items-center space-x-2 min-w-0">
                  <Phone className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                  <span className="font-semibold truncate">
                    Contact: <span className="font-bold text-gray-900 font-mono">{order.alternativePhone || order.customerPhone}</span>
                  </span>
                </div>
                <div className="flex items-center space-x-1.5 shrink-0">
                  <a
                    href={`tel:${order.alternativePhone || order.customerPhone}`}
                    className="p-1.5 rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 transition-colors shadow-2xs flex items-center justify-center"
                    title="Call"
                  >
                    <Phone className="w-3 h-3 text-gray-700" />
                  </a>
                  <a
                    href={getWhatsAppUrl(order.alternativePhone || order.customerPhone || '')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-xl bg-[#25D366] text-white hover:bg-[#1ebe5d] transition-colors shadow-2xs flex items-center justify-center"
                    title="WhatsApp"
                  >
                    <MessageSquare className="w-3 h-3" />
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>



        {/* ── FEE UPDATED NOTICE ── */}
        {order.feeAdjustment?.status === 'APPROVED' && (
          <div className="p-4 rounded-3xl border border-amber-200 bg-amber-50 text-amber-900 flex items-start space-x-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-extrabold text-sm mb-0.5">Delivery Fee Updated</p>
              <p className="text-xs font-medium">
                Original: ৳{order.originalDeliveryFee} → New: <strong>৳{order.feeAdjustment.amount}</strong>
              </p>
              {order.feeAdjustment.reason && (
                <p className="text-[11px] italic mt-1 text-amber-700">"{order.feeAdjustment.reason}"</p>
              )}
            </div>
          </div>
        )}

        {/* ── CUSTOMER FEEDBACK SECTION (ONLY FOR DELIVERED ORDERS) ── */}
        {isDelivered && (
          <div className="bg-white rounded-3xl border border-amber-200 p-4 shadow-soft space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Sparkles className="w-5 h-5 text-amber-500" />
                <h3 className="font-extrabold text-sm text-gray-900">Customer Feedback</h3>
              </div>
              {order.feedback ? (
                <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                  ✓ Submitted
                </span>
              ) : (
                <span className="text-[10px] font-bold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-200">
                  Pending Feedback
                </span>
              )}
            </div>

            {order.feedback ? (
              <div className="bg-amber-50/60 p-3 rounded-2xl border border-amber-100/80 space-y-2 text-xs">
                {order.feedback.thumbsUp === true ? (
                  <div className="flex items-center gap-1.5 text-emerald-800 font-extrabold pb-1">
                    <span className="text-sm">👍</span>
                    <span>ভালো ছিল!</span>
                  </div>
                ) : order.feedback.thumbsUp === false ? (
                  <div className="space-y-1 pb-1">
                    <div className="flex items-center gap-1.5 text-red-800 font-extrabold">
                      <span className="text-sm">👎</span>
                      <span>ভালো না</span>
                    </div>
                    {order.feedback.badReason && (
                      <div className="text-[11px] font-black text-red-700 bg-red-100/80 px-2 py-0.5 rounded-md w-fit">
                        সমস্যা: {order.feedback.badReason === 'RIDER' ? '🚴 রাইডার' : order.feedback.badReason === 'PRODUCT' ? '🛍️ প্রোডাক্ট' : '🚴 রাইডার + 🛍️ প্রোডাক্ট'}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-gray-600 font-semibold">{helperLabel} Rating:</span>
                      <div className="flex items-center space-x-1 font-bold text-amber-700">
                        <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                        <span>{order.feedback.riderRating} / 5</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-gray-600 font-semibold">Overall Service:</span>
                      <div className="flex items-center space-x-1 font-bold text-amber-700">
                        <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                        <span>{order.feedback.serviceRating} / 5</span>
                      </div>
                    </div>
                  </>
                )}
                {order.feedback.improvementComment && (
                  <div className="pt-1.5 border-t border-amber-200/60">
                    <p className="text-[11px] text-amber-900 font-medium italic">
                      "{order.feedback.improvementComment}"
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <p className="text-xs text-gray-600 font-medium mb-3">
                  অর্ডারটি সফলভাবে ডেলিভারি হয়েছে! আমাদের সার্ভিস মান উন্নত করতে আপনার মতামত অত্যন্ত মূল্যবান।
                </p>
                {user?.uid === order.customerId && (
                  <button
                    onClick={() => setShowFeedbackModal(true)}
                    className="w-full py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-extrabold text-xs shadow-md transition-all flex items-center justify-center space-x-1.5 active:scale-95"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>মতামত দিন (Give Feedback)</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── DANGER ZONE / CANCEL BUTTON ── */}
        {canCancel && (
          <div className="pt-4 mt-2">
            <div className="flex items-center space-x-3 mb-3">
              <div className="flex-1 h-px bg-red-100" />
              <span className="text-[10px] font-extrabold text-red-400 uppercase tracking-widest whitespace-nowrap">Danger Zone</span>
              <div className="flex-1 h-px bg-red-100" />
            </div>
            <p className="text-[11px] text-gray-400 text-center font-medium mb-3">
              This action cannot be undone. The {helperLower} will be notified.
            </p>
            <button
              onClick={handleCancelOrder}
              className="w-full py-3.5 rounded-2xl bg-red-50 hover:bg-red-100 text-red-600 font-extrabold text-xs transition-colors flex items-center justify-center space-x-1.5 border border-red-200"
            >
              <XCircle className="w-4 h-4" />
              <span>Cancel This Order</span>
            </button>
          </div>
        )}
      </div>

      {/* ── EDIT ORDER DETAILS MODAL ── */}
      <EditOrderDetailsModal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        order={order}
        editorRole={isAdminUser ? 'admin' : (user?.isHelper ? 'helper' : 'customer')}
        onOrderUpdated={(updated) => {
          setOrder(updated);
        }}
      />

      {/* ── CANCELLATION REASON MODAL ── */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in">
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-red-100 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200 flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-gray-100 shrink-0">
              <div>
                <h3 className="font-black text-base text-gray-900">অর্ডার বাতিল করুন</h3>
                <p className="text-[11px] text-gray-500 font-medium mt-0.5">অনুগ্রহ করে অর্ডারটি বাতিলের কারণ জানান</p>
              </div>
              <button
                onClick={() => setShowCancelModal(false)}
                className="p-2 rounded-full bg-rose-50 text-rose-500 hover:text-rose-700 hover:bg-rose-100 border border-rose-200/60 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmCancel} className="flex flex-col flex-1">
              <div className="px-5 py-4 space-y-4">
                <div className="p-3.5 rounded-2xl bg-red-50 border border-red-100 flex items-start space-x-2.5">
                  <AlertTriangle className="w-5 h-5 text-red-650 shrink-0 mt-0.5" />
                  <p className="text-xs text-red-800 font-medium leading-relaxed">
                    অর্ডারটি বাতিল করার পর পুনরায় চালু করা যাবে না। যদি কোনো {helperLabel} ইতিমধ্যেই কোনো খরচ বা পরিশ্রম করে থাকেন, তবে তার সাথে যোগাযোগ করার অনুরোধ রইল।
                  </p>
                </div>

                <div>
                  <label className="text-xs font-extrabold text-gray-700 uppercase tracking-wider block mb-2">বাতিলের কারণ / ফিডব্যাক</label>
                  <textarea
                    value={cancelReason}
                    onChange={(e) => {
                      setCancelReason(e.target.value);
                      if (e.target.value.trim()) setCancelError('');
                    }}
                    placeholder="যেমন: আর প্রয়োজন নেই, ভুল অর্ডার করেছি, অন্য ঠিকানা ইত্যাদি..."
                    className="w-full px-3.5 py-3.5 rounded-2xl border border-gray-200 text-xs font-semibold text-gray-900 outline-none focus:border-red-400 focus:ring-4 focus:ring-red-500/10 resize-none h-28"
                    required
                  />
                </div>

                {cancelError && (
                  <p className="text-[11px] text-red-600 font-bold bg-red-50 px-3 py-2 rounded-xl border border-red-100">
                    {cancelError}
                  </p>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 pb-5 pt-3 border-t border-gray-100 shrink-0 flex space-x-2">
                <button
                  type="button"
                  onClick={() => setShowCancelModal(false)}
                  className="flex-1 py-3.5 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all"
                >
                  ফিরে যান
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs shadow-md shadow-red-600/25 transition-all"
                >
                  অর্ডার বাতিল করুন
                </button>
              </div>
            </form>
          </div>
        </div>
      )}



      {showFeedbackModal && (
        <OrderFeedbackModal
          order={order}
          onClose={() => setShowFeedbackModal(false)}
          onSubmitted={() => setShowFeedbackModal(false)}
        />
      )}

      {/* ── FIXED BOTTOM BAR FOR CUSTOMER (SOLID COLOR, ONLY ENGLISH TEXT) ── */}
      {canShowPayNowButton && (
        <div className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-gray-200 px-4 py-3 shadow-lg animate-in slide-in-from-bottom duration-200">
          <div className="max-w-2xl mx-auto flex items-center space-x-3">
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider font-extrabold text-gray-500 block leading-tight">
                Total Payable
              </span>
              <span className="text-base font-black text-gray-900 leading-tight font-mono">
                ৳{grandTotalPayable}
              </span>
            </div>
            <button
              type="button"
              onClick={openPayNowModal}
              className="flex-1 py-3 px-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-black text-sm shadow-md active:scale-[0.99] transition-all flex items-center justify-center space-x-2"
            >
              <Wallet className="w-4 h-4" />
              <span>Pay Now</span>
            </button>
          </div>
        </div>
      )}

      {/* ── CUSTOMER PAY NOW MODAL (MINIMALIST & CLEAN, ONLY ENGLISH) ── */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in">
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-gray-100 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200 flex flex-col max-h-[90vh] overflow-hidden">

            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100 shrink-0 bg-gray-50/70">
              <div className="flex items-center space-x-2">
                {payStep === 'DETAILS_TXID' && (
                  <button
                    type="button"
                    onClick={() => {
                      setPayStep('SELECT_METHOD');
                      setPayTxError('');
                    }}
                    className="p-1.5 -ml-1.5 rounded-xl text-gray-500 hover:text-gray-900 hover:bg-gray-200 transition-colors"
                    title="Back to payment options"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                )}
                <div>
                  <h3 className="font-black text-sm text-gray-900">
                    {payStep === 'SELECT_METHOD'
                      ? 'Select Payment Option'
                      : `${selectedPayMethod} Payment`}
                  </h3>
                  <p className="text-[11px] text-gray-500 font-medium">
                    {payStep === 'SELECT_METHOD'
                      ? 'Choose how you want to pay'
                      : 'Send payment & enter Transaction ID'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPayModal(false)}
                className="p-1.5 rounded-full bg-gray-100 text-gray-500 hover:text-gray-800 hover:bg-gray-200 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-3.5 flex-1">
              {/* STEP 1: SELECT METHOD (Shows available payment options with official brand logos) */}
              {payStep === 'SELECT_METHOD' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[11px] font-black text-gray-500 uppercase tracking-wider block">
                      Available Options
                    </span>
                    <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                      {[hasHelperBkash, hasHelperNagad, hasHelperBank].filter(Boolean).length || (hasAnyHelperPaymentMethod ? 1 : 0)} Available
                    </span>
                  </div>

                  {hasHelperBkash && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPayMethod('bKash');
                        setPayStep('DETAILS_TXID');
                      }}
                      className="w-full p-3.5 rounded-2xl border-2 border-pink-100 hover:border-pink-500 bg-pink-50/30 hover:bg-pink-50/70 transition-all text-left flex items-center justify-between group active:scale-[0.99] shadow-xs"
                    >
                      <div className="flex items-center space-x-3.5 min-w-0">
                        <BkashLogo className="w-12 h-12" />
                        <div className="min-w-0">
                          <div className="flex items-center space-x-2">
                            <span className="font-black text-base text-gray-900 group-hover:text-pink-700 transition-colors">bKash</span>
                            <span className="px-2 py-0.5 rounded-full bg-pink-100 text-pink-700 text-[10px] font-black border border-pink-200">
                              {helperBkashType || 'Personal'}
                            </span>
                          </div>
                          <p className="text-xs font-mono font-bold text-gray-600 mt-0.5 truncate">
                            {helperBkashNumber}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="w-5 h-5 text-gray-400 group-hover:text-pink-600 group-hover:translate-x-1 transition-all shrink-0 ml-2" />
                    </button>
                  )}

                  {hasHelperNagad && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPayMethod('Nagad');
                        setPayStep('DETAILS_TXID');
                      }}
                      className="w-full p-3.5 rounded-2xl border-2 border-orange-100 hover:border-orange-500 bg-orange-50/30 hover:bg-orange-50/70 transition-all text-left flex items-center justify-between group active:scale-[0.99] shadow-xs"
                    >
                      <div className="flex items-center space-x-3.5 min-w-0">
                        <NagadLogo className="w-12 h-12" />
                        <div className="min-w-0">
                          <div className="flex items-center space-x-2">
                            <span className="font-black text-base text-gray-900 group-hover:text-orange-700 transition-colors">Nagad</span>
                            <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-[10px] font-black border border-orange-200">
                              {helperNagadType || 'Personal'}
                            </span>
                          </div>
                          <p className="text-xs font-mono font-bold text-gray-600 mt-0.5 truncate">
                            {helperNagadNumber}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="w-5 h-5 text-gray-400 group-hover:text-orange-600 group-hover:translate-x-1 transition-all shrink-0 ml-2" />
                    </button>
                  )}

                  {hasHelperBank && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPayMethod('Bank');
                        setPayStep('DETAILS_TXID');
                      }}
                      className="w-full p-3.5 rounded-2xl border-2 border-blue-100 hover:border-blue-500 bg-blue-50/30 hover:bg-blue-50/70 transition-all text-left flex items-center justify-between group active:scale-[0.99] shadow-xs"
                    >
                      <div className="flex items-center space-x-3.5 min-w-0">
                        <BankLogo className="w-12 h-12" />
                        <div className="min-w-0">
                          <div className="flex items-center space-x-2">
                            <span className="font-black text-base text-gray-900 group-hover:text-blue-700 transition-colors truncate">
                              {helperBankName || 'Bank Account'}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[10px] font-black border border-blue-200 shrink-0">
                              Bank
                            </span>
                          </div>
                          <p className="text-xs font-mono font-bold text-gray-600 mt-0.5 truncate">
                            {helperBankAccountNumber} {helperBankAccountName ? `(${helperBankAccountName})` : ''}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="w-5 h-5 text-gray-400 group-hover:text-blue-600 group-hover:translate-x-1 transition-all shrink-0 ml-2" />
                    </button>
                  )}

                  {!hasAnyHelperPaymentMethod && (
                    <div className="p-4 rounded-2xl bg-gray-50 border border-gray-200 space-y-3 text-center">
                      <AlertCircle className="w-7 h-7 text-gray-500 mx-auto" />
                      <div>
                        <p className="text-xs font-bold text-gray-900">
                          No digital payment accounts added by {helperLower} yet
                        </p>
                        <p className="text-[11px] text-gray-500 font-medium mt-0.5">
                          You can pay directly or contact the {helperLower} via phone.
                        </p>
                      </div>

                      {helperPhone && (
                        <div className="pt-1 flex items-center justify-center space-x-2">
                          <span className="text-xs font-mono font-bold text-gray-900 bg-white px-3 py-1.5 rounded-xl border border-gray-200">
                            {helperPhone}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy(helperPhone, 'helper-phone-direct')}
                            className="p-1.5 rounded-xl bg-gray-200 hover:bg-gray-300 text-gray-800 transition-colors"
                            title="Copy number"
                          >
                            {copiedKey === 'helper-phone-direct' ? (
                              <Check className="w-4 h-4 text-emerald-600" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPayMethod('Direct');
                          setPayStep('DETAILS_TXID');
                        }}
                        className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs transition-all shadow-sm flex items-center justify-center space-x-2"
                      >
                        <DirectPayLogo className="w-5 h-5 !rounded-lg" />
                        <span>Direct Pay & Enter TxID</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: DETAILS & TXID (Shows Total Amount Banner + Specific Payment Info + TxID Input) */}
              {payStep === 'DETAILS_TXID' && (
                <div className="space-y-3.5">
                  {/* Total Payment Amount Banner */}
                  <div className="p-4 rounded-2xl bg-emerald-600 text-white shadow-sm flex items-center justify-between">
                    <div>
                      <span className="text-[10px] font-black uppercase tracking-wider text-emerald-100 block">
                        Total Payable Amount
                      </span>
                      <span className="text-2xl font-black text-white font-mono leading-tight">
                        ৳{grandTotalPayable}
                      </span>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-white/20 backdrop-blur-xs flex items-center justify-center font-bold">
                      <Wallet className="w-5 h-5 text-white" />
                    </div>
                  </div>

                  {/* Specific Selected Payment Info Block */}
                  {selectedPayMethod === 'bKash' && (
                    <div className="p-3.5 rounded-2xl bg-pink-50/50 border border-pink-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <BkashLogo className="w-9 h-9" />
                          <div className="min-w-0">
                            <div className="flex items-center space-x-1.5">
                              <span className="text-xs font-black text-gray-900">bKash</span>
                              <span className="px-2 py-0.5 rounded-full bg-pink-100 text-pink-700 text-[10px] font-black border border-pink-200">
                                {helperBkashType || 'Personal'}
                              </span>
                            </div>
                            <span className="font-mono font-black text-sm text-gray-900 tracking-wide block truncate">
                              {helperBkashNumber}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(helperBkashNumber, 'bkash-num')}
                          className="py-1 px-3 rounded-xl bg-pink-100 hover:bg-pink-200 text-pink-800 font-extrabold text-xs transition-colors flex items-center space-x-1 shrink-0"
                        >
                          {copiedKey === 'bkash-num' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'bkash-num' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-pink-900/80 font-medium bg-white/70 p-2 rounded-xl border border-pink-100">
                        Send Money of <strong className="font-bold text-pink-900 font-mono">৳{grandTotalPayable}</strong> to this bKash number, then enter the Transaction ID below.
                      </p>
                    </div>
                  )}

                  {selectedPayMethod === 'Nagad' && (
                    <div className="p-3.5 rounded-2xl bg-orange-50/50 border border-orange-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <NagadLogo className="w-9 h-9" />
                          <div className="min-w-0">
                            <div className="flex items-center space-x-1.5">
                              <span className="text-xs font-black text-gray-900">Nagad</span>
                              <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-[10px] font-black border border-orange-200">
                                {helperNagadType || 'Personal'}
                              </span>
                            </div>
                            <span className="font-mono font-black text-sm text-gray-900 tracking-wide block truncate">
                              {helperNagadNumber}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(helperNagadNumber, 'nagad-num')}
                          className="py-1 px-3 rounded-xl bg-orange-100 hover:bg-orange-200 text-orange-800 font-extrabold text-xs transition-colors flex items-center space-x-1 shrink-0"
                        >
                          {copiedKey === 'nagad-num' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'nagad-num' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-orange-950/80 font-medium bg-white/70 p-2 rounded-xl border border-orange-100">
                        Send Money of <strong className="font-bold text-orange-950 font-mono">৳{grandTotalPayable}</strong> to this Nagad number, then enter the Transaction ID below.
                      </p>
                    </div>
                  )}

                  {selectedPayMethod === 'Bank' && (
                    <div className="p-3.5 rounded-2xl bg-blue-50/50 border border-blue-200 space-y-2 text-xs">
                      <div className="flex items-center justify-between pb-1.5 border-b border-blue-200/60">
                        <div className="flex items-center space-x-2 min-w-0">
                          <BankLogo className="w-8 h-8" />
                          <div className="min-w-0">
                            <span className="font-extrabold text-gray-900 block truncate">{helperBankName || 'Bank Account'}</span>
                            {helperBankAccountName && (
                              <span className="text-[11px] text-gray-600 font-medium block truncate">
                                A/C Name: {helperBankAccountName}
                              </span>
                            )}
                          </div>
                        </div>
                        {helperBankBranch && (
                          <span className="text-[10px] font-bold text-gray-600 bg-white px-2 py-0.5 rounded-lg border border-gray-200 shrink-0">
                            {helperBankBranch}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="min-w-0">
                          <span className="text-[10px] text-gray-500 block font-semibold">Account Number</span>
                          <span className="font-mono font-black text-sm text-gray-900">{helperBankAccountNumber}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(helperBankAccountNumber, 'bank-ac-num')}
                          className="py-1 px-2.5 rounded-xl bg-blue-100 hover:bg-blue-200 text-blue-800 font-extrabold text-xs transition-colors flex items-center space-x-1 shrink-0"
                        >
                          {copiedKey === 'bank-ac-num' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'bank-ac-num' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      {helperBankRouting && (
                        <div className="flex items-center justify-between pt-1 border-t border-blue-200/60 text-[11px]">
                          <span className="text-gray-600">Routing: <strong className="font-mono text-gray-900">{helperBankRouting}</strong></span>
                          <button
                            type="button"
                            onClick={() => handleCopy(helperBankRouting, 'bank-routing')}
                            className="text-[10px] font-bold text-blue-700 hover:underline"
                          >
                            {copiedKey === 'bank-routing' ? 'Copied' : 'Copy Routing'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedPayMethod === 'Direct' && (
                    <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2 min-w-0">
                          <DirectPayLogo className="w-8 h-8" />
                          <div>
                            <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">{helperLabel} Contact</span>
                            <span className="font-mono font-black text-sm text-gray-900">{helperPhone || 'N/A'}</span>
                          </div>
                        </div>
                        {helperPhone && (
                          <button
                            type="button"
                            onClick={() => handleCopy(helperPhone, 'direct-phone')}
                            className="py-1 px-3 rounded-xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-extrabold text-xs flex items-center space-x-1 shrink-0 transition-colors"
                          >
                            {copiedKey === 'direct-phone' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedKey === 'direct-phone' ? 'Copied' : 'Copy'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Transaction ID Input */}
                  <div className="space-y-1.5 pt-1">
                    <label className="text-[11px] font-black text-gray-700 uppercase tracking-wider block">
                      Transaction ID (TxID) <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={payTxId}
                      onChange={(e) => {
                        setPayTxId(e.target.value);
                        if (e.target.value.trim()) setPayTxError('');
                      }}
                      placeholder={selectedPayMethod === 'Bank' ? 'e.g. Bank Ref / TxID' : 'e.g. 9J3K8L2P or TxID'}
                      className="w-full px-4 py-2.5 rounded-xl border border-gray-300 font-mono text-sm font-bold text-gray-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/10 uppercase transition-all placeholder:normal-case placeholder:font-normal placeholder:text-gray-400 bg-white"
                    />
                    {payTxError && (
                      <p className="text-[11px] text-red-600 font-bold bg-red-50 px-2.5 py-1.5 rounded-lg border border-red-100 flex items-center space-x-1">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{payTxError}</span>
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-between space-x-2 shrink-0">
              {payStep === 'DETAILS_TXID' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setPayStep('SELECT_METHOD');
                      setPayTxError('');
                    }}
                    className="py-2.5 px-4 rounded-xl bg-white hover:bg-gray-100 text-gray-700 font-bold text-xs border border-gray-200 active:scale-95 transition-all flex items-center space-x-1"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Change Method</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmPaymentDone}
                    disabled={isSubmittingPay}
                    className="flex-1 py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-black text-xs shadow-sm active:scale-95 transition-all flex items-center justify-center space-x-1.5 disabled:opacity-50"
                  >
                    {isSubmittingPay ? (
                      <span>Saving...</span>
                    ) : (
                      <>
                        <Check className="w-4 h-4" />
                        <span>Done</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPayModal(false)}
                  className="w-full py-2.5 rounded-xl bg-white hover:bg-gray-100 text-gray-700 font-bold text-xs border border-gray-200 active:scale-95 transition-all"
                >
                  Cancel
                </button>
              )}
            </div>

          </div>
        </div>
      )}

      {selectedItemForModal && (
        <CustomerOrderItemModal
          isOpen={!!selectedItemForModal}
          onClose={() => setSelectedItemForModal(null)}
          item={selectedItemForModal}
          order={order}
          validShopOrders={validShopOrders}
        />
      )}
    </div>
  );
};
