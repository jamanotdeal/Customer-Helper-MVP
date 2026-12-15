'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { AllowedAreaPolygon, Shop } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { isShopVisibleForCustomerZones } from '@/lib/geofenceUtils';

export const CUSTOMER_SELECTED_ZONE_KEY = 'jamanot_customer_selected_zone_id';
const CUSTOMER_ZONE_EVENT = 'jamanot-customer-zone-changed';

export function getSavedCustomerZoneId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(CUSTOMER_SELECTED_ZONE_KEY);
  } catch {
    return null;
  }
}

export function setSavedCustomerZoneId(zoneId: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CUSTOMER_SELECTED_ZONE_KEY, zoneId);
    window.dispatchEvent(new CustomEvent(CUSTOMER_ZONE_EVENT, { detail: { zoneId } }));
  } catch { }
}

export interface CustomerZoneState {
  hasZones: boolean;
  pricingLoaded: boolean;
  shopsLoaded: boolean;
  allowedAreas: AllowedAreaPolygon[];
  selectedZoneId: string | null;
  selectedZoneName: string | null;
  needsZoneSelection: boolean;
  customerZoneIds: string[] | null;
  isOutOfZone: boolean;
  showDirectCustomForm: boolean;
  setSelectedZone: (zoneId: string) => void;
}

export function useCustomerZone(): CustomerZoneState {
  const [pricingLoaded, setPricingLoaded] = useState<boolean>(
    () => fallbackStore.pricingLoaded
  );
  const [shopsLoaded, setShopsLoaded] = useState<boolean>(
    () => fallbackStore.shopsLoaded
  );
  const [allowedAreas, setAllowedAreas] = useState<AllowedAreaPolygon[]>(
    () => fallbackStore.pricingSettings?.allowedDeliveryAreas || []
  );
  const [approvedShops, setApprovedShops] = useState<Shop[]>(() =>
    Array.from(fallbackStore.shops.values()).filter(
      (s) =>
        !s.isBlocked &&
        s.status !== 'Rejected' &&
        s.status !== 'REJECTED' &&
        (!s.status || s.status === 'Approved' || s.status === 'APPROVED')
    )
  );
  const [selectedZoneId, setSelectedZoneIdState] = useState<string | null>(() =>
    getSavedCustomerZoneId()
  );

  // Sync allowedAreas, shops, and selectedZoneId in real time
  useEffect(() => {
    const syncStore = () => {
      setPricingLoaded(fallbackStore.pricingLoaded);
      setShopsLoaded(fallbackStore.shopsLoaded);
      setAllowedAreas(fallbackStore.pricingSettings?.allowedDeliveryAreas || []);
      setApprovedShops(
        Array.from(fallbackStore.shops.values()).filter(
          (s) =>
            !s.isBlocked &&
            s.status !== 'Rejected' &&
            s.status !== 'REJECTED' &&
            (!s.status || s.status === 'Approved' || s.status === 'APPROVED')
        )
      );
    };

    const handleZoneChange = (e: Event) => {
      const detail = (e as CustomEvent<{ zoneId?: string }>).detail;
      setSelectedZoneIdState(detail?.zoneId ?? getSavedCustomerZoneId());
    };

    syncStore();
    setSelectedZoneIdState(getSavedCustomerZoneId());

    const unsub = fallbackStore.subscribe(syncStore);
    window.addEventListener(CUSTOMER_ZONE_EVENT, handleZoneChange);
    return () => {
      unsub();
      window.removeEventListener(CUSTOMER_ZONE_EVENT, handleZoneChange);
    };
  }, []);

  const setSelectedZone = useCallback((zoneId: string) => {
    setSavedCustomerZoneId(zoneId);
    setSelectedZoneIdState(zoneId);
  }, []);

  const hasZones = allowedAreas.length > 0;

  const { selectedArea, isValidSelection } = useMemo(() => {
    if (!hasZones || !selectedZoneId) {
      return { selectedArea: null as AllowedAreaPolygon | null, isValidSelection: false };
    }
    const found = allowedAreas.find((a) => a.id === selectedZoneId) || null;
    return { selectedArea: found, isValidSelection: Boolean(found) };
  }, [hasZones, selectedZoneId, allowedAreas]);

  const needsZoneSelection = pricingLoaded && hasZones && !isValidSelection;

  const customerZoneIds = useMemo<string[] | null>(() => {
    if (!hasZones || !isValidSelection || !selectedArea) return null;
    return [selectedArea.id];
  }, [hasZones, isValidSelection, selectedArea]);

  const hasStoresInZone = useMemo(() => {
    if (!hasZones || customerZoneIds === null || !shopsLoaded) return true;
    if (customerZoneIds.length === 0) return false;
    return approvedShops.some((s) =>
      isShopVisibleForCustomerZones(s, customerZoneIds, allowedAreas)
    );
  }, [hasZones, customerZoneIds, shopsLoaded, approvedShops, allowedAreas]);

  const showDirectCustomForm =
    pricingLoaded &&
    shopsLoaded &&
    hasZones &&
    isValidSelection &&
    !hasStoresInZone;

  const selectedZoneName = selectedArea?.name || null;

  return {
    hasZones,
    pricingLoaded,
    shopsLoaded,
    allowedAreas,
    selectedZoneId: isValidSelection ? selectedZoneId : null,
    selectedZoneName,
    needsZoneSelection,
    customerZoneIds,
    isOutOfZone: showDirectCustomForm,
    showDirectCustomForm,
    setSelectedZone,
  };
}
