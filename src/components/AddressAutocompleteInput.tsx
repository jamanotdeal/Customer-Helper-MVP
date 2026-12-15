'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { LocationData, ServerAddress, Shop } from '@/types';
import { MapPin, Clock, X, ChevronDown, Check, Sparkles, Store } from 'lucide-react';
import { fallbackStore } from '@/lib/firebase';
import { useCustomerZone } from '@/hooks/useCustomerZone';
import { isLocationInZone, isShopVisibleForCustomerZones } from '@/lib/geofenceUtils';

export interface AddressAutocompleteInputProps {
  id?: string;
  value: string;
  onChange: (val: string, locationData?: LocationData) => void;
  onSelectSuggestion?: (loc: LocationData) => void;
  placeholder?: string;
  label?: string;
  required?: boolean;
  error?: string;
  icon?: React.ReactNode;
  serviceCategory?: string;
  savedLocalAddresses?: LocationData[];
  serverAddresses?: ServerAddress[];
  userLocation?: { lat: number; lng: number };
  className?: string;
  inputClassName?: string;
  maxLength?: number;
}

interface UnifiedSuggestion {
  key: string;
  address: string;
  shortName?: string;
  lat?: number;
  lng?: number;
  details?: string;
  addressId?: string;
  isServiceMatch?: boolean;
  isLocalSaved?: boolean;
  isServerSaved?: boolean;
  isStore?: boolean;
  storeType?: string;
  isRecent?: boolean;
}

export const AddressAutocompleteInput: React.FC<AddressAutocompleteInputProps> = ({
  id,
  value,
  onChange,
  onSelectSuggestion,
  placeholder = 'ঠিকানা লিখুন...',
  label,
  required = false,
  error,
  icon,
  serviceCategory,
  savedLocalAddresses = [],
  serverAddresses: propServerAddresses,
  className = '',
  inputClassName = '',
  maxLength = 250,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Dynamic server search results (from local DB/server table)
  const [serverSearchResults, setServerSearchResults] = useState<ServerAddress[]>([]);

  // Active shops/stores list
  const [shopsList, setShopsList] = useState<Shop[]>(() => Array.from(fallbackStore.shops.values()));

  // Keyboard navigation index
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const { selectedZoneId, allowedAreas } = useCustomerZone();

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Sync shops live from fallbackStore and fetch if empty
  useEffect(() => {
    const syncShops = () => {
      setShopsList(Array.from(fallbackStore.shops.values()));
    };
    syncShops();
    const unsub = fallbackStore.subscribe(syncShops);

    if (fallbackStore.shops.size === 0) {
      fallbackStore.getAllShops().then((shops) => {
        if (shops && shops.length > 0) {
          setShopsList(shops);
        }
      }).catch(() => {});
    }

    return () => unsub();
  }, []);

  // Normalize string for fuzzy/substring matching
  const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');

  // Debounced server address search from fallbackStore
  useEffect(() => {
    const q = (value || '').trim();
    if (!q) {
      setServerSearchResults([]);
      return;
    }

    let isMounted = true;
    const timer = setTimeout(async () => {
      try {
        const results = await fallbackStore.searchServerAddresses(q, 6);
        if (isMounted) {
          setServerSearchResults(results);
        }
      } catch (_) { }
    }, 60);

    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [value]);

  // Calculate Saved Address & Store Suggestions (Local, Store & Server)
  const savedSuggestions = useMemo(() => {
    const q = normalize(value || '');
    const list: UnifiedSuggestion[] = [];
    const seenTexts = new Set<string>();

    // 1. Add Local Saved Addresses (scoped to selected zone when active)
    savedLocalAddresses.forEach((loc, index) => {
      if (!loc || !loc.address) return;
      if (selectedZoneId && !isLocationInZone(loc, selectedZoneId, allowedAreas)) return;
      const cleanAddr = loc.address.trim();
      const normalizedAddr = normalize(cleanAddr);
      if (!normalizedAddr || seenTexts.has(normalizedAddr)) return;

      seenTexts.add(normalizedAddr);
      list.push({
        key: `local-${index}-${normalizedAddr}`,
        address: cleanAddr,
        shortName: loc.name,
        lat: loc.lat,
        lng: loc.lng,
        details: loc.details,
        addressId: loc.addressId,
        isLocalSaved: true,
        isRecent: index === 0,
      });
    });

    // 2. Add Approved Store Addresses (scoped to selected zone + Global)
    const activeShops = shopsList.filter((s) => {
      if (!s || s.isBlocked) return false;
      if (s.status && (s.status === 'Rejected' || s.status === 'REJECTED')) return false;
      if (selectedZoneId && !isShopVisibleForCustomerZones(s, [selectedZoneId], allowedAreas)) {
        return false;
      }
      return Boolean(s.name || s.location?.address);
    });

    activeShops.forEach((shop) => {
      const shopAddress = (shop.location?.address || shop.name || '').trim();
      const shopName = (shop.name || '').trim();
      const shopType = (shop.type || '').trim();
      const shopDetails = (shop.description || shop.type || shop.location?.details || '').trim();
      const normalizedKey = normalize(`store-${shop.id}-${shopName}-${shopAddress}`);

      if (!normalizedKey || seenTexts.has(normalizedKey)) return;
      seenTexts.add(normalizedKey);

      list.push({
        key: `store-${shop.id}`,
        address: shopAddress,
        shortName: shopName,
        lat: shop.location?.lat,
        lng: shop.location?.lng,
        details: shopDetails,
        addressId: shop.id,
        isStore: true,
        storeType: shopType,
      });
    });

    // 3. Add Server Addresses (when user is actively searching)
    const activeServerList = q
      ? (serverSearchResults.length > 0 ? serverSearchResults : (propServerAddresses || []))
      : [];

    activeServerList.forEach((sa) => {
      if (!sa || !sa.address) return;
      if (selectedZoneId && !isLocationInZone(sa, selectedZoneId, allowedAreas)) return;
      const cleanAddr = sa.address.trim();
      const normalizedAddr = normalize(cleanAddr);
      if (!normalizedAddr || seenTexts.has(normalizedAddr)) return;

      seenTexts.add(normalizedAddr);
      list.push({
        key: `server-${sa.id}`,
        address: cleanAddr,
        shortName: sa.shortName,
        lat: sa.lat,
        lng: sa.lng,
        details: sa.details,
        addressId: sa.id,
        isServerSaved: true,
      });
    });

    // When input is empty: show top local saved addresses followed by top store addresses
    if (!q) {
      const topLocal = list.filter((item) => item.isLocalSaved).slice(0, 3);
      const topStores = list.filter((item) => item.isStore).slice(0, 4);
      return [...topLocal, ...topStores];
    }

    const queryTokens = q.split(/[\s,]+/).filter(Boolean);

    const matched = list
      .map((item) => {
        const itemText = normalize(item.address);
        const itemShort = normalize(item.shortName || '');
        const itemDetails = normalize(item.details || '');
        const itemStoreType = normalize(item.storeType || '');
        const fullSearchable = `${itemText} ${itemShort} ${itemDetails} ${itemStoreType}`.trim();

        let baseScore = 0;

        if (item.isStore) {
          // Store specific scoring prioritization
          if (itemShort.startsWith(q)) {
            baseScore += 130;
          } else if (itemShort.includes(q)) {
            baseScore += 95;
          } else if (itemText.startsWith(q)) {
            baseScore += 110;
          } else if (itemText.includes(q)) {
            baseScore += 80;
          } else if (itemStoreType.includes(q) || itemDetails.includes(q)) {
            baseScore += 70;
          } else if (fullSearchable.includes(q)) {
            baseScore += 55;
          }
        } else {
          // Regular saved & server address scoring
          if (itemText.startsWith(q)) {
            baseScore += 100;
          } else if (itemShort && itemShort.startsWith(q)) {
            baseScore += 90;
          } else if (itemText.includes(q)) {
            baseScore += 65;
          } else if (fullSearchable.includes(q)) {
            baseScore += 50;
          }
        }

        // Token matching across all fields
        if (queryTokens.length > 0) {
          let tokenMatches = 0;
          for (const token of queryTokens) {
            if (fullSearchable.includes(token)) {
              tokenMatches++;
            }
          }
          if (tokenMatches > 0) {
            baseScore += (tokenMatches / queryTokens.length) * 45;
            if (tokenMatches === queryTokens.length) {
              baseScore += 30;
            }
          }
        }

        if (baseScore === 0) {
          return { item, score: 0 };
        }

        if (item.isRecent) baseScore += 5;
        if (item.isStore) baseScore += 8;
        if (item.isLocalSaved) baseScore += 4;
        if (item.lat && item.lng) baseScore += 3;

        return { item, score: baseScore };
      })
      .filter((res) => res.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((res) => res.item)
      .slice(0, 6);

    return matched;
  }, [value, savedLocalAddresses, shopsList, serverSearchResults, propServerAddresses, serviceCategory, selectedZoneId, allowedAreas]);

  const handleSelect = (item: UnifiedSuggestion) => {
    // If selecting a store that has both store name and address, format appropriately
    const effectiveAddressText = item.shortName && item.address && !item.address.toLowerCase().includes(item.shortName.toLowerCase())
      ? `${item.shortName}, ${item.address}`
      : (item.address || item.shortName || '');

    const loc: LocationData = {
      address: effectiveAddressText,
      lat: item.lat,
      lng: item.lng,
      name: item.shortName,
      details: item.details,
      addressId: item.addressId,
    };
    onChange(effectiveAddressText, loc);
    if (onSelectSuggestion) {
      onSelectSuggestion(loc);
    }
    setIsOpen(false);
    setSelectedIndex(-1);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVal = e.target.value;
    onChange(newVal);
    setSelectedIndex(-1);
    // Only open dropdown when user is actually typing
    if (newVal.trim()) {
      if (!isOpen) setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen || savedSuggestions.length === 0) {
      if (e.key === 'ArrowDown') {
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < savedSuggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : savedSuggestions.length - 1));
    } else if (e.key === 'Enter') {
      if (selectedIndex >= 0 && selectedIndex < savedSuggestions.length) {
        e.preventDefault();
        handleSelect(savedSuggestions[selectedIndex]);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setSelectedIndex(-1);
    }
  };

  const handleClear = () => {
    onChange('');
    setSelectedIndex(-1);
    setServerSearchResults([]);
    inputRef.current?.focus();
    setIsOpen(false);
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      {label && (
        <label htmlFor={id} className="block text-xs font-semibold text-gray-600 mb-1">
          {label} {required && <span className="text-emerald-600">*</span>}
        </label>
      )}

      <div className="relative group">
        {icon && (
          <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-emerald-600 pointer-events-none flex items-center justify-center">
            {icon}
          </div>
        )}

        <input
          ref={inputRef}
          id={id}
          type="text"
          value={value}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (value.trim()) setIsOpen(true); }}
          placeholder={placeholder}
          maxLength={maxLength}
          autoComplete="off"
          style={{ WebkitUserSelect: 'text', userSelect: 'text', touchAction: 'manipulation' } as React.CSSProperties}
          className={`w-full ${icon ? 'pl-10' : 'pl-4'} pr-10 py-3 rounded-2xl border outline-none text-sm text-gray-900 placeholder-gray-400 font-medium transition-all ${error
              ? 'border-red-400 bg-red-50/20 ring-2 ring-red-100 focus:border-red-500'
              : 'border-gray-200 bg-white focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10'
            } ${inputClassName}`}
        />

        {/* Action icons right (Clear or Dropdown arrow) */}
        <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1 z-10">
          {value ? (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleClear();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleClear();
              }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors cursor-pointer"
              title="মুছে ফেলুন"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsOpen(!isOpen);
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsOpen(!isOpen);
              }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 transition-colors cursor-pointer"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Suggestion Dropdown: shown when matching local/store/server saved addresses exist */}
      {isOpen && savedSuggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-white rounded-2xl shadow-xl border border-emerald-100/80 overflow-hidden animate-in fade-in slide-in-from-top-1 duration-150">
          <div className="px-3 py-2 bg-gradient-to-r from-emerald-50/60 to-slate-50 border-b border-emerald-100/50 flex items-center justify-between text-[11px] font-bold text-emerald-900">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
              <span>{value ? 'প্রস্তাবিত ঠিকানা ও স্টোর' : 'সেভ করা ঠিকানা ও স্টোর'}</span>
            </span>
            <span className="text-[10px] text-gray-400 font-normal">ক্লিক করে বেছে নিন</span>
          </div>

          <div className="divide-y divide-gray-50 max-h-64 overflow-y-auto">
            {savedSuggestions.map((item, idx) => {
              const effectiveText = item.shortName && item.address && !item.address.toLowerCase().includes(item.shortName.toLowerCase())
                ? `${item.shortName}, ${item.address}`
                : (item.address || item.shortName || '');
              const isCurrentExact = normalize(effectiveText) === normalize(value) || normalize(item.address) === normalize(value);
              const isKeySelected = idx === selectedIndex;

              return (
                <button
                  key={item.key}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSelect(item);
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSelect(item);
                  }}
                  className={`w-full px-3.5 py-2.5 text-left flex items-center gap-2.5 transition-colors group cursor-pointer ${isKeySelected
                      ? 'bg-emerald-100/80'
                      : isCurrentExact
                        ? 'bg-emerald-50/90'
                        : 'hover:bg-emerald-50/70'
                    }`}
                >
                  <div
                    className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 transition-colors ${item.isStore
                        ? 'bg-purple-50 text-purple-700 border border-purple-200/80'
                        : item.isRecent
                          ? 'bg-amber-100/80 text-amber-700'
                          : item.isServerSaved
                            ? 'bg-blue-50 text-blue-600 border border-blue-100'
                            : 'bg-emerald-50 text-emerald-600 border border-emerald-100'
                      }`}
                  >
                    {item.isStore ? (
                      <Store className="w-3.5 h-3.5" />
                    ) : item.isRecent ? (
                      <Clock className="w-3.5 h-3.5" />
                    ) : (
                      <MapPin className="w-3.5 h-3.5" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-bold text-gray-900 leading-snug group-hover:text-emerald-800 transition-colors truncate">
                        {item.shortName || item.address}
                      </span>
                      {item.isStore && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-purple-100 text-purple-800 shrink-0">
                          🏪 স্টোর
                        </span>
                      )}
                      {item.storeType && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-medium bg-slate-100 text-slate-600 shrink-0 truncate max-w-[80px]">
                          {item.storeType}
                        </span>
                      )}
                    </div>
                    {item.address && (
                      <p className="text-[11px] text-gray-500 font-normal truncate mt-0.5 flex items-center gap-1">
                        <span className="text-[10px] text-gray-400">📍</span>
                        <span>{item.address}</span>
                      </p>
                    )}
                  </div>

                  {isCurrentExact && (
                    <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
