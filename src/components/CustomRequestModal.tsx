'use client';

import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAuth, isUserAuthenticated } from '@/context/AuthContext';
import { useModal } from './CustomModal';
import { Order, OrderItem, LocationData, StoreProduct } from '@/types';
import { fallbackStore, saveCustomerSavedAddressToFirestore } from '@/lib/firebase';
import { DEFAULT_SERVICES, calculateEstimatedFee, getServiceDescriptionHint, isOrderTimingOpen } from '@/lib/pricing';
import {
  X, Sparkles, Send, MapPin, Phone, ArrowRight,
  ShoppingBag, Pill, Utensils, Shirt, Package, AlertCircle, Check, ChevronDown,
  Plus, Minus, Search, Loader2
} from 'lucide-react';
import { AddressAutocompleteInput } from './AddressAutocompleteInput';
import { StorePickupInput } from './StorePickupInput';
import {
  saveAltPhone,
  saveDefaultDeliveryLocation,
  getSavedDeliveryAddresses,
  addSavedDeliveryAddress,
  getPreviousCustomerContact,
} from '@/lib/storage';
import { ensureOrderCoordinates } from '@/lib/orderLocationGuard';
import { ReferralModal, ReferToEarnBanner } from './ReferralModal';
import { triggerCustomModal } from './CustomModalInjector';
import { useHelperLabel } from '@/hooks/useHelperLabel';
import { useCustomerZone } from '@/hooks/useCustomerZone';
import { isLocationInZone } from '@/lib/geofenceUtils';

interface CustomRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialService?: string;
  initialDescription?: string;
  initialDeliveryLocation?: LocationData;
  storeId?: string;
  inline?: boolean;
  onOrderCreated?: (order: Order) => void;
  onSelectService?: (service: string) => void;
}

const getServiceIcon = (svcName: string) => {
  const lower = svcName.toLowerCase();
  if (lower.includes('বাজার') || lower.includes('bazar')) return <ShoppingBag className="w-4 h-4 text-emerald-600" />;
  if (lower.includes('ওষুধ') || lower.includes('মেডিসিন') || lower.includes('medicine')) return <Pill className="w-4 h-4 text-rose-500" />;
  if (lower.includes('খাবার') || lower.includes('food') || lower.includes('khabar')) return <Utensils className="w-4 h-4 text-amber-500" />;
  if (lower.includes('কাপড়') || lower.includes('আয়রন') || lower.includes('laundry')) return <Shirt className="w-4 h-4 text-indigo-500" />;
  if (lower.includes('পার্সেল') || lower.includes('parcel')) return <Package className="w-4 h-4 text-sky-500" />;
  return <Sparkles className="w-4 h-4 text-emerald-600" />;
};

export const CustomRequestModal: React.FC<CustomRequestModalProps> = ({
  isOpen,
  onClose,
  initialService,
  initialDescription,
  initialDeliveryLocation,
  storeId,
  inline = false,
  onOrderCreated,
  onSelectService,
}) => {
  const { user, openAuthModal, updateCustomerPreferences, activeMode } = useAuth();
  const { showAlert, showConfirm } = useModal();
  const { label: helperLabel } = useHelperLabel();
  const { selectedZoneId, allowedAreas } = useCustomerZone();

  const [services, setServices] = useState<string[]>(() => {
    return fallbackStore.pricingSettings.services || DEFAULT_SERVICES;
  });
  const [selectedService, setSelectedService] = useState<string>(() => {
    if (initialService) return initialService;
    try {
      return localStorage.getItem('customer_selected_service') || '';
    } catch {
      return '';
    }
  });
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0, width: 0 });

  const [description, setDescription] = useState(initialDescription || '');
  const [pickupNote, setPickupNote] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [altPhone, setAltPhone] = useState(user?.phoneNumber || '');
  const [deliveryLat, setDeliveryLat] = useState<number | undefined>(undefined);
  const [deliveryLng, setDeliveryLng] = useState<number | undefined>(undefined);
  const [pickupLat, setPickupLat] = useState<number | undefined>(undefined);
  const [pickupLng, setPickupLng] = useState<number | undefined>(undefined);

  const [submitting, setSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [error, setError] = useState('');
  const [useFreeDelivery, setUseFreeDelivery] = useState(false);
  const [showInsufficientCoinsModal, setShowInsufficientCoinsModal] = useState(false);
  const [showReferralModal, setShowReferralModal] = useState(false);

  const [storeProducts, setStoreProducts] = useState<StoreProduct[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [isProductPickerOpen, setIsProductPickerOpen] = useState(false);
  const [productSearchQuery, setProductSearchQuery] = useState('');

  // Sync services from settings
  useEffect(() => {
    const sync = () => {
      const svcs = fallbackStore.pricingSettings.services;
      if (svcs && svcs.length > 0) {
        setServices(svcs);
      } else {
        setServices(DEFAULT_SERVICES);
      }
    };
    sync();
    return fallbackStore.subscribe(sync);
  }, []);

  // Load and sync store products when opened from store side
  useEffect(() => {
    if (!isOpen || !storeId) {
      setStoreProducts([]);
      return;
    }
    let isMounted = true;
    const syncProducts = () => {
      const shopObj = fallbackStore.shops.get(storeId);
      const all = fallbackStore.getProductsForShop(storeId, shopObj?.ownerUserId);
      all.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      if (isMounted) {
        setStoreProducts(all);
      }
      return all;
    };

    const existing = syncProducts();
    const shopObj = fallbackStore.shops.get(storeId);
    if (existing.length === 0) {
      setLoadingProducts(true);
    }
    fallbackStore
      .loadStoreProductsForShop(storeId, shopObj?.ownerUserId)
      .finally(() => {
        if (isMounted) {
          syncProducts();
          setLoadingProducts(false);
        }
      });

    const unsub = fallbackStore.subscribe(syncProducts);
    return () => {
      isMounted = false;
      unsub();
    };
  }, [isOpen, storeId]);

  const savedAddresses = React.useMemo(() => {
    if (!user?.uid) return [];
    const list = getSavedDeliveryAddresses(user.uid).map(
      (a) => fallbackStore.resolveLocation(a) || a
    );
    if (!selectedZoneId) return list;
    return list.filter((a) => isLocationInZone(a, selectedZoneId, allowedAreas));
  }, [user?.uid, selectedZoneId, allowedAreas]);

  const allServiceOptions = React.useMemo(() => {
    const list = [...services];
    if (selectedService && !list.includes(selectedService)) {
      return [selectedService, ...list];
    }
    return list;
  }, [services, selectedService]);

  useEffect(() => {
    if (initialService !== undefined) {
      if (initialService) {
        setSelectedService(initialService);
      } else {
        try {
          const saved = localStorage.getItem('customer_selected_service');
          if (saved) setSelectedService(saved);
        } catch { }
      }
    }
  }, [initialService]);

  const handleSelectServiceItem = (svc: string) => {
    setSelectedService(svc);
    setIsDropdownOpen(false);
    try {
      if (svc) {
        localStorage.setItem('customer_selected_service', svc);
      }
    } catch { }
    if (onSelectService) {
      onSelectService(svc);
    }
    if (error) setError('');
  };

  useEffect(() => {
    if (initialDescription !== undefined) {
      setDescription(initialDescription);
    }
  }, [initialDescription]);

  // Pre-fill previous saved number and delivery address whenever modal opens or user loads
  useEffect(() => {
    if (isOpen) {
      setIsDropdownOpen(false);
      setIsProductPickerOpen(false);
      setProductSearchQuery('');
      if (initialService !== undefined) {
        setSelectedService(initialService);
      }
      if (initialDescription !== undefined) {
        setDescription(initialDescription);
      }
      const contact = getPreviousCustomerContact(
        user,
        Array.from(fallbackStore.orders.values())
      );
      const preferredLoc = initialDeliveryLocation?.address ? initialDeliveryLocation : contact.location;
      const locAllowedForZone = preferredLoc
        ? !selectedZoneId || isLocationInZone(preferredLoc, selectedZoneId, allowedAreas)
        : false;
      if (!deliveryAddress.trim() && preferredLoc?.address && locAllowedForZone) {
        setDeliveryAddress(preferredLoc.address);
        setDeliveryLat(preferredLoc.lat);
        setDeliveryLng(preferredLoc.lng);
      } else if (deliveryLat === undefined && initialDeliveryLocation?.lat !== undefined && locAllowedForZone) {
        setDeliveryLat(initialDeliveryLocation.lat);
        setDeliveryLng(initialDeliveryLocation.lng);
      }
      if (!altPhone.trim() && contact.phone) {
        setAltPhone(contact.phone);
      }
      setError('');
    }
  }, [isOpen, initialService, initialDescription, initialDeliveryLocation?.lat, initialDeliveryLocation?.lng, initialDeliveryLocation?.address, user?.uid, selectedZoneId, allowedAreas]);

  // Clear previously filled delivery address if customer switches to a zone that doesn't include it
  useEffect(() => {
    if (!selectedZoneId || !deliveryAddress.trim()) return;
    const currentLoc = { address: deliveryAddress, lat: deliveryLat, lng: deliveryLng };
    if (!isLocationInZone(currentLoc, selectedZoneId, allowedAreas)) {
      setDeliveryAddress('');
      setDeliveryLat(undefined);
      setDeliveryLng(undefined);
    }
  }, [selectedZoneId, allowedAreas]);

  if (!isOpen) return null;

  const getProductLineRegex = (productName: string) => {
    const escaped = productName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${escaped}(?:\\s+x(\\d+))?$`, 'i');
  };

  const getProductQtyInDescription = (desc: string, productName: string): number => {
    const name = productName.trim();
    if (!name || !desc.trim()) return 0;
    const regex = getProductLineRegex(name);
    const tokens = desc.split(/[\n\r,၊，]+/).map((s) => s.trim()).filter(Boolean);
    for (const token of tokens) {
      const match = token.match(regex);
      if (match) {
        return match[1] ? Math.max(1, parseInt(match[1], 10) || 1) : 1;
      }
    }
    return 0;
  };

  const setProductQtyInDescription = (product: StoreProduct, nextQty: number) => {
    const productName = product.name.trim();
    if (!productName) return;
    const regex = getProductLineRegex(productName);
    const formatted = nextQty > 1 ? `${productName} x${nextQty}` : productName;

    setDescription((prev) => {
      const lines = prev.split(/[\n\r,၊，]+/).map((s) => s.trim()).filter(Boolean);
      const existingIdx = lines.findIndex((line) => regex.test(line));

      if (nextQty <= 0) {
        if (existingIdx === -1) return prev;
        lines.splice(existingIdx, 1);
        return lines.join('\n');
      }

      if (existingIdx !== -1) {
        lines[existingIdx] = formatted;
        return lines.join('\n');
      }

      const trimmedEnd = prev.trimEnd();
      if (!trimmedEnd) return formatted;
      if (trimmedEnd.endsWith(',') || trimmedEnd.endsWith('،') || prev.endsWith('\n')) {
        return prev.endsWith('\n') ? `${prev}${formatted}` : `${trimmedEnd} ${formatted}`;
      }
      return `${trimmedEnd}\n${formatted}`;
    });

    if (error) setError('');
  };

  const openDropdown = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setDropdownPos({
        top: rect.bottom + 6,
        left: rect.left,
        width: rect.width,
      });
    }
    setIsDropdownOpen(true);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmittingRef.current || submitting) return;

    if (!isUserAuthenticated(user)) {
      openAuthModal();
      return;
    }

    if (!selectedService || !selectedService.trim()) {
      setError('সার্ভিস নির্বাচন করা বাধ্যতামূলক। অনুগ্রহ করে একটি সার্ভিস বেছে নিন।');
      openDropdown();
      return;
    }

    if (!description.trim()) {
      setError('কী কাজ করতে হবে বা কী লাগবে তা বিস্তারিত লিখুন।');
      return;
    }

    if (!deliveryAddress.trim()) {
      setError('ডেলিভারি ঠিকানা উল্লেখ করুন।');
      return;
    }

    const trimmedPhone = altPhone.trim();
    if (!trimmedPhone) {
      setError('যোগাযোগের নম্বর / WhatsApp নম্বর দিন।');
      return;
    }
    if (!/^01[3-9]\d{8}$/.test(trimmedPhone)) {
      setError('সঠিক ১১ ডিজিটের মোবাইল নম্বর লিখুন (যেমন: 01712345678)।');
      return;
    }

    // Block order creation if platform is closed
    const serviceTiming = isOrderTimingOpen(fallbackStore.pricingSettings);
    if (!serviceTiming.isOpen) {
      await showAlert(
        'সার্ভিস বন্ধ',
        serviceTiming.message || 'অনুরোধ গ্রহণ সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।',
        'warning'
      );
      return;
    }

    // Require device location permission if account doesn't have map coordinates
    const locResult = await ensureOrderCoordinates(user, deliveryLat, deliveryLng, deliveryAddress.trim());
    if (!locResult.allowed) {
      showAlert(
        'লোকেশন পারমিশন আবশ্যক',
        locResult.errorMessage || 'অর্ডার প্লেস করার জন্য আপনার লোকেশন পারমিশন অন করা আবশ্যক। অনুগ্রহ করে ব্রাউজার বা ডিভাইসে লোকেশন Allow করুন।',
        'warning'
      );
      return;
    }

    const confirmed = await showConfirm(
      'রিকোয়েস্ট নিশ্চিতকরণ',
      `আপনি কি "${selectedService}" এর রিকোয়েস্টটি নিশ্চিত করতে চান?`,
      'হ্যাঁ, রিকোয়েস্ট পাঠান',
      'বাতিল'
    );
    if (!confirmed) {
      return;
    }

    // Close the modal immediately so customers see the order is being processed
    // and can't accidentally interact with the form inputs during submission
    if (!inline) {
      onClose();
    }
    isSubmittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const rawNames = description
        .split(/[\n\r,၊，]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      const itemsToCreate: OrderItem[] = (rawNames.length > 0 ? rawNames : [description.trim()]).map((name, idx) => ({
        id: `custom-req-${Date.now()}-${idx}`,
        name,
        qty: '১',
        isCustom: true,
      }));

      const resolvedLat = locResult.lat ?? deliveryLat;
      const resolvedLng = locResult.lng ?? deliveryLng;
      const resolvedAreaId = locResult.areaId;

      const delivLoc: LocationData = {
        address: deliveryAddress.trim(),
        lat: resolvedLat,
        lng: resolvedLng,
        areaId: resolvedAreaId,
      };

      const pickupLoc: LocationData | undefined = pickupNote.trim()
        ? {
          address: pickupNote.trim(),
          lat: pickupLat,
          lng: pickupLng,
        }
        : undefined;

      const reqCoins = fallbackStore.pricingSettings?.freeDeliveryRequiredCoins ?? 50;
      const isFree = useFreeDelivery && (user?.coins || 0) >= reqCoins;
      const discountPct = fallbackStore.pricingSettings?.freeDeliveryDiscountPercent ?? 100;
      const rawFee = fallbackStore.pricingSettings?.feeCalculatorMinFee ?? 20;
      const baseFee = isFree
        ? (discountPct === 100 ? 0 : Math.round(rawFee * (100 - discountPct) / 100))
        : rawFee;

      let orderNum = Math.floor(Math.random() * 90000) + 10000;
      while (fallbackStore.orders.has(`${orderNum}`)) {
        orderNum = Math.floor(Math.random() * 900000) + 100000;
      }

      const isStoreUser = Boolean(
        storeId ||
        (activeMode as string) === 'store' ||
        user.isStoreApproved ||
        user.role === 'store' ||
        Boolean(user.storeId)
      );
      const resolvedStoreId = storeId || user.storeId;
      const creatorShop = isStoreUser
        ? ((resolvedStoreId ? fallbackStore.shops.get(resolvedStoreId) : undefined) ||
           Array.from(fallbackStore.shops.values()).find(
             (s) => s.ownerUserId === user.uid || s.assignedUserIds?.includes(user.uid)
           ))
        : undefined;

      const now = new Date().toISOString();
      const newOrder: Order = {
        id: `${orderNum}`,
        customerId: user.uid,
        customerName: user.displayName || 'Customer',
        customerPhone: altPhone || user.phoneNumber || '',
        alternativePhone: altPhone || undefined,
        title: selectedService,
        service: selectedService,
        items: itemsToCreate,
        pickupLocation: pickupLoc,
        deliveryLocation: delivLoc,
        areaId: resolvedAreaId,
        areaIds: resolvedAreaId ? [resolvedAreaId] : undefined,
        status: 'PENDING',
        deliveryFee: baseFee,
        originalDeliveryFee: rawFee,
        isFreeDelivery: isFree || undefined,
        deliveryDiscountPercent: isFree ? discountPct : undefined,
        coinsRedeemedForDelivery: isFree ? reqCoins : undefined,
        isStoreOrder: isStoreUser,
        creatorRole: isStoreUser ? 'store' : (user.isHelper ? 'helper' : 'customer'),
        creatorStoreId: isStoreUser ? (creatorShop?.id || resolvedStoreId || undefined) : undefined,
        creatorStoreName: isStoreUser ? (creatorShop?.name || user.displayName || undefined) : undefined,
        creatorStorePhone: isStoreUser ? (creatorShop?.whatsapp || creatorShop?.managerWhatsapp || user.alternativePhone || user.phoneNumber || undefined) : undefined,
        creatorStoreAddress: isStoreUser ? (creatorShop?.location?.address || undefined) : undefined,
        createdAt: now,
        updatedAt: now,
        statusHistory: [
          {
            id: `sh-${Date.now()}`,
            status: 'PENDING',
            timestamp: now,
            actor: isStoreUser ? 'Store' : 'Customer',
            note: isFree ? 'Custom request submitted (free delivery claimed)' : 'Custom request submitted',
          },
        ],
      };
      await fallbackStore.addOrder(newOrder);
      triggerCustomModal('REQUEST_SUBMIT');

      // Save phone and delivery address to persistence
      if (altPhone.trim()) {
        saveAltPhone(altPhone.trim());
      }
      if (delivLoc.address || delivLoc.lat) {
        saveDefaultDeliveryLocation(delivLoc);
        if (user.uid) {
          fallbackStore.saveCustomerLocation(user.uid, delivLoc, resolvedAreaId).catch(() => { });
          addSavedDeliveryAddress(user.uid, delivLoc);
          saveCustomerSavedAddressToFirestore(user.uid, delivLoc).catch(() => { });
        }
      }
      updateCustomerPreferences(altPhone.trim() || undefined, delivLoc, undefined);

      showAlert('রিকোয়েস্ট জমা হয়েছে!', `আপনার রিকোয়েস্ট সফলভাবে তৈরি হয়েছে। নিকটস্থ ${helperLabel} শীঘ্রই যোগাযোগ করবে।`, 'success');
      if (inline) {
        setDescription('');
        setPickupNote('');
      } else {
        onClose();
      }
      if (onOrderCreated) {
        onOrderCreated(newOrder);
      }
    } catch (err: any) {
      console.error('Failed to submit custom request:', err);
      setError('রিকোয়েস্ট জমা দিতে সমস্যা হয়েছে। আবার চেষ্টা করুন।');
    } finally {
      isSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!isOpen || (!inline && typeof document === 'undefined')) return null;

  const dropdownPanel = (
    <div
      role="listbox"
      style={
        inline
          ? undefined
          : {
              position: 'fixed',
              top: dropdownPos.top,
              left: dropdownPos.left,
              width: dropdownPos.width,
              zIndex: 99999,
            }
      }
      className={`${
        inline ? 'absolute top-full left-0 right-0 mt-1.5 z-50' : ''
      } bg-white rounded-2xl border border-gray-100 shadow-2xl overflow-hidden py-1 animate-in fade-in slide-in-from-top-2 duration-150`}
    >
      <div className="px-3 py-1.5 border-b border-gray-50 flex items-center justify-between bg-gray-50/60">
        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
          সার্ভিস তালিকা
        </span>
        <span className="text-[10px] text-emerald-600 font-bold">
          {allServiceOptions.length}টি সেবা উপলব্ধ
        </span>
      </div>
      <div className="max-h-52 overflow-y-auto divide-y divide-gray-50">
        {allServiceOptions.map((svc) => {
          const isSelected = svc === selectedService;
          return (
            <button
              key={svc}
              type="button"
              role="option"
              aria-selected={isSelected}
              onClick={() => {
                handleSelectServiceItem(svc);
              }}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 text-left transition-colors cursor-pointer group ${isSelected
                ? 'bg-emerald-50/80 text-emerald-950 font-black'
                : 'hover:bg-gray-50 text-gray-800 font-semibold'
                }`}
            >
              <div className="flex items-center space-x-2.5 truncate">
                <div
                  className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 transition-colors ${isSelected
                    ? 'bg-white shadow-2xs border border-emerald-200'
                    : 'bg-gray-50 group-hover:bg-white border border-transparent group-hover:border-gray-200'
                    }`}
                >
                  {getServiceIcon(svc)}
                </div>
                <span className="text-xs truncate">{svc}</span>
              </div>
              {isSelected && (
                <div className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0 ml-2 shadow-2xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const formCard = (
    <>
      <div className={`bg-white rounded-3xl w-full p-5 sm:p-6 border border-gray-100 space-y-4 ${inline ? 'shadow-md' : 'max-w-lg shadow-2xl max-h-[92vh] overflow-y-auto'}`}>
        {/* Header with Mascot */}
        <div className="flex items-center justify-between pb-3 border-b border-gray-100">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-100 overflow-hidden shrink-0 flex items-center justify-center p-0.5 shadow-2xs">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/mascot.png"
                alt="Jamanot Mascot"
                className="w-full h-full object-contain"
              />
            </div>
            <div>
              <h3 className="font-extrabold text-sm sm:text-base text-gray-900 leading-tight">
                কী কাজ করাতে চান? Just জানান!
              </h3>
              <p className="text-[11px] text-gray-500 font-medium">
                জামানত {helperLabel} দায়িত্ব নিয়ে কাজটি করে দেবে
              </p>
            </div>
          </div>

          {!inline && (
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {error && (
          <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          {/* Custom Styled Service Dropdown (Highlighted) */}
          <div className="relative z-50">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-extrabold text-emerald-900 flex items-center gap-1">
                <span>সার্ভিস বেছে নিন</span>
                <span className="text-rose-500">*</span>
              </label>
              {!selectedService && (
                <span className="text-[10px] font-black text-emerald-700 bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded-full animate-pulse">
                  প্রথমে বেছে নিন
                </span>
              )}
            </div>
            <button
              ref={triggerRef}
              type="button"
              id="custom-request-service-dropdown-trigger"
              onClick={() => {
                if (isDropdownOpen) {
                  setIsDropdownOpen(false);
                } else {
                  openDropdown();
                }
              }}
              className={`w-full flex items-center justify-between px-3.5 py-3 rounded-2xl border-2 transition-all cursor-pointer text-left ${!selectedService && error
                ? 'border-rose-500 bg-rose-50/40 ring-4 ring-rose-200/70 shadow-sm'
                : isDropdownOpen
                  ? 'border-emerald-600 ring-4 ring-emerald-500/25 bg-emerald-50/40 shadow-md'
                  : !selectedService
                    ? 'border-emerald-500 bg-gradient-to-r from-emerald-50/90 via-white to-teal-50/60 ring-4 ring-emerald-500/20 hover:border-emerald-600 shadow-md'
                    : 'border-emerald-500/80 bg-emerald-50/40 ring-2 ring-emerald-500/15 hover:border-emerald-600 shadow-sm'
                }`}
            >
              <div className="flex items-center space-x-2.5 min-w-0 flex-1">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors ${selectedService
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-emerald-600 text-white shadow-sm'
                  }`}>
                  {selectedService ? (
                    getServiceIcon(selectedService)
                  ) : (
                    <Sparkles className="w-4 h-4 text-amber-200" />
                  )}
                </div>
                <div className="truncate">
                  {selectedService ? (
                    <span className="text-xs font-extrabold text-gray-950 block truncate">
                      {selectedService}
                    </span>
                  ) : (
                    <span className="text-xs font-extrabold text-emerald-900 block truncate">
                      সার্ভিস নির্বাচন করুন (বাধ্যতামূলক)
                    </span>
                  )}
                </div>
              </div>
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform duration-200 shrink-0 ${isDropdownOpen
                  ? 'rotate-180 text-white bg-emerald-600'
                  : 'text-emerald-700 bg-emerald-100'
                  }`}
              >
                <ChevronDown className="w-4 h-4" />
              </div>
            </button>

            {isDropdownOpen && (
              inline ? (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsDropdownOpen(false)}
                  />
                  {dropdownPanel}
                </>
              ) : (
                typeof window !== 'undefined' && createPortal(
                  <>
                    <div
                      className="fixed inset-0 z-[99998]"
                      onClick={() => setIsDropdownOpen(false)}
                    />
                    {dropdownPanel}
                  </>,
                  document.body
                )
              )
            )}
          </div>

          {/* Description */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-[11px] font-bold text-gray-700">
                কী করতে হবে? (বিস্তারিত লিখুন) <span className="text-rose-500">*</span>
              </label>
              {storeId && (
                <button
                  type="button"
                  onClick={() => {
                    setProductSearchQuery('');
                    setIsProductPickerOpen(true);
                  }}
                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-[11px] transition-colors cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Product</span>
                </button>
              )}
            </div>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (error) setError('');
              }}
              placeholder={
                selectedService
                  ? getServiceDescriptionHint(selectedService, fallbackStore.pricingSettings)
                  : "যেমন: কাঁচাবাজার থেকে ২ কেজি আলু, ১ কেজি পেঁয়াজ ও আধা কেজি কাঁচামরিচ লাগবে..."
              }
              className="w-full px-3.5 py-2.5 rounded-2xl border border-gray-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all text-xs resize-none"
            />
          </div>

          {/* Pickup Source Location (Optional) */}
          <div>
            <label className="block text-[11px] font-bold text-gray-700 mb-1">
              কোথা থেকে নিতে হবে? (Option)
            </label>
            <StorePickupInput
              value={pickupNote}
              onChange={(val, selectedShop) => {
                setPickupNote(val);
                if (selectedShop?.location?.lat && selectedShop?.location?.lng) {
                  setPickupLat(selectedShop.location.lat);
                  setPickupLng(selectedShop.location.lng);
                } else {
                  setPickupLat(undefined);
                  setPickupLng(undefined);
                }
              }}
              placeholder="যেমন: Dottopara, Khagan বা নির্দিষ্ট যেকোনো দোকান"
            />
          </div>

          {/* Delivery Location */}
          <div>
            <label className="block text-[11px] font-bold text-gray-700 mb-1">
              কোথায় পৌঁছে দিতে হবে? (Delivery Address) <span className="text-rose-500">*</span>
            </label>
            <AddressAutocompleteInput
              value={deliveryAddress}
              onChange={(addr, locationData) => {
                setDeliveryAddress(addr);
                setDeliveryLat(locationData?.lat);
                setDeliveryLng(locationData?.lng);
                if (error) setError('');
              }}
              savedLocalAddresses={savedAddresses}
              placeholder="আপনার বাড়ি বা ডেলিভারি নেওয়ার ঠিকানা..."
              required
            />
          </div>

          {/* Contact WhatsApp */}
          <div>
            <label className="block text-[11px] font-bold text-gray-700 mb-1">
              যোগাযোগের নম্বর / WhatsApp <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                inputMode="numeric"
                pattern="[0-9]*"
                required
                value={altPhone}
                onChange={(e) => {
                  setAltPhone(e.target.value.replace(/\D/g, ''));
                  if (error) setError('');
                }}
                placeholder="01XXXXXXXXX"
                className="w-full pl-9 pr-3.5 py-2.5 rounded-2xl border border-gray-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all text-xs"
              />
            </div>
          </div>

          {/* Free Delivery Coin Claim Toggle */}
          {(() => {
            const reqCoins = fallbackStore.pricingSettings?.freeDeliveryRequiredCoins ?? 50;
            const userCoins = user?.coins || 0;
            const hasEnough = userCoins >= reqCoins;
            return (
              <div
                onClick={() => {
                  if (!user || !hasEnough) {
                    setShowInsufficientCoinsModal(true);
                    return;
                  }
                  setUseFreeDelivery((prev) => !prev);
                }}
                className={`p-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 select-none ${useFreeDelivery
                  ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-400/20'
                  : 'bg-gradient-to-r from-amber-50/50 to-yellow-50/30 border-amber-200/70 hover:border-amber-300'
                  }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={useFreeDelivery}
                    readOnly
                    className="w-3.5 h-3.5 accent-amber-600 rounded pointer-events-none"
                  />
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  <span className="text-[11px] font-bold text-gray-900">ফ্রি ডেলিভারি ক্লেম করুন!</span>
                </div>
                <span className="text-[10px] text-amber-700 font-extrabold">
                  {userCoins}/{reqCoins} Coins
                </span>
              </div>
            );
          })()}

          {/* Submit CTA */}
          <div className="pt-2 flex items-center space-x-2">
            {!inline && (
              <button
                type="button"
                onClick={onClose}
                className="flex-1 py-3 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs transition-colors cursor-pointer"
              >
                বাতিল
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold text-xs shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-60"
            >
              {submitting ? (
                <span>জমা হচ্ছে...</span>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>{user ? 'রিকোয়েস্ট সাবমিট করুন' : 'লগইন করে রিকোয়েস্ট করুন'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Store Product Picker Modal */}
      {isProductPickerOpen && storeId && (
        <div
          className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150"
          onClick={() => setIsProductPickerOpen(false)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-gray-100 overflow-hidden flex flex-col max-h-[80vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
                  <Package className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="font-extrabold text-sm text-gray-900">Select Product</h4>
                  <p className="text-[11px] text-gray-500 font-medium">
                    {storeProducts.length}টি প্রোডাক্ট পাওয়া গেছে
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsProductPickerOpen(false)}
                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 border-b border-gray-100 bg-gray-50/50">
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={productSearchQuery}
                  onChange={(e) => setProductSearchQuery(e.target.value)}
                  placeholder="প্রোডাক্টের নাম দিয়ে খুঁজুন..."
                  autoFocus
                  className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-gray-200 bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none text-xs"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-gray-100 p-2">
              {loadingProducts && storeProducts.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-gray-400 space-y-2">
                  <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
                  <p className="text-xs font-medium">প্রোডাক্ট লোড হচ্ছে...</p>
                </div>
              ) : (() => {
                const q = productSearchQuery.trim().toLowerCase();
                const filtered = q
                  ? storeProducts.filter(
                      (p) =>
                        p.name.toLowerCase().includes(q) ||
                        (p.category && p.category.toLowerCase().includes(q))
                    )
                  : storeProducts;

                if (filtered.length === 0) {
                  return (
                    <div className="py-12 text-center px-4">
                      <Package className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                      <p className="text-xs font-bold text-gray-700">
                        {storeProducts.length === 0 ? 'কোনো প্রোডাক্ট পাওয়া যায়নি' : 'কোনো মিল পাওয়া যায়নি'}
                      </p>
                      <p className="text-[11px] text-gray-400 mt-0.5">
                        {storeProducts.length === 0
                          ? 'আপনার দোকানে কোনো প্রোডাক্ট যোগ করা নেই।'
                          : 'অন্য নাম দিয়ে খুঁজে দেখুন।'}
                      </p>
                    </div>
                  );
                }

                return filtered.map((product) => {
                  const currentQty = getProductQtyInDescription(description, product.name);
                  const isAdded = currentQty > 0;
                  return (
                    <div
                      key={product.id}
                      className={`w-full flex items-center justify-between gap-2.5 p-2.5 rounded-xl transition-colors ${
                        isAdded ? 'bg-emerald-50/60' : 'hover:bg-gray-50'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-gray-100 border border-gray-200/70 overflow-hidden shrink-0 flex items-center justify-center">
                          {product.photoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={product.photoUrl}
                              alt={product.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Package className="w-4 h-4 text-gray-400" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-xs font-bold text-gray-900 truncate">
                              {product.name}
                            </p>
                            {isAdded && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-700 shrink-0">
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                                Added
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            {product.unit && (
                              <span className="text-[10px] font-medium text-gray-500">
                                {product.unit}
                              </span>
                            )}
                            {product.price > 0 && (
                              <span className="text-[10px] font-bold text-emerald-700">
                                ৳{product.price}
                              </span>
                            )}
                            {product.inStock === false && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-600">
                                স্টক নেই
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {isAdded ? (
                        <div className="flex items-center gap-1 shrink-0 bg-white border border-emerald-200 rounded-xl p-0.5 shadow-2xs">
                          <button
                            type="button"
                            onClick={() => setProductQtyInDescription(product, currentQty - 1)}
                            aria-label="Decrease quantity"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-600 hover:bg-gray-100 active:scale-95 transition-all cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            value={currentQty}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              if (!isNaN(parsed) && parsed >= 1) {
                                setProductQtyInDescription(product, parsed);
                              }
                            }}
                            aria-label="Quantity"
                            className="w-9 text-center text-xs font-extrabold text-gray-900 bg-transparent outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <button
                            type="button"
                            onClick={() => setProductQtyInDescription(product, currentQty + 1)}
                            aria-label="Increase quantity"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-emerald-700 bg-emerald-50 hover:bg-emerald-100 active:scale-95 transition-all cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setProductQtyInDescription(product, 1)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2.5 py-1.5 rounded-xl shrink-0 transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add</span>
                        </button>
                      )}
                    </div>
                  );
                });
              })()}
            </div>

            <div className="px-4 py-3 border-t border-gray-100 bg-gray-50/60 flex items-center justify-between gap-3">
              <span className="text-[11px] font-semibold text-gray-500">
                {(() => {
                  const addedCount = storeProducts.filter(
                    (p) => getProductQtyInDescription(description, p.name) > 0
                  ).length;
                  return addedCount > 0
                    ? `${addedCount}টি প্রোডাক্ট যোগ করা হয়েছে`
                    : 'প্রোডাক্ট যোগ করতে Add ক্লিক করুন';
                })()}
              </span>
              <button
                type="button"
                onClick={() => setIsProductPickerOpen(false)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Insufficient Coins Modal */}
      {showInsufficientCoinsModal && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setShowInsufficientCoinsModal(false)}
        >
          <div
            className="bg-white rounded-3xl p-6 max-w-xs w-full shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-600">
              <Sparkles className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1">
              <h3 className="font-extrabold text-base text-gray-900">
                {fallbackStore.pricingSettings?.insufficientCoinsTitle || 'ফ্রি ডেলিভারি'}
              </h3>
              <p className="text-xs text-gray-600 font-medium leading-relaxed">
                {fallbackStore.pricingSettings?.insufficientCoinsMessage || 'আপনার অ্যাকাউন্টে পর্যাপ্ত কয়েন নেই। ফ্রি ডেলিভারি পেতে আরও অর্ডার সম্পন্ন করে কয়েন অর্জন করুন।'}
              </p>
              <div className="mt-2 py-2 px-3 rounded-xl bg-amber-50/70 border border-amber-200/80 text-xs font-semibold text-amber-900 flex items-center justify-between">
                <span>প্রয়োজন: <strong>{fallbackStore.pricingSettings?.freeDeliveryRequiredCoins ?? 50} Coins</strong></span>
                <span>আপনার আছে: <strong className="text-emerald-700">{user?.coins || 0} Coins</strong></span>
              </div>
            </div>
            <ReferToEarnBanner
              compact
              rewardCoins={fallbackStore.pricingSettings?.referralRewardCoins ?? 20}
              onClick={() => {
                setShowInsufficientCoinsModal(false);
                if (!isUserAuthenticated(user)) {
                  openAuthModal();
                  return;
                }
                setShowReferralModal(true);
              }}
            />
            <button
              type="button"
              onClick={() => setShowInsufficientCoinsModal(false)}
              className="w-full py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs cursor-pointer transition-colors"
            >
              ঠিক আছে
            </button>
          </div>
        </div>
      )}

      {showReferralModal && (
        <ReferralModal
          isOpen={showReferralModal}
          onClose={() => setShowReferralModal(false)}
        />
      )}
    </>
  );

  if (inline) {
    return formCard;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[99999] bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200"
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
    >
      {formCard}
    </div>,
    document.body
  );
};
