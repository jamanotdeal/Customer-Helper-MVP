'use client';

import React from 'react';
import { AllowedAreaPolygon } from '@/types';
import { getAreasForPoint } from '@/lib/geofenceUtils';
import { Globe, MapPin, Check, Sparkles } from 'lucide-react';

interface ShopZoneSelectorProps {
  areas: AllowedAreaPolygon[];
  selectedZoneIds: string[];
  onChange: (nextZoneIds: string[]) => void;
  shopLocation?: { lat?: number; lng?: number };
  compact?: boolean;
}

export const ShopZoneSelector: React.FC<ShopZoneSelectorProps> = ({
  areas,
  selectedZoneIds,
  onChange,
  shopLocation,
  compact = false,
}) => {
  const isGlobal = selectedZoneIds.length === 0;

  const detectedAreas = React.useMemo(() => {
    if (!areas.length || typeof shopLocation?.lat !== 'number' || typeof shopLocation?.lng !== 'number') {
      return [];
    }
    return getAreasForPoint({ lat: shopLocation.lat, lng: shopLocation.lng }, areas);
  }, [areas, shopLocation?.lat, shopLocation?.lng]);

  const toggleZone = (zoneId: string) => {
    if (selectedZoneIds.includes(zoneId)) {
      onChange(selectedZoneIds.filter((id) => id !== zoneId));
    } else {
      onChange([...selectedZoneIds, zoneId]);
    }
  };

  return (
    <div className={`${compact ? 'p-3' : 'p-3.5'} rounded-2xl bg-emerald-50/60 border border-emerald-200/80 space-y-2.5`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <Globe className="w-4 h-4 text-emerald-700 shrink-0" />
          <span className="text-xs font-extrabold text-emerald-950">
            সার্ভিস জোন নির্ধারণ (Store Zone)
          </span>
        </div>
        <span
          className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${
            isGlobal
              ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
              : 'bg-emerald-100 text-emerald-800 border-emerald-200'
          }`}
        >
          {isGlobal ? '🌐 Global (Default)' : `📍 ${selectedZoneIds.length}টি জোন`}
        </span>
      </div>

      <p className="text-[11px] text-emerald-900/80 font-medium leading-snug">
        নির্দিষ্ট জোন সিলেক্ট করুন। কোনো জোন সিলেক্ট না করলে ডিফল্টভাবে <strong>Global (সকল জোন)</strong> হিসেবে নির্ধারিত থাকবে।
      </p>

      {/* Global default option */}
      <button
        type="button"
        onClick={() => onChange([])}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
          isGlobal
            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
            : 'bg-white text-gray-700 border-gray-200 hover:border-indigo-300'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Globe className={`w-3.5 h-3.5 shrink-0 ${isGlobal ? 'text-indigo-100' : 'text-indigo-600'}`} />
          <div className="min-w-0">
            <span className="text-xs font-extrabold block truncate">Global (All Zones — Default)</span>
            <span className={`text-[10px] block truncate ${isGlobal ? 'text-indigo-100' : 'text-gray-500'}`}>
              সকল জোনের কাস্টমার এই দোকান দেখতে পাবেন
            </span>
          </div>
        </div>
        {isGlobal && (
          <div className="w-5 h-5 rounded-full bg-white text-indigo-600 flex items-center justify-center shrink-0">
            <Check className="w-3 h-3 stroke-[3]" />
          </div>
        )}
      </button>

      {/* Specific zones */}
      {areas.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-0.5">
          {areas.map((area) => {
            const active = selectedZoneIds.includes(area.id);
            return (
              <button
                key={area.id}
                type="button"
                onClick={() => toggleZone(area.id)}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                    : 'bg-white text-gray-800 border-gray-200 hover:border-emerald-300'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <MapPin className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-emerald-100' : 'text-emerald-600'}`} />
                  <span className="text-xs font-bold truncate">{area.name}</span>
                </div>
                {active && (
                  <div className="w-4 h-4 rounded-full bg-white text-emerald-600 flex items-center justify-center shrink-0">
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-1.5 font-semibold">
          এখনো কোনো নির্দিষ্ট জোন তৈরি করা হয়নি — সব দোকান ডিফল্টভাবে Global হিসেবে থাকবে।
        </p>
      )}

      {/* Optional suggestion when pinned map location falls inside a defined zone */}
      {isGlobal && detectedAreas.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-emerald-200 text-[11px]">
          <span className="text-emerald-900 font-semibold flex items-center gap-1 min-w-0 truncate">
            <Sparkles className="w-3 h-3 text-amber-500 shrink-0" />
            <span className="truncate">
              ম্যাপ অনুযায়ী: <strong>{detectedAreas.map((a) => a.name).join(', ')}</strong>
            </span>
          </span>
          <button
            type="button"
            onClick={() => onChange(detectedAreas.map((a) => a.id))}
            className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[10px] shrink-0 cursor-pointer"
          >
            সিলেক্ট করুন
          </button>
        </div>
      )}
    </div>
  );
};
