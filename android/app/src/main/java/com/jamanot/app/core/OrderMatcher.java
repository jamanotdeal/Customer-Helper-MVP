package com.jamanot.app.core;

import android.content.Context;

import androidx.annotation.Nullable;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Port of the two pieces of web logic the background service genuinely has to
 * re-implement:
 *
 * <ul>
 *   <li>the {@code targets} predicate from {@code _handleNotificationSnapshot}
 *       in src/lib/firebase.ts</li>
 *   <li>{@code calculateDistanceKm} / {@code getOrderMinDistanceKm} /
 *       {@code isHelperWithinOrderRadius} from src/lib/pricing.ts</li>
 * </ul>
 *
 * <p><b>Deliberately not ported:</b> the {@code orderReceiverRule} →
 * {@code all-commuter-helpers} / {@code all-dedicated-helpers} mapping. That is
 * resolved by whichever client <i>writes</i> the notification ({@code addOrder}
 * in firebase.ts) and is baked into the document's {@code userId}, so this side
 * only has to answer "does that pseudo-target include me?".
 *
 * <p><b>Keeping this in sync:</b> src/lib/__fixtures__/geofence-cases.json holds
 * golden vectors run against both this class (OrderMatcherParityTest) and
 * pricing.ts (npm run test:geofence). Change the algorithm on either side and
 * the parity test fails rather than orders silently mis-routing.
 */
public final class OrderMatcher {

    private static final double EARTH_RADIUS_KM = 6371.0;

    private OrderMatcher() {}

    // ── Targeting ───────────────────────────────────────────────────────────

    /** The pseudo-targets this device's Firestore query should subscribe to. */
    public static List<String> queryTargets(Context c) {
        String uid = Prefs.uid(c);
        if (uid == null) uid = "__none__";

        if ("store".equals(Prefs.role(c))) {
            // Mirrors the store branch of initListenersForRole (firebase.ts:856),
            // plus the shop owner — see storeOwnerUid.
            String owner = storeOwnerUid(c);
            if (owner != null && !owner.equals(uid)) {
                return Arrays.asList(uid, owner, "all", "all-stores");
            }
            return Arrays.asList(uid, "all", "all-stores");
        }

        if ("customer".equals(Prefs.role(c))) {
            // Mirrors the customer branch. Without this a customer would be
            // subscribed to the helper pseudo-targets and would both miss their
            // own order updates and be woken by other people's work.
            return Arrays.asList(uid, "all", "all-customers");
        }

        // Mirrors the helper branch (firebase.ts:1005)
        String group = "dedicated".equals(Prefs.helperType(c))
                ? "all-dedicated-helpers"
                : "all-commuter-helpers";
        return Arrays.asList(uid, "all", "all-helpers", group);
    }

    /**
     * Whether a notification document actually addresses this device.
     *
     * <p>Mirrors the {@code targets} expression in firebase.ts. One intentional
     * addition: the web version has no {@code all-stores} arm even though the
     * store listener subscribes to it, so a broadcast to stores is stored but
     * never popped on web. Stores must be alerted here, so the arm is included.
     */
    public static boolean targets(Context c, String notifUserId) {
        if (notifUserId == null) return false;

        String uid = Prefs.uid(c);
        if (notifUserId.equals(uid)) return true;
        if ("all".equals(notifUserId)) return true;
        if ("store".equals(Prefs.role(c)) && notifUserId.equals(storeOwnerUid(c))) return true;

        boolean isHelper = Prefs.isHelper(c);
        boolean isDedicated = "dedicated".equals(Prefs.helperType(c));
        String role = Prefs.role(c);

        switch (notifUserId) {
            case "all-helpers":
                return isHelper;
            case "all-commuter-helpers":
                return isHelper && !isDedicated;
            case "all-dedicated-helpers":
                return isHelper && isDedicated;
            case "all-stores":
                return "store".equals(role) || Prefs.isStoreApproved(c);
            case "all-customers":
                return !isHelper && !"admin".equals(role);
            default:
                return false;
        }
    }

    /**
     * The account a store's notifications are addressed to. The app writes them
     * to the shop's owner (resolveShopOwnerId in firebase.ts), but a shop is
     * also run from any account whose storeId points at it — and those never
     * matched, so a new shop order rang only on the owner's phone. JS mirrors
     * the owner it resolved for the shop; without that, store shops are keyed
     * {@code store-<ownerUid>}, the same convention resolveShopOwnerId falls
     * back on. Shops added from the admin panel are keyed {@code shop-<time>},
     * so on those the mirrored owner is the only way staff accounts match —
     * the push function already sends them the owner's shop orders.
     */
    @Nullable
    static String storeOwnerUid(Context c) {
        String mirrored = Prefs.storeOwnerUid(c);
        if (mirrored != null) return mirrored;
        String storeId = Prefs.storeId(c);
        if (storeId == null || !storeId.startsWith("store-")) return null;
        String owner = storeId.substring("store-".length());
        return owner.isEmpty() ? null : owner;
    }

    // ── Geofence ────────────────────────────────────────────────────────────

    /** Haversine. Identical formula to calculateDistanceKm in pricing.ts. */
    public static double distanceKm(double lat1, double lon1, double lat2, double lon2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1))
                * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        double cc = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return EARTH_RADIUS_KM * cc;
    }

    /**
     * The JS source uses truthy checks ({@code !helperLoc?.lat}), which treats a
     * coordinate of exactly 0 as missing. Replicated here on purpose — parity
     * with the web behaviour matters more than the edge case, and Bangladesh is
     * nowhere near lat/lng 0.
     */
    private static boolean present(Double v) {
        return v != null && !v.isNaN() && v != 0.0d;
    }

    /**
     * Minimum distance from the helper to either end of the order.
     * Returns null when either side lacks usable coordinates — matching
     * getOrderMinDistanceKm's null return.
     */
    public static Double minDistanceKm(double helperLat, double helperLng,
                                       Double pickupLat, Double pickupLng,
                                       Double deliveryLat, Double deliveryLng) {
        if (!present(helperLat) || !present(helperLng)) return null;

        Double best = null;
        if (present(pickupLat) && present(pickupLng)) {
            best = distanceKm(helperLat, helperLng, pickupLat, pickupLng);
        }
        if (present(deliveryLat) && present(deliveryLng)) {
            double d = distanceKm(helperLat, helperLng, deliveryLat, deliveryLng);
            best = (best == null) ? d : Math.min(best, d);
        }
        return best;
    }

    private static boolean present(double v) {
        return !Double.isNaN(v) && v != 0.0d;
    }

    /**
     * Mirrors isHelperWithinOrderRadius: missing coordinates on either side mean
     * "show it" rather than "hide it", so a helper with no GPS fix still sees work.
     */
    public static boolean withinRadius(double helperLat, double helperLng,
                                       Double pickupLat, Double pickupLng,
                                       Double deliveryLat, Double deliveryLng,
                                       double radiusKm) {
        if (!present(helperLat) || !present(helperLng)) return true;
        Double min = minDistanceKm(helperLat, helperLng, pickupLat, pickupLng, deliveryLat, deliveryLng);
        if (min == null) return true;
        return min <= radiusKm;
    }

    // ── Firestore document helpers ──────────────────────────────────────────

    /** Reads {@code order.pickupLocation.lat} style nested numbers defensively. */
    @SuppressWarnings("unchecked")
    public static Double nestedNumber(Map<String, Object> doc, String outer, String inner) {
        if (doc == null) return null;
        Object o = doc.get(outer);
        if (!(o instanceof Map)) return null;
        Object v = ((Map<String, Object>) o).get(inner);
        if (v instanceof Number) return ((Number) v).doubleValue();
        return null;
    }

    /**
     * Whether an order can still be taken: PENDING, no helper on it, and no
     * approved cancellation. Mirrors the {@code isStillValidPending} check the
     * alert popup in NewOrderAlertOverlay.tsx applies, so the alarm and the popup
     * always agree on when an order has gone.
     */
    @SuppressWarnings("unchecked")
    public static boolean isOrderOpen(Map<String, Object> order) {
        if (order == null) return false;
        if (!"PENDING".equals(order.get("status"))) return false;
        Object helperId = order.get("helperId");
        if (helperId instanceof String && !((String) helperId).trim().isEmpty()) return false;
        Object cancel = order.get("cancellationRequest");
        if (cancel instanceof Map && "APPROVED".equals(((Map<String, Object>) cancel).get("status"))) {
            return false;
        }
        return true;
    }

    /** Whether a store still has to answer this shop order (pending and not yet opened). */
    public static boolean isShopOrderAwaitingStore(Map<String, Object> shopOrder) {
        if (shopOrder == null) return false;
        return "PENDING".equals(shopOrder.get("status"))
                && !Boolean.TRUE.equals(shopOrder.get("viewedByStore"));
    }

    /** Formats a distance the way the alert screen should read it. */
    public static String formatDistance(Double km) {
        if (km == null) return "";
        if (km < 1.0) return Math.round(km * 1000) + " মিটার দূরে";
        return String.format(java.util.Locale.US, "%.1f কিমি দূরে", km);
    }

    // ── Zone eligibility (parity with src/lib/geofenceUtils.ts & functions/index.js) ──

    /** Ray-casting point-in-polygon check matching geofenceUtils.ts. */
    public static boolean isPointInPolygon(double lat, double lng, JSONArray coords) {
        if (coords == null || coords.length() < 3) return false;
        boolean inside = false;
        for (int i = 0, j = coords.length() - 1; i < coords.length(); j = i++) {
            JSONObject pi = coords.optJSONObject(i);
            JSONObject pj = coords.optJSONObject(j);
            if (pi == null || pj == null) continue;
            double xi = pi.optDouble("lng", Double.NaN);
            double yi = pi.optDouble("lat", Double.NaN);
            double xj = pj.optDouble("lng", Double.NaN);
            double yj = pj.optDouble("lat", Double.NaN);
            if (Double.isNaN(xi) || Double.isNaN(yi) || Double.isNaN(xj) || Double.isNaN(yj)) continue;
            boolean intersect = (yi > lat) != (yj > lat)
                    && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
            if (intersect) inside = !inside;
        }
        return inside;
    }

    private static boolean isAreaAssignedToHelper(JSONObject area, String helperUid,
                                                    boolean serveAllAreas, Set<String> helperAssignedAreaIds) {
        if (serveAllAreas) return true;
        JSONArray assignedHelpers = area.optJSONArray("assignedHelperIds");
        if (assignedHelpers != null && assignedHelpers.length() > 0) {
            if (helperUid == null) return false;
            for (int i = 0; i < assignedHelpers.length(); i++) {
                if (helperUid.equals(assignedHelpers.optString(i, null))) return true;
            }
            return false;
        }
        if (area.has("allHelpersAssigned") && !area.isNull("allHelpersAssigned")
                && !area.optBoolean("allHelpersAssigned", true)) {
            String areaId = area.optString("id", null);
            return areaId != null && helperAssignedAreaIds != null && helperAssignedAreaIds.contains(areaId);
        }
        return true;
    }

    private static boolean hasHelperAnyZoneAssignment(JSONArray areas, String helperUid,
                                                      boolean serveAllAreas, Set<String> helperAssignedAreaIds) {
        if (serveAllAreas) return true;
        if (areas == null || areas.length() == 0) return true;
        for (int i = 0; i < areas.length(); i++) {
            JSONObject a = areas.optJSONObject(i);
            if (a != null && isAreaAssignedToHelper(a, helperUid, false, helperAssignedAreaIds)) {
                return true;
            }
        }
        return false;
    }

    private static JSONObject findAreaById(JSONArray areas, String id) {
        if (id == null || id.isEmpty()) return null;
        for (int i = 0; i < areas.length(); i++) {
            JSONObject a = areas.optJSONObject(i);
            if (a != null && id.equals(a.optString("id", null))) return a;
        }
        return null;
    }

    private static List<JSONObject> getAreasContainingPoint(JSONArray areas, double lat, double lng) {
        List<JSONObject> matched = new ArrayList<>();
        for (int i = 0; i < areas.length(); i++) {
            JSONObject a = areas.optJSONObject(i);
            if (a == null) continue;
            JSONArray coords = a.optJSONArray("coordinates");
            if (isPointInPolygon(lat, lng, coords)) matched.add(a);
        }
        return matched;
    }

    /** Context-backed wrapper reading helper zone state and live areas from Prefs. */
    public static boolean isHelperEligibleForOrder(Context c, @Nullable Map<String, Object> order,
                                                   @Nullable String notifAreaId,
                                                   @Nullable List<String> notifAreaIds) {
        return isHelperEligibleForOrder(
                Prefs.uid(c),
                Prefs.serveAllAreas(c),
                Prefs.assignedAreaIds(c),
                order,
                notifAreaId,
                notifAreaIds,
                Prefs.allowedDeliveryAreasJson(c)
        );
    }

    /**
     * Pure JVM zone-eligibility check mirroring {@code isHelperEligibleForOrder} in
     * src/lib/geofenceUtils.ts and {@code isHelperEligibleForOrderBackend} in functions/index.js.
     */
    @SuppressWarnings("unchecked")
    public static boolean isHelperEligibleForOrder(@Nullable String helperUid,
                                                   boolean serveAllAreas,
                                                   @Nullable Set<String> helperAssignedAreaIds,
                                                   @Nullable Map<String, Object> order,
                                                   @Nullable String notifAreaId,
                                                   @Nullable List<String> notifAreaIds,
                                                   @Nullable String areasJson) {
        if (areasJson == null || areasJson.trim().isEmpty()) return true;
        JSONArray areas;
        try {
            areas = new JSONArray(areasJson);
        } catch (Exception e) {
            return true;
        }
        if (areas.length() == 0) return true;
        if (serveAllAreas) return true;
        if (!hasHelperAnyZoneAssignment(areas, helperUid, false, helperAssignedAreaIds)) {
            return false;
        }

        // 1. Prefer explicit zone tags on the order (falling back to notification tags).
        Set<String> taggedIds = new LinkedHashSet<>();
        if (order != null) {
            Object aid = order.get("areaId");
            if (aid instanceof String && !((String) aid).isEmpty()) taggedIds.add((String) aid);
            Object aids = order.get("areaIds");
            if (aids instanceof List) {
                for (Object item : (List<?>) aids) {
                    if (item instanceof String && !((String) item).isEmpty()) taggedIds.add((String) item);
                }
            }
        }
        if (taggedIds.isEmpty()) {
            if (notifAreaId != null && !notifAreaId.isEmpty()) taggedIds.add(notifAreaId);
            if (notifAreaIds != null) {
                for (String item : notifAreaIds) {
                    if (item != null && !item.isEmpty()) taggedIds.add(item);
                }
            }
        }

        List<JSONObject> taggedAreas = new ArrayList<>();
        for (String id : taggedIds) {
            JSONObject found = findAreaById(areas, id);
            if (found != null) taggedAreas.add(found);
        }
        if (!taggedAreas.isEmpty()) {
            for (JSONObject area : taggedAreas) {
                if (isAreaAssignedToHelper(area, helperUid, false, helperAssignedAreaIds)) return true;
            }
            return false;
        }

        // 2. Match deliveryLocation polygons first (customer's zone), falling back to pickupLocation.
        if (order == null) return true;
        List<JSONObject> matching = new ArrayList<>();
        Double dLat = nestedNumber(order, "deliveryLocation", "lat");
        Double dLng = nestedNumber(order, "deliveryLocation", "lng");
        if (present(dLat) && present(dLng)) {
            matching = getAreasContainingPoint(areas, dLat, dLng);
        }
        if (matching.isEmpty()) {
            Double pLat = nestedNumber(order, "pickupLocation", "lat");
            Double pLng = nestedNumber(order, "pickupLocation", "lng");
            if (present(pLat) && present(pLng)) {
                matching = getAreasContainingPoint(areas, pLat, pLng);
            }
        }

        // Unzoned order: any active zone-assigned helper may take it.
        if (matching.isEmpty()) return true;

        for (JSONObject area : matching) {
            if (isAreaAssignedToHelper(area, helperUid, false, helperAssignedAreaIds)) return true;
        }
        return false;
    }

    /** Parses a JSON array string of areaIds (as carried in FCM data payloads). */
    @Nullable
    public static List<String> parseAreaIdsJson(@Nullable String json) {
        if (json == null || json.trim().isEmpty()) return null;
        try {
            JSONArray arr = new JSONArray(json);
            List<String> out = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, null);
                if (id != null && !id.isEmpty()) out.add(id);
            }
            return out.isEmpty() ? null : out;
        } catch (Exception e) {
            return null;
        }
    }
}
