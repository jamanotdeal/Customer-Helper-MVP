package com.jamanot.app.core;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * The bridge between the web layer's identity and the native background code.
 *
 * <p>The WebView writes here at login and on every role/mode switch (see
 * {@code syncNativeUserState} in src/lib/native.ts). The duty service and the
 * messaging service then read it directly, which is what lets Java decide who to
 * alert while JavaScript is frozen or the WebView has been destroyed entirely.
 */
public final class Prefs {

    private static final String FILE = "jamanot_native";

    private static final String K_UID = "uid";
    private static final String K_ROLE = "role";
    private static final String K_IS_HELPER = "isHelper";
    private static final String K_HELPER_TYPE = "helperType";
    private static final String K_STORE_APPROVED = "isStoreApproved";
    private static final String K_STORE_ID = "storeId";
    private static final String K_STORE_OWNER_UID = "storeOwnerUid";
    private static final String K_ACTIVE_MODE = "activeMode";
    private static final String K_ON_DUTY = "onDuty";
    private static final String K_LAT = "helperLat";
    private static final String K_LNG = "helperLng";
    private static final String K_LOC_AT = "helperLocUpdatedAt";
    private static final String K_SAVED_LAT = "helperSavedLat";
    private static final String K_SAVED_LNG = "helperSavedLng";
    private static final String K_RADIUS = "radiusKm";
    private static final String K_ASSIGNED_AREA_IDS = "assignedAreaIds";
    private static final String K_SERVE_ALL_AREAS = "serveAllAreas";
    private static final String K_ALLOWED_AREAS_JSON = "allowedDeliveryAreasJson";
    private static final String K_AUTO_OPEN = "autoOpenEnabled";
    private static final String K_SEEN = "seenNotifIds";
    private static final String K_SERVICE_STARTED = "serviceStartedAt";
    private static final String K_DATASYNC_TIMED_OUT_AT = "dataSyncTimedOutAt";
    private static final String K_FCM_TOKEN = "fcmToken";
    private static final String K_PTR_ENABLED = "pullToRefreshEnabled";

    /** Android 15 resets the 6-hour dataSync budget after 24h (or on foreground). */
    private static final long DATASYNC_TIMEOUT_COOLDOWN_MS = 24L * 60 * 60 * 1000L;

    /** Matches DEFAULT_PRICING_SETTINGS.helperRadiusKm in src/lib/pricing.ts. */
    public static final float DEFAULT_RADIUS_KM = 3.5f;

    /** Cap on the de-duplication set, mirroring the web _knownNotifIds behaviour. */
    private static final int SEEN_LIMIT = 300;

    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    // ── Identity ────────────────────────────────────────────────────────────

    public static String uid(Context c) { return sp(c).getString(K_UID, null); }

    public static String role(Context c) { return sp(c).getString(K_ROLE, "customer"); }

    public static boolean isHelper(Context c) { return sp(c).getBoolean(K_IS_HELPER, false); }

    public static String helperType(Context c) { return sp(c).getString(K_HELPER_TYPE, "commuter"); }

    public static boolean isStoreApproved(Context c) { return sp(c).getBoolean(K_STORE_APPROVED, false); }

    public static String storeId(Context c) { return sp(c).getString(K_STORE_ID, null); }

    /** Owner of the shop in storeId, as JS resolved it; null when unknown. */
    public static String storeOwnerUid(Context c) {
        String v = sp(c).getString(K_STORE_OWNER_UID, null);
        return v == null || v.isEmpty() ? null : v;
    }

    /** The shop id store orders are filed under — same fallback as initListenersForRole. */
    public static String effectiveStoreId(Context c) {
        String id = storeId(c);
        if (id != null && !id.isEmpty()) return id;
        String uid = uid(c);
        return uid == null ? null : "store-" + uid;
    }

    public static String activeMode(Context c) { return sp(c).getString(K_ACTIVE_MODE, "customer"); }

    /**
     * Roles whose device needs a background Firestore listener.
     *
     * <p>Customers are included because there is no server-side push in this
     * project: without a service of their own, a customer only ever sees an
     * order update while the app is open in the foreground. The web layer keeps
     * onDuty false for customers with no active order, so the service is not
     * running for everyone all the time — see pushNativeState in AuthContext.
     */
    public static boolean isDutyRole(Context c) {
        String r = role(c);
        return "helper".equals(r) || "store".equals(r) || "customer".equals(r);
    }

    /** Customers get a quieter, differently-worded persistent notification. */
    public static boolean isCustomerRole(Context c) {
        return "customer".equals(role(c));
    }

    // ── Duty state ──────────────────────────────────────────────────────────

    public static boolean onDuty(Context c) { return sp(c).getBoolean(K_ON_DUTY, false); }

    public static void setOnDuty(Context c, boolean v) {
        sp(c).edit().putBoolean(K_ON_DUTY, v).apply();
    }

    /**
     * Whether the app may bring itself to the foreground on a new order.
     *
     * <p>Defaults to <b>whatever the overlay permission is</b> rather than to
     * false. The old plain {@code getBoolean(K_AUTO_OPEN, false)} was a latch
     * that almost never armed: the only writer is the overlay permission prompt,
     * so a user who granted "Display over other apps" from system settings, or
     * who dismissed that prompt once and granted it later, held the permission
     * while the feature stayed off forever. Granting the permission is the
     * user's opt-in; the stored flag now only records an explicit opt-<i>out</i>.
     */
    public static boolean autoOpenEnabled(Context c) {
        SharedPreferences p = sp(c);
        if (!p.contains(K_AUTO_OPEN)) return canDrawOverlays(c);
        return p.getBoolean(K_AUTO_OPEN, false);
    }

    /** "Display over other apps" — the exemption that permits a background activity start. */
    public static boolean canDrawOverlays(Context c) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                || android.provider.Settings.canDrawOverlays(c);
    }

    public static void setAutoOpenEnabled(Context c, boolean v) {
        sp(c).edit().putBoolean(K_AUTO_OPEN, v).apply();
    }

    // ── Location & geofence ─────────────────────────────────────────────────

    public static double lat(Context c) {
        return Double.longBitsToDouble(sp(c).getLong(K_LAT, Double.doubleToLongBits(Double.NaN)));
    }

    public static double lng(Context c) {
        return Double.longBitsToDouble(sp(c).getLong(K_LNG, Double.doubleToLongBits(Double.NaN)));
    }

    public static boolean hasLocation(Context c) {
        return !Double.isNaN(lat(c)) && !Double.isNaN(lng(c));
    }

    public static void setLocation(Context c, double lat, double lng) {
        sp(c).edit()
                .putLong(K_LAT, Double.doubleToLongBits(lat))
                .putLong(K_LNG, Double.doubleToLongBits(lng))
                .putLong(K_LOC_AT, System.currentTimeMillis())
                .apply();
    }

    public static long locationUpdatedAt(Context c) { return sp(c).getLong(K_LOC_AT, 0L); }

    // Last position LocationTracker wrote to Firestore — kept apart from the live
    // fix above so a service restart doesn't re-save a position that hasn't moved.
    public static double savedLat(Context c) {
        return Double.longBitsToDouble(sp(c).getLong(K_SAVED_LAT, Double.doubleToLongBits(Double.NaN)));
    }

    public static double savedLng(Context c) {
        return Double.longBitsToDouble(sp(c).getLong(K_SAVED_LNG, Double.doubleToLongBits(Double.NaN)));
    }

    public static void setSavedLocation(Context c, double lat, double lng) {
        sp(c).edit()
                .putLong(K_SAVED_LAT, Double.doubleToLongBits(lat))
                .putLong(K_SAVED_LNG, Double.doubleToLongBits(lng))
                .apply();
    }

    public static float radiusKm(Context c) { return sp(c).getFloat(K_RADIUS, DEFAULT_RADIUS_KM); }

    /** Kept live by the duty service's settings/pricing listener, so the admin
     *  panel still controls the radius without an app rebuild. */
    public static void setRadiusKm(Context c, float km) {
        if (km > 0) sp(c).edit().putFloat(K_RADIUS, km).apply();
    }

    public static Set<String> assignedAreaIds(Context c) {
        Set<String> stored = sp(c).getStringSet(K_ASSIGNED_AREA_IDS, null);
        return stored == null ? new LinkedHashSet<>() : new LinkedHashSet<>(stored);
    }

    public static void setAssignedAreaIds(Context c, Set<String> ids) {
        sp(c).edit().putStringSet(K_ASSIGNED_AREA_IDS, ids == null ? new LinkedHashSet<>() : new LinkedHashSet<>(ids)).apply();
    }

    public static boolean serveAllAreas(Context c) {
        return sp(c).getBoolean(K_SERVE_ALL_AREAS, false);
    }

    public static void setServeAllAreas(Context c, boolean v) {
        sp(c).edit().putBoolean(K_SERVE_ALL_AREAS, v).apply();
    }

    public static String allowedDeliveryAreasJson(Context c) {
        return sp(c).getString(K_ALLOWED_AREAS_JSON, null);
    }

    public static void setAllowedDeliveryAreasJson(Context c, String json) {
        if (json == null) sp(c).edit().remove(K_ALLOWED_AREAS_JSON).apply();
        else sp(c).edit().putString(K_ALLOWED_AREAS_JSON, json).apply();
    }

    // ── Service bookkeeping ─────────────────────────────────────────────────

    public static long serviceStartedAt(Context c) { return sp(c).getLong(K_SERVICE_STARTED, 0L); }

    public static void setServiceStartedAt(Context c, long t) {
        sp(c).edit().putLong(K_SERVICE_STARTED, t).apply();
    }

    public static void setDataSyncTimedOutAt(Context c, long t) {
        sp(c).edit().putLong(K_DATASYNC_TIMED_OUT_AT, t).apply();
    }

    public static void clearDataSyncTimedOut(Context c) {
        sp(c).edit().remove(K_DATASYNC_TIMED_OUT_AT).apply();
    }

    public static boolean isDataSyncTimedOut(Context c) {
        long t = sp(c).getLong(K_DATASYNC_TIMED_OUT_AT, 0L);
        return t > 0L && (System.currentTimeMillis() - t) < DATASYNC_TIMEOUT_COOLDOWN_MS;
    }

    public static String fcmToken(Context c) { return sp(c).getString(K_FCM_TOKEN, null); }

    public static void setFcmToken(Context c, String token) {
        sp(c).edit().putString(K_FCM_TOKEN, token).apply();
    }

    public static boolean pullToRefreshEnabled(Context c) {
        return sp(c).getBoolean(K_PTR_ENABLED, true);
    }

    public static void setPullToRefreshEnabled(Context c, boolean v) {
        sp(c).edit().putBoolean(K_PTR_ENABLED, v).apply();
    }

    // ── Notification de-duplication ─────────────────────────────────────────

    /**
     * Persisted so a service restart doesn't re-alert on notifications the user
     * has already seen. Insertion-ordered and trimmed from the front, giving a
     * cheap LRU without pulling in a real cache.
     *
     * <p>Synchronized because the three callers run on different threads — the
     * duty service's Firestore callback and the WebView plugin on main,
     * {@code onMessageReceived} on an FCM worker. This is a read-modify-write
     * over one SharedPreferences key, so without the lock two paths carrying
     * the same notification could each read "not seen" and both post it, which
     * is precisely the duplicate this set exists to prevent.
     */
    public static synchronized boolean markSeen(Context c, String id) {
        if (id == null || id.isEmpty()) return false;
        SharedPreferences p = sp(c);
        Set<String> stored = p.getStringSet(K_SEEN, null);
        LinkedHashSet<String> seen = stored == null ? new LinkedHashSet<>() : new LinkedHashSet<>(stored);
        if (seen.contains(id)) return false;

        seen.add(id);
        while (seen.size() > SEEN_LIMIT) {
            String oldest = seen.iterator().next();
            seen.remove(oldest);
        }
        p.edit().putStringSet(K_SEEN, seen).apply();
        return true;
    }

    // ── Bulk write from JS ──────────────────────────────────────────────────

    public static class UserState {
        public String uid;
        public String role;
        public Boolean isHelper;
        public String helperType;
        public Boolean isStoreApproved;
        public String storeId;
        public String storeOwnerUid;
        public String activeMode;
        public Boolean onDuty;
        public Double lat;
        public Double lng;
        public Float radiusKm;
        public Set<String> assignedAreaIds;
        public Boolean serveAllAreas;
        public String allowedDeliveryAreasJson;
    }

    /** Applies only the fields the caller actually supplied. */
    public static void apply(Context c, UserState s) {
        SharedPreferences.Editor e = sp(c).edit();
        if (s.uid != null && !s.uid.equals(sp(c).getString(K_UID, null))) {
            // Another account on this device: the saved position and zone flags aren't theirs.
            e.remove(K_SAVED_LAT).remove(K_SAVED_LNG)
                    .remove(K_ASSIGNED_AREA_IDS).remove(K_SERVE_ALL_AREAS);
        }
        if (s.uid != null) e.putString(K_UID, s.uid);
        if (s.role != null) e.putString(K_ROLE, s.role);
        if (s.isHelper != null) e.putBoolean(K_IS_HELPER, s.isHelper);
        if (s.helperType != null) e.putString(K_HELPER_TYPE, s.helperType);
        if (s.isStoreApproved != null) e.putBoolean(K_STORE_APPROVED, s.isStoreApproved);
        if (s.storeId != null) e.putString(K_STORE_ID, s.storeId);
        if (s.storeOwnerUid != null) e.putString(K_STORE_OWNER_UID, s.storeOwnerUid);
        if (s.activeMode != null) e.putString(K_ACTIVE_MODE, s.activeMode);
        if (s.onDuty != null) e.putBoolean(K_ON_DUTY, s.onDuty);
        if (s.lat != null && s.lng != null) {
            e.putLong(K_LAT, Double.doubleToLongBits(s.lat));
            e.putLong(K_LNG, Double.doubleToLongBits(s.lng));
            e.putLong(K_LOC_AT, System.currentTimeMillis());
        }
        if (s.radiusKm != null && s.radiusKm > 0) e.putFloat(K_RADIUS, s.radiusKm);
        if (s.assignedAreaIds != null) e.putStringSet(K_ASSIGNED_AREA_IDS, new LinkedHashSet<>(s.assignedAreaIds));
        if (s.serveAllAreas != null) e.putBoolean(K_SERVE_ALL_AREAS, s.serveAllAreas);
        if (s.allowedDeliveryAreasJson != null) e.putString(K_ALLOWED_AREAS_JSON, s.allowedDeliveryAreasJson);
        e.apply();
    }

    /**
     * Called on logout. Clears identity and duty, keeps the FCM token — and
     * keeps the de-duplication set: notification ids are unique per document,
     * so an id already alerted on stays alerted on. Dropping the set here meant
     * a logout/login cycle re-announced the whole recent backlog.
     */
    public static void clearUser(Context c) {
        String token = fcmToken(c);
        Set<String> seen = sp(c).getStringSet(K_SEEN, null);
        Set<String> seenCopy = seen == null ? null : new LinkedHashSet<>(seen);
        sp(c).edit().clear().apply();
        if (token != null) setFcmToken(c, token);
        if (seenCopy != null) sp(c).edit().putStringSet(K_SEEN, seenCopy).apply();
    }
}
