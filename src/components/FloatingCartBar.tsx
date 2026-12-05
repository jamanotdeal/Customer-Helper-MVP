'use client';

import React from 'react';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import { ShoppingBag, ArrowRight } from 'lucide-react';
import { hapticFeedback } from '@/lib/native';
import { useFloatingBottomOffset } from '@/hooks/useFloatingBottomOffset';

export const FloatingCartBar: React.FC = () => {
  const { totalCartCount, subtotal, openCartDrawer } = useCart();
  const { user, activeMode } = useAuth();
  const { bottom } = useFloatingBottomOffset({
    hasBottomNav: Boolean(user),
    aboveMissingButton: true,
    gapPx: 12,
  });

  // Only show when cart has items
  if (totalCartCount <= 0) return null;

  // Don't show in admin, helper, or store modes
  const isCustomer =
    !activeMode ||
    activeMode === 'customer' ||
    (!user?.isAdmin &&
      user?.role !== 'admin' &&
      !user?.isHelper &&
      user?.role !== 'helper' &&
      !user?.isStore &&
      user?.role !== 'store');

  if (!isCustomer) return null;

  return (
    <div
      className="fixed left-1/2 -translate-x-1/2 z-40 max-w-[92vw] pointer-events-auto select-none"
      style={{ bottom }}
    >
      <div className="flex items-center gap-1.5 p-1 bg-gray-950/95 text-white rounded-2xl shadow-2xl border border-white/20 backdrop-blur-xl">
        {/* Cart Button with badge & subtotal */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            hapticFeedback('selection');
            openCartDrawer();
          }}
          className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 active:scale-95 transition-all cursor-pointer text-left"
          aria-label="View cart"
        >
          <div className="relative">
            <ShoppingBag className="w-4 h-4 text-emerald-400" />
            <span className="absolute -top-1.5 -right-2 bg-emerald-500 text-white text-[9px] font-black rounded-full min-w-[16px] h-4 flex items-center justify-center px-1">
              {totalCartCount}
            </span>
          </div>
          <span className="text-xs sm:text-sm font-black text-white">৳{subtotal}</span>
        </button>

        {/* Beside Cart Button: Submit / Send Request Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            hapticFeedback('selection');
            openCartDrawer();
          }}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 via-emerald-600 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-white font-black text-xs sm:text-sm shadow-md shadow-emerald-950/40 active:scale-95 transition-all cursor-pointer whitespace-nowrap"
        >
          <span>Send Request</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
