import { AllowedAreaPolygon, Order, Shop, UserProfile } from '@/types';

export const GLOBAL_ZONE_ID = 'GLOBAL';
export const GLOBAL_ZONE_NAME = 'Global (All Zones)';

/**
 * Checks if a point (lat, lng) is inside a polygon using Ray-Casting algorithm.
 */
export function isPointInPolygon(
  point: { lat: number; lng: number },
  polygon: { lat: number; lng: number }[]
): boolean {
  if (!polygon || polygon.length < 3) return false;

  const x = point.lng;
  const y = point.lat;

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng;
    const yi = polygon[i].lat;
    const xj = polygon[j].lng;
    const yj = polygon[j].lat;

    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }

  return inside;
}

/**
 * Checks if a location is allowed based on active area polygons in settings.
 * If allowedDeliveryAreasEnabled is false or areas array is empty, all locations are allowed.
 */
export function isLocationInAllowedAreas(
  point: { lat: number; lng: number } | undefined,
  enabled?: boolean,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!enabled || !areas || areas.length === 0) {
    return true; // No restriction active
  }
  if (!point || typeof point.lat !== 'number' || typeof point.lng !== 'number') {
    return true; // If coordinates not resolved yet, allow bypass until pin placed
  }

  // Point must fall inside AT LEAST ONE defined serving area polygon
  return areas.some((area) => isPointInPolygon(point, area.coordinates));
}

/**
 * Returns all configured areas that contain the given point.
 */
export function getAreasForPoint(
  point: { lat?: number; lng?: number } | undefined,
  areas?: AllowedAreaPolygon[]
): AllowedAreaPolygon[] {
  if (!point || typeof point.lat !== 'number' || typeof point.lng !== 'number' || !areas) {
    return [];
  }
  const validPoint = { lat: point.lat, lng: point.lng };
  return areas.filter((area) => isPointInPolygon(validPoint, area.coordinates));
}

/**
 * Returns all areas matching an order's delivery location (or pickup location).
 */
export function getAreasForOrder(
  order: Order,
  areas?: AllowedAreaPolygon[]
): AllowedAreaPolygon[] {
  if (!areas || areas.length === 0) return [];

  const matched = new Map<string, AllowedAreaPolygon>();

  // Check delivery location
  if (order.deliveryLocation?.lat && order.deliveryLocation?.lng) {
    const deliveryAreas = getAreasForPoint(
      { lat: order.deliveryLocation.lat, lng: order.deliveryLocation.lng },
      areas
    );
    deliveryAreas.forEach((a) => matched.set(a.id, a));
  }

  // Check pickup location
  if (order.pickupLocation?.lat && order.pickupLocation?.lng) {
    const pickupAreas = getAreasForPoint(
      { lat: order.pickupLocation.lat, lng: order.pickupLocation.lng },
      areas
    );
    pickupAreas.forEach((a) => matched.set(a.id, a));
  }

  return Array.from(matched.values());
}

/**
 * Calculates the bounding center (centroid) of a polygon for map labels and markers.
 */
export function getPolygonCenter(coordinates: { lat: number; lng: number }[]): { lat: number; lng: number } {
  if (!coordinates || coordinates.length === 0) {
    return { lat: 23.8759, lng: 90.3795 };
  }

  let totalLat = 0;
  let totalLng = 0;
  coordinates.forEach((pt) => {
    totalLat += pt.lat;
    totalLng += pt.lng;
  });

  return {
    lat: totalLat / coordinates.length,
    lng: totalLng / coordinates.length,
  };
}

/**
 * Determines whether a helper is authorized to receive a notification & view an order
 * based on mandatory sub-area / zone assignments.
/**
 * Checks whether an area includes / is assigned to a specific helper:
 * - If the helper has serveAllAreas enabled
 * - If the area's ID is in helper.assignedAreaIds
 * - If the helper's UID is in area.assignedHelperIds
 * - If the area allows all helpers (allHelpersAssigned is true or not false when assignedHelperIds is empty)
 */
export function isAreaAssignedToHelper(
  area: AllowedAreaPolygon,
  helper: UserProfile
): boolean {
  if (!helper) return false;
  if (helper.serveAllAreas === true) return true;
  if (helper.assignedAreaIds && helper.assignedAreaIds.includes(area.id)) return true;
  if (area.assignedHelperIds && area.assignedHelperIds.includes(helper.uid)) return true;
  // If the area allows all helpers (allHelpersAssigned is true or unset/not false when assignedHelperIds is empty)
  if (
    area.allHelpersAssigned !== false &&
    (!area.assignedHelperIds || area.assignedHelperIds.length === 0)
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether a helper has any assigned zones or global coverage across configured areas.
 */
export function hasHelperAnyZoneAssignment(
  helper: UserProfile,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!helper) return false;
  if (helper.serveAllAreas === true) return true;
  if (helper.assignedAreaIds && helper.assignedAreaIds.length > 0) return true;
  if (!areas || areas.length === 0) return true;
  return areas.some((a) => isAreaAssignedToHelper(a, helper));
}

/**
 * Checks whether an order is eligible for a helper based on defined delivery zones.
 *
 * Rules:
 *  1. Helper MUST be assigned to at least one zone (or serveAllAreas === true).
 *     If a helper has NO assigned zone → they get NO requests.
 *  2. Helper only receives orders whose pickup or delivery location falls within
 *     one of their assigned zones (including areas where all helpers are allowed).
 *  3. helper.serveAllAreas === true grants global eligibility.
 */
export function isHelperEligibleForOrder(
  helper: UserProfile,
  order: Order,
  areas?: AllowedAreaPolygon[],
  areasEnabled?: boolean
): boolean {
  if (areasEnabled === false) {
    return true;
  }
  // If geofencing / sub-areas are not configured or empty, no zones exist yet
  if (!areas || areas.length === 0) {
    return true;
  }

  // ── Explicit global flag: always eligible ───────────────────────────────────
  if (helper.serveAllAreas === true) {
    return true;
  }

  // ── Requirement: Helper must be assigned to at least one zone ────────────────
  if (!hasHelperAnyZoneAssignment(helper, areas)) {
    return false;
  }

  const matchingAreas = getAreasForOrder(order, areas);

  // If order was explicitly tagged with an areaId
  if (order.areaId) {
    const targetArea = areas.find((a) => a.id === order.areaId);
    if (targetArea && isAreaAssignedToHelper(targetArea, helper)) return true;
    if (helper.assignedAreaIds?.includes(order.areaId)) return true;
  }
  if (order.areaIds && order.areaIds.length > 0) {
    const hasOverlap = order.areaIds.some((aid) => {
      if (helper.assignedAreaIds?.includes(aid)) return true;
      const targetArea = areas.find((a) => a.id === aid);
      if (targetArea && isAreaAssignedToHelper(targetArea, helper)) return true;
      return false;
    });
    if (hasOverlap) return true;
  }

  // If the order does not belong to any defined area polygon or zone tag:
  // It is an unzoned order, so any active assigned helper can receive/handle it.
  if (!order.areaId && (!order.areaIds || order.areaIds.length === 0) && matchingAreas.length === 0) {
    return true;
  }

  // If order was tagged with areas but helper does not serve them, and order coordinates do not fall into any defined area polygon:
  if (matchingAreas.length === 0) {
    return false;
  }

  // Helper is eligible if the order falls into at least one of their assigned zones
  return matchingAreas.some((area) => isAreaAssignedToHelper(area, helper));
}

/**
 * Checks whether an order belongs to a specific zone.
 */
export function isOrderInZone(
  order: Order,
  zoneId: string,
  areas?: AllowedAreaPolygon[],
  extraContext?: {
    users?: Map<string, UserProfile> | UserProfile[];
    shops?: Map<string, any> | any[];
  }
): boolean {
  if (!order || !zoneId) return false;
  if (order.areaId === zoneId) return true;
  if (order.areaIds && order.areaIds.includes(zoneId)) return true;

  if (areas && areas.length > 0) {
    const matched = getAreasForOrder(order, areas);
    if (matched.some((a) => a.id === zoneId)) return true;

    // Check if zone name appears in delivery or pickup address text
    const targetArea = areas.find((a) => a.id === zoneId);
    if (targetArea && targetArea.name) {
      const areaNameLower = targetArea.name.toLowerCase().trim();
      const delivAddr = order.deliveryLocation?.address?.toLowerCase() || '';
      const pickupAddr = order.pickupLocation?.address?.toLowerCase() || '';
      if (areaNameLower.length >= 3 && (delivAddr.includes(areaNameLower) || pickupAddr.includes(areaNameLower))) {
        return true;
      }
    }
  }

  // Check helper assignment if helperId is present
  if (order.helperId && extraContext?.users) {
    const helper = extraContext.users instanceof Map
      ? extraContext.users.get(order.helperId)
      : Array.isArray(extraContext.users)
      ? extraContext.users.find((u) => u.uid === order.helperId)
      : undefined;
    if (helper && isHelperInZone(helper, zoneId, areas)) return true;
  }

  // Check customer assignment if customerId is present
  if (order.customerId && extraContext?.users) {
    const customer = extraContext.users instanceof Map
      ? extraContext.users.get(order.customerId)
      : Array.isArray(extraContext.users)
      ? extraContext.users.find((u) => u.uid === order.customerId)
      : undefined;
    if (customer) {
      if (customer.assignedAreaIds?.includes(zoneId) || customer.areaId === zoneId) return true;
    }
  }

  // Check shop assignment if shopId is present
  if (order.shopId && extraContext?.shops) {
    const shop = extraContext.shops instanceof Map
      ? extraContext.shops.get(order.shopId)
      : Array.isArray(extraContext.shops)
      ? extraContext.shops.find((s) => s.id === order.shopId)
      : undefined;
    if (shop) {
      if ((shop as any).areaId === zoneId || (shop as any).areaIds?.includes(zoneId)) return true;
    }
  }

  return false;
}

/**
 * Checks whether an order belongs to any of the specified zones.
 */
export function isOrderInAnyZone(
  order: Order,
  zoneIds: string[],
  areas?: AllowedAreaPolygon[],
  extraContext?: {
    users?: Map<string, UserProfile> | UserProfile[];
    shops?: Map<string, any> | any[];
  }
): boolean {
  if (!zoneIds || zoneIds.length === 0) return false;
  return zoneIds.some((zid) => isOrderInZone(order, zid, areas, extraContext));
}

/**
 * Checks whether a helper is assigned to a specific zone.
 */
export function isHelperInZone(
  helper: UserProfile,
  zoneId: string,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!helper) return false;
  if (helper.serveAllAreas) return true;
  if (helper.assignedAreaIds && helper.assignedAreaIds.includes(zoneId)) return true;
  if (areas) {
    const area = areas.find((a) => a.id === zoneId);
    if (area && isAreaAssignedToHelper(area, helper)) return true;
  }
  return false;
}

/**
 * Checks whether a helper is assigned to any of the specified zones.
 */
export function isHelperInAnyZone(
  helper: UserProfile,
  zoneIds: string[],
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!zoneIds || zoneIds.length === 0) return false;
  if (helper.serveAllAreas) return true;
  return zoneIds.some((zid) => isHelperInZone(helper, zid, areas));
}

/**
 * Checks whether an admin is assigned to manage a specific zone.
 * Super Admins and admins without specific zone restrictions have access to all zones.
 */
export function isAdminInZone(
  admin: UserProfile,
  zoneId: string,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (admin.isSuperAdmin) return true;
  const assigned = admin.assignedAreaIds || (admin.areaId ? [admin.areaId] : (admin as any).areaIds || []);
  if (!assigned || assigned.length === 0) {
    // Unassigned admin has NO access to any zone
    return false;
  }
  if (assigned.includes(zoneId)) return true;
  if (areas) {
    const area = areas.find((a) => a.id === zoneId);
    if (area?.assignedAdminIds?.includes(admin.uid)) return true;
  }
  return false;
}

/**
 * Checks whether an admin is assigned to any of the specified zones.
 */
export function isAdminInAnyZone(
  admin: UserProfile,
  zoneIds: string[],
  areas?: AllowedAreaPolygon[]
): boolean {
  if (admin.isSuperAdmin) return true;
  const assigned = admin.assignedAreaIds || (admin.areaId ? [admin.areaId] : (admin as any).areaIds || []);
  if (!assigned || assigned.length === 0) return false;
  return zoneIds.some((zid) => isAdminInZone(admin, zid, areas));
}

/**
 * Checks whether a user belongs to any of the specified zones.
 * - Super admin always matches
 * - Users with assignedAreaIds / areaId matching the zone
 * - Helpers or admins listed in the zone polygon assignedHelperIds / assignedAdminIds
 * - Helpers with serveAllAreas flag
 * - Customers who have placed or received orders within any of the zones
 */
export function isUserInZoneScope(
  user: UserProfile,
  zoneIds: string[],
  areas?: AllowedAreaPolygon[],
  userOrders?: Order[]
): boolean {
  if (!zoneIds || zoneIds.length === 0) return true;
  if (user.isSuperAdmin) return true;

  // Direct assignedAreaIds or areaId / areaIds
  if (user.assignedAreaIds && user.assignedAreaIds.some((id) => zoneIds.includes(id))) return true;
  if (user.areaId && zoneIds.includes(user.areaId)) return true;
  const userAreaIds = (user as any).areaIds;
  if (Array.isArray(userAreaIds) && userAreaIds.some((id: string) => zoneIds.includes(id))) return true;

  // Area polygon helper or admin assignment
  if (areas && areas.length > 0) {
    if (
      areas.some((a) => {
        if (!zoneIds.includes(a.id)) return false;
        if (a.assignedAdminIds?.includes(user.uid)) return true;
        if (user.isHelper || user.role === 'helper') {
          return isAreaAssignedToHelper(a, user);
        }
        return false;
      })
    ) {
      return true;
    }
  }

  // Helpers that serve all areas
  if (user.isHelper && user.serveAllAreas) {
    return true;
  }

  // Orders placed by or assigned to this user
  if (userOrders && userOrders.length > 0) {
    const relevantOrders = userOrders.filter((o) => o.customerId === user.uid || o.helperId === user.uid);
    if (relevantOrders.length > 0) {
      return relevantOrders.some((o) => isOrderInAnyZone(o, zoneIds, areas));
    }
  }

  // Saved location coordinates of the user
  const loc = user.defaultDeliveryLocation || user.helperLocation || (user as any).location;
  if (areas && areas.length > 0 && loc?.lat && loc?.lng) {
    const userAreas = getAreasForPoint({ lat: loc.lat, lng: loc.lng }, areas);
    if (userAreas.some((a) => zoneIds.includes(a.id))) {
      return true;
    }
  }

  return false;
}

// ─── Store Zone Assignment & Global Default Helpers ───────────────────────────

/**
 * Extracts explicit non-global zone IDs from a shop (or store-like object).
 */
export function getShopAssignedZoneIds(
  shop?: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'> | null
): string[] {
  if (!shop || shop.isGlobal === true) return [];
  const raw: string[] = [];
  if (Array.isArray(shop.areaIds)) {
    shop.areaIds.forEach((id) => {
      if (typeof id === 'string' && id.trim() && id.trim() !== GLOBAL_ZONE_ID) {
        raw.push(id.trim());
      }
    });
  }
  if (typeof shop.areaId === 'string' && shop.areaId.trim() && shop.areaId.trim() !== GLOBAL_ZONE_ID) {
    raw.push(shop.areaId.trim());
  }
  return Array.from(new Set(raw));
}

/**
 * Returns true if the shop is assigned to the Global zone (explicitly or by default
 * when it is not assigned to any active zone).
 */
export function isShopGlobal(
  shop?: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'> | null,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!shop) return true;
  if (shop.isGlobal === true) return true;
  if (shop.areaId === GLOBAL_ZONE_ID) return true;
  if (Array.isArray(shop.areaIds) && shop.areaIds.includes(GLOBAL_ZONE_ID)) return true;

  const explicitIds = getShopAssignedZoneIds(shop);
  if (explicitIds.length === 0) return true;

  // If configured zones exist and none of the shop's assigned IDs still exist, fall back to Global
  if (areas && areas.length > 0) {
    const hasValidArea = explicitIds.some((id) => areas.some((a) => a.id === id));
    if (!hasValidArea) return true;
  }

  return false;
}

/**
 * Normalizes a Shop object's zone fields so unassigned stores default to Global.
 */
export function normalizeShopZoneFields<T extends Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'>>(
  shop: T,
  areas?: AllowedAreaPolygon[]
): T {
  if (isShopGlobal(shop, areas)) {
    return {
      ...shop,
      isGlobal: true,
      areaId: GLOBAL_ZONE_ID,
      areaIds: [GLOBAL_ZONE_ID],
    };
  }

  const validIds = areas && areas.length > 0
    ? getShopAssignedZoneIds(shop).filter((id) => areas.some((a) => a.id === id))
    : getShopAssignedZoneIds(shop);

  if (validIds.length === 0) {
    return {
      ...shop,
      isGlobal: true,
      areaId: GLOBAL_ZONE_ID,
      areaIds: [GLOBAL_ZONE_ID],
    };
  }

  return {
    ...shop,
    isGlobal: false,
    areaId: validIds[0],
    areaIds: validIds,
  };
}

/**
 * Returns resolved zone display metadata for a shop.
 */
export function getShopZoneInfo(
  shop?: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'> | null,
  areas?: AllowedAreaPolygon[]
): { isGlobal: boolean; zoneIds: string[]; zoneNames: string[] } {
  if (isShopGlobal(shop, areas)) {
    return {
      isGlobal: true,
      zoneIds: [GLOBAL_ZONE_ID],
      zoneNames: [GLOBAL_ZONE_NAME],
    };
  }

  const assignedIds = getShopAssignedZoneIds(shop);
  const validIds = areas && areas.length > 0
    ? assignedIds.filter((id) => areas.some((a) => a.id === id))
    : assignedIds;

  if (validIds.length === 0) {
    return {
      isGlobal: true,
      zoneIds: [GLOBAL_ZONE_ID],
      zoneNames: [GLOBAL_ZONE_NAME],
    };
  }

  const zoneNames = validIds.map((id) => areas?.find((a) => a.id === id)?.name || id);
  return {
    isGlobal: false,
    zoneIds: validIds,
    zoneNames,
  };
}

/**
 * Checks whether a shop belongs to a specific zone (includes Global stores by default).
 */
export function isShopInZone(
  shop: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'>,
  zoneId: string,
  areas?: AllowedAreaPolygon[],
  options?: { includeGlobal?: boolean }
): boolean {
  if (!shop || !zoneId) return false;
  if (zoneId === GLOBAL_ZONE_ID) {
    return isShopGlobal(shop, areas);
  }
  if (options?.includeGlobal !== false && isShopGlobal(shop, areas)) {
    return true;
  }
  return getShopAssignedZoneIds(shop).includes(zoneId);
}

/**
 * Checks whether a shop belongs to any of the given zones (includes Global stores by default).
 */
export function isShopInAnyZone(
  shop: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'>,
  zoneIds: string[],
  areas?: AllowedAreaPolygon[],
  options?: { includeGlobal?: boolean }
): boolean {
  if (!shop) return false;
  if (!zoneIds || zoneIds.length === 0) {
    return options?.includeGlobal !== false ? isShopGlobal(shop, areas) : false;
  }
  if (zoneIds.includes(GLOBAL_ZONE_ID) && isShopGlobal(shop, areas)) {
    return true;
  }
  if (options?.includeGlobal !== false && isShopGlobal(shop, areas)) {
    return true;
  }
  const assigned = getShopAssignedZoneIds(shop);
  return zoneIds.some((zid) => assigned.includes(zid));
}

/**
 * Checks whether a shop should be shown to a customer in the given resolved zones.
 * - If no zones are configured in the platform, all shops are visible.
 * - If customerZoneIds is null (customer location not known yet), only Global shops are shown.
 * - If customerZoneIds is non-empty, shops assigned to any of those zones OR Global are shown.
 * - If customerZoneIds is empty (customer is out of all configured zones), no zone stores are shown.
 */
export function isShopVisibleForCustomerZones(
  shop: Pick<Shop, 'areaId' | 'areaIds' | 'isGlobal'>,
  customerZoneIds: string[] | null,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!areas || areas.length === 0) return true;
  if (customerZoneIds === null) {
    return isShopGlobal(shop, areas);
  }
  if (customerZoneIds.length === 0) {
    return false;
  }
  return isShopInAnyZone(shop, customerZoneIds, areas, { includeGlobal: true });
}

/**
 * Checks whether a location/address item belongs to the specified zone.
 * Used to scope address suggestions to the customer's currently selected zone.
 */
export function isLocationInZone(
  loc: { lat?: number; lng?: number; address?: string; name?: string; details?: string; areaId?: string },
  zoneId: string,
  areas?: AllowedAreaPolygon[]
): boolean {
  if (!zoneId || !areas || areas.length === 0) return true;
  const targetArea = areas.find((a) => a.id === zoneId);
  if (!targetArea) return true;

  if (loc.areaId) {
    if (loc.areaId === zoneId) return true;
    if (loc.areaId !== GLOBAL_ZONE_ID) return false;
  }

  if (typeof loc.lat === 'number' && typeof loc.lng === 'number' && !isNaN(loc.lat) && !isNaN(loc.lng)) {
    return isPointInPolygon({ lat: loc.lat, lng: loc.lng }, targetArea.coordinates);
  }

  const text = `${loc.address || ''} ${loc.name || ''} ${loc.details || ''}`.toLowerCase();
  if (!text.trim()) return false;

  const targetTokens = (targetArea.name || '')
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3);

  return targetTokens.some((token) => text.includes(token));
}


