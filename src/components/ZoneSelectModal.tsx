'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AllowedAreaPolygon } from '@/types';
import { MapPin, Check, ChevronRight, X } from 'lucide-react';
import { hapticFeedback } from '@/lib/native';

interface ZoneSelectModalProps {
  isOpen: boolean;
  areas: AllowedAreaPolygon[];
  selectedZoneId?: string | null;
  onSelect: (zoneId: string) => void;
  onClose?: () => void;
}

export const ZoneSelectModal: React.FC<ZoneSelectModalProps> = ({
  isOpen,
  areas,
  selectedZoneId,
  onSelect,
  onClose,
}) => {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen || !mounted || typeof document === 'undefined') return null;

  const canDismiss = Boolean(onClose && selectedZoneId);

  return createPortal(
    <div
      className="fixed inset-0 z-[1000001] bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-fade-in-up"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100vw',
        height: '100dvh',
        minHeight: '100vh',
        margin: 0,
      }}
      onClick={(e) => {
        if (canDismiss && e.target === e.currentTarget) {
          onClose?.();
        }
      }}
    >
      <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-gray-100 flex flex-col max-h-[88vh] overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-3 bg-gradient-to-r from-emerald-50/80 via-teal-50/40 to-white shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/25 shrink-0">
              <MapPin className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-base sm:text-lg text-gray-900 leading-tight">
                আপনার এলাকা বেছে নিন
              </h3>
              <p className="text-xs text-gray-500 font-semibold mt-0.5">
                সঠিক দোকান ও সার্ভিস পেতে আপনার জোন নির্বাচন করুন
              </p>
            </div>
          </div>

          {canDismiss && (
            <button
              type="button"
              onClick={() => onClose?.()}
              className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Zones List */}
        <div className="p-3.5 sm:p-4 overflow-y-auto flex-1 space-y-2.5">
          {areas.map((area) => {
            const isSelected = selectedZoneId === area.id;
            return (
              <button
                key={area.id}
                type="button"
                onClick={() => {
                  hapticFeedback('selection');
                  onSelect(area.id);
                }}
                className={`w-full group flex items-center justify-between gap-3 p-3.5 rounded-2xl border text-left transition-all duration-150 cursor-pointer active:scale-[0.98] ${
                  isSelected
                    ? 'bg-emerald-50/90 border-2 border-emerald-500 ring-4 ring-emerald-500/15 shadow-md'
                    : 'bg-white border-gray-200/90 hover:border-emerald-500 hover:bg-emerald-50/40 shadow-xs'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                      isSelected
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                    }`}
                  >
                    <MapPin className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="text-sm font-black text-gray-900 truncate">
                      {area.name}
                    </h4>
                    {area.country && (
                      <p className="text-[11px] text-gray-500 font-medium truncate">
                        {area.country}
                      </p>
                    )}
                  </div>
                </div>

                {isSelected ? (
                  <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  </div>
                ) : (
                  <div className="w-6 h-6 rounded-full bg-gray-100 group-hover:bg-emerald-600 text-gray-400 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
                    <ChevronRight className="w-3.5 h-3.5 stroke-[2.5]" />
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <div className="px-4 py-2.5 bg-gray-50/80 border-t border-gray-100 text-center shrink-0">
          <p className="text-[11px] text-gray-500 font-medium">
            💡 পরবর্তীতে যেকোনো সময় সাইড মেনু থেকে এলাকা পরিবর্তন করতে পারবেন
          </p>
        </div>
      </div>
    </div>,
    document.body
  );
};
