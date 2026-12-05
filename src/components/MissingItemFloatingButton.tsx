'use client';

import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { useCart } from '@/context/CartContext';
import { Sparkles } from 'lucide-react';
import { hapticFeedback } from '@/lib/native';
import { useFloatingBottomOffset } from '@/hooks/useFloatingBottomOffset';

interface MissingItemFloatingButtonProps {
  onOpenCustomRequest: (hint?: string) => void;
}

export const MissingItemFloatingButton: React.FC<MissingItemFloatingButtonProps> = ({
  onOpenCustomRequest,
}) => {
  const { user, activeMode } = useAuth();
  const { totalCartCount, openCartDrawer } = useCart();
  const { bottom } = useFloatingBottomOffset({
    hasBottomNav: Boolean(user),
    gapPx: 10,
  });

  // Only display for customer view — hide for store and helper users
  const isStoreUser = Boolean(
    user?.isStoreApproved ||
    user?.isStore ||
    user?.role === 'store' ||
    Boolean(user?.storeId) ||
    activeMode === 'store'
  );
  const isHelperUser = Boolean(user?.isHelper || user?.role === 'helper');
  const isAdminUser = Boolean(user?.isAdmin || user?.role === 'admin');
  const isCustomerMode =
    !isStoreUser && !isHelperUser && !isAdminUser && activeMode !== 'store' && activeMode !== 'helper';

  if (!isCustomerMode) return null;

  return (
    <div
      id="missing-item-floating-button"
      className="fixed left-1/2 -translate-x-1/2 z-40 max-w-[95vw] pointer-events-auto"
      style={{ bottom }}
    >
      <button
        type="button"
        onClick={() => {
          hapticFeedback('selection');
          if (totalCartCount > 0) {
            openCartDrawer(true);
          } else {
            onOpenCustomRequest();
          }
        }}
        className="flex items-center gap-2 sm:gap-2.5 px-4 sm:px-5 py-3 rounded-full bg-gradient-to-r from-slate-950 via-emerald-950 to-emerald-900 hover:from-slate-900 hover:via-emerald-900 hover:to-emerald-800 text-yellow-300 shadow-2xl border border-yellow-400/85 ring-2 ring-white/90 active:scale-95 transition-transform cursor-pointer whitespace-nowrap animate-floating-cta-pulse select-none"
      >
        <Sparkles className="w-4 h-4 text-yellow-300 animate-pulse shrink-0 drop-shadow-sm" />
        <span className="text-[11px] min-[375px]:text-xs sm:text-sm font-extrabold tracking-wide drop-shadow-sm">
          কিছু মিসিং বা অন্যকিছু করাতে চাইলে ক্লিক করুন
        </span>
      </button>
    </div>
  );
};
