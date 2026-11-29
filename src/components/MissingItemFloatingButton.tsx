'use client';

import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { useCart } from '@/context/CartContext';
import { Sparkles } from 'lucide-react';
import { hapticFeedback } from '@/lib/native';

interface MissingItemFloatingButtonProps {
  onOpenCustomRequest: (hint?: string) => void;
}

export const MissingItemFloatingButton: React.FC<MissingItemFloatingButtonProps> = ({
  onOpenCustomRequest,
}) => {
  const { user, activeMode } = useAuth();
  const { totalCartCount, openCartDrawer } = useCart();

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
      className={`fixed ${
        user ? 'bottom-20' : 'bottom-5 sm:bottom-6'
      } left-1/2 -translate-x-1/2 z-30 max-w-[95vw] pointer-events-auto transition-all animate-in fade-in slide-in-from-bottom-2`}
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
        className="flex items-center gap-2.5 px-5 py-3 rounded-full bg-yellow-400 hover:bg-yellow-300 text-gray-950 shadow-2xl shadow-black/25 backdrop-blur-md border border-yellow-500/80 active:scale-95 transition-all cursor-pointer whitespace-nowrap animate-attention-blink select-none"
      >
        <Sparkles className="w-4 h-4 text-gray-950 animate-pulse shrink-0" />
        <span className="text-xs sm:text-sm font-extrabold tracking-wide">
          কিছু মিসিং বা অন্যকিছু করাতে চাইলে ক্লিক করুন
        </span>
      </button>
    </div>
  );
};
