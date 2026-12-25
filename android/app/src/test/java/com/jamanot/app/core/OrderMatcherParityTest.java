package com.jamanot.app.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.InputStream;
import java.io.ByteArrayOutputStream;

/**
 * Runs the same golden vectors as {@code npm run test:geofence} against the Java
 * geofence, so the web and native dispatch logic cannot silently disagree about
 * which helpers see which orders.
 *
 * <p>The fixture is copied from src/lib/__fixtures__/geofence-cases.json by the
 * {@code syncGeofenceFixture} Gradle task, so editing the TypeScript-side file is
 * enough — there is no second copy to remember.
 *
 * <p>A plain JVM unit test (no Robolectric): everything under test is static and
 * touches no Android APIs.
 */
public class OrderMatcherParityTest {

    @Test
    public void matchesTypeScriptImplementation() throws Exception {
        JSONObject fixture = new JSONObject(readFixture());
        double radiusKm = fixture.getDouble("radiusKm");
        JSONArray cases = fixture.getJSONArray("cases");

        assertTrue("fixture should not be empty", cases.length() > 0);

        StringBuilder failures = new StringBuilder();

        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");

            double helperLat = coord(c, "helper", "lat", Double.NaN);
            double helperLng = coord(c, "helper", "lng", Double.NaN);
            Double pickupLat = boxed(c, "pickup", "lat");
            Double pickupLng = boxed(c, "pickup", "lng");
            Double deliveryLat = boxed(c, "delivery", "lat");
            Double deliveryLng = boxed(c, "delivery", "lng");

            boolean expected = c.getBoolean("expectedWithin");
            boolean actual = OrderMatcher.withinRadius(
                    helperLat, helperLng,
                    pickupLat, pickupLng,
                    deliveryLat, deliveryLng,
                    radiusKm);

            if (actual != expected) {
                failures.append("\n  ").append(name)
                        .append(" — expected ").append(expected)
                        .append(", got ").append(actual);
            }
        }

        assertEquals("Geofence diverged from src/lib/pricing.ts:" + failures, 0, failures.length());
    }

    @Test
    public void haversineMatchesKnownDistance() {
        // Same pair as the "just inside the radius" fixture case, which the Node
        // script reports as 3.403 km.
        double d = OrderMatcher.distanceKm(23.8103, 90.4125, 23.8409, 90.4125);
        assertEquals(3.403, d, 0.01);
    }

    @Test
    public void zoneEligibilityMatchesAssignedHelpersOnly() throws Exception {
        String areasJson = "["
                + "{\"id\":\"zone-a\",\"allHelpersAssigned\":false,\"assignedHelperIds\":[\"h-a\"],"
                + "\"coordinates\":[{\"lat\":23.80,\"lng\":90.40},{\"lat\":23.82,\"lng\":90.40},{\"lat\":23.82,\"lng\":90.42},{\"lat\":23.80,\"lng\":90.42}]},"
                + "{\"id\":\"zone-b\",\"allHelpersAssigned\":false,\"assignedHelperIds\":[\"h-b\"],"
                + "\"coordinates\":[{\"lat\":23.82,\"lng\":90.40},{\"lat\":23.84,\"lng\":90.40},{\"lat\":23.84,\"lng\":90.42},{\"lat\":23.82,\"lng\":90.42}]}"
                + "]";

        java.util.Map<String, Object> orderInA = new java.util.HashMap<>();
        orderInA.put("areaId", "zone-a");
        orderInA.put("areaIds", java.util.Collections.singletonList("zone-a"));
        java.util.Map<String, Object> deliv = new java.util.HashMap<>();
        deliv.put("lat", 23.81);
        deliv.put("lng", 90.41);
        orderInA.put("deliveryLocation", deliv);
        java.util.Map<String, Object> pickupInB = new java.util.HashMap<>();
        pickupInB.put("lat", 23.83);
        pickupInB.put("lng", 90.41);
        orderInA.put("pickupLocation", pickupInB);

        java.util.Set<String> zoneASet = new java.util.HashSet<>(java.util.Collections.singletonList("zone-a"));
        java.util.Set<String> zoneBSet = new java.util.HashSet<>(java.util.Collections.singletonList("zone-b"));
        java.util.Set<String> emptySet = java.util.Collections.emptySet();

        assertTrue("assigned helper in zone-a must receive order",
                OrderMatcher.isHelperEligibleForOrder("h-a", false, zoneASet, orderInA, null, null, areasJson));
        assertTrue("serveAllAreas helper must receive order",
                OrderMatcher.isHelperEligibleForOrder("h-all", true, emptySet, orderInA, null, null, areasJson));
        assertEquals("helper in zone-b must NOT receive zone-a order even if pickup is in zone-b",
                false, OrderMatcher.isHelperEligibleForOrder("h-b", false, zoneBSet, orderInA, null, null, areasJson));
        assertEquals("helper with stale assignedAreaIds not in zone-a list must NOT receive order",
                false, OrderMatcher.isHelperEligibleForOrder("h-stale", false, zoneASet, orderInA, null, null, areasJson));
        assertEquals("unassigned helper must NOT receive zone-a order",
                false, OrderMatcher.isHelperEligibleForOrder("h-none", false, emptySet, orderInA, null, null, areasJson));
        assertEquals("pre-fetch notification tag check must drop zone-b helper",
                false, OrderMatcher.isHelperEligibleForOrder("h-b", false, zoneBSet, null, "zone-a", null, areasJson));
        assertTrue("pre-fetch notification tag check must keep zone-a helper",
                OrderMatcher.isHelperEligibleForOrder("h-a", false, zoneASet, null, "zone-a", null, areasJson));

        // Coordinates-only fallback: delivery in zone-a, pickup in zone-b -> only zone-a helper
        java.util.Map<String, Object> coordsOnly = new java.util.HashMap<>();
        coordsOnly.put("deliveryLocation", deliv);
        coordsOnly.put("pickupLocation", pickupInB);
        assertTrue(OrderMatcher.isHelperEligibleForOrder("h-a", false, zoneASet, coordsOnly, null, null, areasJson));
        assertEquals(false, OrderMatcher.isHelperEligibleForOrder("h-b", false, zoneBSet, coordsOnly, null, null, areasJson));
    }

    private static double coord(JSONObject c, String key, String field, double fallback) {
        JSONObject o = c.isNull(key) ? null : c.optJSONObject(key);
        return o == null ? fallback : o.optDouble(field, fallback);
    }

    private static Double boxed(JSONObject c, String key, String field) {
        JSONObject o = c.isNull(key) ? null : c.optJSONObject(key);
        if (o == null || !o.has(field)) return null;
        return o.optDouble(field);
    }

    private static String readFixture() throws Exception {
        try (InputStream in = OrderMatcherParityTest.class
                .getResourceAsStream("/geofence-cases.json")) {
            if (in == null) throw new IllegalStateException("geofence-cases.json not on the test classpath");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }
}
