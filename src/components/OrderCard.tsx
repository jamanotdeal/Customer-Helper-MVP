import React, { useState, useEffect } from 'react';
import { Order, OrderStatus } from '@/types';
import { MapPin, ArrowRight, Clock, Calendar, CheckCircle2, XCircle, Truck, PackageCheck, AlertCircle, UserCheck, ShoppingBag, Eye, FileText, FileEdit, RotateCcw, Store, UserX, ChevronDown, ChevronUp, Phone } from 'lucide-react';
import { formatCreatedAt, formatPlacedDateTime, getElapsedTime, getDeliveryDurationText, getHelperUrgencyBgClass } from '@/lib/timeUtils';
import { useSecondTick } from '@/hooks/useSecondTick';
import { calculateDistanceKm } from '@/lib/pricing';
import { AsyncButton } from './ui/AsyncButton';
import { fallbackStore } from '@/lib/firebase';
import { isOrderFromStore } from '@/utils/orderUtils';
import { ServiceIcon, getServiceIconInfo } from './ServiceIcon';
import { formatItemQuantityUnit } from '@/lib/itemUtils';
import { getCachedHelperLabel } from '@/lib/helperLabel';
import { useHelperLabel } from '@/hooks/useHelperLabel';

interface OrderCardProps {
  order: Order;
  onClick: () => void;
  showDuration?: boolean;
  /** When true, card shows a "New" badge and timer; clicking marks as viewed */
  isNew?: boolean;
  /** Optional sequence index for active orders list (e.g. 1, 2, 3) */
  orderIndex?: number;
  /** When true, shows customer-optimised layout (no delivery location, created time, View Details button) */
  customerView?: boolean;
  /** When true, shows concise helper layout with only: what's needed, timer, status, and view details */
  helperActiveView?: boolean;
  /** When provided, overrides the initial collapsed state */
  defaultCollapsed?: boolean;
}

export const getStatusBadgeInfo = (status: OrderStatus, helperLabelOverride?: string) => {
  const hl = helperLabelOverride || getCachedHelperLabel();
  switch (status) {
    case 'PENDING':
      return { label: `Pending ${hl}`, color: 'bg-amber-100 text-amber-800 border-amber-200', icon: Clock };
    case 'ACCEPTED':
      return { label: `${hl} Assigned`, color: 'bg-blue-100 text-blue-800 border-blue-200', icon: CheckCircle2 };
    case 'PURCHASED_EXECUTED':
      return { label: 'Purchased / Executed', color: 'bg-indigo-100 text-indigo-800 border-indigo-200', icon: PackageCheck };
    case 'ON_THE_WAY':
      return { label: 'On The Way', color: 'bg-emerald-100 text-emerald-800 border-emerald-300 animate-pulse', icon: Truck };
    case 'ARRIVED':
      return { label: 'Arrived at Location', color: 'bg-emerald-500 text-white border-emerald-600', icon: MapPin };
    case 'DELIVERED':
      return { label: 'Completed', color: 'bg-gray-100 text-gray-700 border-gray-200', icon: CheckCircle2 };
    case 'CANCELED':
    case 'CANCELLED' as any:
      return { label: 'Cancelled', color: 'bg-red-100 text-red-700 border-red-200', icon: XCircle };
    default:
      return { label: status, color: 'bg-gray-100 text-gray-800', icon: Clock };
  }
};

// Each status gets a unique card accent to make orders feel visually distinct
const getCardAccent = (status: OrderStatus) => {
  switch (status) {
    case 'PENDING':
      return {
        border: 'border-amber-200',
        bar: 'bg-amber-400',
        bg: 'bg-gradient-to-br from-white to-amber-50/40',
        locationBg: 'bg-amber-50/60 border-amber-100',
      };
    case 'ACCEPTED':
      return {
        border: 'border-blue-200',
        bar: 'bg-blue-400',
        bg: 'bg-gradient-to-br from-white to-blue-50/40',
        locationBg: 'bg-blue-50/60 border-blue-100',
      };
    case 'PURCHASED_EXECUTED':
      return {
        border: 'border-indigo-200',
        bar: 'bg-indigo-400',
        bg: 'bg-gradient-to-br from-white to-indigo-50/40',
        locationBg: 'bg-indigo-50/50 border-indigo-100',
      };
    case 'ON_THE_WAY':
      return {
        border: 'border-emerald-300',
        bar: 'bg-emerald-500',
        bg: 'bg-gradient-to-br from-white to-emerald-50/50',
        locationBg: 'bg-emerald-50/70 border-emerald-100',
      };
    case 'ARRIVED':
      return {
        border: 'border-teal-300',
        bar: 'bg-teal-500',
        bg: 'bg-gradient-to-br from-white to-teal-50/50',
        locationBg: 'bg-teal-50/70 border-teal-100',
      };
    case 'DELIVERED':
      return {
        border: 'border-gray-200',
        bar: 'bg-gray-300',
        bg: 'bg-white',
        locationBg: 'bg-gray-50/70 border-gray-100',
      };
    case 'CANCELED':
    case 'CANCELLED' as any:
      return {
        border: 'border-red-200',
        bar: 'bg-red-400',
        bg: 'bg-gradient-to-br from-white to-red-50/30',
        locationBg: 'bg-red-50/50 border-red-100',
      };
    default:
      return {
        border: 'border-gray-100',
        bar: 'bg-gray-200',
        bg: 'bg-white',
        locationBg: 'bg-gray-50/70 border-gray-100',
      };
  }
};

export const OrderCard: React.FC<OrderCardProps> = ({
  order: rawOrder,
  onClick,
  showDuration = false,
  isNew = false,
  orderIndex,
  customerView = false,
  helperActiveView = false,
  defaultCollapsed,
}) => {
  const { label: helperLabel } = useHelperLabel();
  const order = fallbackStore.resolveOrderLocations(rawOrder);
  const isCanceledOrder =
    order.status === 'CANCELED' ||
    (order.status as string) === 'CANCELLED' ||
    order.cancellationRequest?.status === 'APPROVED';
  const badge = isCanceledOrder
    ? { label: 'Cancelled', color: 'bg-red-100 text-red-700 border-red-200', icon: XCircle }
    : getStatusBadgeInfo(order.status, helperLabel);
  const accent = isCanceledOrder
    ? {
        border: 'border-red-200',
        bar: 'bg-red-400',
        bg: 'bg-gradient-to-br from-white to-red-50/30',
        locationBg: 'bg-red-50/50 border-red-100',
      }
    : getCardAccent(order.status);
  const BadgeIcon = badge.icon;
  const isDone =
    order.status === 'DELIVERED' ||
    (order.status as string) === 'COMPLETED' ||
    isCanceledOrder;
  const urgency = getHelperUrgencyBgClass(order, isDone);

  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    return defaultCollapsed !== undefined ? defaultCollapsed : isDone;
  });

  useEffect(() => {
    if (!isDone) {
      setIsCollapsed(false);
    }
  }, [isDone]);

  const [elapsed, setElapsed] = useState(() =>
    isDone
      ? getDeliveryDurationText(order)
      : getElapsedTime(order)
  );
  const fromStore = isOrderFromStore(order);
  const serviceInfo = getServiceIconInfo(order.service);
  const isCustomerPaid = Boolean(order.customerPayment?.transactionId || order.isPaid);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const customerUser = order.customerId ? fallbackStore.users.get(order.customerId) : undefined;
  const customerPhoto = customerUser?.photoURL;
  const customerInitial = ((order.customerName || 'Customer').trim().charAt(0) || 'C').toUpperCase();

  // One shared clock for every card on screen, paused while the app is hidden,
  // instead of one interval per card ticking behind a dark screen.
  const tick = useSecondTick(!isDone);

  useEffect(() => {
    setElapsed(isDone ? getDeliveryDurationText(order) : getElapsedTime(order));
  }, [order, isDone, tick]);


  // For blocked user orders: track if 5 minutes have passed since order creation
  const [isBlocked5MinsPassed, setIsBlocked5MinsPassed] = useState<boolean>(() => {
    if (!order.isBlockedUserOrder || !order.createdAt) return false;
    return (Date.now() - new Date(order.createdAt).getTime()) >= 5 * 60 * 1000;
  });

  useEffect(() => {
    if (!order.isBlockedUserOrder || !order.createdAt) return;
    const check = () => {
      setIsBlocked5MinsPassed((Date.now() - new Date(order.createdAt).getTime()) >= 5 * 60 * 1000);
    };
    check();
    const t = setInterval(check, 10000);
    return () => clearInterval(t);
  }, [order.isBlockedUserOrder, order.createdAt]);

  // Dynamic card container classes for helper views
  const getHelperCardContainerStyle = () => {
    if (customerView) return `${accent.border} ${accent.bg}`;
    if (urgency.urgencyLevel === 'red') {
      return 'bg-gradient-to-br from-red-100/90 via-rose-50 to-red-100/90 border-2 border-red-400 shadow-md shadow-red-100 ring-2 ring-red-300/80';
    }
    if (urgency.urgencyLevel === 'yellow') {
      return 'bg-gradient-to-br from-amber-100/90 via-yellow-50 to-amber-100/90 border-2 border-amber-400 shadow-sm shadow-amber-100 ring-2 ring-amber-300/80';
    }
    if (isNew) {
      return 'border-blue-300 bg-gradient-to-br from-white to-blue-50/50 ring-2 ring-blue-200';
    }
    return `${accent.border} ${accent.bg}`;
  };

  const getHelperTopBarColor = () => {
    if (customerView) return accent.bar;
    if (urgency.urgencyLevel === 'red') return 'bg-red-600 animate-pulse';
    if (urgency.urgencyLevel === 'yellow') return 'bg-amber-500';
    if (isNew) return 'bg-blue-500';
    return accent.bar;
  };

  if (helperActiveView) {
    if (isDone && isCollapsed) {
      return (
        <div
          className={`rounded-2xl border shadow-2xs hover:shadow-sm transition-all duration-200 overflow-hidden ${
            isCanceledOrder
              ? 'bg-rose-50/40 border-rose-200/80 hover:border-rose-300'
              : 'bg-white border-gray-200 hover:border-gray-300'
          }`}
        >
          {/* Top minimal status bar */}
          <div className={`h-1 w-full ${isCanceledOrder ? 'bg-red-400' : 'bg-gray-400'}`} />

          <div className="flex items-center justify-between p-3 gap-2">
            {/* Left section: ID badge + service title + customer */}
            <div
              onClick={onClick}
              className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
              title="Click to view details"
            >
              <span className="bg-slate-900 text-white font-black font-mono text-[10px] px-2 py-0.5 rounded shrink-0 shadow-xs">
                #{order.id}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-extrabold text-gray-900 text-xs truncate">
                    {order.service || order.title || 'Service Needed'}
                  </span>
                  {fromStore && (
                    <span className="text-[9px] font-black px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 border border-purple-200 shrink-0">
                      Store
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-gray-500 font-medium truncate mt-0.5">
                  <span className="w-4 h-4 rounded-full overflow-hidden shrink-0 inline-flex items-center justify-center bg-emerald-100 text-emerald-800 font-black text-[9px] border border-emerald-200">
                    {customerPhoto && !avatarFailed ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={customerPhoto}
                        alt={order.customerName || 'Customer'}
                        onError={() => setAvatarFailed(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      customerInitial
                    )}
                  </span>
                  <span className="truncate">{order.customerName || 'Customer'}</span>
                  {(() => {
                    const custPhone = order.alternativePhone || order.customerPhone;
                    if (!custPhone) return null;
                    const cleanDigits = custPhone.replace(/\D/g, '');
                    const waNumber = cleanDigits.startsWith('880')
                      ? cleanDigits
                      : cleanDigits.startsWith('0')
                        ? `88${cleanDigits}`
                        : `880${cleanDigits}`;
                    return (
                      <span className="inline-flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <a
                          href={`tel:${custPhone}`}
                          onClick={(e) => e.stopPropagation()}
                          title={`Call ${custPhone}`}
                          className="w-5 h-5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center shadow-xs transition-all active:scale-90"
                        >
                          <Phone className="w-2.5 h-2.5" />
                        </a>
                        <a
                          href={`https://wa.me/${waNumber}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title={`WhatsApp ${custPhone}`}
                          className="w-5 h-5 rounded-md bg-[#25D366] hover:bg-[#1ebe5d] text-white inline-flex items-center justify-center shadow-xs transition-all active:scale-90"
                        >
                          <svg className="w-3 h-3 fill-current" viewBox="0 0 24 24">
                            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                          </svg>
                        </a>
                      </span>
                    );
                  })()}
                  {order.deliveredAt && (
                    <span className="shrink-0 text-gray-400">• {formatPlacedDateTime(order.deliveredAt)}</span>
                  )}
                  {isCanceledOrder && order.cancelledAt && (
                    <span className="shrink-0 text-red-500">• {formatPlacedDateTime(order.cancelledAt)}</span>
                  )}
                </div>
              </div>
            </div>

            {/* Right section: Status badge + Toggle expand button */}
            <div className="flex items-center gap-1.5 shrink-0">
              <span className={`flex items-center space-x-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full border shrink-0 ${badge.color}`}>
                <BadgeIcon className="w-2.5 h-2.5" />
                <span>{badge.label}</span>
              </span>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsCollapsed(false);
                }}
                className="p-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 hover:text-gray-900 transition-colors cursor-pointer"
                title="Expand order"
                aria-label="Expand order"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        className={`rounded-3xl border shadow-soft hover:shadow-lg transition-all duration-200 overflow-hidden ${getHelperCardContainerStyle()}`}
      >
        {/* Status accent bar at top */}
        <div className={`h-1.5 w-full ${getHelperTopBarColor()}`} />

        <div className="p-4 space-y-3">
          {/* Top metadata row: Order ID & Status badge (top-left) & Timer (top-right) */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Status */}
              <span className={`flex items-center space-x-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full border shrink-0 ${badge.color}`}>
                <BadgeIcon className="w-2.5 h-2.5" />
                <span>{badge.label}</span>
              </span>
              <span className="bg-slate-900 text-white font-black font-mono text-[10px] px-2 py-0.5 rounded-md shrink-0 shadow-xs">
                #{order.id}
              </span>
              {fromStore && (
                <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 border border-purple-200 text-[10px] font-black shadow-xs shrink-0">
                  <Store className="w-2.5 h-2.5 text-purple-600" />
                  <span>Store</span>
                </span>
              )}
              {order.needDeliveryBack && (
                <span className="flex items-center justify-center bg-indigo-600 text-white p-1 rounded-md shadow-sm" title="Two-Way Delivery">
                  <RotateCcw className="w-3.5 h-3.5 font-black" strokeWidth={3} />
                </span>
              )}
            </div>
            <div className="flex items-center space-x-1.5 shrink-0">
              {/* Updated Badge */}
              {order.updatedByCustomer && (
                <span className="flex items-center space-x-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-500 to-orange-500 text-white border border-amber-600 shrink-0 shadow-sm animate-pulse">
                  <FileEdit className="w-2.5 h-2.5 text-white" />
                  <span>Updated</span>
                </span>
              )}

              {/* Timer */}
              <span className={`text-xs font-black px-2.5 py-1 rounded-lg inline-flex items-center space-x-1 border shrink-0 ${
                urgency.isPaused
                  ? 'text-indigo-900 bg-indigo-100 border-indigo-200 font-mono'
                  : urgency.urgencyLevel === 'red'
                  ? 'text-red-950 bg-red-200 border-red-400 animate-pulse font-mono'
                  : urgency.urgencyLevel === 'yellow'
                  ? 'text-amber-950 bg-amber-200 border-amber-400 font-mono'
                  : 'text-red-800 bg-red-50 border-red-100 font-mono'
              }`} title={urgency.isPaused ? 'Two-Way Order: Timer is paused until scheduled return' : undefined}>
                <Clock className={`w-4 h-4 ${urgency.isPaused ? 'text-indigo-600' : urgency.urgencyLevel === 'red' ? 'text-red-700 animate-spin' : 'text-red-600 animate-spin-slow'}`} />
                <span>{urgency.isPaused ? `⏸ ${elapsed}` : elapsed}</span>
              </span>

              {/* Collapse button for finished orders */}
              {isDone && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsCollapsed(true);
                  }}
                  className="p-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 hover:text-gray-900 transition-colors ml-0.5 cursor-pointer"
                  title="Collapse order"
                  aria-label="Collapse order"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Service title full width with service icon */}
          <div className="flex items-center gap-2.5">
            <span className={`p-2 rounded-xl border ${serviceInfo.bgClass} ${serviceInfo.borderClass} ${serviceInfo.colorClass} shrink-0 flex items-center justify-center shadow-xs`}>
              <ServiceIcon service={order.service} className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="font-extrabold text-gray-900 text-sm leading-snug line-clamp-2">
                {order.service || order.title || 'Service Needed'}
              </h3>
              {order.items && order.items.length > 0 && (
                <p className="text-xs font-medium text-gray-600 truncate mt-0.5">
                  {order.items
                    .map((item) => {
                      const name = item.selectedOptionName
                        ? `${item.name} (${item.selectedOptionName})`
                        : item.name;
                      const qtyText = item.quantity
                        ? formatItemQuantityUnit(item.quantity, item.unit, item.qty)
                        : item.qty?.trim();
                      return qtyText ? `${name} (${qtyText})` : name;
                    })
                    .join(', ')}
                </p>
              )}
            </div>
          </div>

          {/* Customer Name & Short Delivery Address */}
          <div className="flex flex-col gap-1 py-1.5 px-2.5 rounded-xl bg-gray-50/80 border border-gray-100 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <div className="w-7 h-7 rounded-full overflow-hidden shrink-0 flex items-center justify-center bg-emerald-100 text-emerald-800 font-black text-xs border border-emerald-200 mt-0.5">
                  {customerPhoto && !avatarFailed ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={customerPhoto}
                      alt={order.customerName || 'Customer'}
                      onError={() => setAvatarFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    customerInitial
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-gray-900 flex items-center gap-1.5 flex-wrap leading-snug">
                    <span className="truncate">{order.customerName || 'Customer'}</span>
                    {isCustomerPaid && (
                      <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-black shadow-xs shrink-0">
                        <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                        <span>Customer Paid</span>
                      </span>
                    )}
                    {fromStore && (
                      <span className="px-1.5 py-0.2 rounded bg-purple-600 text-white text-[9px] font-black tracking-wide">
                        STORE
                      </span>
                    )}
                  </div>
                  {(order.alternativePhone || order.customerPhone) && (
                    <p className="text-[10px] font-mono font-semibold text-gray-500 leading-tight mt-0.5">
                      {order.alternativePhone || order.customerPhone}
                    </p>
                  )}
                </div>
              </div>
              {(() => {
                const custPhone = order.alternativePhone || order.customerPhone;
                if (!custPhone) return null;
                const cleanDigits = custPhone.replace(/\D/g, '');
                const waNumber = cleanDigits.startsWith('880')
                  ? cleanDigits
                  : cleanDigits.startsWith('0')
                    ? `88${cleanDigits}`
                    : `880${cleanDigits}`;
                return (
                  <div className="inline-flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <a
                      href={`tel:${custPhone}`}
                      onClick={(e) => e.stopPropagation()}
                      title={`Call ${custPhone}`}
                      className="w-7 h-7 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs transition-all active:scale-90"
                    >
                      <Phone className="w-3.5 h-3.5" />
                    </a>
                    <a
                      href={`https://wa.me/${waNumber}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title={`WhatsApp ${custPhone}`}
                      className="w-7 h-7 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white flex items-center justify-center shadow-xs transition-all active:scale-90"
                    >
                      <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                      </svg>
                    </a>
                  </div>
                );
              })()}
            </div>
            {order.deliveryLocation?.address && (
              <div className="flex items-center gap-1 text-gray-600 text-[11px] font-medium min-w-0">
                <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                <span className="truncate">{order.deliveryLocation.address}</span>
              </div>
            )}
          </div>


          {/* Completed time chip — only for DELIVERED orders */}
          {order.status === 'DELIVERED' && order.deliveredAt && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-xl w-fit">
              <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
              <span>Completed: {formatPlacedDateTime(order.deliveredAt)}</span>
            </div>
          )}

          {/* Helper Private Note Tag if present */}
          {order.helperNote && (
            <div className="flex items-center space-x-1 text-[11px] font-bold text-purple-900 bg-purple-100/90 border border-purple-200 px-2.5 py-1 rounded-xl truncate">
              <FileText className="w-3 h-3 text-purple-700 shrink-0" />
              <span className="truncate">Note: {order.helperNote}</span>
            </div>
          )}

          {/* View Details action */}
          <AsyncButton
            onClick={(e) => {
              e.stopPropagation();
              onClick();
            }}
            className="w-full py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white font-extrabold text-xs flex items-center justify-center space-x-2 transition-all shadow-sm"
          >
            <span>View Details</span>
            <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </AsyncButton>
        </div>
      </div>
    );
  }

  if (customerView) {
    const isCompleted = order.status === 'DELIVERED' || (order.status as string) === 'COMPLETED';
    const isCancelled = isCanceledOrder;
    const isRunning = !isCompleted && !isCancelled;

    // Running = green, Completed = gray, Cancelled = red
    const cardBorder = isCancelled
      ? 'border-red-200 hover:border-red-300 shadow-red-100/30'
      : isCompleted
      ? 'border-gray-200 hover:border-gray-300 shadow-gray-100/30'
      : 'border-emerald-300 hover:border-emerald-400 ring-1 ring-emerald-100/80 shadow-emerald-100/30';

    const cardBg = isCancelled
      ? 'bg-gradient-to-br from-white via-rose-50/20 to-red-50/40'
      : isCompleted
      ? 'bg-gradient-to-br from-white via-gray-50/40 to-gray-100/50'
      : 'bg-gradient-to-br from-white via-white to-emerald-50/40';

    const topBarColor = isCancelled
      ? 'bg-red-500'
      : isCompleted
      ? 'bg-gray-400'
      : 'bg-emerald-500';

    const iconStyle = isCancelled
      ? 'p-2 rounded-xl border border-red-200 bg-red-50 text-red-600 shrink-0 flex items-center justify-center shadow-2xs'
      : isCompleted
      ? 'p-2 rounded-xl border border-gray-200 bg-gray-100 text-gray-500 shrink-0 flex items-center justify-center shadow-2xs'
      : `p-2 rounded-xl border ${serviceInfo.bgClass} ${serviceInfo.borderClass} ${serviceInfo.colorClass} shrink-0 flex items-center justify-center shadow-xs`;

    const titleColor = isCancelled
      ? 'text-red-950'
      : isCompleted
      ? 'text-gray-700'
      : 'text-gray-900';

    const customerBadge = isCancelled
      ? { label: 'Cancelled', color: 'bg-red-100 text-red-700 border-red-200', icon: XCircle }
      : isCompleted
      ? { label: 'Completed', color: 'bg-gray-100 text-gray-700 border-gray-300', icon: CheckCircle2 }
      : order.status === 'PENDING'
      ? { label: `Pending ${helperLabel}`, color: 'bg-emerald-50 text-emerald-800 border-emerald-300 animate-pulse', icon: Clock }
      : { ...badge, color: 'bg-emerald-100 text-emerald-800 border-emerald-300' };

    const CustomerBadgeIcon = customerBadge.icon;

    return (
      <div
        onClick={onClick}
        className={`rounded-3xl border shadow-soft hover:shadow-lg transition-all duration-200 cursor-pointer active:scale-[0.99] overflow-hidden ${cardBorder} ${cardBg}`}
      >
        {/* Status accent bar at top: green for running, gray for completed, red for cancelled */}
        <div className={`h-1.5 w-full ${topBarColor}`} />

        <div className="p-4 sm:p-5">
          <div className="flex items-start justify-between">
            <div className="min-w-0 flex-1 pr-3">
              <div className="flex items-center gap-2.5 mb-1.5">
                <span className={iconStyle}>
                  <ServiceIcon service={order.service} className="w-5 h-5" />
                </span>
                <div className="min-w-0">
                  <h3 className={`font-extrabold ${titleColor} text-base leading-tight line-clamp-2`}>
                    {order.service || order.title || 'Service Needed'}
                  </h3>
                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                    <span className="font-mono text-[10px] font-bold text-gray-500 bg-gray-100/90 px-1.5 py-0.5 rounded border border-gray-200/80">
                      #{order.id}
                    </span>
                    {order.createdAt ? (
                      <span className="text-[11px] font-semibold text-gray-400 flex items-center space-x-1">
                        <Clock className="w-3 h-3 text-gray-400" />
                        <span>{formatPlacedDateTime(order.createdAt)}</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            {/* Status badge: always clearly visible with appropriate state color */}
            <div className="shrink-0">
              <span
                className={`flex items-center space-x-1 text-[10px] font-extrabold px-2.5 py-1 rounded-full border ${customerBadge.color}`}
              >
                <CustomerBadgeIcon className="w-3 h-3" />
                <span>{customerBadge.label}</span>
              </span>
            </div>
          </div>

          {/* Blocked order badge: shown only after 5 minutes of placing the order */}
          {order.isBlockedUserOrder && isBlocked5MinsPassed && order.status === 'PENDING' && (
            <div className="mt-3 flex items-center gap-2 p-2.5 rounded-2xl bg-red-50 border border-red-200 animate-in fade-in duration-300">
              <UserX className="w-4 h-4 text-red-600 shrink-0" />
              <span className="text-xs font-extrabold text-red-800 leading-tight flex-1">No available {helperLabel} found</span>
              <span className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-extrabold">
                <AlertCircle className="w-2.5 h-2.5" />
                <span>Not Found</span>
              </span>
            </div>
          )}

          {/* View Details button: ONLY shown for active/running orders */}
          {isRunning && (
            <AsyncButton
              onClick={(e) => {
                e.stopPropagation();
                onClick();
              }}
              className="w-full mt-3.5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white font-extrabold text-sm flex items-center justify-center space-x-2 transition-all shadow-sm"
            >
              <span>View Details</span>
              <ArrowRight className="w-4 h-4 ml-1" />
            </AsyncButton>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={onClick}
      className={`rounded-3xl border shadow-soft hover:shadow-lg transition-all duration-200 cursor-pointer active:scale-[0.99] overflow-hidden ${getHelperCardContainerStyle()}`}
    >
      {/* Status accent bar at top */}
      <div className={`h-1.5 w-full ${getHelperTopBarColor()}`} />

      <div className="p-5">
        {/* Header row: customer name + new badge (right) */}
        <div className="flex items-start justify-between mb-3">
          <div className="min-w-0 flex-1 pr-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`p-2 rounded-xl border ${serviceInfo.bgClass} ${serviceInfo.borderClass} ${serviceInfo.colorClass} shrink-0 flex items-center justify-center shadow-xs`}>
                <ServiceIcon service={order.service} className="w-5 h-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h3 className="font-extrabold text-gray-900 text-base leading-tight line-clamp-1">
                    {order.customerName || 'Customer'}
                  </h3>
                  {(() => {
                    const custPhone = order.alternativePhone || order.customerPhone;
                    if (!custPhone) return null;
                    const cleanDigits = custPhone.replace(/\D/g, '');
                    const waNumber = cleanDigits.startsWith('880')
                      ? cleanDigits
                      : cleanDigits.startsWith('0')
                        ? `88${cleanDigits}`
                        : `880${cleanDigits}`;
                    return (
                      <div className="inline-flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <a
                          href={`tel:${custPhone}`}
                          onClick={(e) => e.stopPropagation()}
                          title={`Call ${custPhone}`}
                          className="w-6 h-6 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center shadow-xs transition-all active:scale-90"
                        >
                          <Phone className="w-3 h-3" />
                        </a>
                        <a
                          href={`https://wa.me/${waNumber}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title={`WhatsApp ${custPhone}`}
                          className="w-6 h-6 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white flex items-center justify-center shadow-xs transition-all active:scale-90"
                        >
                          <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                          </svg>
                        </a>
                      </div>
                    );
                  })()}
                  {isCustomerPaid && (
                    <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-black shadow-xs shrink-0">
                      <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                      <span>Customer Paid</span>
                    </span>
                  )}
                  {fromStore && (
                    <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 border border-purple-200 text-[10px] font-black shadow-xs shrink-0">
                      <Store className="w-2.5 h-2.5 text-purple-600" />
                      <span>Store</span>
                    </span>
                  )}
                </div>
                {(order.alternativePhone || order.customerPhone) && (
                  <p className="text-[10px] font-mono font-semibold text-gray-500 leading-tight mt-0.5">
                    {order.alternativePhone || order.customerPhone}
                  </p>
                )}
              </div>
            </div>
            <span className="inline-block mt-1 bg-slate-900 text-white font-black font-mono text-[10px] px-2 py-0.5 rounded-md shadow-xs">
              #{order.id}
            </span>
          </div>

          <div className="flex flex-col items-end space-y-1.5 shrink-0">
            {/* Status badge */}
            <span
              className={`flex items-center space-x-1 text-[10px] font-extrabold px-2.5 py-1 rounded-full border ${badge.color}`}
            >
              <BadgeIcon className="w-3 h-3" />
              <span>{badge.label}</span>
            </span>

            {/* Updated badge */}
            {order.updatedByCustomer && (
              <span className="flex items-center space-x-1 text-[10px] font-black px-2.5 py-1 rounded-full bg-gradient-to-r from-amber-500 to-orange-500 text-white border border-amber-600 shadow-sm animate-pulse">
                <FileEdit className="w-3 h-3 text-white" />
                <span>Updated</span>
              </span>
            )}

            {/* New badge for helper unviewed orders */}
            {isNew && (
              <span className="flex items-center space-x-1 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-blue-500 text-white animate-pulse shadow-sm">
                <Eye className="w-3 h-3" />
                <span>New</span>
              </span>
            )}
          </div>
        </div>

        {/* Created time + elapsed timer row */}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="flex items-center space-x-1.5 text-[11px] font-semibold text-gray-600 bg-gray-50 px-2.5 py-1.5 rounded-xl border border-gray-100">
            <Calendar className="w-3 h-3 text-gray-400" />
            <span>{formatPlacedDateTime(order.createdAt)}</span>
          </div>

          {(showDuration || isNew) && (
            <div className={`flex items-center space-x-1.5 text-[11px] font-bold px-2.5 py-1.5 rounded-xl ${
              isNew
                ? 'text-blue-700 bg-blue-50 border border-blue-100'
                : 'text-emerald-800 bg-emerald-50/80 border border-emerald-100'
            }`}>
              <Clock className={`w-3 h-3 ${isNew ? 'text-blue-500' : 'text-emerald-600 animate-spin-slow'}`} />
              <span>{isDone ? `Done in: ${elapsed}` : elapsed}</span>
            </div>
          )}

          {order.helperId && (
            <div className="flex items-center space-x-1 text-[11px] font-bold text-teal-800 bg-teal-50 px-2.5 py-1.5 rounded-xl border border-teal-100">
              <UserCheck className="w-3.5 h-3.5 text-teal-600" />
              <span>{order.helperName || 'Assigned'}</span>
            </div>
          )}
        </div>


        {/* Locations Flow */}
        {(() => {
          const distKm = (order.pickupLocation?.lat && order.pickupLocation?.lng && order.deliveryLocation?.lat && order.deliveryLocation?.lng)
            ? calculateDistanceKm(order.pickupLocation.lat, order.pickupLocation.lng, order.deliveryLocation.lat, order.deliveryLocation.lng).toFixed(1)
            : null;
          return (
            <div className={`flex items-center text-xs text-gray-600 space-x-2 py-2.5 px-3 rounded-2xl ${accent.locationBg} border mb-2`}>
              <div className="flex items-center space-x-1 min-w-0 flex-1">
                <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">{order.pickupLocation?.address || `Local ${helperLabel} Area`}</span>
              </div>
              <div className="flex items-center space-x-1 shrink-0">
                {distKm && (
                  <span className="text-[10px] font-black text-emerald-800 bg-emerald-100/90 px-1.5 py-0.5 rounded-md border border-emerald-200">
                    {distKm} km
                  </span>
                )}
                <ArrowRight className="w-3.5 h-3.5 text-gray-400" />
              </div>
              <div className="flex items-center space-x-1 min-w-0 flex-1">
                <span className="truncate font-semibold text-gray-900">{order.deliveryLocation.address}</span>
              </div>
            </div>
          );
        })()}

        {/* Bottom row: fee / fee pending */}
        <div className="flex items-center justify-between text-xs pt-1">
          <span className="text-gray-400 font-medium text-[11px]">
            {order.items?.length ? `${order.items.length} item${order.items.length !== 1 ? 's' : ''}` : ''}
          </span>
          <div className="flex items-center space-x-2">
            {order.appliedDuePayment && order.appliedDuePayment.amount > 0 && (
              <span className="text-[10px] bg-red-50 text-red-700 px-2 py-0.5 rounded-lg border border-red-200 font-extrabold flex items-center space-x-1">
                <span>+৳{order.appliedDuePayment.amount} বাকি</span>
              </span>
            )}
            {order.feeAdjustment && order.feeAdjustment.status === 'PENDING' && (
              <span className="text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded-lg border border-amber-200 font-bold flex items-center space-x-1">
                <AlertCircle className="w-3 h-3" />
                <span>Fee Adjustment</span>
              </span>
            )}
            <span className={`font-bold px-3 py-1.5 rounded-xl text-[12px] ${
              order.isFreeDelivery
                ? 'bg-amber-100 text-amber-900 border border-amber-300'
                : 'text-emerald-700 bg-emerald-50'
            }`}>
              {(() => {
                if (order.isFreeDelivery) return '🎁 Free Delivery (৳0)';
                const maxLim = fallbackStore.pricingSettings.feeCalculatorMaxLimit ?? 70;
                const customStoreFeeVal = fallbackStore.pricingSettings.customStorePricingEnabled === false ? 0 : (order.customStoreFee || 0);
                const totalCardFee = (order.deliveryFee || 0) + (order.processingFee || 0) + customStoreFeeVal;
                if (maxLim > 0 && Math.max(order.deliveryFee || 0, totalCardFee) > maxLim && !order.exceededFeeConfirmed) return 'Fee: N/A';
                if (order.feeAdjustment?.status === 'APPROVED') return `৳${order.feeAdjustment.amount} fee`;
                return order.deliveryFee > 0 ? `৳${order.deliveryFee} fee` : 'Fee Pending';
              })()}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
