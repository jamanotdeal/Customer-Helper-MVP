'use client';

import React, { useMemo, useState } from 'react';
import { Order, Shop, ShopOrder } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { getItemQuantityNum } from '@/lib/itemUtils';
import { PaginationControl } from './PaginationControl';
import { useHelperLabel } from '@/hooks/useHelperLabel';
import {
  X,
  Store,
  Bike,
  ShoppingBag,
  ChevronRight,
  Clock,
  User,
  Users,
} from 'lucide-react';

interface ShopTodayOrdersModalProps {
  shop: Shop;
  onClose: () => void;
  onSelectOrder: (orderId: string) => void;
}

interface TodayStoreOrderEntry {
  orderId: string;
  order?: Order;
  shopOrder?: ShopOrder;
  amount: number;
  timestamp: string;
  helperId: string;
  helperName: string;
  helperPhone?: string;
  customerName: string;
  status: string;
  itemsSummary: string;
}

export const ShopTodayOrdersModal: React.FC<ShopTodayOrdersModalProps> = ({
  shop,
  onClose,
  onSelectOrder,
}) => {
  const { plural: helperPlural } = useHelperLabel();
  const getLocalYYYYMMDD = (d: Date = new Date()): string => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const todayStr = getLocalYYYYMMDD(new Date());
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayStr = getLocalYYYYMMDD(yesterdayDate);

  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [viewMode, setViewMode] = useState<'BY_HELPER' | 'ALL_ORDERS'>('BY_HELPER');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const todayEntries = useMemo((): TodayStoreOrderEntry[] => {
    const targetShopId = shop.id;
    const storeUserId = shop.ownerUserId || (targetShopId.startsWith('store-') ? targetShopId.replace('store-', '') : targetShopId);
    const storeName = shop.name || '';

    const [selYear, selMonth, selDay] = selectedDate.split('-').map((n) => parseInt(n, 10));
    const isSelectedDay = (dateStr?: string) => {
      if (!dateStr || !selYear || !selMonth || !selDay) return false;
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return false;
      return d.getFullYear() === selYear && d.getMonth() + 1 === selMonth && d.getDate() === selDay;
    };

    const entries: TodayStoreOrderEntry[] = [];
    const seenParentOrderIds = new Set<string>();

    const allShopOrders = Array.from(fallbackStore.shopOrders.values()).filter((so) => {
      return (
        so.shopId === targetShopId ||
        so.shopId === storeUserId ||
        so.shopId === `store-${storeUserId}` ||
        (so.matchedShopId && (
          so.matchedShopId === targetShopId ||
          so.matchedShopId === storeUserId ||
          so.matchedShopId === `store-${storeUserId}`
        ))
      );
    });

    allShopOrders.forEach((so) => {
      seenParentOrderIds.add(so.parentOrderId);
      const parentOrder = fallbackStore.orders.get(so.parentOrderId);
      const isCanceled =
        so.status === 'CANCELED' ||
        (so.status as string) === 'CANCELLED' ||
        parentOrder?.status === 'CANCELED' ||
        (parentOrder?.status as string) === 'CANCELLED';
      if (isCanceled) return;

      const isCompleted =
        so.status === 'DELIVERED' ||
        so.status === 'HANDOVER' ||
        parentOrder?.status === 'DELIVERED' ||
        (parentOrder?.status as string) === 'COMPLETED';
      if (!isCompleted) return;

      const saleDateStr = parentOrder
        ? (parentOrder.deliveredAt || parentOrder.createdAt)
        : (so.createdAt || so.updatedAt);
      if (!isSelectedDay(saleDateStr)) return;

      let price = 0;
      if (so.price && Number(so.price) > 0) {
        price = Number(so.price);
      } else if (so.itemsWithPrice && so.itemsWithPrice.length > 0) {
        price = so.itemsWithPrice.reduce((sum, it) => sum + ((Number(it.price) || 0) * getItemQuantityNum(it)), 0);
      } else if (parentOrder?.items && parentOrder.items.length > 0) {
        const storeItems = parentOrder.items.filter(
          (it) => it.storeId === targetShopId || it.storeId === storeUserId || (storeName && it.storeName === storeName)
        );
        if (storeItems.length > 0) {
          price = storeItems.reduce((sum, it) => sum + ((Number(it.price) || 0) * getItemQuantityNum(it)), 0);
        } else if (parentOrder.shopId === targetShopId || parentOrder.shopId === storeUserId) {
          price = parentOrder.productCost || 0;
        }
      } else if (parentOrder && (parentOrder.shopId === targetShopId || parentOrder.shopId === storeUserId)) {
        price = parentOrder.productCost || 0;
      }

      const helperId = parentOrder?.helperId || 'UNASSIGNED';
      const helperUser = helperId !== 'UNASSIGNED' ? fallbackStore.users.get(helperId) : undefined;
      const helperName = helperUser?.displayName || parentOrder?.helperName || 'Unassigned / Direct';
      const helperPhone = helperUser?.alternativePhone || helperUser?.phoneNumber || parentOrder?.helperPhone;

      const itemsSummary = so.itemsWithPrice && so.itemsWithPrice.length > 0
        ? so.itemsWithPrice.map((i) => `${i.name}${i.unit ? ` (${i.unit})` : ''}`).join(', ')
        : parentOrder?.items && parentOrder.items.length > 0
          ? parentOrder.items.map((i) => `${i.name}${i.qty ? ` (${i.qty})` : ''}`).join(', ')
          : so.requestText || parentOrder?.title || 'Store Order';

      entries.push({
        orderId: so.parentOrderId || so.id,
        order: parentOrder,
        shopOrder: so,
        amount: price,
        timestamp: saleDateStr || so.createdAt,
        helperId,
        helperName,
        helperPhone,
        customerName: parentOrder?.customerName || 'Customer',
        status: parentOrder?.status || so.status,
        itemsSummary,
      });
    });

    // Fallback: main orders referencing this shop without a ShopOrder record
    fallbackStore.orders.forEach((mo) => {
      if (seenParentOrderIds.has(mo.id)) return;
      const matchesShop =
        mo.shopId === targetShopId ||
        mo.shopId === storeUserId ||
        mo.selectedShopIds?.includes(targetShopId) ||
        mo.selectedShopIds?.includes(storeUserId) ||
        mo.items?.some((it) => it.storeId === targetShopId || it.storeId === storeUserId || (storeName && it.storeName === storeName));
      if (!matchesShop) return;

      const isCanceled = mo.status === 'CANCELED' || (mo.status as string) === 'CANCELLED';
      const isCompleted = mo.status === 'DELIVERED' || (mo.status as string) === 'COMPLETED';
      if (isCanceled || !isCompleted) return;

      let price = 0;
      if (mo.items && mo.items.length > 0) {
        const storeItems = mo.items.filter(
          (it) => it.storeId === targetShopId || it.storeId === storeUserId || (storeName && it.storeName === storeName)
        );
        if (storeItems.length > 0) {
          price = storeItems.reduce((sum, it) => sum + ((Number(it.price) || 0) * getItemQuantityNum(it)), 0);
        } else if (mo.shopId === targetShopId || mo.shopId === storeUserId) {
          price = mo.productCost || 0;
        }
      } else if (mo.shopId === targetShopId || mo.shopId === storeUserId) {
        price = mo.productCost || 0;
      }

      if (price === 0 && mo.shopId !== targetShopId && mo.shopId !== storeUserId) return;

      const saleDateStr = mo.deliveredAt || mo.createdAt;
      if (!isSelectedDay(saleDateStr)) return;

      const helperId = mo.helperId || 'UNASSIGNED';
      const helperUser = helperId !== 'UNASSIGNED' ? fallbackStore.users.get(helperId) : undefined;
      const helperName = helperUser?.displayName || mo.helperName || 'Unassigned / Direct';
      const helperPhone = helperUser?.alternativePhone || helperUser?.phoneNumber || mo.helperPhone;
      const itemsSummary = mo.items && mo.items.length > 0
        ? mo.items.map((i) => `${i.name}${i.qty ? ` (${i.qty})` : ''}`).join(', ')
        : mo.title || 'Store Order';

      entries.push({
        orderId: mo.id,
        order: mo,
        amount: price,
        timestamp: saleDateStr,
        helperId,
        helperName,
        helperPhone,
        customerName: mo.customerName || 'Customer',
        status: mo.status,
        itemsSummary,
      });
    });

    return entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [shop, selectedDate]);

  const totalTodaySales = useMemo(
    () => todayEntries.reduce((sum, e) => sum + e.amount, 0),
    [todayEntries]
  );

  const helperGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        helperId: string;
        helperName: string;
        helperPhone?: string;
        totalSales: number;
        orders: TodayStoreOrderEntry[];
      }
    >();
    todayEntries.forEach((entry) => {
      let group = map.get(entry.helperId);
      if (!group) {
        group = {
          helperId: entry.helperId,
          helperName: entry.helperName,
          helperPhone: entry.helperPhone,
          totalSales: 0,
          orders: [],
        };
        map.set(entry.helperId, group);
      }
      group.totalSales += entry.amount;
      group.orders.push(entry);
    });
    return Array.from(map.values()).sort((a, b) => b.totalSales - a.totalSales);
  }, [todayEntries]);

  const activeListLength = viewMode === 'BY_HELPER' ? helperGroups.length : todayEntries.length;
  const totalPages = Math.max(1, Math.ceil(activeListLength / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedHelpers = helperGroups.slice((safePage - 1) * pageSize, safePage * pageSize);
  const paginatedOrders = todayEntries.slice((safePage - 1) * pageSize, safePage * pageSize);

  const handleModeChange = (mode: 'BY_HELPER' | 'ALL_ORDERS') => {
    setViewMode(mode);
    setCurrentPage(1);
  };

  const handleDateChange = (nextDate: string) => {
    if (!nextDate) return;
    setSelectedDate(nextDate);
    setCurrentPage(1);
  };

  const formattedSelectedDate = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map((n) => parseInt(n, 10));
    if (!y || !m || !d) return selectedDate;
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { dateStyle: 'medium' });
  }, [selectedDate]);

  return (
    <div className="fixed inset-0 z-[100000] flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white w-full max-w-3xl rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] border border-gray-100">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-purple-950 via-indigo-900 to-purple-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-white/10 border border-white/20 shrink-0">
              <Store className="w-5 h-5 text-purple-200" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-base sm:text-lg truncate">
                {shop.name} — {selectedDate === todayStr ? "Today's Sales" : `${formattedSelectedDate} Sales`}
              </h3>
              <p className="text-xs text-purple-200 mt-0.5">
                {formattedSelectedDate} •{' '}
                <strong className="text-emerald-300">৳{totalTodaySales.toLocaleString('en-US')}</strong> ({todayEntries.length} orders from {helperGroups.length} helpers)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher & Date Filter */}
        <div className="px-4 sm:px-5 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between flex-wrap gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 bg-gray-200/70 rounded-xl text-xs font-extrabold">
            <button
              type="button"
              onClick={() => handleModeChange('BY_HELPER')}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                viewMode === 'BY_HELPER'
                  ? 'bg-white text-purple-950 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Users className="w-3.5 h-3.5 text-purple-700" />
              <span>Based on {helperPlural} ({helperGroups.length})</span>
            </button>
            <button
              type="button"
              onClick={() => handleModeChange('ALL_ORDERS')}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                viewMode === 'ALL_ORDERS'
                  ? 'bg-white text-purple-950 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5 text-emerald-700" />
              <span>All Orders ({todayEntries.length})</span>
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => handleDateChange(todayStr)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border transition-colors cursor-pointer ${
                selectedDate === todayStr
                  ? 'bg-purple-900 text-white border-purple-900'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-100'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => handleDateChange(yesterdayStr)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border transition-colors cursor-pointer ${
                selectedDate === yesterdayStr
                  ? 'bg-purple-900 text-white border-purple-900'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-100'
              }`}
            >
              Yesterday
            </button>
            <input
              type="date"
              value={selectedDate}
              max={todayStr}
              onChange={(e) => handleDateChange(e.target.value)}
              className="px-2.5 py-1 bg-white border border-gray-300 rounded-lg text-[11px] font-bold text-gray-800 focus:outline-none focus:border-purple-600 cursor-pointer"
            />
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3 bg-slate-50/50 text-xs">
          {todayEntries.length === 0 ? (
            <div className="py-14 text-center text-gray-400 space-y-2 bg-white rounded-3xl border border-gray-200">
              <Store className="w-10 h-10 mx-auto text-gray-300" />
              <p className="font-bold text-gray-600">No completed orders recorded for this store on {formattedSelectedDate}.</p>
            </div>
          ) : viewMode === 'BY_HELPER' ? (
            <div className="space-y-3">
              {paginatedHelpers.map((group) => (
                <div key={group.helperId} className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-xs">
                  <div className="px-4 py-2.5 bg-purple-50/70 border-b border-purple-100 flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-xl bg-purple-100 text-purple-800 flex items-center justify-center">
                        <Bike className="w-4 h-4" />
                      </div>
                      <div>
                        <span className="font-black text-gray-900 text-xs block">{group.helperName}</span>
                        {group.helperPhone && (
                          <span className="text-[10px] text-gray-500 font-semibold">{group.helperPhone}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-900 font-extrabold text-[10px]">
                        {group.orders.length} {group.orders.length === 1 ? 'order' : 'orders'}
                      </span>
                      <span className="text-sm font-black text-emerald-700">
                        ৳{group.totalSales.toLocaleString('en-US')}
                      </span>
                    </div>
                  </div>
                  <div className="divide-y divide-gray-100">
                    {group.orders.map((ord) => (
                      <div
                        key={ord.orderId}
                        onClick={() => onSelectOrder(ord.orderId)}
                        className="px-4 py-2.5 hover:bg-purple-50/40 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black text-purple-900">#{ord.orderId}</span>
                            <span className="text-[10px] text-gray-400 flex items-center gap-0.5">
                              <Clock className="w-3 h-3" />
                              {new Date(ord.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                            <span className="text-[10px] text-gray-500 flex items-center gap-0.5">
                              <User className="w-3 h-3" />
                              {ord.customerName}
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-600 truncate">{ord.itemsSummary}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-black text-emerald-700">৳{ord.amount.toLocaleString('en-US')}</span>
                          <ChevronRight className="w-4 h-4 text-gray-400" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              {paginatedOrders.map((ord) => (
                <div
                  key={ord.orderId}
                  onClick={() => onSelectOrder(ord.orderId)}
                  className="p-3.5 rounded-2xl bg-white border border-gray-200 hover:border-purple-300 hover:shadow-xs transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-gray-900">#{ord.orderId}</span>
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-emerald-100 text-emerald-800">
                        {ord.status}
                      </span>
                      <span className="text-[10px] text-gray-400 flex items-center gap-0.5">
                        <Clock className="w-3 h-3" />
                        {new Date(ord.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-[11px] font-semibold text-gray-700 truncate">{ord.itemsSummary}</p>
                    <p className="text-[10px] text-gray-500">
                      Helper: <strong className="text-purple-900">{ord.helperName}</strong>
                      {' · '}Customer: <strong className="text-gray-700">{ord.customerName}</strong>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-black text-emerald-700">৳{ord.amount.toLocaleString('en-US')}</span>
                    <ChevronRight className="w-4 h-4 text-gray-400" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pagination */}
        {activeListLength > 0 && (
          <div className="px-4 py-3 border-t border-gray-200 bg-white shrink-0">
            <PaginationControl
              currentPage={safePage}
              totalPages={totalPages}
              totalItems={activeListLength}
              pageSize={pageSize}
              onPageChange={(p) => setCurrentPage(p)}
              onPageSizeChange={(s) => {
                setPageSize(s);
                setCurrentPage(1);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
