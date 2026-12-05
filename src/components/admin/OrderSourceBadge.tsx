'use client';

import React from 'react';
import { Globe, Monitor, Smartphone } from 'lucide-react';
import type { Order } from '@/types';
import { formatClientOsLabel, formatOrderPlatformLabel } from '@/lib/clientPlatform';

interface OrderSourceBadgeProps {
  order: Pick<Order, 'orderPlatform' | 'clientOs'>;
  compact?: boolean;
  darkSurface?: boolean;
}

/**
 * Displays where a customer placed the order (Mobile App vs Website) and their OS (Android / iOS / Desktop).
 */
export const OrderSourceBadge: React.FC<OrderSourceBadgeProps> = ({
  order,
  compact = false,
  darkSurface = false,
}) => {
  const { orderPlatform, clientOs } = order;

  if (!orderPlatform && !clientOs) {
    if (compact) return null;
    return (
      <span
        title="Placed before platform & OS tracking was enabled"
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-bold ${
          darkSurface
            ? 'bg-white/10 text-purple-200 border-white/20'
            : 'bg-gray-50 text-gray-400 border-gray-200'
        }`}
      >
        Untracked
      </span>
    );
  }

  const isMobileApp = orderPlatform === 'MOBILE_APP';
  const platformLabel = orderPlatform ? formatOrderPlatformLabel(orderPlatform) : null;
  const osLabel = clientOs ? formatClientOsLabel(clientOs) : null;

  const platformClasses = darkSurface
    ? isMobileApp
      ? 'bg-indigo-400/25 text-indigo-100 border-indigo-300/40'
      : 'bg-sky-400/25 text-sky-100 border-sky-300/40'
    : isMobileApp
      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
      : 'bg-sky-50 text-sky-800 border-sky-200';

  const osClasses = darkSurface
    ? clientOs === 'android'
      ? 'bg-emerald-400/25 text-emerald-100 border-emerald-300/40'
      : clientOs === 'ios'
        ? 'bg-white/20 text-white border-white/30'
        : 'bg-white/10 text-purple-100 border-white/20'
    : clientOs === 'android'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : clientOs === 'ios'
        ? 'bg-slate-800 text-white border-slate-700'
        : 'bg-gray-100 text-gray-700 border-gray-200';

  return (
    <span className="inline-flex items-center gap-1 flex-wrap">
      {platformLabel && (
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-extrabold tracking-wide shrink-0 ${platformClasses}`}
        >
          {isMobileApp ? (
            <Smartphone className="w-2.5 h-2.5 shrink-0" />
          ) : (
            <Globe className="w-2.5 h-2.5 shrink-0" />
          )}
          <span>{platformLabel}</span>
        </span>
      )}
      {osLabel && (
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-extrabold tracking-wide shrink-0 ${osClasses}`}
        >
          {clientOs === 'other' && <Monitor className="w-2.5 h-2.5 shrink-0" />}
          <span>{clientOs === 'other' && compact ? 'Desktop' : osLabel}</span>
        </span>
      )}
    </span>
  );
};
