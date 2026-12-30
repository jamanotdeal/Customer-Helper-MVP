import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  browserLocalPersistence,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  documentId,
  arrayUnion,
  writeBatch,
  increment,
  deleteField,
  runTransaction,
  disableNetwork,
  enableNetwork,
  startAfter,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import type { Query, QuerySnapshot, QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
// Reads go through the meter (see firestoreMetered.ts) so their cost can be attributed.
import { onSnapshot, getDocs, getDoc, getDocFromServer, startReadStatsUpload, countEvent } from './firestoreMetered';
import { loadHistory, saveHistory, stampOf, compareStamps, PUBLIC_COPY, type Stamp, type SavedHistory } from './syncedCache';
import {
  getMessaging,
  getToken,
  onMessage,
  isSupported as isMessagingSupported,
  Messaging,
} from 'firebase/messaging';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
} from 'firebase/storage';
import {
  Order,
  HelperApplication,
  StoreApplication,
  Wallet,
  WalletTransaction,
  WithdrawalRequest,
  PricingSettings,
  AppNotification,
  UserProfile,
  Shop,
  OrderFeedback,
  AdminCustomModalConfig,
  FeeSuggestion,
  ShopOrder,
  ShopOrderStatus,
  RewardPrize,
  RewardClaim,
  CoinTransaction,
  ServerAddress,
  LocationData,
  StoreProduct,
  Referral,
} from '@/types';

import {
  DEFAULT_PRICING_SETTINGS,
  calculateHelperCommission,
  calculateHelperOrderFinancials,
  findShopForReference,
  resolveShopCommissionPercent,
  isHelperWithinOrderRadius,
  getCoinsForService,
  resolveStoreTypeValue,
} from './pricing';
import { isAppVisible, subscribeAppVisibility } from './appVisibility';
import { trackMetaPurchase } from './metaPixel';
import {
  isHelperEligibleForOrder,
  isAreaOpenToAllHelpers,
  getAreasForOrder,
  getAreasForPoint,
  isHelperInAnyZone,
  isUserInZoneScope,
  normalizeShopZoneFields,
} from './geofenceUtils';
import { isOrderOpen } from './orderStatus';
import { getShopOrderEffectivePrice, getOrderStoreFallbackPrice } from './itemUtils';
import { detectClientOrderContext } from './clientPlatform';
import {
  DEFAULT_HELPER_LABEL,
  bnHelper,
  clearHelperLabelLoginSession,
  getCachedHelperLabel,
  hasCachedHelperLabelForLogin,
  normalizeHelperLabel,
  setCachedHelperLabel,
} from './helperLabel';

/** How old a saved copy (admin history, catalogue) may get before it is read in full again. */
const SYNCED_COPY_FULL_READ_MS = 24 * 60 * 60 * 1000;

/** Collections whose writes the syncLog* functions record. */
type SyncedPath = 'orders' | 'shopOrders' | 'store_products';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyDSN_Q5PTgnL7nTm0Ni1yktCculx6jlRYY',
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || 'jamanot-pwa.firebaseapp.com',
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'jamanot-pwa',
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || 'jamanot-pwa.firebasestorage.app',
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '685363529279',
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '1:685363529279:web:fcdd94d0e5181b7b4b9a8a',
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

export const auth = getAuth(app);

if (typeof window !== 'undefined') {
  setPersistence(auth, browserLocalPersistence).catch((err) => {
    console.warn('[Firebase] Persistence init note:', err?.message);
  });
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export const db = getFirestore(app);
export const storage = getStorage(app);

/**
 * Uploads a custom modal banner image directly to Firebase Storage.
 * Restricts to image formats and returns permanent HTTPS download URL (not base64).
 */
export async function uploadCustomModalImage(file: File): Promise<string> {
  if (!file || !file.type || !file.type.startsWith('image/')) {
    throw new Error('শুধুমাত্র ইমেজ ফাইল (JPG, PNG, WEBP ইত্যাদি) আপলোড করা সম্ভব।');
  }

  let uploadPayload: Blob = file;
  let ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
  let contentType = file.type || 'image/jpeg';

  // If file is > 900KB, compress to ensure it complies with Firebase Storage 1MB rule
  if (file.size > 900 * 1024 && typeof document !== 'undefined') {
    try {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = objectUrl;
      });

      const canvas = document.createElement('canvas');
      let { width, height } = img;
      const maxDim = 1280;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, width, height);
        const compressedBlob = await new Promise<Blob | null>((res) =>
          canvas.toBlob(res, 'image/jpeg', 0.85)
        );
        if (compressedBlob) {
          uploadPayload = compressedBlob;
          ext = 'jpg';
          contentType = 'image/jpeg';
        }
      }
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Continue with original file if canvas compression fails
    }
  }

  const fileName = `modal_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext || 'jpg'}`;
  const fileRef = storageRef(storage, `custom-modals/${fileName}`);
  const snapshot = await uploadBytes(fileRef, uploadPayload, { contentType });
  return await getDownloadURL(snapshot.ref);
}

// ─── Firebase Cloud Messaging ─────────────────────────────────────────────────
// VAPID public key — generated from Firebase Console → Project Settings → Cloud Messaging → Web Push certificates.
// Replace the placeholder below with your actual VAPID key once you generate it in the Firebase Console.
const VAPID_KEY =
  process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY ||
  'BPtS3UGEa9rMWrIi1L3BDtXVcKWqHpYvEqLmW0xZbF5k4V8Nz2jMqRlJXD6TuYbKz9mN7cQ3wOeHbAiPkFgE'; // ← Replace with your real VAPID key

let _messaging: Messaging | null = null;

/**
 * Initializes Firebase Cloud Messaging on the client.
 * - Requests the FCM device token (VAPID)
 * - Saves the token to the user profile in Firestore
 * - Sets up a foreground message handler (shows notification when app is open)
 *
 * Call this after the user logs in and notification permission is granted.
 */
export async function initFcmMessaging(userId: string): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const supported = await isMessagingSupported();
    if (!supported) {
      console.info('[FCM] Messaging not supported in this browser.');
      return null;
    }

    if (!_messaging) {
      _messaging = getMessaging(app);
    }

    // Register/ensure our SW is active before requesting token
    let swReg: ServiceWorkerRegistration | undefined;
    if ('serviceWorker' in navigator) {
      swReg = await navigator.serviceWorker.ready;
    }

    const token = await getToken(_messaging, {
      vapidKey: VAPID_KEY,
      serviceWorkerRegistration: swReg,
    });

    if (token) {
      console.info('[FCM] Token obtained:', token.substring(0, 20) + '...');
      // Save token to Firestore so other devices can push to this one
      await saveFcmToken(userId, token);

      // Handle foreground messages (app is open & focused)
      onMessage(_messaging, (payload) => {
        console.info('[FCM] Foreground message:', payload);
        const title = payload.notification?.title || payload.data?.title || 'Jamanot';
        const body = payload.notification?.body || payload.data?.body || '';
        const id = payload.data?.tag || `fcm-fg-${Date.now()}`;
        // Reuse existing browser notification trigger
        triggerBrowserNotification({ id, title, body });
      });
    }

    return token || null;
  } catch (e: any) {
    console.warn('[FCM] initFcmMessaging note:', e?.message || e);
    return null;
  }
}

// This device's FCM token, once registered in this session — what logout
// takes back off the account, and what keeps it from being written twice.
let _registeredToken: { userId: string; token: string } | null = null;

/**
 * Registers this device for pushes on the user's profile.
 *
 * An account can be signed in on several devices (the store's phone and its
 * owner's laptop), so each one adds itself to `fcmTokens` and the push
 * function sends to all of them. `fcmToken` is kept as the newest device for
 * older app versions. It used to be the only field: whichever device
 * registered last took every push, so opening the website silently stopped the
 * phone from being woken.
 *
 * Written once per session rather than skipped when the cached profile already
 * shows this token — that cache can be stale (the server dropped the token, or
 * another device replaced it), and the skip then kept the device unregistered
 * until the cache happened to refresh.
 */
export async function saveFcmToken(userId: string, token: string): Promise<void> {
  if (!userId || !token) return;
  if (_registeredToken?.userId === userId && _registeredToken.token === token) return;
  try {
    await setDoc(doc(db, 'users', userId), { fcmToken: token, fcmTokens: arrayUnion(token) }, { merge: true });
    _registeredToken = { userId, token };
    const existing = fallbackStore.users.get(userId);
    if (existing) {
      const tokens = Array.from(new Set([...(existing.fcmTokens || []), token]));
      fallbackStore.users.set(userId, { ...existing, fcmToken: token, fcmTokens: tokens });
    }
  } catch (e: any) {
    console.warn('[FCM] saveFcmToken note:', e?.message || e);
  }
}

let _lastReRegisterAt = 0;

/**
 * Puts this device back on the account when the account's live profile no
 * longer lists it. A device can be taken off while the app keeps running — the
 * push function removes a token FCM reports dead, another session's logout
 * transaction can race — and a helper keeps one session open for days, so
 * registering once per sign-in left them with no push for days (production,
 * 2026-10: two of the five working dedicated riders, 2.6 days and counting).
 *
 * `profile` must be the server's document as it is (a snapshot), not a merge
 * with the cache, which still shows the token after the server dropped it.
 * In the app the token is asked from Play Services again, so a dead one is
 * replaced rather than written back; at most once in 10 minutes either way.
 */
export function ensureDeviceRegistered(userId: string, profile: Partial<UserProfile>): void {
  const mine = _registeredToken;
  if (!mine || mine.userId !== userId) return;
  if (profile.fcmToken === mine.token || (profile.fcmTokens || []).includes(mine.token)) return;
  if (Date.now() - _lastReRegisterAt < 10 * 60 * 1000) return;
  _lastReRegisterAt = Date.now();
  _registeredToken = null;
  console.warn('[FCM] this device is no longer on the account — registering it again');
  import('@/lib/native')
    .then(({ isNativeApp, getNativeFcmToken }) => (isNativeApp() ? getNativeFcmToken() : mine.token))
    .then((token) => saveFcmToken(userId, token || mine.token))
    .catch(() => { });
}

/**
 * Takes this device off the user's profile on logout, so the next account on
 * this device is not sent the previous one's notifications. Only this device:
 * it used to blank the account's single token, which also cut off every other
 * device the user was still signed in on.
 */
export async function removeFcmToken(userId: string, token?: string | null): Promise<void> {
  const mine = token || (_registeredToken?.userId === userId ? _registeredToken.token : null);
  if (!userId || !mine) return; // This device never registered — nothing of ours to remove.
  if (_registeredToken?.userId === userId) _registeredToken = null;
  try {
    const ref = doc(db, 'users', userId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const data = snap.data() as UserProfile;
      const remaining = (data.fcmTokens || []).filter((t) => t && t !== mine);
      const update: Partial<UserProfile> = { fcmTokens: remaining };
      // Hand the "newest device" slot to one still signed in ('' keeps the
      // account visible to the push function's broadcast query).
      if (data.fcmToken === mine) update.fcmToken = remaining[remaining.length - 1] || '';
      tx.set(ref, update, { merge: true });
    });
    const existing = fallbackStore.users.get(userId);
    if (existing) {
      const remaining = (existing.fcmTokens || []).filter((t) => t !== mine);
      fallbackStore.users.set(userId, {
        ...existing,
        fcmTokens: remaining,
        fcmToken: existing.fcmToken === mine ? remaining[remaining.length - 1] || undefined : existing.fcmToken,
      });
    }
  } catch (e: any) {
    console.warn('[FCM] removeFcmToken note:', e?.message || e);
  }
}

/**
 * One-time read: loads the customer's saved delivery addresses from their Firestore user profile.
 * Should be called once at login time. Result is cached to localStorage by the caller.
 */
export async function loadCustomerSavedAddresses(uid: string): Promise<import('@/types').LocationData[]> {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      const data = snap.data();
      const addresses = data?.savedDeliveryAddresses;
      if (Array.isArray(addresses) && addresses.length > 0) {
        return addresses as import('@/types').LocationData[];
      }
    }
  } catch (e: any) {
    console.warn('[Firestore] loadCustomerSavedAddresses note:', e?.message || e);
  }
  return [];
}

export async function loadCustomerSavedPickupData(uid: string): Promise<{ addresses: import('@/types').LocationData[]; serviceLocations: Record<string, import('@/types').LocationData> }> {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      const data = snap.data();
      const addresses = Array.isArray(data?.savedPickupAddresses) ? (data.savedPickupAddresses as import('@/types').LocationData[]) : [];
      const serviceLocations = (data?.servicePickupLocations && typeof data.servicePickupLocations === 'object')
        ? (data.servicePickupLocations as Record<string, import('@/types').LocationData>)
        : {};
      return { addresses, serviceLocations };
    }
  } catch (e: any) {
    console.warn('[Firestore] loadCustomerSavedPickupData note:', e?.message || e);
  }
  return { addresses: [], serviceLocations: {} };
}

/**
 * Appends a new delivery address to the customer's Firestore savedDeliveryAddresses array.
 * Uses arrayUnion so concurrent writes don't overwrite each other.
 */
export async function saveCustomerSavedAddressToFirestore(uid: string, address: import('@/types').LocationData): Promise<void> {
  try {
    await setDoc(
      doc(db, 'users', uid),
      { savedDeliveryAddresses: arrayUnion(cleanForFirestore(address)) },
      { merge: true }
    );
  } catch (e: any) {
    console.warn('[Firestore] saveCustomerSavedAddressToFirestore note:', e?.message || e);
  }
}

/**
 * Saves a pickup address to the customer's Firestore profile.
 * Adds to savedPickupAddresses and optionally sets the servicePickupLocations entry.
 */
export async function saveCustomerPickupAddressToFirestore(uid: string, address: import('@/types').LocationData, service?: string): Promise<void> {
  if (!uid || !address?.address) return;
  try {
    const updatePayload: Record<string, any> = {
      savedPickupAddresses: arrayUnion(cleanForFirestore(address)),
    };
    if (service && service.trim()) {
      const svcKey = service.trim().toLowerCase().replace(/\s+/g, '_');
      updatePayload[`servicePickupLocations.${svcKey}`] = cleanForFirestore(address);
    }
    await setDoc(
      doc(db, 'users', uid),
      updatePayload,
      { merge: true }
    );
  } catch (e: any) {
    console.warn('[Firestore] saveCustomerPickupAddressToFirestore note:', e?.message || e);
  }
}


/**
 * No-op on the client, and it must stay that way. Sending is done server-side by
 * the `pushOnNotificationCreate` Cloud Function (functions/index.js), which
 * triggers on every `notifications/{id}` create, resolves the target to device
 * tokens and calls FCM HTTP v1 with credentials that never leave the server.
 *
 * This used to POST to https://fcm.googleapis.com/fcm/send — Google's legacy FCM
 * endpoint, decommissioned in June 2024 — authenticated with a server key read
 * from NEXT_PUBLIC_FCM_SERVER_KEY. Both halves of that are dead ends now:
 *
 *   - The endpoint is gone. The replacement, FCM HTTP v1, signs each request
 *     with a service-account OAuth token.
 *   - A NEXT_PUBLIC_* value is compiled into the client bundle, and inside the
 *     Android app it also ships inside the APK, where anyone can extract it.
 *     An FCM server key is a full-project credential, so shipping one would let
 *     any user push notifications to every other user.
 *
 * Two paths deliver instead, and they de-duplicate against each other through
 * Prefs.markSeen(notificationId):
 *
 *   1. DutyForegroundService holds its own Firestore listener in Java — no push
 *      round-trip, and it works with no server involved.
 *   2. The pushOnNotificationCreate Cloud Function sends an FCM data message.
 *      This is the one that survives an OEM battery manager freezing the app,
 *      because Play Services delivers it. Received by JamanotMessagingService.
 */
export async function sendFcmPushToTokens(
  tokens: string[],
  title: string,
  body: string,
  tag?: string,
  url?: string,
  imageUrl?: string
): Promise<void> {
  if (tokens.length > 0) {
    console.info(
      `[FCM] Skipping push fan-out to ${tokens.length} token(s) — no server-side sender configured. ` +
      'Android delivers this natively via the duty service.'
    );
  }
}

/**
 * Normalizes a notification id to `notif-<13-digit epoch ms>-<suffix>`.
 *
 * Document ids are the fallback ordering key for the notification listeners (see
 * _listenNotifications), and that only works if lexicographic order matches
 * chronological order. Fixed-width milliseconds first guarantees it; anything
 * already in that shape is returned untouched.
 */
function canonicalNotifId(id: string, createdAt?: string): string {
  if (/^notif-\d{13}/.test(id)) return id;

  let ms = createdAt ? new Date(createdAt).getTime() : NaN;
  if (!Number.isFinite(ms)) {
    // Legacy shapes such as `notif-shop-status-1788327245562` already carry one.
    const embedded = id.match(/(\d{13})/);
    ms = embedded ? Number(embedded[1]) : Date.now();
  }

  const suffix = id
    .replace(/^(admin-)?notif-/, '')
    .replace(/\d{13,}/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  return suffix ? `notif-${ms}-${suffix}` : `notif-${ms}`;
}

/**
 * How long two writes of the "same" notification are treated as one event.
 */
const NOTIF_COALESCE_WINDOW_MS = 2 * 60 * 1000;

/**
 * Id for a notification whose trigger can fire in a burst.
 *
 * Anything driven by an edit is written once per keystroke: nudging a quantity
 * stepper wrote productCost nine times in thirty-one seconds on order 41396,
 * and because each id carried its own `Date.now()`, the customer got nine
 * separate documents — nine pushes, nine tray entries — for one edit.
 *
 * Rounding the clock into a window makes every write inside that window resolve
 * to the SAME document id. The first one creates it, so the push Cloud Function
 * (which triggers only on create) fires once and the de-dup sets see one id;
 * the rest overwrite it in place with the newer wording. A genuinely later
 * change lands in the next window and announces itself normally.
 *
 * `key` scopes it to the thing being edited — the order or shop order — so two
 * orders edited at once never collapse into each other.
 */
/** One accept, timed — see FallbackStore.logAccept. Durations in ms from the claim starting. */
interface AcceptTiming {
  startedMs: number;
  note: string;
  networkReadyMs?: number;
  authMs?: number;
  /** Transaction attempts, and how long each one's read of the order took. */
  attempts: number;
  attemptMs: number[];
  committedMs?: number;
  totalMs?: number;
  outcome?: 'claimed' | 'landed' | 'mine' | 'taken' | 'failed';
  error?: string;
}

function coalescedNotifId(kind: string, key: string, at: number = Date.now()): string {
  const bucket = Math.floor(at / NOTIF_COALESCE_WINDOW_MS) * NOTIF_COALESCE_WINDOW_MS;
  const safeKey = String(key).replace(/[^a-zA-Z0-9_-]/g, '');
  return `notif-${bucket}-${kind}-${safeKey}`;
}

// Helper to recursively strip undefined properties before saving to Firestore
export function cleanForFirestore<T>(data: T): T {
  if (data === undefined || data === null) return data;
  return JSON.parse(JSON.stringify(data));
}

// Normalize phone numbers for matching referrals and WhatsApp
export function normalizePhoneNumber(raw?: string): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('880')) {
    return '0' + digits.slice(3);
  }
  if (digits.length === 10 && digits.startsWith('1')) {
    return '0' + digits;
  }
  return digits;
}

export function formatWhatsAppNumber(raw?: string): string {
  const norm = normalizePhoneNumber(raw);
  if (!norm) return '';
  if (norm.startsWith('01')) {
    return '88' + norm;
  }
  if (!norm.startsWith('88') && norm.length === 11) {
    return '88' + norm;
  }
  return norm;
}


/**
 * The top-level fields in which `after` differs from `before`, as an updateDoc
 * payload: a changed field carries its new value, a field `after` no longer
 * has is deleted.
 *
 * Order writes send only this. They used to send the device's whole copy of
 * the order, so a copy that had fallen behind (the app was in the background,
 * the network was slow) put every field back to what that device last saw —
 * including the status, which is how an order a helper had just accepted went
 * back to PENDING, or to another helper, from someone else's phone.
 */
function changedFields<T extends object>(before: T, after: T): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).forEach((key) => {
    if (b[key] === undefined) {
      if (a[key] !== undefined) patch[key] = deleteField();
    } else if (a[key] === undefined || JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      patch[key] = cleanForFirestore(b[key]);
    }
  });
  return patch;
}

/** Statuses of an order a helper is currently running. */
const RUNNING_ORDER_STATUSES = ['ACCEPTED', 'PURCHASED_EXECUTED', 'ON_THE_WAY', 'ARRIVED'];

/** What became of an order write — see FallbackStore.updateOrder. */
export type OrderWriteOutcome = 'saved' | 'queued' | 'unchanged' | 'conflict' | 'missing' | 'failed';

/** Whether an order was read, is confirmed gone, or could not be checked. */
export type OrderFetchResult =
  | { state: 'found'; order: Order }
  | { state: 'missing' }
  | { state: 'unreachable' };

// -------------------------------------------------------------
// Browser Notification Helper
// Fires a native browser popup on the CURRENT device for the given notification.
// Each device calls this for itself via the Firestore onSnapshot listener.
// -------------------------------------------------------------
let _lastNotifTime = 0;

/**
 * A notification that goes out together with the one announcing an order's
 * completion (coins earned, free-delivery coins spent, referral bonus). It is
 * shown in the tray without sound or vibration, so one completion buzzes the
 * customer once. Read by NotificationHelper.isQuietType on the Java side; it
 * travels as `type`, which every path (and the push function) already carries.
 */
export const ORDER_FOLLOWUP_TYPE = 'order_followup';

/** True inside the Capacitor native shell. Kept local so this module stays
 *  free of a static import on native.ts (which is loaded dynamically below). */
function isNativeRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

export function triggerBrowserNotification(notif: { id: string; title: string; body?: string; orderId?: string; areaId?: string; areaIds?: string[]; imageUrl?: string; type?: string }) {
  if (typeof window === 'undefined') return;

  // ── Native shell (Capacitor WebView) ──────────────────────────────────────
  // The Android WebView implements neither the DOM Notification API nor
  // ServiceWorkerRegistration.showNotification, so every web path below is a
  // no-op inside the app. Route through the JamanotNative plugin instead, which
  // posts a real Android notification on a channel that has sound + vibration.
  if (isNativeRuntime()) {
    // A new order goes through the same Java dispatcher as the duty listener
    // and FCM. Posting it as a plain notification here — the old behaviour —
    // made the phone chime but started no alarm and raised no popup, and
    // because the paths share one de-dup set, it also stopped Java from doing
    // either when this listener happened to see the order first.
    if (notif.type === 'new_order' && notif.orderId) {
      import('./native')
        .then((m) =>
          m.handleNativeNewOrderNotification({
            notifId: notif.id,
            orderId: notif.orderId as string,
            title: notif.title,
            body: notif.body || '',
            areaId: notif.areaId,
            areaIds: notif.areaIds,
          })
        )
        .catch((e) => console.warn('[triggerBrowserNotification] native new-order note:', e));
      return;
    }

    // Posted exactly as the duty listener and FCM post the same document
    // (CH_GENERAL, its own tray slot), whichever of the three sees it first.
    // Order updates used to go on the new-order channel here, filed in the
    // order's alert slot, so one completion's notices replaced each other.
    import('./native')
      .then((m) =>
        m.showNativeLocalNotification(notif.title, notif.body || '', {
          orderId: notif.orderId,
          notifId: notif.id,
          important: notif.type === 'new_order',
          silent: notif.type === ORDER_FOLLOWUP_TYPE,
        })
      )
      .catch((e) => console.warn('[triggerBrowserNotification] native note:', e));
    return;
  }

  if (!('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const targetUrl = notif.orderId ? `/?orderId=${notif.orderId}` : '/';
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => {
          reg
            .showNotification(notif.title, {
              body: notif.body || '',
              icon: '/Jamanot-Logo.png',
              badge: '/Jamanot-Logo.png',
              image: notif.imageUrl || undefined,
              tag: notif.id,
              vibrate: [200, 100, 200],
              renotify: true,
              data: { orderId: notif.orderId, url: targetUrl },
            } as any)
            .catch(() => {
              // SW showNotification failed — fallback to basic Notification
              const popup = new Notification(notif.title, {
                body: notif.body || '',
                icon: '/Jamanot-Logo.png',
                image: notif.imageUrl || undefined,
                tag: notif.id,
              } as any);
              popup.onclick = () => {
                window.focus();
                if (notif.orderId) window.location.search = `?orderId=${notif.orderId}`;
              };
            });
        })
        .catch(() => {
          // SW not ready
          const popup = new Notification(notif.title, {
            body: notif.body || '',
            icon: '/Jamanot-Logo.png',
            image: notif.imageUrl || undefined,
            tag: notif.id,
          } as any);
          popup.onclick = () => {
            window.focus();
            if (notif.orderId) window.location.search = `?orderId=${notif.orderId}`;
          };
        });
    } else {
      const popup = new Notification(notif.title, {
        body: notif.body || '',
        icon: '/Jamanot-Logo.png',
        image: notif.imageUrl || undefined,
        tag: notif.id,
      } as any);
      popup.onclick = () => {
        window.focus();
        if (notif.orderId) window.location.search = `?orderId=${notif.orderId}`;
      };
    }

    // Throttling sound and vibration: only trigger if 5 seconds have passed since the last one.
    const now = Date.now();
    if (now - _lastNotifTime > 5000) {
      _lastNotifTime = now;
      playNotificationSound();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate([200, 100, 200]); } catch (_) { /* ignore */ }
      }
    }
  } catch (err) {
    console.warn('[triggerBrowserNotification] note:', err);
  }
}

// -------------------------------------------------------------
// Live Realtime State Store with Firestore Synchronization
// -------------------------------------------------------------
type Listener = () => void;

// ─── Shared AudioContext (Fix 3) ─────────────────────────────────────────────
// Reuse a single AudioContext instead of creating one per sound.
// This avoids the 6-context browser limit and eliminates the associated memory leak.
let _sharedAudioCtx: AudioContext | null = null;
function getSharedAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!_sharedAudioCtx || _sharedAudioCtx.state === 'closed') {
      _sharedAudioCtx = new AudioContextClass();
    }
    if (_sharedAudioCtx.state === 'suspended') {
      _sharedAudioCtx.resume().catch(() => { });
    }
    return _sharedAudioCtx;
  } catch (_) {
    return null;
  }
}

/**
 * How long a notify() waits to gather the rest of its burst. Long enough to
 * catch the several listeners one server push wakes, far below the ~100 ms a
 * person perceives as instant.
 */
const NOTIFY_COALESCE_MS = 50;

/** Debounce on serialising the whole cache to localStorage. */
const SAVE_DEBOUNCE_MS = 5000;

/**
 * Server addresses (the shared address book behind autocomplete): a device
 * re-reads the whole collection at most this often; in between it only
 * listens for documents written since its last sync (see _syncServerAddresses).
 */
const ADDRESS_FULL_SYNC_MS = 24 * 60 * 60 * 1000;
const ADDRESS_FULL_AT_KEY = 'jamanot_server_addresses_full_at';
const ADDRESS_CURSOR_KEY = 'jamanot_server_addresses_cursor';

/** When this device last read every order feedback — see getAllOrderFeedbacks. */
const FEEDBACK_FULL_READ_KEY = 'jamanot_feedbacks_full_read_at';
const FEEDBACK_FULL_READ_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Notifications held live per customer, helper or store, and the size of each
 * older page the drawer reads behind them (loadOlderNotifications). The drawer
 * shows ten at a time; the live window used to be 50-60, all read on every
 * launch.
 */
const NOTIFICATION_PAGE_SIZE = 25;

/** How long a full read of a collection stands in for another — see isFullReadFresh. */
const FULL_READ_TTL_MS = 2 * 60 * 1000;

/**
 * How long the app must have been in the background before coming back forces
 * a Firestore reconnect. Short trips (a permission dialog, the notification
 * shade) keep their connection; anything longer is where Android has usually
 * throttled the WebView's socket — see reconnectAfterBackground.
 */
const RECONNECT_AFTER_HIDDEN_MS = 10_000;

/**
 * Most recent orders kept in the localStorage cache. The cache only has to make
 * a cold start look warm; the listeners refill everything else within a second.
 * Writing every order this device had ever seen made each save and each launch
 * slower as an account's history grew.
 */
const MAX_CACHED_ORDERS = 200;

/**
 * Shop orders (a helper's request to a store) not yet confirmed by the server.
 * Kept in their own small key, written synchronously, so a request survives
 * the app being frozen or killed right after Send — see addShopOrder.
 */
const SHOP_ORDER_OUTBOX_KEY = 'jamanot_shop_order_outbox';

/** How long Send waits for the server before telling the helper it is queued. */
const SHOP_ORDER_SEND_WAIT_MS = 15_000;

/** Errors a retry cannot fix; anything else is kept in the outbox and retried. */
const PERMANENT_WRITE_ERRORS = ['invalid-argument', 'permission-denied', 'failed-precondition', 'out-of-range'];

/** An error whose message is meant for the helper, in Bangla. */
export class ShopOrderError extends Error { }

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

let lastMapVersion = 0;

/**
 * A Map that records when it last changed. Every subscriber is woken by every
 * notify(), so without this a notification or wallet snapshot made each screen
 * re-copy and re-render its whole order list. Comparing versions lets them skip
 * the work when their collection is untouched.
 *
 * Versions come from one counter shared by every map, so a replacement map is
 * always newer than the one it replaced.
 */
class VersionedMap<K, V> extends Map<K, V> {
  // Assigned in the methods rather than initialised here: Map's constructor
  // calls set() before subclass fields exist.
  version?: number;

  set(key: K, value: V): this {
    super.set(key, value);
    this.version = ++lastMapVersion;
    return this;
  }

  delete(key: K): boolean {
    const removed = super.delete(key);
    if (removed) this.version = ++lastMapVersion;
    return removed;
  }

  clear(): void {
    if (this.size > 0) this.version = ++lastMapVersion;
    super.clear();
  }

  static adopt<K, V>(source: Map<K, V>): VersionedMap<K, V> {
    const m = source instanceof VersionedMap ? source : new VersionedMap<K, V>(source);
    m.version = ++lastMapVersion;
    return m;
  }
}

/** Change version of a store collection; changes whenever its contents do. */
export function versionOf(map: Map<unknown, unknown>): number {
  return (map as VersionedMap<unknown, unknown>).version ?? 0;
}

/**
 * For store subscribers: returns a check that is true on the first call and
 * afterwards only when one of the values passed differs from the previous call.
 * Pass versionOf(...) for collections and the object itself for pricingSettings.
 */
export function createChangeGate() {
  let last: unknown[] | null = null;
  return (...current: unknown[]): boolean => {
    const prev = last;
    if (prev && prev.length === current.length && current.every((v, i) => v === prev[i])) return false;
    last = current;
    return true;
  };
}

class FallbackStore {
  private listeners: Set<Listener> = new Set();

  // Each collection sits behind an accessor so that code assigning a whole new
  // Map (the admin fetchers do) still gets a VersionedMap.
  private _users = new VersionedMap<string, UserProfile>();
  public get users(): Map<string, UserProfile> { return this._users; }
  public set users(m: Map<string, UserProfile>) { this._users = VersionedMap.adopt(m); }

  private _orders = new VersionedMap<string, Order>();
  public get orders(): Map<string, Order> { return this._orders; }
  public set orders(m: Map<string, Order>) { this._orders = VersionedMap.adopt(m); }

  private _helperApplications = new VersionedMap<string, HelperApplication>();
  public get helperApplications(): Map<string, HelperApplication> { return this._helperApplications; }
  public set helperApplications(m: Map<string, HelperApplication>) { this._helperApplications = VersionedMap.adopt(m); }

  private _storeApplications = new VersionedMap<string, StoreApplication>();
  public get storeApplications(): Map<string, StoreApplication> { return this._storeApplications; }
  public set storeApplications(m: Map<string, StoreApplication>) { this._storeApplications = VersionedMap.adopt(m); }

  private _wallets = new VersionedMap<string, Wallet>();
  public get wallets(): Map<string, Wallet> { return this._wallets; }
  public set wallets(m: Map<string, Wallet>) { this._wallets = VersionedMap.adopt(m); }

  private _walletTransactions = new VersionedMap<string, WalletTransaction[]>();
  public get walletTransactions(): Map<string, WalletTransaction[]> { return this._walletTransactions; }
  public set walletTransactions(m: Map<string, WalletTransaction[]>) { this._walletTransactions = VersionedMap.adopt(m); }

  private _withdrawals = new VersionedMap<string, WithdrawalRequest>();
  public get withdrawals(): Map<string, WithdrawalRequest> { return this._withdrawals; }
  public set withdrawals(m: Map<string, WithdrawalRequest>) { this._withdrawals = VersionedMap.adopt(m); }

  public notifications: Map<string, AppNotification[]> = new Map();

  private _adminNotificationsHistory = new VersionedMap<string, AppNotification>();
  public get adminNotificationsHistory(): Map<string, AppNotification> { return this._adminNotificationsHistory; }
  public set adminNotificationsHistory(m: Map<string, AppNotification>) { this._adminNotificationsHistory = VersionedMap.adopt(m); }

  private _shops = new VersionedMap<string, Shop>();
  public get shops(): Map<string, Shop> { return this._shops; }
  public set shops(m: Map<string, Shop>) { this._shops = VersionedMap.adopt(m); }

  private _storeProducts = new VersionedMap<string, StoreProduct>();
  public get storeProducts(): Map<string, StoreProduct> { return this._storeProducts; }
  public set storeProducts(m: Map<string, StoreProduct>) { this._storeProducts = VersionedMap.adopt(m); }


  private _shopOrders = new VersionedMap<string, ShopOrder>();
  public get shopOrders(): Map<string, ShopOrder> { return this._shopOrders; }
  public set shopOrders(m: Map<string, ShopOrder>) { this._shopOrders = VersionedMap.adopt(m); }

  private _orderFeedbacks = new VersionedMap<string, OrderFeedback>();
  public get orderFeedbacks(): Map<string, OrderFeedback> { return this._orderFeedbacks; }
  public set orderFeedbacks(m: Map<string, OrderFeedback>) { this._orderFeedbacks = VersionedMap.adopt(m); }

  private _customModals = new VersionedMap<string, AdminCustomModalConfig>();
  public get customModals(): Map<string, AdminCustomModalConfig> { return this._customModals; }
  public set customModals(m: Map<string, AdminCustomModalConfig>) { this._customModals = VersionedMap.adopt(m); }

  private _feeSuggestions = new VersionedMap<string, FeeSuggestion>();
  public get feeSuggestions(): Map<string, FeeSuggestion> { return this._feeSuggestions; }
  public set feeSuggestions(m: Map<string, FeeSuggestion>) { this._feeSuggestions = VersionedMap.adopt(m); }

  public scheduledNotifications: Map<string, AppNotification> = new Map();
  public rewardPrizes: Map<string, RewardPrize> = new Map();
  public rewardClaims: Map<string, RewardClaim> = new Map();
  public referrals: Map<string, Referral> = new Map();
  public coinTransactions: Map<string, CoinTransaction[]> = new Map();
  public serverAddresses: Map<string, ServerAddress> = new Map();
  public pricingSettings: PricingSettings = DEFAULT_PRICING_SETTINGS;
  public pricingLoaded: boolean = false;
  public shopsLoaded: boolean = false;
  public helperDisplayName: string = getCachedHelperLabel();
  private _helperLabelFetchPromise: Promise<string> | null = null;
  private _helperLabelFetchedUidInMemory: string | null = null;
  public adminZoneFilter: string = 'ALL';

  public setAdminZoneFilter(zone: string) {
    this.adminZoneFilter = zone;
    this.notify();
  }

  // Set by AuthContext when a user logs in/out so the Firestore
  // notification listener knows which device belongs to which user.
  public currentUserId: string | null = null;

  // ─── Per-device notification state ───────────────────────────────────────
  // Two sets, both persisted in localStorage and both keyed by uid:
  //
  //   _knownNotifIds  — doc ids this device has already announced, so a popup
  //                     never fires twice for the same notification.
  //   _readNotifIds   — doc ids the user has actually seen in the drawer.
  //
  // localStorage, not sessionStorage. In the Capacitor WebView sessionStorage
  // dies with the process, so every cold start of the app looked like a first
  // load: `isInitial` was true again, and every still-unread notification was
  // re-announced — the "same notification comes again and again" report.
  //
  // The read set is separate from the `read` field on the document because
  // broadcast notifications ('all', 'all-helpers', …) are ONE document shared
  // by every user. Writing read:true there would mark it read for everybody, so
  // read state for those lives here, on the device, and is overlaid onto the
  // list built from each snapshot.
  private _knownNotifIds: Set<string> = new Set();
  private _readNotifIds: Set<string> = new Set();
  private _KNOWN_NOTIF_KEY = 'jamanot_known_notif_ids';
  private _READ_NOTIF_KEY = 'jamanot_read_notif_ids';
  private _MAX_KNOWN_NOTIF_IDS = 200;
  // uid the two sets above were hydrated for; null until the first login.
  private _notifStateOwner: string | null = null;
  // False until the first notification snapshot of this session has been
  // handled. That snapshot is the existing window, not news — see below.
  private _notifSnapshotPrimed = false;

  /** Orders this device has already routed to dedicated riders — see checkDedicatedRouting. */
  private _dedicatedRouted: Set<string> = new Set();

  /** Orders currently being fetched to resolve zone eligibility before alerting. */
  private _zoneLookupInFlight: Set<string> = new Set();
  /** Orders whose zone lookup finished with no order document (avoid retry loops). */
  private _zoneLookupMissing: Set<string> = new Set();

  /**
   * How long past the routing threshold this client waits before stepping in.
   *
   * dedicatedRoutingSweep (functions/index.js) is the authoritative router and
   * runs every minute. This sweep exists only for the case where that function
   * is undeployed or failing, so it hangs back far enough to never race it —
   * long enough for a scheduled run plus its claim transaction to land.
   */
  private _DEDICATED_FALLBACK_GRACE_MS = 90 * 1000;

  // Fix 1: Debounce timer for saveLocalStore — prevents blocking the main thread
  // on every Firestore event. See scheduleLocalStoreSave.
  private _saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  // A save fell due while the app was hidden; run it when we come back (or on
  // the way out, whichever happens first).
  private _saveDeferredWhileHidden = false;
  // A coalesced notify() pass is already queued — see notify().
  private _notifyScheduled = false;

  // True once the helper's pending-orders listener has delivered a snapshot
  // from the server, so its contents are the real current state rather than the
  // localStorage cache. HelperOrderAlerts takes its "already known" baseline
  // here — see isPendingOrdersPrimed().
  private _pendingOrdersPrimed = false;

  // When the app last left the foreground — see reconnectAfterBackground().
  private _hiddenSince: number | null = null;
  private _reconnecting = false;
  // Settles when the reconnect cycle in progress (if any) is over — see
  // whenNetworkReady().
  private _networkReady: Promise<void> = Promise.resolve();

  // Order writes in flight, per order, so two changes to the same order are
  // committed one after the other — see updateOrder().
  private _orderWrites: Map<string, Promise<unknown>> = new Map();
  // Order changes made without a connection that the SDK is still holding.
  private _queuedOrderWrites: Map<string, Promise<void>> = new Map();
  private _orderWriteIssueListeners: Set<(issue: 'conflict' | 'missing', orderId: string) => void> = new Set();

  // ─── Role-Scoped Listener Management ─────────────────────────────────────
  // Stores active unsubscribe callbacks; torn down on role/user switch.
  private _unsubListeners: (() => void)[] = [];
  private _shopsCachedAt = 0;  // epoch ms when shops were last fetched
  private _modalsCachedAt = 0; // epoch ms when customModals were last fetched
  private _listenersRole: string | null = null; // e.g. 'helper:uid123'

  /**
   * The shop whose orders the store-role listeners keep live (newest 100 shop
   * orders, and the orders that selected it), or null outside store mode.
   * StoreDashboard adds a listener of its own only for a different shop — one
   * a staff account reaches through assignedUserIds rather than its storeId.
   */
  public storeListenerShopId: string | null = null;
  // uid the per-account collections currently belong to. Unlike _listenersRole
  // it survives teardown, so a different account signing in can be detected.
  private _dataOwnerUid: string | null = null;
  // Admin: the background read of every order, and of every user (see
  // loadAdminOrderHistory / getAllUsers). Kept for the session so switching
  // tabs or re-running a search does not download the collection again.
  private _orderHistoryPromise: Promise<void> | null = null;
  public adminOrderHistoryLoading = false;
  public adminOrderHistoryLoaded = false;
  private _allUsersPromise: Promise<void> | null = null;
  // Admin: date ranges of orders / shop orders read this session (see
  // loadAdminOrdersInRange), and the on-demand read of everything the helper
  // wallets are computed from (see ensureAdminLifetimeData).
  private _rangeReads: Map<string, { at: number; promise: Promise<void> }> = new Map();
  private _lifetimePromise: Promise<void> | null = null;
  private _lifetimeReady = false;
  private _helperWalletPromises: Map<string, Promise<void>> = new Map();
  private _helperWalletReadyFor: Set<string> = new Set();
  // Orders being re-read after leaving one of the admin's live queries.
  private _recheckingOrders: Set<string> = new Set();
  // When each whole collection was last read in full for the admin's filters
  // and paging — see isFullReadFresh().
  private _fullReadAt: Map<string, number> = new Map();
  // Shop orders saved on this device whose write the server has not confirmed,
  // and the sends currently in flight (see addShopOrder).
  private _shopOrderOutbox: Map<string, ShopOrder> = new Map();
  private _shopOrderSends: Map<string, Promise<void>> = new Map();
  // Orders that have been deleted or cancelled, preventing stale snapshot resurrection
  private _deletedOrderIds: Set<string> = new Set();
  // Always-on pricing listener — started immediately so unauthenticated users
  // (e.g. in-app browser visitors) always see the latest admin settings.
  private _unsubPricingListener: (() => void) | null = null;
  // Always-on customModals listener — ensures create/update/enable/disable/delete
  // reflects in real time for both admins and all users (including guests).
  private _unsubModalsListener: (() => void) | null = null;

  // Always-on store_products listener for unauthenticated/guest visitors.
  // Torn down once initListenersForRole() starts (which attaches its own
  // customer/admin listener that covers the same collection).
  private _unsubGuestProductsListener: (() => void) | null = null;

  constructor() {
    this.loadFromLocalStorage();
    this._loadShopOrderOutbox();
    // The notification sets are hydrated lazily instead — they are keyed by uid,
    // which isn't known until AuthContext sets currentUserId.
    // NOTE: Role-scoped Firestore listeners are NOT started here.
    // AuthContext calls initListenersForRole() after login so we know the user's role.
    // Start a lightweight always-on pricing listener so admin settings are
    // always live even for unauthenticated / pre-login users.
    this._startPricingListener();
    // Visitors get the shops by a one-off read. A returning signed-in user's
    // shops come from the listener initListenersForRole starts moments later
    // (and from the localStorage copy until then), so reading here as well
    // doubled the cost on every launch.
    if (typeof window !== 'undefined' && !this._hasSignedInUser()) {
      this.loadShops();
      // Start a realtime product listener for unauthenticated guests so that
      // any admin create/edit/delete is reflected immediately in the store
      // catalogue before the user logs in.
      this._startGuestProductsListener();
    }
    if (typeof window !== 'undefined') {
      this._startModalsListener();
    }
    this.startRoutingTimer();
    this.startScheduledNotificationTimer();
    this.watchVisibilityForPersistence();
    startReadStatsUpload(db, () => ({
      uid: this.currentUserId,
      role: this._listenersRole ? this._listenersRole.split(':')[0] : null,
    }));
  }

  private _hasSignedInUser(): boolean {
    try {
      return !!localStorage.getItem('jamanot_active_user_uid') && this.shops.size > 0;
    } catch {
      return false;
    }
  }

  // ─── Always-on pricing listener ───────────────────────────────────────────
  // Starts a Firestore snapshot on settings/pricing immediately so that any
  // visitor (including unauthenticated in-app browser users) sees the latest
  // admin-set values without needing to log in first.
  private _startPricingListener() {
    if (typeof window === 'undefined') return;
    try {
      const unsub = onSnapshot(
        doc(db, 'settings', 'pricing'),
        (docSnap) => {
          this.pricingLoaded = true;
          if (docSnap.exists()) {
            this.pricingSettings = { ...DEFAULT_PRICING_SETTINGS, ...(docSnap.data() as PricingSettings) };
          }
          this.notify();
        },
        (err) => {
          this.pricingLoaded = true;
          this.notify();
          console.warn('[Firestore] PricingSettings (global) sync note:', err);
        }
      );
      this._unsubPricingListener = unsub;
    } catch (err) {
      console.warn('[Firestore] Could not start global pricing listener:', err);
    }
  }

  /**
   * Keeps the catalogue live for unauthenticated/guest visitors, so an admin's
   * create, edit or delete reaches the store pages even before they log in
   * (see _startProductsSync). Torn down in initListenersForRole(), which
   * starts the customer's or admin's own.
   */
  private _startGuestProductsListener() {
    if (typeof window === 'undefined') return;
    if (this._unsubGuestProductsListener) return; // already running
    const stop = this._startProductsSync(() => {
      // Nothing live any more: let loadStoreProducts read the catalogue itself.
      if (this._unsubGuestProductsListener === stop) this._unsubGuestProductsListener = null;
    });
    this._unsubGuestProductsListener = stop;
  }

  /**
   * Keeps this.storeProducts live for a customer or a visitor without
   * downloading the whole catalogue (672 products in December 2026) on every
   * launch, which was 158K of the 605K metered reads on 2026-12-01.
   *
   * The catalogue comes from the copy saved on the device plus the products
   * changed since (_syncedRead). After that, live updates come from the change
   * log: a listener on the entries newer than the copy, each fetched as it
   * arrives, so the session pays per change instead of per product.
   *
   * Until the log has entries (syncLogStoreProducts not deployed yet, or no
   * product changed since), or if its listener fails, it listens to the whole
   * collection as before. `onFail` runs if nothing live is left. Returns stop.
   */
  private _startProductsSync(onFail?: () => void): () => void {
    const PATH = 'store_products';
    let stopped = false;
    let unsub: (() => void) | null = null;
    const stop = () => {
      stopped = true;
      if (unsub) {
        try { unsub(); } catch { /* ignore */ }
        unsub = null;
      }
    };
    const setProduct = (docId: string, data: DocumentData) => {
      const p = data as StoreProduct;
      const id = p.id || docId;
      this.storeProducts.set(id, { ...p, id });
    };

    const listenToWholeCatalogue = () => {
      if (stopped) return;
      unsub = onSnapshot(
        collection(db, PATH),
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'removed') this.storeProducts.delete(change.doc.id);
            else setProduct(change.doc.id, change.doc.data());
          });
          this._storeProductsCachedAt = Date.now();
          this.notify();
        },
        (err) => {
          console.warn('[Firestore] store_products realtime sync note:', err);
          unsub = null;
          onFail?.();
        }
      );
    };

    const run = async () => {
      const saved = await loadHistory(PATH, PUBLIC_COPY);
      if (!saved?.cursor && !(await this._newestSyncLogStamp(PATH))) {
        listenToWholeCatalogue();
        return;
      }
      const { docs, cursor, fullAt } = await this._syncedRead(PATH, PUBLIC_COPY);
      if (stopped) return;
      // The copy is the catalogue as the server has it: it replaces whatever
      // the localStorage copy showed meanwhile, deleted products included.
      this.storeProducts.clear();
      Object.entries(docs).forEach(([docId, data]) => setProduct(docId, data));
      this._storeProductsCachedAt = Date.now();
      this.notify();
      if (!cursor) {
        listenToWholeCatalogue();
        return;
      }

      // Live: log entries newer than the copy. `seen` is the newest entry
      // received; the saved cursor only moves past entries whose products
      // have been fetched, so closing the app mid-fetch loses nothing.
      let seen: Stamp = cursor;
      const pending = new Set<string>();
      let flushing = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const schedule = (ms: number) => {
        if (timer === null) timer = setTimeout(() => { timer = null; flush(); }, ms);
      };
      const flush = async () => {
        if (flushing || stopped || pending.size === 0) return;
        flushing = true;
        const ids = Array.from(pending);
        pending.clear();
        const upTo = seen;
        const before = new Map(ids.map((id) => [id, docs[id]]));
        try {
          await this._fetchLogged(PATH, ids, docs);
          if (stopped) return;
          ids.forEach((id) => {
            if (docs[id]) setProduct(id, docs[id]);
            else this.storeProducts.delete((before.get(id) as StoreProduct | undefined)?.id || id);
          });
          this._storeProductsCachedAt = Date.now();
          this.notify();
          await saveHistory(PATH, { uid: PUBLIC_COPY, cursor: upTo, fullAt, docs });
        } catch (err) {
          console.warn('[Firestore] store_products change fetch note:', err);
          ids.forEach((id) => pending.add(id));
          schedule(5000);
        } finally {
          flushing = false;
          if (pending.size > 0) schedule(300);
        }
      };

      if (stopped) return;
      unsub = onSnapshot(
        query(collection(db, 'syncLog', PATH, 'docs'), where('syncAt', '>', new Timestamp(cursor.s, cursor.n))),
        (snap) => {
          snap.docChanges().forEach((change) => {
            if (change.type === 'removed') return;
            pending.add(change.doc.id);
            const at = stampOf(change.doc.get('syncAt'));
            if (at && compareStamps(at, seen) > 0) seen = at;
          });
          if (pending.size > 0) schedule(300);
        },
        (err) => {
          console.warn('[Firestore] store_products change log note; listening to the whole catalogue:', err);
          unsub = null;
          listenToWholeCatalogue();
        }
      );
    };

    run().catch((err) => {
      console.warn('[Firestore] store_products sync note; listening to the whole catalogue:', err);
      if (!unsub) listenToWholeCatalogue();
    });
    return stop;
  }

  /** Tears down the guest products listener once a role-scoped one takes over. */
  private _stopGuestProductsListener() {
    if (this._unsubGuestProductsListener) {
      try { this._unsubGuestProductsListener(); } catch { /* ignore */ }
      this._unsubGuestProductsListener = null;
    }
  }

  /**
   * Cache persistence follows the app in and out of the foreground: flush what
   * is pending as it leaves (including a kill from the Recents screen, which
   * only fires pagehide), and settle up when it comes back.
   */
  private watchVisibilityForPersistence() {
    if (typeof document === 'undefined') return;

    subscribeAppVisibility((visible) => {
      if (!visible) {
        this._hiddenSince = Date.now();
        this.flushLocalStoreSave();
        return;
      }
      if (this._saveDeferredWhileHidden) {
        this._saveDeferredWhileHidden = false;
        this.scheduleLocalStoreSave();
      }
      const hiddenFor = this._hiddenSince === null ? 0 : Date.now() - this._hiddenSince;
      this._hiddenSince = null;
      if (hiddenFor >= RECONNECT_AFTER_HIDDEN_MS) this.reconnectAfterBackground();
      // A store request sent just before the app was frozen is still waiting.
      this.retryShopOrderOutbox();
    });

    window.addEventListener('pagehide', () => this.flushLocalStoreSave());
  }

  /**
   * Forces the Firestore connection to be re-established, which makes every
   * listener re-sync with the server straight away.
   *
   * While the app is in the background Android throttles the WebView and cuts
   * its sockets, but the SDK does not notice that its stream is dead until a
   * long timeout. Coming back, every onSnapshot listener stayed silent for that
   * whole time — the "the order alert only shows after I refresh" report, since
   * pull-to-refresh re-attaches the listeners and so happened to work around
   * it. Cycling the network on resume does the same, without throwing the
   * listeners (or the user's place in the app) away. Writes made meanwhile are
   * queued by the SDK and flushed on reconnect.
   */
  /** Whether this role's listeners are running for this account. */
  public isListeningAs(role: string, userId: string): boolean {
    return this._listenersRole === `${role}:${userId}`;
  }

  public reconnectAfterBackground() {
    if (this._reconnecting) return;
    this._reconnecting = true;
    this._networkReady = disableNetwork(db)
      .then(() => enableNetwork(db))
      .catch((e) => console.warn('[Firestore] reconnect note:', e?.message || e))
      .finally(() => {
        this._reconnecting = false;
      });
  }

  /**
   * Resolves once no reconnect cycle is running. While the network is switched
   * off the SDK counts as offline, and a one-off read of a document it does not
   * hold is rejected on the spot — which is what a notification tap does, since
   * the tap is also what brings the app back. One-off reads wait here first.
   */
  public whenNetworkReady(): Promise<void> {
    return this._networkReady;
  }

  // ─── localStorage helpers for the known / read notification sets ──────────

  private _loadIdSet(key: string, uid: string): Set<string> {
    const set = new Set<string>();
    if (typeof window === 'undefined') return set;
    try {
      const raw = localStorage.getItem(`${key}:${uid}`);
      if (raw) {
        const ids: string[] = JSON.parse(raw);
        if (Array.isArray(ids)) ids.forEach((id) => set.add(id));
      }
    } catch (_) { /* ignore */ }
    return set;
  }

  private _saveIdSet(key: string, uid: string, set: Set<string>) {
    if (typeof window === 'undefined') return;
    try {
      // Sets keep insertion order, so the tail is the most recent. Trim from the
      // front to keep the entry bounded.
      const toStore = Array.from(set).slice(-this._MAX_KNOWN_NOTIF_IDS);
      localStorage.setItem(`${key}:${uid}`, JSON.stringify(toStore));
    } catch (_) { /* ignore – storage full, best-effort */ }
  }

  /**
   * Loads this user's notification sets on first use, and reloads them when the
   * account changes. Both sets are per-uid: two people sharing a device must not
   * inherit each other's "already seen" state for a broadcast notification.
   */
  private _ensureNotifState(uid: string) {
    if (this._notifStateOwner === uid) return;
    this._notifStateOwner = uid;
    this._knownNotifIds = this._loadIdSet(this._KNOWN_NOTIF_KEY, uid);
    this._readNotifIds = this._loadIdSet(this._READ_NOTIF_KEY, uid);
    this._notifSnapshotPrimed = false;
  }

  private _persistKnownNotifIds() {
    if (this._notifStateOwner) {
      this._saveIdSet(this._KNOWN_NOTIF_KEY, this._notifStateOwner, this._knownNotifIds);
    }
  }

  private _persistReadNotifIds() {
    if (this._notifStateOwner) {
      this._saveIdSet(this._READ_NOTIF_KEY, this._notifStateOwner, this._readNotifIds);
    }
  }

  private startRoutingTimer() {
    if (typeof window === 'undefined') return;
    // The threshold this enforces (dedicatedHelperDelayMinutes, default 7) is in
    // minutes, so checking twice a minute is as timely as checking four times —
    // at half the wake-ups on a timer that runs for the life of the process.
    setInterval(() => {
      this.checkDedicatedRouting();
    }, 30000);
  }

  private startScheduledNotificationTimer() {
    if (typeof window === 'undefined') return;
    setInterval(() => {
      this.checkScheduledNotifications();
    }, 10000);
  }

  private async checkScheduledNotifications() {
    // Nothing scheduled is the overwhelmingly common case; leave before doing
    // any work rather than walking an empty map every ten seconds.
    if (this.scheduledNotifications.size === 0) return;

    const now = Date.now();
    const toProcess: AppNotification[] = [];
    this.scheduledNotifications.forEach((notif) => {
      if (notif.scheduledAt) {
        const scheduledTime = new Date(notif.scheduledAt).getTime();
        if (now >= scheduledTime) {
          toProcess.push(notif);
        }
      }
    });

    for (const notif of toProcess) {
      // Dispatch notification. The id is derived from the slot that came due,
      // not from the clock, so a second open tab (or an app relaunch that
      // re-reads the same pending schedule) writes over the same document
      // instead of sending the announcement twice.
      const dispatchMs = new Date(notif.scheduledAt as string).getTime();
      const dispatchNotif: AppNotification = {
        ...notif,
        id: `notif-${Number.isFinite(dispatchMs) ? dispatchMs : now}-sched-${notif.id.replace(/[^a-zA-Z0-9]/g, '')}`,
        createdAt: new Date().toISOString(),
        isScheduled: false,
        isAdminPush: true,
        createdByAdmin: true,
      };
      await this.addNotification(dispatchNotif);

      // Handle recurrence
      if (notif.repeatFrequency === 'DAILY') {
        const nextDate = new Date(now + 24 * 3600 * 1000);
        notif.scheduledAt = nextDate.toISOString();
        this.scheduledNotifications.set(notif.id, notif);
        try {
          await setDoc(doc(db, 'scheduledNotifications', notif.id), cleanForFirestore(notif), { merge: true });
        } catch (_) { }
      } else if (notif.repeatFrequency === 'WEEKLY') {
        const nextDate = new Date(now + 7 * 24 * 3600 * 1000);
        notif.scheduledAt = nextDate.toISOString();
        this.scheduledNotifications.set(notif.id, notif);
        try {
          await setDoc(doc(db, 'scheduledNotifications', notif.id), cleanForFirestore(notif), { merge: true });
        } catch (_) { }
      } else {
        this.scheduledNotifications.delete(notif.id);
        try {
          await deleteDoc(doc(db, 'scheduledNotifications', notif.id));
        } catch (_) { }
      }
      this.notify();
      this.scheduleLocalStoreSave();
    }
  }

  /**
   * Every signed-in client runs this sweep on its own 30 s timer, and a pending
   * order sits in the cache of all of them at once (helpers subscribe to every
   * PENDING order, the customer to their own, admin to the newest 100). So the
   * moment the delay elapses, N devices reach this code within the same second.
   *
   * Two things keep that from becoming N notifications, which is exactly the
   * duplicate storm users were seeing in their tray:
   *
   *  1. The document id is derived from the order, not from {@code Date.now()},
   *     so every racing client writes the SAME `notifications/{id}` document.
   *     Firestore collapses them into one, the push Cloud Function fires only
   *     on the create, and both de-dup sets (web `_knownNotifIds`, native
   *     `Prefs.markSeen`) see a single id.
   *  2. The routing flag is persisted. It used to be set on the in-memory order
   *     only, so it was lost on every reload and never reached other devices —
   *     which also meant HelperDashboard, which filters dedicated riders on
   *     `routedToDedicated` coming back from Firestore, never actually showed
   *     them the order this notification was announcing.
   */
  private async checkDedicatedRouting() {
    const delayMins = this.pricingSettings.dedicatedHelperDelayMinutes || 7;
    const now = Date.now();
    const thresholdMs = delayMins * 60 * 1000;

    const due: Order[] = [];
    this.orders.forEach((order) => {
      if (order.status !== 'PENDING' || order.routedToDedicated) return;
      // The server already owns this order's announcement.
      if (order.dedicatedNotifId) return;
      // Local guard for the window between deciding to route and our own write
      // landing back through the snapshot listener, during which the next tick
      // would otherwise see routedToDedicated still false and fire again.
      if (this._dedicatedRouted.has(order.id)) return;
      const createdMs = new Date(order.createdAt).getTime();
      if (!Number.isFinite(createdMs)) return;
      if (now - createdMs < thresholdMs + this._DEDICATED_FALLBACK_GRACE_MS) return;
      due.push(order);
    });

    for (const order of due) {
      this._dedicatedRouted.add(order.id);
      // Deterministic, and already in canonicalNotifId's `notif-<13 digits>`
      // shape so it is stored verbatim. Seeded from the order's createdAt rather
      // than the routing moment: two writers whose clocks differ by a second
      // must still agree on the id. dedicatedNotifId() in functions/index.js
      // builds the identical string.
      const notifId = `notif-${new Date(order.createdAt).getTime()}-ded-${order.id}`;
      const orderRef = doc(db, 'orders', order.id);

      // Decided on the server's copy, flag and announcement in one
      // transaction — exactly as the server sweep does (claimAndAnnounce).
      // This used to trust the device's cache: a phone coming back from the
      // background, its listeners not yet caught up, still held an accepted
      // order as PENDING and announced it to every dedicated rider. Production
      // had nine such announcements in ten days, 2 to 40 minutes after the
      // order was accepted.
      let outcome: 'announced' | 'not-open' | 'missing' | 'failed';
      let serverCopy: Order | null = null;
      try {
        await this.whenNetworkReady();
        outcome = await runTransaction(db, async (tx) => {
          const snap = await tx.get(orderRef);
          if (!snap.exists()) return 'missing' as const;
          const current = snap.data() as Order;
          serverCopy = current;
          if (!isOrderOpen(current) || current.routedToDedicated || current.dedicatedNotifId) return 'not-open' as const;

          const routedAt = new Date().toISOString();
          const itemDesc = (current.items || []).map((i) => i.name).join(', ') || current.title;
          const notif: AppNotification = {
            id: notifId,
            userId: 'all-dedicated-helpers',
            title: `[ডেডিকেটেড রাইডার] অর্ডার গ্রহণ করতে পারেন!`,
            body: `${current.title}: ${itemDesc} - ${delayMins} মিনিট পার হয়েছে।`,
            orderId: current.id,
            areaId: current.areaId,
            areaIds: current.areaIds,
            read: false,
            createdAt: routedAt,
            // A new order as far as a dedicated rider is concerned — alarm and popup.
            type: 'new_order',
            targetRole: 'helper',
          };
          // Flag and announcement together: a rider's device reacts to the
          // announcement by reading the order, and must find it routed.
          tx.update(orderRef, { routedToDedicated: true, dedicatedNotifiedAt: routedAt, dedicatedNotifId: notifId });
          tx.set(doc(db, 'notifications', notifId), cleanForFirestore(notif));
          serverCopy = { ...current, routedToDedicated: true, dedicatedNotifiedAt: routedAt, dedicatedNotifId: notifId };
          return 'announced' as const;
        });
      } catch (e: any) {
        // Offline or contended: leave it to the server sweep, or to this
        // device's next tick once it can reach the server.
        this._dedicatedRouted.delete(order.id);
        console.warn('[Firestore] dedicated routing deferred:', e?.message || e);
        outcome = 'failed';
      }

      if (outcome === 'missing') {
        this.orders.delete(order.id);
      } else if (serverCopy) {
        // Either way the cache now matches the server, so a stale PENDING copy
        // cannot bring this order back here.
        this.orders.set(order.id, this.resolveOrderLocations(serverCopy));
      }
    }

    if (due.length > 0) {
      this.notify();
      this.scheduleLocalStoreSave();
    }
  }

  private safeParse<T>(key: string): T | null {
    try {
      const raw = localStorage.getItem(key);
      if (!raw || raw.trim().startsWith('<')) return null;
      return JSON.parse(raw) as T;
    } catch (e) {
      console.warn(`[FallbackStore] Error parsing localStorage item "${key}":`, e);
      return null;
    }
  }

  private loadFromLocalStorage() {
    if (typeof window === 'undefined') return;
    try {
      this._dataOwnerUid = localStorage.getItem('jamanot_cache_owner') || null;

      try {
        const deletedRaw = localStorage.getItem('jamanot_deleted_order_ids');
        if (deletedRaw) {
          const parsed = JSON.parse(deletedRaw);
          if (Array.isArray(parsed)) {
            parsed.forEach((id: string) => this._deletedOrderIds.add(String(id)));
          }
        }
      } catch (_) {}

      const parsedOrders = this.safeParse<[string, Order][]>('jamanot_orders_store');
      if (parsedOrders && Array.isArray(parsedOrders)) {
        // Caches written before the cap could hold an account's whole history.
        this.cacheableOrders(parsedOrders.filter((e) => Array.isArray(e) && e[1])).forEach(([id, order]) => {
          if (id && order && !this._deletedOrderIds.has(id) && !order.isDeleted) {
            this.orders.set(id, order);
          }
        });
      }

      const parsedBlockedOrders = this.safeParse<[string, Order][]>('jamanot_blocked_user_orders');
      if (parsedBlockedOrders && Array.isArray(parsedBlockedOrders)) {
        parsedBlockedOrders.forEach(([id, order]) => {
          if (id && order && !this._deletedOrderIds.has(id) && !order.isDeleted) {
            this.orders.set(id, { ...order, isBlockedUserOrder: true });
          }
        });
      }

      const parsedUsers = this.safeParse<[string, UserProfile][]>('jamanot_users_store');
      if (parsedUsers && Array.isArray(parsedUsers)) {
        parsedUsers.forEach(([id, u]) => {
          // The cache outlives app updates, so it can still hold a profile an
          // older build saved without its uid. The key is the uid.
          if (id && u) this.users.set(id, u.uid === id ? u : { ...u, uid: id });
        });
      }

      const parsedApps = this.safeParse<[string, HelperApplication][]>('jamanot_helper_apps_store');
      if (parsedApps && Array.isArray(parsedApps)) {
        parsedApps.forEach(([id, app]) => {
          if (id && app) this.helperApplications.set(id, app);
        });
      }

      const parsedStoreApps = this.safeParse<[string, StoreApplication][]>('jamanot_store_apps_store');
      if (parsedStoreApps && Array.isArray(parsedStoreApps)) {
        parsedStoreApps.forEach(([id, app]) => {
          if (id && app) this.storeApplications.set(id, app);
        });
      }

      const parsedWallets = this.safeParse<[string, Wallet][]>('jamanot_wallets_store');
      if (parsedWallets && Array.isArray(parsedWallets)) {
        parsedWallets.forEach(([id, w]) => {
          if (id && w) this.wallets.set(id, w);
        });
      }

      const parsedTxs = this.safeParse<[string, WalletTransaction[]][]>('jamanot_wallet_txs_store');
      if (parsedTxs && Array.isArray(parsedTxs)) {
        parsedTxs.forEach(([id, list]) => {
          if (id && Array.isArray(list)) this.walletTransactions.set(id, list);
        });
      }

      const parsedWds = this.safeParse<[string, WithdrawalRequest][]>('jamanot_withdrawals_store');
      if (parsedWds && Array.isArray(parsedWds)) {
        parsedWds.forEach(([id, wd]) => {
          if (id && wd) this.withdrawals.set(id, wd);
        });
      }

      const parsedNotifs = this.safeParse<[string, AppNotification[]][]>('jamanot_notifications_store');
      if (parsedNotifs && Array.isArray(parsedNotifs)) {
        parsedNotifs.forEach(([id, list]) => {
          if (id && Array.isArray(list)) this.notifications.set(id, list);
        });
      }

      const parsedShops = this.safeParse<[string, Shop][]>('jamanot_shops_store');
      if (parsedShops && Array.isArray(parsedShops)) {
        parsedShops.forEach(([id, s]) => {
          if (id && s) this.shops.set(id, s);
        });
        if (this.shops.size > 0) this.shopsLoaded = true;
      }

      const parsedStoreProducts = this.safeParse<[string, StoreProduct][]>('jamanot_store_products_store');
      if (parsedStoreProducts && Array.isArray(parsedStoreProducts)) {
        parsedStoreProducts.forEach(([id, p]) => {
          if (id && p) this.storeProducts.set(id, p);
        });
      }

      // No longer cached (see saveLocalStore). It had not been written for
      // months — it came after the store products, whose write overflowed
      // localStorage — so what is there is an old copy, and shop orders
      // deleted since would never be removed from it.
      localStorage.removeItem('jamanot_shop_orders_store');

      const parsedFbs = this.safeParse<[string, OrderFeedback][]>('jamanot_feedbacks_store');
      if (parsedFbs && Array.isArray(parsedFbs)) {
        parsedFbs.forEach(([id, fb]) => {
          if (id && fb) this.orderFeedbacks.set(id, fb);
        });
      }

      const parsedModals = this.safeParse<[string, AdminCustomModalConfig][]>('jamanot_modals_store');
      if (parsedModals && Array.isArray(parsedModals)) {
        parsedModals.forEach(([id, m]) => {
          if (id && m) this.customModals.set(id, m);
        });
      }

      const parsedSuggestions = this.safeParse<[string, FeeSuggestion][]>('jamanot_fee_suggestions_store');
      if (parsedSuggestions && Array.isArray(parsedSuggestions)) {
        parsedSuggestions.forEach(([id, s]) => {
          if (id && s) this.feeSuggestions.set(id, s);
        });
      }

      const parsedScheduled = this.safeParse<[string, AppNotification][]>('jamanot_scheduled_notifs_store');
      if (parsedScheduled && Array.isArray(parsedScheduled)) {
        parsedScheduled.forEach(([id, notif]) => {
          if (id && notif) this.scheduledNotifications.set(id, notif);
        });
      }

      const parsedAdminNotifs = this.safeParse<[string, AppNotification][]>('jamanot_admin_notifs_history_store');
      if (parsedAdminNotifs && Array.isArray(parsedAdminNotifs)) {
        parsedAdminNotifs.forEach(([id, notif]) => {
          if (id && notif && (notif.isAdminPush || notif.createdByAdmin || id.startsWith('admin-notif-') || id.startsWith('notif-disp-'))) {
            this.adminNotificationsHistory.set(id, notif);
          }
        });
      }

      const parsedPrizes = this.safeParse<[string, RewardPrize][]>('jamanot_reward_prizes_store');
      if (parsedPrizes && Array.isArray(parsedPrizes)) {
        parsedPrizes.forEach(([id, p]) => {
          if (id && p && !['prize-free-delivery', 'prize-voucher-50', 'prize-gift-box'].includes(id)) {
            this.rewardPrizes.set(id, p);
          }
        });
      }

      const parsedClaims = this.safeParse<[string, RewardClaim][]>('jamanot_reward_claims_store');
      if (parsedClaims && Array.isArray(parsedClaims)) {
        parsedClaims.forEach(([id, c]) => {
          if (id && c) this.rewardClaims.set(id, c);
        });
      }

      const parsedReferrals = this.safeParse<[string, Referral][]>('jamanot_referrals_store');
      if (parsedReferrals && Array.isArray(parsedReferrals)) {
        parsedReferrals.forEach(([id, r]) => {
          if (id && r) this.referrals.set(id, r);
        });
      }

      const parsedServerAddrs = this.safeParse<[string, ServerAddress][]>('jamanot_server_addresses');
      if (parsedServerAddrs && Array.isArray(parsedServerAddrs)) {
        parsedServerAddrs.forEach(([id, addr]) => {
          if (id && addr) this.serverAddresses.set(id, addr);
        });
      }

      const savedPricing = this.safeParse<PricingSettings>('jamanot_pricing_store');
      if (savedPricing && typeof savedPricing === 'object') {
        this.pricingSettings = { ...DEFAULT_PRICING_SETTINGS, ...savedPricing };
        this.pricingLoaded = true;
      }
    } catch (e) {
      console.warn('Local storage hydration error:', e);
    }
  }

  /**
   * The orders worth caching: the newest MAX_CACHED_ORDERS, plus any still in
   * progress however old, since those are what the first screen shows.
   */
  private cacheableOrders(entries: [string, Order][]): [string, Order][] {
    if (entries.length <= MAX_CACHED_ORDERS) return entries;
    const isOpen = (o: Order) => o.status !== 'DELIVERED' && o.status !== 'CANCELED';
    const newestFirst = [...entries].sort(([, a], [, b]) =>
      (b.createdAt || '').localeCompare(a.createdAt || '')
    );
    return newestFirst.filter(([, o], i) => i < MAX_CACHED_ORDERS || isOpen(o));
  }

  // What each localStorage key last held when it was written successfully —
  // see saveLocalStore.
  private _savedVersions: Map<string, string> = new Map();

  private saveLocalStore() {
    if (typeof window === 'undefined') return;
    // Admin holds platform-wide users, ledgers and shop orders. They are
    // fetched again on every admin load, so caching them only made each save
    // and each cold start slower; keep just the admin's own profile.
    const isAdmin = Boolean(this._listenersRole?.startsWith('admin:'));
    const ownUser = this.currentUserId ? this.users.get(this.currentUserId) : undefined;

    // Every key is written on its own. The WebView allows about 5 million
    // characters per origin, and a write past that throws: when all keys
    // shared one try, the first one too big took every key after it down, and
    // the server addresses and feedbacks behind it were read again in full on
    // each launch. A key that fails is removed rather than left holding an old
    // copy. `version` skips the serialising when the collection has not
    // changed since its last successful write; without one the key is always
    // written (small or untracked collections).
    const put = (key: string, value: () => unknown, version?: string) => {
      if (version !== undefined && this._savedVersions.get(key) === version) return;
      try {
        localStorage.setItem(key, JSON.stringify(value()));
        if (version !== undefined) this._savedVersions.set(key, version);
      } catch (e) {
        this._savedVersions.delete(key);
        try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
        console.warn(`Local storage persist error (${key}):`, e);
      }
    };
    const v = (map: Map<unknown, unknown>, ...more: unknown[]) => [versionOf(map), ...more].join('|');

    try {
      localStorage.setItem('jamanot_cache_owner', this._dataOwnerUid || '');
    } catch (e) {
      console.warn('Local storage persist error (jamanot_cache_owner):', e);
    }
    put('jamanot_orders_store', () => this.cacheableOrders(Array.from(this.orders.entries())), v(this.orders));
    const blockedOrders = Array.from(this.orders.entries()).filter(([, o]) => Boolean(o?.isBlockedUserOrder));
    if (blockedOrders.length > 0) {
      put('jamanot_blocked_user_orders', () => blockedOrders, v(this.orders));
    }
    put(
      'jamanot_users_store',
      () => (isAdmin ? (ownUser ? [[this.currentUserId, ownUser]] : []) : Array.from(this.users.entries())),
      v(this.users, isAdmin ? `admin:${this.currentUserId}` : '')
    );
    put('jamanot_helper_apps_store', () => Array.from(this.helperApplications.entries()), v(this.helperApplications));
    put('jamanot_store_apps_store', () => Array.from(this.storeApplications.entries()), v(this.storeApplications));
    put('jamanot_wallets_store', () => Array.from(this.wallets.entries()), v(this.wallets));
    put('jamanot_wallet_txs_store', () => (isAdmin ? [] : Array.from(this.walletTransactions.entries())), v(this.walletTransactions, isAdmin));
    put('jamanot_withdrawals_store', () => Array.from(this.withdrawals.entries()), v(this.withdrawals));
    put('jamanot_notifications_store', () => Array.from(this.notifications.entries()));
    put('jamanot_admin_notifs_history_store', () => Array.from(this.adminNotificationsHistory.entries()), v(this.adminNotificationsHistory));
    put('jamanot_scheduled_notifs_store', () => Array.from(this.scheduledNotifications.entries()));
    put('jamanot_shops_store', () => Array.from(this.shops.entries()), v(this.shops));
    // Product photos are links to Storage since October 2026; one an older
    // app still saves inline (~40 KB of base64) is left out, as the whole
    // collection once came to ~22 MB that way. Shop orders are not cached
    // (see loadFromLocalStorage).
    put(
      'jamanot_store_products_store',
      () => Array.from(this.storeProducts.entries()).map(([id, p]) =>
        [id, p.photoUrl?.startsWith('data:') ? { ...p, photoUrl: undefined } : p]),
      v(this.storeProducts)
    );
    put('jamanot_feedbacks_store', () => Array.from(this.orderFeedbacks.entries()), v(this.orderFeedbacks));
    put('jamanot_modals_store', () => Array.from(this.customModals.entries()), v(this.customModals));
    put('jamanot_fee_suggestions_store', () => Array.from(this.feeSuggestions.entries()), v(this.feeSuggestions));
    put('jamanot_reward_prizes_store', () => Array.from(this.rewardPrizes.entries()));
    put('jamanot_reward_claims_store', () => Array.from(this.rewardClaims.entries()));
    put('jamanot_referrals_store', () => Array.from(this.referrals.entries()));
    put('jamanot_server_addresses', () => Array.from(this.serverAddresses.entries()));
    put('jamanot_pricing_store', () => this.pricingSettings);
  }

  /**
   * Subscribes to this device's slice of the `notifications` collection.
   *
   * The ordering is the whole point. A `limit()` without an `orderBy` does NOT
   * mean "the newest N" — Firestore returns the first N in document-id order,
   * which for this collection means the OLDEST documents. Every notification
   * created after that window filled up was invisible to the listener, so
   * status updates simply never arrived on any device.
   *
   * `createdAt desc` needs the composite index in firestore.indexes.json. Until
   * that is deployed the query fails with `failed-precondition`, so fall back to
   * document-id order, which still puts recent documents in the window (ids are
   * `notif-<epoch ms>...`) rather than leaving the user with nothing.
   */
  private _listenNotifications(targets: string[], userId: string, max: number, label: string): () => void {
    let active: (() => void) | null = null;
    let disposed = false;

    const attach = (orderBySpec: 'createdAt' | 'id') => {
      const q =
        orderBySpec === 'createdAt'
          ? query(
            collection(db, 'notifications'),
            where('userId', 'in', targets),
            orderBy('createdAt', 'desc'),
            limit(max)
          )
          : query(
            collection(db, 'notifications'),
            where('userId', 'in', targets),
            orderBy(documentId(), 'desc'),
            // Wider window in the fallback: documents written before
            // canonicalNotifId() existed (`notif-ded-*`, `notif-shop-*`) sort
            // above every timestamp-first id, so a tight window could still be
            // filled entirely by that legacy backlog.
            limit(Math.max(max, 200))
          );

      active = onSnapshot(
        q,
        (snapshot) => {
          // Once older pages have been read, a document pushed out of the live
          // window by a newer one moves to them rather than vanishing from the
          // list between the window and the first older page.
          if (olderDocs.length > 0) {
            const still = new Set(snapshot.docs.map((d: any) => d.id));
            const dropped = mainDocs.filter((d: any) => !still.has(d.id));
            if (dropped.length > 0) olderDocs = [...dropped, ...olderDocs];
          }
          mainDocs = snapshot.docs;
          emit();
        },
        (err: any) => {
          if (orderBySpec === 'createdAt' && err?.code === 'failed-precondition' && !disposed) {
            console.warn(
              `[Firestore] ${label} notifications: composite index (userId, createdAt desc) missing — ` +
              'falling back to document-id order. Deploy firestore.indexes.json to restore exact ordering.'
            );
            attach('id');
            return;
          }
          console.warn(`[Firestore] ${label} notifications sync note:`, err);
        }
      );
    };

    // Segment broadcasts (`segment:<name>`) can't be listed in an `in` filter —
    // custom segment names are arbitrary — so they get their own prefix-range
    // listener. Both result sets are merged before reaching the handler, which
    // rebuilds the per-user list from whatever docs it is given.
    let mainDocs: any[] = [];
    let segmentDocs: any[] = [];
    let olderDocs: any[] = [];
    const emit = () => {
      const seen = new Set<string>();
      const docs = [...mainDocs, ...segmentDocs, ...olderDocs].filter((d: any) => {
        if (seen.has(d.id)) return false;
        seen.add(d.id);
        return true;
      });
      this._handleNotificationSnapshot({ docs }, userId);
    };

    // Older notifications, a page at a time, behind the live window — for the
    // drawer's "load more" (see loadOlderNotifications).
    let olderDone = false;
    let olderLoading: Promise<boolean> | null = null;
    this._loadOlderNotifs = () => {
      if (olderLoading) return olderLoading;
      const last = olderDocs.length > 0 ? olderDocs[olderDocs.length - 1] : mainDocs[mainDocs.length - 1];
      if (olderDone || !last || mainDocs.length < max) return Promise.resolve(false);
      olderLoading = getDocs(
        query(
          collection(db, 'notifications'),
          where('userId', 'in', targets),
          orderBy('createdAt', 'desc'),
          startAfter(last),
          limit(NOTIFICATION_PAGE_SIZE)
        )
      )
        .then((snap) => {
          if (disposed) return false;
          // Old news, not new: known before the handler sees them, or it would
          // pop them up and re-dispatch their orders as if they had just come in.
          snap.docs.forEach((d) => this._knownNotifIds.add((d.data() as AppNotification).id || d.id));
          olderDocs = [...olderDocs, ...snap.docs];
          olderDone = snap.docs.length < NOTIFICATION_PAGE_SIZE;
          emit();
          this.notify();
          return !olderDone;
        })
        .catch((e) => {
          console.warn(`[Firestore] ${label} older notifications note:`, e?.message || e);
          return true; // Still more, as far as anyone knows — the button stays.
        })
        .finally(() => {
          olderLoading = null;
        });
      return olderLoading;
    };

    const unsubSegments = onSnapshot(
      query(
        collection(db, 'notifications'),
        where('userId', '>=', 'segment:'),
        where('userId', '<', 'segment;'),
        limit(30)
      ),
      (snapshot) => {
        segmentDocs = snapshot.docs;
        emit();
      },
      (err: any) => console.warn(`[Firestore] ${label} segment notifications sync note:`, err)
    );

    attach('createdAt');
    const pager = this._loadOlderNotifs;
    return () => {
      disposed = true;
      if (active) active();
      unsubSegments();
      if (this._loadOlderNotifs === pager) this._loadOlderNotifs = null;
    };
  }

  private _loadOlderNotifs: (() => Promise<boolean>) | null = null;

  /**
   * Reads the next page of the signed-in user's notifications behind the live
   * window. Resolves false once there are none left (or none can be paged).
   */
  public loadOlderNotifications(): Promise<boolean> {
    return this._loadOlderNotifs ? this._loadOlderNotifs() : Promise.resolve(false);
  }

  /**
   * Segment broadcasts are one shared `segment:<name>` doc for every user, so
   * membership can only be decided on the receiving device. Unknown or blocked
   * users get nothing rather than every segment's campaign.
   */
  private _isSegmentNotifForUser(target: string, uid: string): boolean {
    if (!target.startsWith('segment:')) return false;
    const profile = this.users.get(uid);
    if (!profile || profile.isBlocked) return false;
    return this.doesUserMatchSegment(profile, target.slice('segment:'.length));
  }

  // ─── Shared notification snapshot handler ─────────────────────────────────
  // Processes any notification snapshot (from any role-scoped query) and:
  //   1. Stores notifications in the local map ONLY for the logged in userId
  //      (broadcast notifications like 'all-helpers' are strictly verified against the user's role)
  //   2. Fires browser popups & dispatches instant new-order-received events for eligible helpers
  private _handleNotificationSnapshot(snapshot: any, userId: string) {
    const MAX_NOTIFS_PER_USER = 100;

    // Hydrate this user's seen/read sets before anything reads them.
    this._ensureNotifState(userId);

    const currentUser = this.users.get(userId);
    const userNotifs: AppNotification[] = [];

    // Helper check helper function — returns true (eligible), false (not eligible), or 'defer' (needs order fetch for zone check)
    const deferredOrderLookups = new Set<string>();
    const evalTargetForThisUser = (notif: AppNotification): boolean | 'defer' => {
      const isHelperBroadcast =
        (notif.userId === 'all-helpers' && currentUser?.isHelper) ||
        (notif.userId === 'all-commuter-helpers' && currentUser?.isHelper && currentUser?.helperType !== 'dedicated') ||
        (notif.userId === 'all-dedicated-helpers' && currentUser?.isHelper && currentUser?.helperType === 'dedicated');

      let helperBroadcastEligible = isHelperBroadcast;
      if (isHelperBroadcast && notif.type === 'new_order' && notif.orderId && currentUser) {
        const targetOrder = this.orders.get(notif.orderId);
        const areas = this.pricingSettings.allowedDeliveryAreas;
        if (areas && areas.length > 0) {
          if (targetOrder) {
            helperBroadcastEligible = isHelperEligibleForOrder(
              currentUser,
              targetOrder,
              areas,
              this.pricingSettings.allowedDeliveryAreasEnabled
            );
          } else if (notif.areaId || (Array.isArray(notif.areaIds) && notif.areaIds.length > 0)) {
            helperBroadcastEligible = isHelperEligibleForOrder(
              currentUser,
              { areaId: notif.areaId, areaIds: notif.areaIds } as Order,
              areas,
              this.pricingSettings.allowedDeliveryAreasEnabled
            );
          } else if (
            currentUser.serveAllAreas !== true &&
            areas.some((a) => !isAreaOpenToAllHelpers(a)) &&
            !this._zoneLookupMissing.has(notif.orderId)
          ) {
            // Order isn't cached yet and notification carries no zone tag: defer
            // until the order loads so unassigned helpers are never alerted.
            deferredOrderLookups.add(notif.orderId);
            return 'defer';
          }
        }
      }

      const isCustomerBroadcast = notif.userId === 'all-customers' && currentUser && !currentUser.isHelper && currentUser.role !== 'admin';
      const isStoreBroadcast = notif.userId === 'all-stores' && currentUser && (currentUser.isStoreApproved || currentUser.role === 'store' || Boolean(currentUser.storeId));
      const isSegmentMatch = Boolean(notif.userId && this._isSegmentNotifForUser(notif.userId, userId));

      return (
        notif.userId === userId ||
        notif.userId === 'all' ||
        helperBroadcastEligible ||
        isCustomerBroadcast ||
        isStoreBroadcast ||
        isSegmentMatch
      );
    };
    const isTargetForThisUser = (notif: AppNotification): boolean => evalTargetForThisUser(notif) === true;

    snapshot.docs.forEach((docSnap: any) => {
      const raw = docSnap.data() as AppNotification;
      // Overlay the device-local read state. Broadcast documents are shared by
      // every user, so their read flag can only be tracked here — without this
      // the drawer showed them unread forever, however many times the user had
      // already opened them.
      const data: AppNotification =
        !raw.read && this._readNotifIds.has(raw.id) ? { ...raw, read: true } : raw;
      if (isTargetForThisUser(data)) {
        userNotifs.push(data);
      }
    });

    userNotifs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    // Older pages the user asked for are kept beyond the usual cap.
    this.notifications.set(userId, userNotifs.slice(0, Math.max(MAX_NOTIFS_PER_USER, snapshot.docs.length)));

    // Fire browser popup and instant dispatch only for genuinely NEW, unread notifications targeting this device.
    if (this.currentUserId && this.currentUserId === userId) {
      const uid = this.currentUserId;
      const isInitial = this._knownNotifIds.size === 0;

      // The first snapshot is the existing window, delivered because the
      // listener just attached — not news. Anything unseen in it arrived while
      // the app was closed, and the native layer already alerted on it at the
      // time; popping it all up again now, at launch, is exactly the storm the
      // user reported. Record it silently and let the bell badge carry it.
      // (The Java duty service suppresses its own first snapshot for the same
      // reason — see onNotifications in DutyForegroundService.)
      const isFirstSnapshot = !this._notifSnapshotPrimed;
      this._notifSnapshotPrimed = true;
      let newUnreadCount = 0;
      const toTrigger: AppNotification[] = [];
      let knownIdsChanged = false;

      snapshot.docs.forEach((docSnap: any) => {
        const notif = docSnap.data() as AppNotification;
        if (this._knownNotifIds.has(notif.id)) return; // already announced — skip

        // Read on this device (drawer opened / notification tapped) — never
        // re-announce it, even if the shared broadcast doc still says unread.
        if (this._readNotifIds.has(notif.id)) {
          this._knownNotifIds.add(notif.id);
          knownIdsChanged = true;
          return;
        }

        const verdict = evalTargetForThisUser(notif);
        if (verdict === 'defer') {
          // Wait until the order document loads so zone eligibility can be checked.
          return;
        }

        this._knownNotifIds.add(notif.id);
        knownIdsChanged = true;

        if (verdict === true) {
          // Instant order dispatch for helper overlay
          if (notif.orderId && notif.type === 'new_order' && typeof window !== 'undefined') {
            // `reopen`: announced because the order became open again after
            // being taken (see runOrderSideEffects) — allowed to alert again.
            window.dispatchEvent(new CustomEvent('new-order-received', {
              detail: { orderId: notif.orderId, reopen: notif.id.includes('-reopen-') },
            }));
          }

          if (!notif.read) {
            if (isFirstSnapshot) {
              newUnreadCount++;
              toTrigger.push(notif);
            } else {
              triggerBrowserNotification(notif);
            }
          }
        }
      });

      // Trigger background fetches for any notifications deferred for zone verification
      if (deferredOrderLookups.size > 0) {
        deferredOrderLookups.forEach((oid) => {
          if (this._zoneLookupInFlight.has(oid) || this._zoneLookupMissing.has(oid)) return;
          this._zoneLookupInFlight.add(oid);
          this.getOrder(oid)
            .then((loaded) => {
              this._zoneLookupInFlight.delete(oid);
              if (!loaded) {
                this._zoneLookupMissing.add(oid);
                return;
              }
              // Re-run notification processing against the loaded order
              if (this.currentUserId === userId) {
                this._handleNotificationSnapshot(snapshot, userId);
              }
            })
            .catch(() => {
              this._zoneLookupInFlight.delete(oid);
              this._zoneLookupMissing.add(oid);
            });
        });
      }

      // Persist so a refresh or an app restart won't re-fire these.
      if (knownIdsChanged) {
        this._persistKnownNotifIds();
      }

      // Flood control on the very first load — consolidate if many unread.
      // Only on a first-ever load: on later launches the backlog collected above
      // stays silent.
      if (isFirstSnapshot && isInitial && newUnreadCount > 0) {
        if (newUnreadCount > 2) {
          triggerBrowserNotification({
            // Seeded from the newest notification rather than Date.now(): a
            // clock-based id is unique on every run, so the native de-dup set
            // could never recognise it and this summary reappeared on each
            // launch. Tied to real content, it is posted once and only once.
            id: `consolidated-${toTrigger[0]?.id || newUnreadCount}`,
            title: 'নতুন নোটিফিকেশন (New Notifications)',
            body: `আপনার ${newUnreadCount}টি নতুন নোটিফিকেশন আছে। দেখতে নোটিফিকেশন বেল ট্যাপ করুন।`,
          });
        } else {
          toTrigger.forEach((n) => triggerBrowserNotification(n));
        }
      }
    }

    this.scheduleLocalStoreSave();
    this.notify();
  }

  // ─── Shops: one-time read with 30-minute localStorage cache ───────────────
  // The read in flight, so that callers in the same moment (the constructor
  // and the store grid, on a visitor's launch) share it.
  private _shopsLoad: Promise<void> | null = null;

  public loadShops() {
    // Signed in, the shops listener (initListenersForRole) holds every shop —
    // or will in a moment: a returning user's screens mount before it starts.
    if (this._listenersRole || this._hasSignedInUser()) return;
    const CACHE_TTL = 30 * 60 * 1000;
    if (Date.now() - this._shopsCachedAt < CACHE_TTL && this.shops.size > 0) return;
    if (this._shopsLoad) return;
    this._shopsLoad = getDocs(collection(db, 'shops'))
      .then((snapshot) => {
        this.shops.clear();
        snapshot.forEach((docSnap) => {
          this.shops.set(docSnap.id, docSnap.data() as Shop);
        });
        this._shopsCachedAt = Date.now();
        this.shopsLoaded = true;
        this.scheduleLocalStoreSave();
        this.notify();
      })
      .catch((err) => {
        this.shopsLoaded = true;
        this.notify();
        console.warn('[Firestore] Shops getDocs note:', err);
      })
      .finally(() => {
        this._shopsLoad = null;
      });
  }

  private _loadShopsCached() {
    this.loadShops();
  }

  // ─── Store Products: cached read with localStorage backup ─────────────────
  private _storeProductsCachedAt = 0;
  private _shopProductsFetchedAt = new Map<string, number>();

  public isShopProductsFetched(shopId: string): boolean {
    if (!shopId) return false;
    return (this._shopProductsFetchedAt.get(shopId) || 0) > 0;
  }

  /** Centralized matching to ensure products linked to shop.id, ownerUserId, or prefixed forms are always found */
  public getProductsForShop(shopId: string, ownerUserId?: string): StoreProduct[] {
    if (!shopId) return [];
    const sId = String(shopId).trim();
    const cleanSId = sId.startsWith('store-') ? sId.replace('store-', '') : sId;
    const storePrefixedSId = `store-${cleanSId}`;

    const oId = ownerUserId ? String(ownerUserId).trim() : '';
    const cleanOId = oId ? (oId.startsWith('store-') ? oId.replace('store-', '') : oId) : '';
    const storePrefixedOId = cleanOId ? `store-${cleanOId}` : '';

    const validCandidateIds = new Set<string>([
      sId,
      cleanSId,
      storePrefixedSId,
      ...(oId ? [oId, cleanOId, storePrefixedOId] : []),
    ]);

    const targetShop =
      this.shops.get(shopId) ||
      (cleanSId ? this.shops.get(cleanSId) : undefined) ||
      (storePrefixedSId ? this.shops.get(storePrefixedSId) : undefined);

    if (targetShop) {
      if (targetShop.assignedUserIds && Array.isArray(targetShop.assignedUserIds)) {
        for (const uid of targetShop.assignedUserIds) {
          if (!uid) continue;
          const u = String(uid).trim();
          validCandidateIds.add(u);
          validCandidateIds.add(u.replace(/^store-/, ''));
          validCandidateIds.add(`store-${u.replace(/^store-/, '')}`);
        }
      }

      // Check sister duplicate shops with identical normalized name and contact
      const normName = (targetShop.name || '').replace(/\s+/g, '').toLowerCase();
      const targetPhones = [targetShop.whatsapp, targetShop.managerWhatsapp]
        .map((p) => (p || '').replace(/\D/g, ''))
        .filter(Boolean);

      if (normName) {
        for (const [otherId, otherShop] of this.shops.entries()) {
          if (otherId === shopId) continue;
          const otherNormName = (otherShop.name || '').replace(/\s+/g, '').toLowerCase();
          const otherPhones = [otherShop.whatsapp, otherShop.managerWhatsapp]
            .map((p) => (p || '').replace(/\D/g, ''))
            .filter(Boolean);

          const phoneMatches =
            targetPhones.length === 0 ||
            otherPhones.length === 0 ||
            targetPhones.some((p) => otherPhones.includes(p));

          if (otherNormName === normName && phoneMatches) {
            const cleanOtherId = String(otherId).replace(/^store-/, '');
            validCandidateIds.add(otherId);
            validCandidateIds.add(cleanOtherId);
            validCandidateIds.add(`store-${cleanOtherId}`);
            if (otherShop.ownerUserId) {
              const cleanOtherOwner = String(otherShop.ownerUserId).replace(/^store-/, '');
              validCandidateIds.add(otherShop.ownerUserId);
              validCandidateIds.add(cleanOtherOwner);
              validCandidateIds.add(`store-${cleanOtherOwner}`);
            }
          }
        }
      }
    }

    return Array.from(this.storeProducts.values()).filter((p) => {
      if (!p || !p.storeId) return false;
      const pid = String(p.storeId).trim();
      const cleanPid = pid.replace(/^store-/, '');
      return validCandidateIds.has(pid) || validCandidateIds.has(cleanPid);
    });
  }

  /**
   * Directly queries Firestore for a specific shop's products.
   * This avoids waiting for the global 5-minute cache or downloading all stores' products.
   */
  public async loadStoreProductsForShop(
    shopId: string,
    ownerUserId?: string,
    force = false
  ): Promise<StoreProduct[]> {
    if (!shopId) return [];
    const lastFetched = this._shopProductsFetchedAt.get(shopId) || 0;
    const existing = this.getProductsForShop(shopId, ownerUserId);
    // If recently fetched within 30s and we already have products, return cached
    if (!force && Date.now() - lastFetched < 30 * 1000 && existing.length > 0) {
      return existing;
    }

    const sId = String(shopId).trim();
    const cleanSId = sId.startsWith('store-') ? sId.replace('store-', '') : sId;
    const storePrefixedSId = `store-${cleanSId}`;
    const oId = ownerUserId ? String(ownerUserId).trim() : '';
    const cleanOId = oId ? (oId.startsWith('store-') ? oId.replace('store-', '') : oId) : '';

    const candidateIds = Array.from(
      new Set(
        [
          sId,
          cleanSId,
          storePrefixedSId,
          oId,
          cleanOId,
          cleanOId ? `store-${cleanOId}` : '',
        ].filter(Boolean) as string[]
      )
    );

    const targetShop =
      this.shops.get(shopId) ||
      (cleanSId ? this.shops.get(cleanSId) : undefined) ||
      (storePrefixedSId ? this.shops.get(storePrefixedSId) : undefined);

    if (targetShop) {
      if (targetShop.assignedUserIds && Array.isArray(targetShop.assignedUserIds)) {
        for (const uid of targetShop.assignedUserIds) {
          if (!uid) continue;
          const u = String(uid).trim();
          candidateIds.push(u, u.replace(/^store-/, ''), `store-${u.replace(/^store-/, '')}`);
        }
      }
      const normName = (targetShop.name || '').replace(/\s+/g, '').toLowerCase();
      const targetPhones = [targetShop.whatsapp, targetShop.managerWhatsapp]
        .map((p) => (p || '').replace(/\D/g, ''))
        .filter(Boolean);

      if (normName) {
        for (const [otherId, otherShop] of this.shops.entries()) {
          if (otherId === shopId) continue;
          const otherNormName = (otherShop.name || '').replace(/\s+/g, '').toLowerCase();
          const otherPhones = [otherShop.whatsapp, otherShop.managerWhatsapp]
            .map((p) => (p || '').replace(/\D/g, ''))
            .filter(Boolean);

          const phoneMatches =
            targetPhones.length === 0 ||
            otherPhones.length === 0 ||
            targetPhones.some((p) => otherPhones.includes(p));

          if (otherNormName === normName && phoneMatches) {
            candidateIds.push(otherId, otherId.replace(/^store-/, ''));
            if (otherShop.ownerUserId) {
              candidateIds.push(otherShop.ownerUserId, otherShop.ownerUserId.replace(/^store-/, ''));
            }
          }
        }
      }
    }

    const dedupedCandidates = Array.from(new Set(candidateIds.filter(Boolean)));

    try {
      const q = query(
        collection(db, 'store_products'),
        where('storeId', 'in', dedupedCandidates.slice(0, 10))
      );
      const snapshot = await getDocs(q);
      snapshot.forEach((docSnap) => {
        const p = docSnap.data() as StoreProduct;
        const id = p.id || docSnap.id;
        this.storeProducts.set(id, { ...p, id });
      });
      this._shopProductsFetchedAt.set(shopId, Date.now());
      if (oId) this._shopProductsFetchedAt.set(oId, Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return this.getProductsForShop(shopId, ownerUserId);
    } catch (err) {
      console.warn('[Firestore] loadStoreProductsForShop "in" query note, trying fallback query:', err);
      try {
        const directQ = query(collection(db, 'store_products'), where('storeId', '==', sId));
        const snap = await getDocs(directQ);
        snap.forEach((docSnap) => {
          const p = docSnap.data() as StoreProduct;
          const id = p.id || docSnap.id;
          this.storeProducts.set(id, { ...p, id });
        });
        if (cleanSId !== sId) {
          const snap2 = await getDocs(query(collection(db, 'store_products'), where('storeId', '==', cleanSId)));
          snap2.forEach((docSnap) => {
            const p = docSnap.data() as StoreProduct;
            const id = p.id || docSnap.id;
            this.storeProducts.set(id, { ...p, id });
          });
        }
        if (oId && oId !== sId) {
          const snap3 = await getDocs(query(collection(db, 'store_products'), where('storeId', '==', oId)));
          snap3.forEach((docSnap) => {
            const p = docSnap.data() as StoreProduct;
            const id = p.id || docSnap.id;
            this.storeProducts.set(id, { ...p, id });
          });
        }
        this._shopProductsFetchedAt.set(shopId, Date.now());
        if (oId) this._shopProductsFetchedAt.set(oId, Date.now());
        this.scheduleLocalStoreSave();
        this.notify();
      } catch (e2) {
        console.warn('[Firestore] direct loadStoreProductsForShop fallback note:', e2);
      }
      return this.getProductsForShop(shopId, ownerUserId);
    }
  }

  /**
   * Makes sure the products an order's items may take a photo or price from
   * are loaded. Customers and the admin hold every product live, so nothing
   * is read for them. Helpers and stores do not (see initListenersForRole): for
   * them only the shops the items came from are read — an item with no shop
   * is matched against what is already held. A visitor gets the whole
   * collection, as before.
   */
  public loadProductsForItems(items: { storeId?: string }[] | undefined) {
    const role = this._listenersRole?.split(':')[0];
    if (role === 'customer' || role === 'admin') return;
    if (!role) {
      if (this.storeProducts.size === 0) this.loadStoreProducts();
      return;
    }
    const shopIds = new Set<string>();
    (items || []).forEach((it) => {
      if (it?.storeId) shopIds.add(it.storeId);
    });
    shopIds.forEach((shopId) => {
      this.loadStoreProductsForShop(shopId).catch(() => { });
    });
  }

  public loadStoreProducts(force = false) {
    if (!force) {
      // Customers and the admin hold every product live (initListenersForRole).
      const role = this._listenersRole?.split(':')[0];
      if (role === 'customer' || role === 'admin') return;
      // A visitor's guest listener holds every product live, and fills the
      // list as soon as its first snapshot lands. Reading here as well cost a
      // full catalogue each time a store page opened after the 1-minute TTL:
      // 53 times (37K reads) on one guest phone on 2026-12-01.
      if (this._unsubGuestProductsListener) return;
      // Listeners running, or about to: a returning user's screens mount
      // before initListenersForRole runs, and reading here as well downloaded
      // the collection twice on each launch. The cached copy shows meanwhile.
      if ((this._listenersRole || this._hasSignedInUser()) && this.storeProducts.size > 0) return;
    }
    const CACHE_TTL = 60 * 1000; // 1-minute TTL
    if (!force && Date.now() - this._storeProductsCachedAt < CACHE_TTL && this.storeProducts.size > 0) return;
    getDocs(collection(db, 'store_products'))
      .then((snapshot) => {
        // Full replacement — ensures deleted products are purged from local cache
        const freshMap = new Map<string, StoreProduct>();
        snapshot.forEach((docSnap) => {
          const p = docSnap.data() as StoreProduct;
          const id = p.id || docSnap.id;
          freshMap.set(id, { ...p, id });
        });
        // Clear then repopulate so deleted products don't linger
        this.storeProducts.clear();
        freshMap.forEach((p, id) => this.storeProducts.set(id, p));
        this._storeProductsCachedAt = Date.now();
        this.scheduleLocalStoreSave();
        this.notify();
      })
      .catch((err) => console.warn('[Firestore] Store products getDocs note:', err));
  }


  // ─── Custom modals: real-time listener + fallback one-time refresh ─────────
  private _startModalsListener() {
    if (typeof window === 'undefined' || this._unsubModalsListener) return;
    try {
      this._unsubModalsListener = onSnapshot(
        collection(db, 'customModals'),
        (snapshot) => {
          // If Firestore persistence is empty while offline/loading from cache,
          // don't wipe localStorage-hydrated modals until server confirms.
          if (snapshot.metadata?.fromCache && snapshot.empty && this.customModals.size > 0) {
            return;
          }
          const nextMap = new Map<string, AdminCustomModalConfig>();
          snapshot.forEach((docSnap) => {
            const c = docSnap.data() as AdminCustomModalConfig;
            const id = docSnap.id;
            if (id) {
              nextMap.set(id, { ...c, id });
            }
          });
          let changed = nextMap.size !== this.customModals.size;
          if (!changed) {
            nextMap.forEach((val, key) => {
              const cur = this.customModals.get(key);
              if (!cur || JSON.stringify(cur) !== JSON.stringify(val)) {
                changed = true;
              }
            });
          }
          this._modalsCachedAt = Date.now();
          if (!snapshot.metadata?.fromCache) {
            this._fullReadAt.set('customModals', Date.now());
          }
          if (!changed) return;
          this.customModals = nextMap;
          this.scheduleLocalStoreSave();
          this.notify();
        },
        (err) => {
          console.warn('[Firestore] CustomModals realtime sync note:', err);
          this._unsubModalsListener = null;
        }
      );
    } catch (err) {
      console.warn('[Firestore] Could not start customModals listener:', err);
    }
  }

  public loadModalsCached(force = false) {
    if (!this._unsubModalsListener) {
      this._startModalsListener();
    }
    if (!force && this._unsubModalsListener) return;
    const CACHE_TTL = 10 * 60 * 1000;
    if (!force && Date.now() - this._modalsCachedAt < CACHE_TTL) return;
    getDocs(collection(db, 'customModals'))
      .then((snapshot) => {
        const nextMap = new Map<string, AdminCustomModalConfig>();
        snapshot.forEach((docSnap) => {
          const c = docSnap.data() as AdminCustomModalConfig;
          const id = docSnap.id;
          if (id) {
            nextMap.set(id, { ...c, id });
          }
        });
        this.customModals = nextMap;
        this._modalsCachedAt = Date.now();
        this._fullReadAt.set('customModals', Date.now());
        this.scheduleLocalStoreSave();
        this.notify();
      })
      .catch((err) => console.warn('[Firestore] CustomModals getDocs note:', err));
  }

  // ─── Server addresses: one shared address book, synced incrementally ──────
  //
  // 357 documents in October 2026, and every session of every role read all of
  // them twice — a one-off read and a full listener — which was over half of
  // what a helper's or customer's session start cost. Now a device keeps the
  // book in localStorage, re-reads it whole once a day, and otherwise listens
  // only for documents whose `syncAt` (a server timestamp every writer sets)
  // is newer than what it has. Deletions are soft (`deleted: true`) so that
  // listener sees them too.
  private _addressesFullRead: Promise<void> | null = null;

  /** Adds, replaces or (for a soft-deleted document) removes one address. */
  private _ingestServerAddress(docId: string, data: any) {
    const id = (data && data.id) || docId;
    if (!data || data.deleted) {
      this.serverAddresses.delete(id);
      return;
    }
    this.serverAddresses.set(id, { ...(data as ServerAddress), id });
  }

  private _readNumber(key: string): number {
    try {
      return Number(localStorage.getItem(key)) || 0;
    } catch {
      return 0;
    }
  }

  private _writeNumber(key: string, value: number) {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      /* private mode — the next session just reads more */
    }
  }

  /** Moves the incremental cursor to the newest server time among `docs`. */
  private _advanceAddressCursor(docs: { data: () => any }[]) {
    let max = this._readNumber(ADDRESS_CURSOR_KEY);
    docs.forEach((d) => {
      const t = d.data()?.syncAt;
      if (t && typeof t.toMillis === 'function') max = Math.max(max, t.toMillis());
    });
    this._writeNumber(ADDRESS_CURSOR_KEY, max);
  }

  /** The whole book, when this device has none or its copy is a day old. */
  private _loadServerAddressesCached(force = false): Promise<void> {
    const fresh = Date.now() - this._readNumber(ADDRESS_FULL_AT_KEY) < ADDRESS_FULL_SYNC_MS;
    if (!force && fresh && this.serverAddresses.size > 0) return Promise.resolve();
    if (this._addressesFullRead) return this._addressesFullRead;
    const read = getDocs(collection(db, 'server_addresses'))
      .then((snapshot) => {
        this.serverAddresses = new Map();
        snapshot.forEach((docSnap) => this._ingestServerAddress(docSnap.id, docSnap.data()));
        this._writeNumber(ADDRESS_FULL_AT_KEY, Date.now());
        this._advanceAddressCursor(snapshot.docs);
        this.orders.forEach((ord, id) => {
          this.orders.set(id, this.resolveOrderLocations(ord));
        });
        this.scheduleLocalStoreSave();
        this.notify();
      })
      .catch((err) => console.warn('[Firestore] ServerAddresses getDocs note:', err))
      .finally(() => {
        this._addressesFullRead = null;
      });
    this._addressesFullRead = read;
    return read;
  }

  /**
   * Keeps the address book live for this session: the full read only if due,
   * then a listener on what was written after it. Returns the disposer.
   */
  private _syncServerAddresses(): () => void {
    let unsub: (() => void) | null = null;
    let disposed = false;
    this._loadServerAddressesCached().then(() => {
      if (disposed) return;
      const since = Timestamp.fromMillis(this._readNumber(ADDRESS_CURSOR_KEY));
      unsub = onSnapshot(
        query(collection(db, 'server_addresses'), where('syncAt', '>', since)),
        (snapshot) => {
          const changes = snapshot.docChanges();
          if (changes.length === 0) return;
          changes.forEach((change) => {
            if (change.type === 'removed') this.serverAddresses.delete(change.doc.id);
            else this._ingestServerAddress(change.doc.id, change.doc.data());
          });
          this._advanceAddressCursor(changes.filter((c) => c.type !== 'removed').map((c) => c.doc));
          this.orders.forEach((ord, id) => {
            this.orders.set(id, this.resolveOrderLocations(ord));
          });
          this.scheduleLocalStoreSave();
          this.notify();
        },
        (err) => console.warn('[Firestore] ServerAddresses realtime sync note:', err)
      );
    });
    return () => {
      disposed = true;
      if (unsub) unsub();
    };
  }

  // ─── Tear down all active Firestore listeners ──────────────────────────────
  // Called on logout and before switching to a different role/user.
  public teardownListeners() {
    this._unsubListeners.forEach((unsub) => { try { unsub(); } catch (_) { } });
    this._unsubListeners = [];
    this._listenersRole = null;
    this.storeListenerShopId = null;
    this._fullReadAt.clear();
    this._pendingOrdersPrimed = false;
    this._orderHistoryPromise = null;
    this.adminOrderHistoryLoading = false;
    this.adminOrderHistoryLoaded = false;
    this._allUsersPromise = null;
    this._rangeReads.clear();
    this._lifetimePromise = null;
    this._lifetimeReady = false;
    this._helperWalletPromises.clear();
    this._helperWalletReadyFor.clear();
    this.notifications.clear();
    this._knownNotifIds.clear();
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('jamanot_known_notif_ids');
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('jamanot_notifications_store');
    }
  }

  /**
   * Listens to `newest` — a query ordered by createdAt desc, so a capped
   * listener holds an account's most recent documents. A cap without an order
   * returns documents by id, and ids here are random (order ids are random
   * numbers), so on an account past the cap recent orders were simply missing.
   *
   * Ordering needs a composite index (firestore.indexes.json). Until that is
   * deployed Firestore rejects the query with failed-precondition, and this
   * falls back to `unordered` — the query used before — rather than leaving
   * the list empty.
   */
  private _listenNewestFirst(
    newest: Query<DocumentData>,
    unordered: Query<DocumentData>,
    onNext: (snapshot: QuerySnapshot<DocumentData>) => void,
    label: string
  ): () => void {
    let unsub = onSnapshot(newest, onNext, (err) => {
      if ((err as { code?: string })?.code === 'failed-precondition') {
        console.warn(`[Firestore] ${label}: index not deployed yet, using the unordered query.`, err.message);
        unsub = onSnapshot(unordered, onNext, (e) => console.warn(`[Firestore] ${label} sync note:`, e));
      } else {
        console.warn(`[Firestore] ${label} sync note:`, err);
      }
    });
    return () => unsub();
  }

  // ─── Role-scoped Firestore listener initialization ────────────────────────
  // Call this from AuthContext after login and whenever active mode changes.
  public initListenersForRole(
    role: 'customer' | 'helper' | 'admin' | 'store',
    userId: string,
    helperType?: string,
    storeId?: string
  ) {
    if (typeof window === 'undefined') return;

    const roleKey = `${role}:${userId}`;
    if (this._listenersRole === roleKey) return; // Already listening — no-op

    // Tear down the guest products listener — the role-scoped listener below
    // (customer / admin) will attach its own full-collection onSnapshot.
    this._stopGuestProductsListener();

    // Tear down previous set before starting new one
    this.teardownListeners();
    this._listenersRole = roleKey;
    // A start is normal a few times a session; thousands a day is a role
    // flip-flopping (seen on store staff accounts in October 2026).
    countEvent(`init:${role}`);

    // Another account on this device: drop the previous one's orders and
    // ledgers rather than mixing them into this account's lists. A role switch
    // or pull-to-refresh by the same account keeps them, so lists don't blank.
    if (this._dataOwnerUid && this._dataOwnerUid !== userId) {
      this.orders.clear();
      this.shopOrders.clear();
      this.withdrawals.clear();
      this.walletTransactions.clear();
      // Restore blocked orders for this user if present
      if (typeof window !== 'undefined') {
        const parsedBlocked = this.safeParse<[string, Order][]>('jamanot_blocked_user_orders');
        if (parsedBlocked && Array.isArray(parsedBlocked)) {
          parsedBlocked.forEach(([id, order]) => {
            if (id && order && order.customerId === userId) this.orders.set(id, { ...order, isBlockedUserOrder: true });
          });
        }
      }
    }
    this._dataOwnerUid = userId;

    // Store requests left unsent by a previous session (app killed or frozen
    // before the server confirmed them) go out now.
    this.retryShopOrderOutbox();

    const unsubs: (() => void)[] = [];

    // ── Pricing settings: handled by the always-on _startPricingListener() ───
    // No need to add another snapshot here; the global one already keeps
    // pricingSettings live for all users including unauthenticated visitors.

    // ── Server Addresses: live, but only what changed since this device's copy ──
    unsubs.push(this._syncServerAddresses());

    // ── Own user profile: realtime for EVERY role (admin, customer, helper, store) ──
    // Ensures role promotions/revocations, coins updates, and profile edits are live on all devices
    unsubs.push(
      onSnapshot(
        doc(db, 'users', userId),
        (docSnap) => {
          if (docSnap.exists()) {
            const u = docSnap.data() as UserProfile;
            ensureDeviceRegistered(userId, u);
            const current = this.users.get(userId);
            const merged = this.mergeUserProfile(userId, u);
            if (current && JSON.stringify(current) === JSON.stringify(merged)) return;
            this.notify();
          }
        },
        (err) => console.warn('[Firestore] Own user doc sync note:', err)
      )
    );

    // ── Own applications: realtime for every non-admin role ───────────────────
    // Without these the maps are only ever filled from this device's
    // localStorage and from writes made on this device, so an application
    // submitted on the web never appears in the app (and vice versa) — the user
    // is shown the blank apply form again on their second device.
    // Admin already subscribes to the full collections further down.
    if (role !== 'admin') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'helperApplications'), where('userId', '==', userId), limit(10)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') this.helperApplications.delete(change.doc.id);
              else this.helperApplications.set(change.doc.id, change.doc.data() as HelperApplication);
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Own helperApplications sync note:', err)
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'storeApplications'), where('userId', '==', userId), limit(10)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') this.storeApplications.delete(change.doc.id);
              else this.storeApplications.set(change.doc.id, change.doc.data() as StoreApplication);
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Own storeApplications sync note:', err)
        )
      );

      // Own profile document. Approvals, role flips and helperType changes are
      // written to users/{uid} by the admin panel on another device; without
      // this listener the applicant's own app keeps showing the pre-approval
      // state until it is restarted. AuthContext mirrors fallbackStore.users on
      // every notify(), so writing here is enough to update the UI.
      unsubs.push(
        onSnapshot(
          doc(db, 'users', userId),
          (docSnap) => {
            if (!docSnap.exists()) return;
            const incoming = docSnap.data() as UserProfile;
            ensureDeviceRegistered(userId, incoming);
            const current = this.users.get(userId);
            const merged = this.mergeUserProfile(userId, incoming);
            // Only notify on a real change — this fires on our own writes too,
            // and AuthContext rebuilds the user object on every notification.
            if (current && JSON.stringify(current) === JSON.stringify(merged)) return;
            this.notify();
          },
          (err) => console.warn('[Firestore] Own profile sync note:', err)
        )
      );
    }

    // ── Store Products: realtime, for the roles that browse every shop ──
    // Customers search and browse all products; the admin manages them.
    // Helpers never show them, and a store reads only its own shop's
    // (loadStoreProductsForShop). The collection carries its photos inline —
    // about 22 MB in October 2026 — and all listeners share one connection,
    // so for a helper this held back the order list by ~10 s on every launch.
    // Customers keep a saved copy and follow the change log
    // (_startProductsSync); the admin, who edits them, holds them all live.
    if (role === 'customer') {
      unsubs.push(this._startProductsSync());
    } else if (role === 'admin') {
      unsubs.push(
        onSnapshot(
          collection(db, 'store_products'),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.storeProducts.delete(change.doc.id);
              } else {
                const p = change.doc.data() as StoreProduct;
                const id = p.id || change.doc.id;
                this.storeProducts.set(id, { ...p, id });
              }
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] store_products realtime sync note:', err)
        )
      );
    }

    // ── Shops: realtime sync across all users ──
    unsubs.push(
      onSnapshot(
        collection(db, 'shops'),
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'removed') {
              this.shops.delete(change.doc.id);
            } else {
              const s = change.doc.data() as Shop;
              const id = s.id || change.doc.id;
              this.shops.set(id, { ...s, id });
            }
          });
          this.shopsLoaded = true;
          this.scheduleLocalStoreSave();
          this.notify();
        },
        (err) => {
          this.shopsLoaded = true;
          this.notify();
          console.warn('[Firestore] shops realtime sync note:', err);
        }
      )
    );

    // ── STORE role ────────────────────────────────────────────────────────────
    if (role === 'store') {
      // Several callers pass no storeId. The profile's comes before the
      // store-<uid> guess, which only fits an owner whose shop was created
      // from an application; a staff account's shop is keyed otherwise.
      const knownStoreId = storeId || this.users.get(userId)?.storeId;
      const effectiveStoreId = knownStoreId || `store-${userId}`;
      this.storeListenerShopId = effectiveStoreId;

      // Live user profile sync (so role/permission updates or store deletions take effect immediately)
      unsubs.push(
        onSnapshot(
          doc(db, 'users', userId),
          (docSnap) => {
            if (docSnap.exists()) {
              // Merged, not replaced: a user document can hold only the fields
              // partial writes put there (fcmToken, helperLocation, coins), and
              // replacing the profile with it drops uid, name and email.
              const u = docSnap.data() as UserProfile;
              ensureDeviceRegistered(userId, u);
              const current = this.users.get(userId);
              const merged = this.mergeUserProfile(userId, u);
              if (current && JSON.stringify(current) === JSON.stringify(merged)) return;
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Store user doc sync note:', err)
        )
      );

      // Live shop doc sync (so if shop is deleted by admin, store mode exits immediately)
      let shopSeen = false;
      unsubs.push(
        onSnapshot(
          doc(db, 'shops', effectiveStoreId),
          (docSnap) => {
            if (!docSnap.exists()) {
              // Only the server can say the shop is gone: offline, the SDK
              // reports a document it has never held as missing. And a guessed
              // id that never existed is not a deletion — taking the account
              // out of store mode over it restarted every listener, and the
              // profile put it straight back.
              if (docSnap.metadata.fromCache || (!knownStoreId && !shopSeen)) return;
              this.shops.delete(effectiveStoreId);
              const current = this.users.get(userId);
              if (current && (current.storeId === effectiveStoreId || current.isStore || current.isStoreApproved || current.role === 'store')) {
                const updatedUser: UserProfile = {
                  ...current,
                  isStore: false,
                  isStoreApproved: false,
                  storeId: undefined,
                  role: current.role === 'store' ? 'customer' : current.role,
                  lastActiveMode: current.lastActiveMode === 'store' ? 'customer' : current.lastActiveMode,
                };
                this.users.set(userId, updatedUser);
              }
              this.notify();
            } else {
              shopSeen = true;
              const s = docSnap.data() as Shop;
              this.shops.set(effectiveStoreId, { ...s, id: effectiveStoreId });
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Store shop doc sync note:', err)
        )
      );

      // Shop orders submitted to this store (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(
            collection(db, 'shopOrders'),
            where('shopId', '==', effectiveStoreId),
            orderBy('createdAt', 'desc'),
            limit(100)
          ),
          query(
            collection(db, 'shopOrders'),
            where('shopId', '==', effectiveStoreId),
            limit(100)
          ),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.shopOrders.delete(change.doc.id);
              } else {
                this.shopOrders.set(change.doc.id, change.doc.data() as ShopOrder);
              }
            });
            this.notify();
          },
          'Store shopOrders'
        )
      );

      // Parent orders selected for this store (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(
            collection(db, 'orders'),
            where('selectedShopIds', 'array-contains', effectiveStoreId),
            orderBy('createdAt', 'desc'),
            limit(100)
          ),
          query(
            collection(db, 'orders'),
            where('selectedShopIds', 'array-contains', effectiveStoreId),
            limit(100)
          ),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.orders.delete(change.doc.id);
              } else {
                const incoming = this.resolveOrderLocations(change.doc.data() as Order);
                this.noteAcceptSeen(this.orders.get(change.doc.id), incoming, 'store');
                this.orders.set(change.doc.id, incoming);
              }
            });
            this.notify();
          },
          'Store orders'
        )
      );

      // Store owner's own customer orders (realtime, active only)
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'orders'),
            where('customerId', '==', userId),
            where('status', 'in', ['PENDING', 'ACCEPTED', 'PURCHASED_EXECUTED', 'ON_THE_WAY', 'ARRIVED', 'SCHEDULED']),
            limit(30)
          ),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.orders.delete(change.doc.id);
              } else {
                const incoming = this.resolveOrderLocations(change.doc.data() as Order);
                this.noteAcceptSeen(this.orders.get(change.doc.id), incoming, 'store');
                this.orders.set(change.doc.id, incoming);
              }
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Store customer orders sync note:', err)
        )
      );

      // Notifications for store owner + all-stores (realtime, newest first)
      unsubs.push(this._listenNotifications([userId, 'all', 'all-stores'], userId, NOTIFICATION_PAGE_SIZE, 'Store'));

      // Store owner's wallet document (realtime)
      unsubs.push(
        onSnapshot(
          doc(db, 'wallets', userId),
          (docSnap) => {
            if (docSnap.exists()) {
              this.wallets.set(userId, docSnap.data() as Wallet);
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Store wallet sync note:', err)
        )
      );

      if (effectiveStoreId && effectiveStoreId !== userId) {
        unsubs.push(
          onSnapshot(
            doc(db, 'wallets', effectiveStoreId),
            (docSnap) => {
              if (docSnap.exists()) {
                this.wallets.set(effectiveStoreId, docSnap.data() as Wallet);
                this.notify();
              }
            },
            (err) => console.warn('[Firestore] Store shop wallet sync note:', err)
          )
        );
      }

      // Store owner's withdrawals (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), orderBy('createdAt', 'desc'), limit(50)),
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), limit(50)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.withdrawals.delete(change.doc.id);
              } else {
                this.withdrawals.set(change.doc.id, change.doc.data() as WithdrawalRequest);
              }
            });
            this.notify();
          },
          'Store withdrawals'
        )
      );

      if (effectiveStoreId && effectiveStoreId !== userId) {
        unsubs.push(
          this._listenNewestFirst(
            query(collection(db, 'withdrawals'), where('helperId', '==', effectiveStoreId), orderBy('createdAt', 'desc'), limit(50)),
            query(collection(db, 'withdrawals'), where('helperId', '==', effectiveStoreId), limit(50)),
            (snapshot) => {
              snapshot.docChanges().forEach((change) => {
                if (change.type === 'removed') {
                  this.withdrawals.delete(change.doc.id);
                } else {
                  this.withdrawals.set(change.doc.id, change.doc.data() as WithdrawalRequest);
                }
              });
              this.notify();
            },
            'Store shop withdrawals'
          )
        );
      }

      // Shops & modals: one-time reads with 30-min cache
      this._loadShopsCached();
      this.loadModalsCached();

      // ── CUSTOMER role ─────────────────────────────────────────────────────────
    } else if (role === 'customer') {
      // Only this customer's orders (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'orders'), where('customerId', '==', userId), orderBy('createdAt', 'desc'), limit(100)),
          query(collection(db, 'orders'), where('customerId', '==', userId), limit(100)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.orders.delete(change.doc.id);
              } else {
                const incoming = this.resolveOrderLocations(change.doc.data() as Order);
                const previous = this.orders.get(change.doc.id);

                // Customer-side coin deduction safety net:
                // If the order just became DELIVERED and has a free delivery coin claim
                // that hasn't been deducted yet, trigger deduction now on the customer's
                // own device where their profile is guaranteed to be loaded.
                if (
                  incoming.status === 'DELIVERED' &&
                  previous?.status !== 'DELIVERED' &&
                  (incoming.isFreeDelivery || (incoming.coinsRedeemedForDelivery || 0) > 0) &&
                  !incoming.coinsDeductedForDelivery
                ) {
                  const coinsToDeduct = incoming.coinsRedeemedForDelivery || this.pricingSettings.freeDeliveryRequiredCoins || 50;
                  // Mark locally immediately so UI reflects it
                  incoming.coinsDeductedForDelivery = true;
                  incoming.coinsDeductedAt = new Date().toISOString();
                  // Deduct coins and persist the flag on the order doc
                  this.deductCoinsForFreeDelivery(userId, coinsToDeduct, incoming.id).then(() => {
                    updateDoc(doc(db, 'orders', incoming.id), { coinsDeductedForDelivery: true, coinsDeductedAt: incoming.coinsDeductedAt }).catch(() => { });
                  }).catch(() => { });
                }

                this.noteAcceptSeen(previous, incoming, 'customer');
                this.orders.set(change.doc.id, incoming);
              }
            });
            this.notify();
          },
          'Customer orders'
        )
      );

      // Own notifications + broadcast ones (realtime, newest first)
      unsubs.push(this._listenNotifications([userId, 'all', 'all-customers'], userId, NOTIFICATION_PAGE_SIZE, 'Customer'));

      // Own withdrawals (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), orderBy('createdAt', 'desc'), limit(50)),
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), limit(50)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.withdrawals.delete(change.doc.id);
              } else {
                this.withdrawals.set(change.doc.id, change.doc.data() as WithdrawalRequest);
              }
            });
            this.notify();
          },
          'Customer withdrawals'
        )
      );

      // Reward prizes (realtime)
      unsubs.push(
        onSnapshot(
          collection(db, 'rewardPrizes'),
          (snapshot) => {
            const prizeMap = new Map<string, RewardPrize>();
            snapshot.docs.forEach((docSnap) => {
              if (['prize-free-delivery', 'prize-voucher-50', 'prize-gift-box'].includes(docSnap.id)) {
                deleteDoc(doc(db, 'rewardPrizes', docSnap.id)).catch(() => { });
                return;
              }
              prizeMap.set(docSnap.id, docSnap.data() as RewardPrize);
            });
            this.rewardPrizes = prizeMap;
            this.scheduleLocalStoreSave();
            this.notify();
          },
          (err) => console.warn('[Firestore] Customer rewardPrizes sync note:', err)
        )
      );

      // Own reward claims (realtime)
      unsubs.push(
        onSnapshot(
          query(collection(db, 'rewardClaims'), where('userId', '==', userId), limit(50)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.rewardClaims.delete(change.doc.id);
              } else {
                this.rewardClaims.set(change.doc.id, change.doc.data() as RewardClaim);
              }
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Customer rewardClaims sync note:', err)
        )
      );

      // Own referrals (realtime)
      unsubs.push(
        onSnapshot(
          query(collection(db, 'referrals'), where('referrerId', '==', userId), limit(100)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.referrals.delete(change.doc.id);
              } else {
                this.referrals.set(change.doc.id, change.doc.data() as Referral);
              }
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Customer referrals sync note:', err)
        )
      );

      // Customer's own profile (for live coins sync)
      unsubs.push(
        onSnapshot(
          doc(db, 'users', userId),
          (docSnap) => {
            if (docSnap.exists()) {
              const u = docSnap.data() as UserProfile;
              ensureDeviceRegistered(userId, u);
              const current = this.users.get(userId);
              const merged = this.mergeUserProfile(userId, u);
              if (current && JSON.stringify(current) === JSON.stringify(merged)) return;
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Customer user doc sync note:', err)
        )
      );

      // Shops & modals: one-time reads with 30-min cache (rarely change)
      this._loadShopsCached();
      this.loadModalsCached();

      // ── HELPER role ───────────────────────────────────────────────────────────
    } else if (role === 'helper') {
      const helperGroup =
        helperType === 'dedicated' ? 'all-dedicated-helpers' : 'all-commuter-helpers';

      // No platform-wide "newest 150 orders" stream any more. Helpers only
      // show open orders (the pending stream below) and their own (the
      // streams after it); the 150 were read on every session start and
      // every update to any of them reached every helper, for the one thing
      // they were used for — the first-order badge, now saved on the order
      // (isFirstOrder, see addOrder).

      // Unassigned pending requests stream (realtime, ensures all new requests are received immediately)
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'orders'),
            where('status', '==', 'PENDING'),
            limit(100)
          ),
          // Metadata changes too, so the cache → server transition after an
          // offline start is delivered and primes the alert baseline below.
          { includeMetadataChanges: true },
          (snapshot) => {
            const changes = snapshot.docChanges();
            changes.forEach((change) => {
              if (change.type === 'removed') {
                // It stopped being PENDING (accepted, cancelled) or was
                // deleted. If another stream already delivered its new state,
                // keep that — it is newer than what this query last saw.
                const cached = this.orders.get(change.doc.id);
                if (!cached || cached.status === 'PENDING') {
                  this.orders.delete(change.doc.id);
                }
              } else {
                this.orders.set(change.doc.id, this.resolveOrderLocations(change.doc.data() as Order));
              }
            });
            const wasPrimed = this._pendingOrdersPrimed;
            if (!snapshot.metadata.fromCache) this._pendingOrdersPrimed = true;
            // On the server's first answer: an order cached as open that it
            // does not list is not open any more. This query only reports
            // removals of what it delivered in this session, so one taken or
            // cancelled while the app was closed would otherwise sit in the
            // New list for good. Done once, and only when the answer is the
            // complete set — a later snapshot can be this device's own view of
            // a connection Android has quietly cut, and must not be allowed to
            // retire an order (and its popup) that a push has just delivered.
            let dropped = false;
            if (!wasPrimed && this._pendingOrdersPrimed && snapshot.size < 100) {
              const open = new Set(snapshot.docs.map((d) => d.id));
              Array.from(this.orders.entries()).forEach(([id, o]) => {
                if (o.status === 'PENDING' && !o.helperId && !open.has(id)) {
                  this.orders.delete(id);
                  dropped = true;
                }
              });
            }
            if (changes.length > 0 || dropped || wasPrimed !== this._pendingOrdersPrimed) this.notify();
          },
          (err) => console.warn('[Firestore] Helper pending orders sync note:', err)
        )
      );

      // The orders this helper is running — all of them, however old.
      //
      // The history stream below is capped, and until its index is deployed it
      // is not even the newest 200 but 200 by (random) document id. A helper
      // past that many orders could accept one that the stream never carried,
      // or have a running order pushed out of it by the next one they took —
      // and it was then deleted from this device. Running orders are few (the
      // admin's active-order limit), so this query needs no cap.
      unsubs.push(
        onSnapshot(
          query(collection(db, 'orders'), where('helperId', '==', userId), where('status', 'in', RUNNING_ORDER_STATUSES)),
          // Metadata changes too: the first snapshot is often served from what
          // the streams above have already loaded, and the server confirming
          // it unchanged would otherwise never be reported.
          { includeMetadataChanges: true },
          (snapshot) => {
            const changes = snapshot.docChanges();
            changes.forEach((change) => {
              if (change.type === 'removed') {
                // Delivered, cancelled, given to someone else or deleted — the
                // server says which.
                this.recheckOrder(change.doc.id);
              } else {
                this.orders.set(change.doc.id, this.resolveOrderLocations(change.doc.data() as Order));
              }
            });
            // Cached as running for this helper, but not among the server's:
            // left over from an earlier session, where this query never
            // delivered it and so will never report it removed.
            if (!snapshot.metadata.fromCache) {
              const running = new Set(snapshot.docs.map((d) => d.id));
              this.orders.forEach((o, id) => {
                if (o.helperId === userId && RUNNING_ORDER_STATUSES.includes(o.status) && !running.has(id)) {
                  this.recheckOrder(id);
                }
              });
            }
            if (changes.length > 0) this.notify();
          },
          (err) => console.warn('[Firestore] Helper running orders sync note:', err)
        )
      );

      // This helper's own orders — all statuses (history, delivered, canceled, active) (realtime)
      // The newest 200; older history is paged in on demand (loadOlderOrders).
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'orders'), where('helperId', '==', userId), orderBy('createdAt', 'desc'), limit(200)),
          query(collection(db, 'orders'), where('helperId', '==', userId), limit(200)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                // Mostly an old order leaving the 200-order window. A running
                // one belongs to the stream above and is never dropped here.
                const cached = this.orders.get(change.doc.id);
                if (cached && cached.helperId === userId && RUNNING_ORDER_STATUSES.includes(cached.status)) {
                  this.recheckOrder(change.doc.id);
                } else {
                  this.orders.delete(change.doc.id);
                }
              } else {
                this.orders.set(change.doc.id, this.resolveOrderLocations(change.doc.data() as Order));
              }
            });
            this.notify();
          },
          'Helper own orders'
        )
      );

      // Own withdrawals (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), orderBy('createdAt', 'desc'), limit(50)),
          query(collection(db, 'withdrawals'), where('helperId', '==', userId), limit(50)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.withdrawals.delete(change.doc.id);
              } else {
                this.withdrawals.set(change.doc.id, change.doc.data() as WithdrawalRequest);
              }
            });
            this.notify();
          },
          'Helper withdrawals'
        )
      );

      // Own notifications + all-helpers broadcast + helperType-specific (realtime, newest first)
      unsubs.push(this._listenNotifications([userId, 'all', 'all-helpers', helperGroup], userId, NOTIFICATION_PAGE_SIZE, 'Helper'));

      // Helper's own wallet document (realtime, needed for earnings display)
      unsubs.push(
        onSnapshot(
          doc(db, 'wallets', userId),
          (docSnap) => {
            if (docSnap.exists()) {
              this.wallets.set(userId, docSnap.data() as Wallet);
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Helper wallet sync note:', err)
        )
      );

      // Helper's own wallet transactions (realtime, needed for ledger display)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'walletTransactions'), where('userId', '==', userId), orderBy('createdAt', 'desc'), limit(100)),
          query(collection(db, 'walletTransactions'), where('userId', '==', userId), limit(100)),
          (snapshot) => {
            const txs: WalletTransaction[] = [];
            snapshot.forEach((docSnap) => {
              txs.push(docSnap.data() as WalletTransaction);
            });
            txs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
            this.walletTransactions.set(userId, txs);
            this.notify();
          },
          'Helper walletTransactions'
        )
      );

      // Shops & modals: one-time reads with 30-min cache
      this._loadShopsCached();
      this.loadModalsCached();

      // Shop orders placed by this helper (realtime)
      unsubs.push(
        this._listenNewestFirst(
          query(collection(db, 'shopOrders'), where('helperId', '==', userId), orderBy('createdAt', 'desc'), limit(100)),
          query(collection(db, 'shopOrders'), where('helperId', '==', userId), limit(100)),
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                this.shopOrders.delete(change.doc.id);
              } else {
                this.shopOrders.set(change.doc.id, change.doc.data() as ShopOrder);
              }
            });
            this.notify();
          },
          'Helper shopOrders'
        )
      );

      // Helper's own user profile (for live coins & profile sync)
      unsubs.push(
        onSnapshot(
          doc(db, 'users', userId),
          (docSnap) => {
            if (docSnap.exists()) {
              const u = docSnap.data() as UserProfile;
              ensureDeviceRegistered(userId, u);
              const current = this.users.get(userId);
              const merged = this.mergeUserProfile(userId, u);
              if (current && JSON.stringify(current) === JSON.stringify(merged)) return;
              this.notify();
            }
          },
          (err) => console.warn('[Firestore] Helper user doc sync note:', err)
        )
      );

      // ── ADMIN role ────────────────────────────────────────────────────────────
    } else if (role === 'admin') {
      // ── REALTIME: orders ──────────────────────────────────────────────────
      // The newest 100, plus every order the Needs Attention queue can list,
      // however old. Together they make the dashboard correct from the first
      // second; the full history arrives later (loadAdminOrderHistory).
      //
      // An order leaving one of these queries has not necessarily been deleted:
      // it may have been pushed out of the newest 100, or stopped being
      // PENDING. Deleting it here made orders vanish from the admin lists, so
      // it is re-read instead (recheckOrder).
      const trackOrders = (q: Query<DocumentData>, label: string) =>
        onSnapshot(
          q,
          (snapshot) => {
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                if (this._deletedOrderIds.has(change.doc.id)) {
                  this.orders.delete(change.doc.id);
                  return;
                }
                this.recheckOrder(change.doc.id);
              } else {
                const data = change.doc.data() as any;
                if (this._deletedOrderIds.has(change.doc.id) || data?.isDeleted === true) {
                  this.orders.delete(change.doc.id);
                  return;
                }
                const incoming = this.resolveOrderLocations(data as Order);
                this.noteAcceptSeen(this.orders.get(change.doc.id), incoming, 'admin');
                this.orders.set(change.doc.id, incoming);
              }
            });
            this.notify();
          },
          (err) => console.warn(`[Firestore] Admin ${label} sync note:`, err)
        );
      const ordersCol = collection(db, 'orders');
      unsubs.push(trackOrders(query(ordersCol, orderBy('createdAt', 'desc'), limit(100)), 'recent orders'));
      unsubs.push(trackOrders(query(ordersCol, where('status', '==', 'PENDING'), limit(200)), 'pending orders'));
      unsubs.push(
        trackOrders(
          query(ordersCol, where('status', 'in', ['ACCEPTED', 'PURCHASED_EXECUTED', 'ON_THE_WAY', 'ARRIVED']), limit(300)),
          'in-progress orders'
        )
      );
      unsubs.push(trackOrders(query(ordersCol, where('cancellationRequest.status', '==', 'PENDING'), limit(100)), 'cancellation requests'));
      unsubs.push(trackOrders(query(ordersCol, where('feeAdjustment.status', '==', 'PENDING'), limit(100)), 'fee adjustments'));

      // ── REALTIME: reward claims (for Needs Attention pending badges) ──────────
      unsubs.push(
        onSnapshot(
          query(collection(db, 'rewardClaims'), orderBy('createdAt', 'desc'), limit(200)),
          (snapshot) => {
            const currentIds = new Set(snapshot.docs.map((d) => d.id));
            for (const key of Array.from(this.rewardClaims.keys())) {
              if (!currentIds.has(key)) this.rewardClaims.delete(key);
            }
            snapshot.docs.forEach((docSnap) => {
              this.rewardClaims.set(docSnap.id, docSnap.data() as RewardClaim);
            });
            this.notify();
          },
          (err) => console.warn('[Firestore] Admin rewardClaims sync note:', err)
        )
      );

      // ── REALTIME: order feedbacks (for Needs Attention bad feedback & feedback tab) ──
      unsubs.push(
        onSnapshot(
          query(collection(db, 'orderFeedbacks'), orderBy('createdAt', 'desc'), limit(200)),
          (snapshot) => {
            const currentIds = new Set(snapshot.docs.map((d) => d.id));
            for (const key of Array.from(this.orderFeedbacks.keys())) {
              if (!currentIds.has(key)) this.orderFeedbacks.delete(key);
            }
            snapshot.docs.forEach((docSnap) => {
              this.orderFeedbacks.set(docSnap.id, docSnap.data() as OrderFeedback);
            });
            this.scheduleLocalStoreSave();
            this.notify();
          },
          (err) => console.warn('[Firestore] Admin orderFeedbacks sync note:', err)
        )
      );

      // ── REALTIME: notifications (admin push history + incoming) ──────────────
      unsubs.push(
        onSnapshot(
          query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(300)),
          (snapshot) => {
            const currentAdminNotifs = new Map<string, AppNotification>();
            snapshot.docs.forEach((docSnap) => {
              const n = docSnap.data() as AppNotification;
              if (n.isAdminPush || n.createdByAdmin || n.id?.startsWith('admin-notif-') || n.id?.startsWith('notif-disp-')) {
                currentAdminNotifs.set(n.id || docSnap.id, n);
              }
            });
            this.adminNotificationsHistory = currentAdminNotifs;
            this._handleNotificationSnapshot(snapshot, userId);
            this.scheduleLocalStoreSave();
            this.notify();
          },
          (err) => console.warn('[Firestore] Admin notifications sync note:', err)
        )
      );

      // ── ONE-TIME FETCH: everything else loaded once on mount ─────────────────
      // Remaining collections (users, wallets, walletTransactions, withdrawals,
      // helperApplications, storeApplications, orderFeedbacks, feeSuggestions,
      // customModals, rewardPrizes, shops, shopOrders, scheduledNotifications)
      // are NOT kept as realtime listeners. They are fetched once here and
      // re-fetched on demand when the admin clicks "Refresh" or takes an action.
      this._adminInitialFetch();
    }

    this._unsubListeners = unsubs;
    console.info(`[Firestore] Listeners initialized for role=${role}, uid=${userId}, listeners=${unsubs.length}`);
  }

  // ── Admin one-time & on-demand fetch helpers ─────────────────────────────
  //
  // Collections that are NOT realtime-subscribed for admin are loaded here:
  // users, wallets, walletTransactions, withdrawals, helperApplications,
  // storeApplications, orderFeedbacks, feeSuggestions, customModals,
  // rewardPrizes, shops, shopOrders, scheduledNotifications.
  //
  // Called once after initListenersForRole (admin). Also called by
  // refreshAdminData() when the admin clicks a "Refresh" button.
  private async _adminInitialFetch(refresh = false) {
    // These fetchers refill the store with capped first pages, so it no longer
    // holds any collection in full.
    this._fullReadAt.clear();
    try {
      // Not read here any more (measured on a phone, 2026-10-15):
      //  - order feedbacks and shops: the live listeners already hold them
      //    (feedbacks were read twice, 165 + 165);
      //  - shop orders (500) and wallet transactions (500): an arbitrary
      //    slice nothing on the first screen shows. Store Orders reads its
      //    date range, the wallet/lifetime views read every shop order
      //    (ensureAdminLifetimeData), an order's details fetch its own shop
      //    orders, and a user's details fetch their own transactions.
      await Promise.all([
        this._fetchAdminUsers(),
        this._fetchAdminWithdrawals(),
        this._fetchAdminHelperApplications(),
        this._fetchAdminStoreApplications(),
        this._fetchAdminFeeSuggestions(),
        this._fetchAdminCustomModals(),
        this._fetchAdminRewardPrizes(),
        this._fetchAdminWallets(),
        this._fetchAdminScheduledNotifications(),
        this._fetchServerAddresses(),
      ]);
      this.scheduleLocalStoreSave();
      this.notify();
    } catch (err) {
      console.warn('[Firestore] Admin initial fetch error:', err);
    }
    // The full order history is no longer read at startup: the lists and
    // reports read the date range on screen (loadAdminOrdersInRange), and only
    // the wallet / lifetime views ask for everything (ensureAdminLifetimeData).
    // The capped first pages above have just replaced what those views read,
    // so a refresh after one of them has opened reads it all again.
    this._rangeReads.clear();
    if (refresh && this._lifetimePromise) {
      this.ensureAdminLifetimeData(true).catch(() => { });
    }
  }

  /**
   * Admin: the orders created in [startIso, endIso), read from the server a
   * page at a time and merged into the store. The admin lists and reports ask
   * for the range on screen instead of the whole collection. A range read in
   * the last couple of minutes is answered from the store, and the same range
   * asked for again while it is in flight shares the request. New orders and
   * status changes keep arriving through the live queries meanwhile.
   */
  public loadAdminOrdersInRange(startIso: string, endIso: string, force = false): Promise<void> {
    // The full history, once read, already holds every range.
    if (!force && this.adminOrderHistoryLoaded) return Promise.resolve();
    return this._loadAdminRange('orders', 'createdAt', startIso, endIso, force);
  }

  /**
   * Admin: the orders delivered in [startIso, endIso), whenever they were
   * placed — for reports that count a delivery on the day it happened.
   */
  public loadAdminDeliveredOrdersInRange(startIso: string, endIso: string, force = false): Promise<void> {
    if (!force && this.adminOrderHistoryLoaded) return Promise.resolve();
    return this._loadAdminRange('orders', 'deliveredAt', startIso, endIso, force);
  }

  /**
   * Admin: the shop orders created in [startIso, endIso). See loadAdminOrdersInRange.
   *
   * `shopIds` limits the read to those shops. Most of the collection is
   * helpers' own cost entries (shopId 'myself' — 1,900 of 1,990 documents in a
   * 30-day range on 2026-10-15) that the Store Orders list never shows, so
   * reading by shop is what makes a month take a second instead of fifteen.
   * Served by the (shopId, createdAt desc) index.
   */
  public loadAdminShopOrdersInRange(startIso: string, endIso: string, force = false, shopIds?: string[]): Promise<void> {
    return this._loadAdminRange('shopOrders', 'createdAt', startIso, endIso, force, shopIds);
  }

  private _loadAdminRange(
    path: 'orders' | 'shopOrders',
    field: 'createdAt' | 'deliveredAt',
    startIso: string,
    endIso: string,
    force: boolean,
    shopIds?: string[]
  ): Promise<void> {
    const shops = shopIds && shopIds.length > 0 ? Array.from(new Set(shopIds)).sort() : null;
    const key = `${path}|${field}|${startIso}|${endIso}|${shops ? shops.join(',') : '*'}`;
    const cached = this._rangeReads.get(key);
    if (cached && !force && Date.now() - cached.at < FULL_READ_TTL_MS) return cached.promise;

    const role = this._listenersRole;
    const run = async () => {
      const startedAt = new Date().toISOString();
      const docs: QueryDocumentSnapshot<DocumentData>[] = [];
      const pageSize = 500;
      // `in` takes at most 30 values; more shops than that are read in groups.
      const groups: (string[] | null)[] = [];
      if (shops) for (let i = 0; i < shops.length; i += 30) groups.push(shops.slice(i, i + 30));
      else groups.push(null);
      for (const group of groups) {
        let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
        for (; ;) {
          const base = [
            ...(group ? [where('shopId', 'in', group)] : []),
            where(field, '>=', startIso),
            where(field, '<', endIso),
            orderBy(field, 'desc'),
          ];
          const q: Query<DocumentData> = cursor
            ? query(collection(db, path), ...base, startAfter(cursor), limit(pageSize))
            : query(collection(db, path), ...base, limit(pageSize));
          const snap: QuerySnapshot<DocumentData> = await getDocs(q);
          docs.push(...snap.docs);
          if (snap.docs.length < pageSize) break;
          cursor = snap.docs[snap.docs.length - 1];
          // Let the UI run between pages.
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
      // The admin left admin mode (or switched account) while this was reading.
      if (this._listenersRole !== role) return;

      const seen = new Set<string>();
      const shopSet = shops ? new Set(shops) : null;
      // Only what this query covered can be judged deleted by its absence.
      const inRange = (doc: Order | ShopOrder) => {
        const v = (doc as any)[field] as string | undefined;
        if (shopSet && !shopSet.has((doc as ShopOrder).shopId)) return false;
        return typeof v === 'string' && v >= startIso && v < endIso && (doc.createdAt || '') < startedAt;
      };
      if (path === 'orders') {
        docs.forEach((d) => {
          const o = this.resolveOrderLocations(d.data() as Order);
          if (!o) return;
          const id = o.id || d.id;
          if (this._deletedOrderIds.has(id) || o.isDeleted) return;
          seen.add(id);
          this.orders.set(id, o);
        });
        // The query listed the whole range, so a cached order in it that it did
        // not return, and that is older than the read, has been deleted.
        Array.from(this.orders.entries()).forEach(([id, o]) => {
          if (!seen.has(id) && inRange(o)) this.orders.delete(id);
        });
      } else {
        docs.forEach((d) => {
          const so = d.data() as ShopOrder;
          const id = so.id || d.id;
          seen.add(id);
          this.shopOrders.set(id, { ...so, id });
        });
        Array.from(this.shopOrders.entries()).forEach(([id, so]) => {
          if (!seen.has(id) && inRange(so)) this.shopOrders.delete(id);
        });
      }
      this.notify();
    };

    const promise = run();
    this._rangeReads.set(key, { at: Date.now(), promise });
    // A failed read must not be served from the cache.
    promise.catch((e) => {
      console.warn(`[Firestore] Admin ${path} range read note:`, e?.message || e);
      if (this._rangeReads.get(key)?.promise === promise) this._rangeReads.delete(key);
    });
    return promise;
  }

  /**
   * Admin: everything a helper's wallet and the lifetime totals are summed
   * from — every order, withdrawal and shop order (see getHelperWallets). Read
   * once per session, and only when a view that shows those numbers opens.
   */
  public ensureAdminLifetimeData(force = false): Promise<void> {
    if (this._lifetimePromise && !force) return this._lifetimePromise;
    this._lifetimeReady = false;
    const promise = Promise.all([
      this.loadAdminOrderHistory(force),
      this.getAllWithdrawals(force),
      this._loadAllShopOrdersForAdmin(),
      this._loadPaybackTransactions(),
    ]).then(() => {
      // loadAdminOrderHistory reports failure by resolving without loading.
      if (!this.adminOrderHistoryLoaded) throw new Error('order history not loaded');
      if (this._lifetimePromise === promise) this._lifetimeReady = true;
    });
    this._lifetimePromise = promise;
    promise.catch(() => {
      if (this._lifetimePromise === promise) this._lifetimePromise = null;
    });
    return promise;
  }

  /**
   * Every shop order, for the wallets. getAllShopOrders stops at the newest
   * 1,000 and the collection is past 2,000 (mostly helpers' own cost
   * entries), so wallets summed over it were missing the older ones.
   */
  private async _loadAllShopOrdersForAdmin(): Promise<void> {
    const role = this._listenersRole;
    const docs = await this._syncedScan('shopOrders');
    if (this._listenersRole !== role) return;
    const map = new Map<string, ShopOrder>();
    docs.forEach((d) => {
      const so = d.data() as ShopOrder;
      const id = so.id || d.id;
      map.set(id, { ...so, id });
    });
    this.shopOrders = map;
    this._fullReadAt.set('shopOrders', Date.now());
    this.notify();
  }

  /** Merges transactions into the per-user lists, newest first, without duplicates. */
  private _mergeWalletTransactions(txs: WalletTransaction[]) {
    const touched = new Set<string>();
    txs.forEach((tx) => {
      if (!tx || !tx.userId) return;
      const list = this.walletTransactions.get(tx.userId) || [];
      const i = list.findIndex((t) => t.id === tx.id);
      if (i >= 0) list[i] = tx;
      else list.push(tx);
      this.walletTransactions.set(tx.userId, list);
      touched.add(tx.userId);
    });
    touched.forEach((uid) => {
      this.walletTransactions.get(uid)!.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    });
  }

  /** Every payback (62 in October 2026) — what the revenue report sums. */
  private async _loadPaybackTransactions(): Promise<void> {
    const snap = await getDocs(query(collection(db, 'walletTransactions'), where('type', '==', 'PAYBACK')));
    this._mergeWalletTransactions(snap.docs.map((d) => d.data() as WalletTransaction));
    this.notify();
  }

  /** Admin: one user's latest wallet transactions, for their details screen. */
  public async loadWalletTransactionsFor(uid: string): Promise<void> {
    if (!uid) return;
    try {
      const snap = await getDocs(
        query(collection(db, 'walletTransactions'), where('userId', '==', uid), orderBy('createdAt', 'desc'), limit(100))
      );
      this._mergeWalletTransactions(snap.docs.map((d) => d.data() as WalletTransaction));
      this.notify();
    } catch (e: any) {
      console.warn('[Firestore] loadWalletTransactionsFor note:', e?.message || e);
    }
  }

  public isAdminLifetimeDataReady(): boolean {
    return this._lifetimeReady;
  }

  public isHelperWalletDataReady(helperId: string): boolean {
    return Boolean(helperId && this._helperWalletReadyFor.has(helperId));
  }

  /**
   * Ensures every order, shopOrder, withdrawal, shop, and pricingSetting needed
   * to compute a helper's exact wallet & payback is loaded from Firestore.
   */
  public ensureHelperWalletData(helperId: string, force = false): Promise<void> {
    if (!helperId) return Promise.resolve();
    if (!force && this._helperWalletReadyFor.has(helperId)) return Promise.resolve();
    const existing = this._helperWalletPromises.get(helperId);
    if (existing && !force) return existing;

    const role = this._listenersRole;
    const promise = Promise.all([
      getDocs(query(collection(db, 'orders'), where('helperId', '==', helperId))),
      getDocs(query(collection(db, 'shopOrders'), where('helperId', '==', helperId))),
      getDocs(query(collection(db, 'withdrawals'), where('helperId', '==', helperId))),
      getDocs(collection(db, 'shops')),
      getDoc(doc(db, 'settings', 'pricing')),
      getDocs(collection(db, 'storeApplications')).catch(() => null),
    ])
      .then(([ordersSnap, shopOrdersSnap, withdrawalsSnap, shopsSnap, pricingSnap, storeAppsSnap]) => {
        if (this._listenersRole !== role) return;

        ordersSnap.forEach((docSnap) => {
          const data = docSnap.data() as Order;
          const id = data.id || docSnap.id;
          this.orders.set(id, this.resolveOrderLocations({ ...data, id }));
        });

        shopOrdersSnap.forEach((docSnap) => {
          const data = docSnap.data() as ShopOrder;
          const id = data.id || docSnap.id;
          this.shopOrders.set(id, { ...data, id });
        });

        withdrawalsSnap.forEach((docSnap) => {
          const data = docSnap.data() as WithdrawalRequest;
          const id = data.id || docSnap.id;
          this.withdrawals.set(id, { ...data, id });
        });

        shopsSnap.forEach((docSnap) => {
          const s = docSnap.data() as Shop;
          const id = s.id || docSnap.id;
          this.shops.set(id, { ...s, id });
        });

        if (pricingSnap.exists()) {
          this.pricingSettings = { ...DEFAULT_PRICING_SETTINGS, ...(pricingSnap.data() as PricingSettings) };
        }

        if (storeAppsSnap) {
          storeAppsSnap.forEach((docSnap) => {
            const app = docSnap.data() as StoreApplication;
            const id = app.id || docSnap.id;
            this.storeApplications.set(id, { ...app, id });
          });
        }

        this._helperWalletReadyFor.add(helperId);
        this.notify();
      })
      .catch((err) => {
        console.warn('[Firestore] ensureHelperWalletData note:', err?.message || err);
        if (this._helperWalletPromises.get(helperId) === promise) {
          this._helperWalletPromises.delete(helperId);
        }
      });

    this._helperWalletPromises.set(helperId, promise);
    return promise;
  }

  /**
   * Reads a whole collection a page at a time, letting the UI run between
   * pages. A single getDocs over thousands of documents is parsed in one go,
   * which is what froze the admin dashboard while it loaded. Ordered by
   * document id because every document has one; ordering by a field would
   * silently skip documents missing it.
   */
  private async _scanCollection(path: string, pageSize = 500): Promise<QueryDocumentSnapshot<DocumentData>[]> {
    const out: QueryDocumentSnapshot<DocumentData>[] = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (; ;) {
      const q: Query<DocumentData> = cursor
        ? query(collection(db, path), orderBy(documentId()), startAfter(cursor), limit(pageSize))
        : query(collection(db, path), orderBy(documentId()), limit(pageSize));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      out.push(...snap.docs);
      if (snap.docs.length < pageSize) return out;
      cursor = snap.docs[snap.docs.length - 1];
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  /** The change-log entries of `path` newer than `after`, oldest first, a page at a time. */
  private async _readSyncLogSince(path: string, after: Stamp, pageSize = 500): Promise<QueryDocumentSnapshot<DocumentData>[]> {
    const out: QueryDocumentSnapshot<DocumentData>[] = [];
    const log = collection(db, 'syncLog', path, 'docs');
    const base = query(log, where('syncAt', '>', new Timestamp(after.s, after.n)), orderBy('syncAt'));
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (; ;) {
      const snap: QuerySnapshot<DocumentData> = await getDocs(
        cursor ? query(base, startAfter(cursor), limit(pageSize)) : query(base, limit(pageSize))
      );
      out.push(...snap.docs);
      if (snap.docs.length < pageSize) return out;
      cursor = snap.docs[snap.docs.length - 1];
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  /** The newest change-log entry of `path`, or null while the log is empty. */
  private async _newestSyncLogStamp(path: string): Promise<Stamp | null> {
    const snap = await getDocs(query(collection(db, 'syncLog', path, 'docs'), orderBy('syncAt', 'desc'), limit(1)));
    return snap.empty ? null : stampOf(snap.docs[0].get('syncAt'));
  }

  /** Admin: every order or shop order, as documents (see _syncedRead). */
  private async _syncedScan(path: 'orders' | 'shopOrders'): Promise<{ id: string; data: () => DocumentData }[]> {
    const { docs } = await this._syncedRead(path, this.currentUserId);
    return Object.entries(docs).map(([id, data]) => ({ id, data: () => data }));
  }

  /**
   * Fetches the documents of `path` with these ids into `docs`, a chunk of 30
   * at a time; an id the server no longer has is removed (it was deleted).
   */
  private async _fetchLogged(path: SyncedPath, ids: string[], docs: SavedHistory['docs']): Promise<void> {
    for (let i = 0; i < ids.length; i += 30) {
      const chunk = ids.slice(i, i + 30);
      const snap = await getDocs(query(collection(db, path), where(documentId(), 'in', chunk)));
      const found = new Set<string>();
      snap.docs.forEach((d) => {
        found.add(d.id);
        docs[d.id] = d.data();
      });
      chunk.forEach((id) => {
        if (!found.has(id)) delete docs[id];
      });
    }
  }

  /**
   * A whole collection, from the copy saved on this device plus what changed
   * on the server since. The functions syncLogOrders / syncLogShopOrders /
   * syncLogStoreProducts note each write, delete included, at
   * syncLog/{path}/docs/{id} with the server's time; this reads the entries
   * newer than the copy and fetches just those documents. Reading the admin's
   * two collections in full on every visit cost ~7,500 reads (204K on
   * 2026-12-01), and the catalogue 672 on every customer launch (158K).
   *
   * The whole collection is still read on the first visit, once a day after
   * that (a net under anything the log could ever miss), and whenever the
   * saved copy is missing, another owner's, or unusable. `owner` is the
   * admin's uid, or PUBLIC_COPY for the catalogue. The returned cursor is the
   * newest log entry the copy includes (null while the log is empty).
   */
  private async _syncedRead(
    path: SyncedPath,
    owner: string | null
  ): Promise<{ docs: SavedHistory['docs']; cursor: Stamp | null; fullAt: number }> {
    const stillOwner = () => owner === PUBLIC_COPY || (!!owner && this.currentUserId === owner);

    const saved = owner ? await loadHistory(path, owner) : null;
    if (saved && saved.cursor && Date.now() - saved.fullAt < SYNCED_COPY_FULL_READ_MS) {
      try {
        const entries = await this._readSyncLogSince(path, saved.cursor);
        let cursor: Stamp | null = saved.cursor;
        entries.forEach((e) => {
          const at = stampOf(e.get('syncAt'));
          if (compareStamps(at, cursor) > 0) cursor = at;
        });
        const docs = saved.docs;
        await this._fetchLogged(path, Array.from(new Set(entries.map((e) => e.id))), docs);
        if (stillOwner()) await saveHistory(path, { ...saved, cursor, docs });
        return { docs, cursor, fullAt: saved.fullAt };
      } catch (err) {
        console.warn(`[Firestore] Saved ${path} copy could not be brought up to date; reading it all:`, err);
      }
    }

    // The newest log entry is taken before the full read, so anything written
    // while it runs is logged later than it and comes in with the next visit's
    // changes, even if the full read already missed it.
    const cursor = await this._newestSyncLogStamp(path).catch(() => null);
    const snaps = await this._scanCollection(path);
    const docs: SavedHistory['docs'] = {};
    snaps.forEach((d) => {
      docs[d.id] = d.data();
    });
    const fullAt = Date.now();
    if (owner && stillOwner()) {
      await saveHistory(path, { uid: owner, cursor, fullAt, docs });
    }
    return { docs, cursor, fullAt };
  }

  /**
   * Admin: every order on the platform, for the lifetime totals, the helper
   * table and the revenue/growth reports. Runs in the background once per
   * session (or again when the admin presses Refresh) and is published in a
   * single update at the end, so the dashboard re-renders once rather than
   * once per page. It is never written to localStorage (see cacheableOrders).
   */
  public loadAdminOrderHistory(force = false): Promise<void> {
    if (this._orderHistoryPromise && !force) return this._orderHistoryPromise;

    const run = async (): Promise<void> => {
      this.adminOrderHistoryLoading = true;
      this.notify();
      const startedAt = new Date().toISOString();
      try {
        const docs = await this._syncedScan('orders');
        // Superseded while reading — a forced reload, or the admin left admin
        // mode (teardownListeners). Its orders must not land in another role.
        if (this._orderHistoryPromise !== promise) return;
        const seen = new Set<string>();
        docs.forEach((d) => {
          const o = this.resolveOrderLocations(d.data() as Order);
          const id = o?.id || d.id;
          if (!o) return;
          seen.add(id);
          this.orders.set(id, o);
        });
        // The scan listed every order, so a cached one it did not see, and
        // that is older than the scan, has been deleted since it was cached.
        Array.from(this.orders.entries()).forEach(([id, o]) => {
          if (!seen.has(id) && (o.createdAt || '') < startedAt) this.orders.delete(id);
        });
        this.adminOrderHistoryLoaded = true;
      } catch (e) {
        console.warn('[Firestore] Admin order history load error:', e);
        if (this._orderHistoryPromise === promise) this._orderHistoryPromise = null; // let the next call try again
      } finally {
        if (this._orderHistoryPromise === promise || this._orderHistoryPromise === null) {
          this.adminOrderHistoryLoading = false;
          this.notify();
        }
      }
    };

    // Assigned before run() can reach its first check: run() is suspended at
    // its first await until after this line.
    let promise: Promise<void> = Promise.resolve();
    promise = run();
    this._orderHistoryPromise = promise;
    return promise;
  }

  /**
   * Re-reads one order after it left a live query, then keeps it or drops it
   * according to the server. Coalesces repeats, since one change can remove
   * the same order from several queries at once. If the server can't be
   * reached the cached copy stays as it is.
   */
  private recheckOrder(orderId: string) {
    if (this._deletedOrderIds.has(orderId)) {
      this.orders.delete(orderId);
      this.notify();
      return;
    }
    if (this._recheckingOrders.has(orderId)) return;
    this._recheckingOrders.add(orderId);
    this.whenNetworkReady()
      .then(() => getDoc(doc(db, 'orders', orderId)))
      .then((snap) => {
        if (snap.exists()) {
          const data = snap.data() as any;
          if (data?.isDeleted === true || this._deletedOrderIds.has(orderId)) {
            this._deletedOrderIds.add(orderId);
            this.orders.delete(orderId);
          } else {
            this.orders.set(orderId, this.resolveOrderLocations(data as Order));
          }
        } else {
          this.orders.delete(orderId);
        }
        this.notify();
      })
      .catch(() => { })
      .finally(() => this._recheckingOrders.delete(orderId));
  }

  // Public: called by AdminDashboard when admin clicks "Refresh" on a tab,
  // or automatically after an admin action updates a collection.
  // Pass a specific collection name to refresh only that subset, or omit
  // to refresh all non-realtime admin collections.
  public async refreshAdminData(
    subset?: 'orders' | 'users' | 'withdrawals' | 'helperApplications' | 'storeApplications' |
      'orderFeedbacks' | 'feeSuggestions' | 'customModals' | 'rewardPrizes' |
      'shops' | 'shopOrders' | 'wallets' | 'walletTransactions' | 'scheduledNotifications' | 'serverAddresses' | 'all'
  ): Promise<void> {
    try {
      const target = subset ?? 'all';
      if (target === 'all') {
        await this._adminInitialFetch(true);
        return;
      }
      // A capped first page is about to replace what the store holds of it.
      this._fullReadAt.delete(target);
      switch (target) {
        case 'orders':
          // Date ranges are read again by the views showing them; the full
          // history only if a wallet / lifetime view had asked for it.
          this._rangeReads.clear();
          if (this._lifetimePromise) await this.ensureAdminLifetimeData(true);
          break;
        case 'users': await this._fetchAdminUsers(); break;
        case 'withdrawals': await this._fetchAdminWithdrawals(); break;
        case 'helperApplications': await this._fetchAdminHelperApplications(); break;
        case 'storeApplications': await this._fetchAdminStoreApplications(); break;
        case 'orderFeedbacks': await this._fetchAdminOrderFeedbacks(); break;
        case 'feeSuggestions': await this._fetchAdminFeeSuggestions(); break;
        case 'customModals': await this._fetchAdminCustomModals(); break;
        case 'rewardPrizes': await this._fetchAdminRewardPrizes(); break;
        case 'shops': await this._fetchAdminShops(); break;
        case 'shopOrders': await this._fetchAdminShopOrders(); break;
        case 'wallets': await this._fetchAdminWallets(); break;
        case 'walletTransactions': await this._fetchAdminWalletTransactions(); break;
        case 'scheduledNotifications': await this._fetchAdminScheduledNotifications(); break;
        case 'serverAddresses': await this._fetchServerAddresses(); break;
      }
      this.scheduleLocalStoreSave();
      this.notify();
    } catch (err) {
      console.warn('[Firestore] refreshAdminData error:', err);
    }
  }

  private async _fetchAdminUsers() {
    // Once a tab has needed every user, a refresh re-reads every user rather
    // than shrinking the list back to the first 500.
    if (this._allUsersPromise) {
      await this.getAllUsers(true);
      return;
    }
    const snap = await getDocs(query(collection(db, 'users'), limit(500)));
    // A full read started while this one was in flight; don't shrink it back.
    if (this._allUsersPromise) return;
    const map = new Map<string, UserProfile>();
    snap.docs.forEach((d) => {
      const u = d.data() as UserProfile;
      const uid = u.uid || d.id;
      map.set(uid, { ...u, uid });
    });
    this.users = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminWithdrawals() {
    const snap = await getDocs(query(collection(db, 'withdrawals'), limit(300)));
    const map = new Map<string, WithdrawalRequest>();
    snap.docs.forEach((d) => {
      const w = d.data() as WithdrawalRequest;
      const id = w.id || d.id;
      map.set(id, { ...w, id });
    });
    this.withdrawals = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminHelperApplications() {
    const snap = await getDocs(query(collection(db, 'helperApplications'), limit(300)));
    const map = new Map<string, HelperApplication>();
    snap.docs.forEach((d) => {
      const a = d.data() as HelperApplication;
      const id = a.id || d.id;
      map.set(id, { ...a, id });
    });
    this.helperApplications = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminStoreApplications() {
    const snap = await getDocs(query(collection(db, 'storeApplications'), limit(300)));
    const map = new Map<string, StoreApplication>();
    snap.docs.forEach((d) => {
      const a = d.data() as StoreApplication;
      const id = a.id || d.id;
      map.set(id, { ...a, id });
    });
    this.storeApplications = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminOrderFeedbacks() {
    const snap = await getDocs(query(collection(db, 'orderFeedbacks'), limit(300)));
    const map = new Map<string, OrderFeedback>();
    snap.docs.forEach((d) => {
      const f = d.data() as OrderFeedback;
      const id = f.id || d.id;
      map.set(id, { ...f, id });
    });
    this.orderFeedbacks = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminFeeSuggestions() {
    const snap = await getDocs(query(collection(db, 'feeSuggestions'), limit(300)));
    const map = new Map<string, FeeSuggestion>();
    snap.docs.forEach((d) => {
      const s = d.data() as FeeSuggestion;
      const id = s.id || d.id;
      map.set(id, { ...s, id });
    });
    this.feeSuggestions = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminCustomModals() {
    const snap = await getDocs(query(collection(db, 'customModals'), limit(100)));
    const map = new Map<string, AdminCustomModalConfig>();
    snap.docs.forEach((d) => {
      const c = d.data() as AdminCustomModalConfig;
      const id = d.id;
      map.set(id, { ...c, id });
    });
    this.customModals = map;
    this._modalsCachedAt = Date.now();
    this._fullReadAt.set('customModals', Date.now());
    this.scheduleLocalStoreSave();
  }

  public async fetchRewardPrizes(): Promise<RewardPrize[]> {
    try {
      const snap = await getDocs(query(collection(db, 'rewardPrizes'), limit(50)));
      const prizeMap = new Map<string, RewardPrize>();
      snap.docs.forEach((d) => {
        if (['prize-free-delivery', 'prize-voucher-50', 'prize-gift-box'].includes(d.id)) {
          deleteDoc(doc(db, 'rewardPrizes', d.id)).catch(() => { });
          return;
        }
        prizeMap.set(d.id, d.data() as RewardPrize);
      });
      this.rewardPrizes = prizeMap;
      this.scheduleLocalStoreSave();
      this.notify();
      return Array.from(prizeMap.values());
    } catch (e: any) {
      console.warn('[Firestore] fetchRewardPrizes note:', e?.message || e);
      return Array.from(this.rewardPrizes.values());
    }
  }

  private async _fetchAdminRewardPrizes() {
    await this.fetchRewardPrizes();
  }

  private async _fetchAdminShops() {
    const snap = await getDocs(query(collection(db, 'shops'), limit(300)));
    const map = new Map<string, Shop>();
    snap.docs.forEach((d) => {
      const s = d.data() as Shop;
      const id = s.id || d.id;
      map.set(id, { ...s, id });
    });
    this.shops = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminShopOrders() {
    const snap = await getDocs(query(collection(db, 'shopOrders'), limit(500)));
    const map = new Map<string, ShopOrder>();
    snap.docs.forEach((d) => {
      const so = d.data() as ShopOrder;
      const id = so.id || d.id;
      map.set(id, { ...so, id });
    });
    this.shopOrders = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminWallets() {
    const snap = await getDocs(query(collection(db, 'wallets'), limit(300)));
    const map = new Map<string, Wallet>();
    snap.docs.forEach((d) => {
      const w = d.data() as Wallet;
      const userId = w.userId || d.id;
      map.set(userId, { ...w, userId });
    });
    this.wallets = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminWalletTransactions() {
    const snap = await getDocs(query(collection(db, 'walletTransactions'), limit(500)));
    const map = new Map<string, WalletTransaction[]>();
    snap.docs.forEach((d) => {
      const tx = d.data() as WalletTransaction;
      const list = map.get(tx.userId) || [];
      list.push(tx);
      map.set(tx.userId, list);
    });
    map.forEach((list) => {
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    });
    this.walletTransactions = map;
    this.scheduleLocalStoreSave();
  }

  private async _fetchAdminScheduledNotifications() {
    const snap = await getDocs(query(collection(db, 'scheduledNotifications'), limit(50)));
    // Clear and reload to reflect deletions
    this.scheduledNotifications.clear();
    snap.docs.forEach((d) => { this.scheduledNotifications.set(d.id, d.data() as AppNotification); });
    this.scheduleLocalStoreSave();
  }

  private async _fetchServerAddresses() {
    // Kept current by _syncServerAddresses like every other role.
    await this._loadServerAddressesCached();
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public notify() {
    // Two separate costs are paced here.
    //
    // Renders: one server push routinely wakes several listeners at once (an
    // order write touches the platform-wide query, the helper's own query and
    // its notification), and each one used to re-render all 23 subscribers.
    // Coalescing collapses a burst into a single pass; NOTIFY_COALESCE_MS is
    // short enough to stay invisible — and alerts do not come through here
    // anyway, they are raised inside the notification snapshot handler.
    //
    // Persistence: saveLocalStore serialises thirteen collections, so it stays
    // debounced behind the coalesced pass rather than running per snapshot.
    if (this._notifyScheduled) return;
    this._notifyScheduled = true;
    setTimeout(() => {
      this._notifyScheduled = false;
      this.listeners.forEach((l) => l());
      this.scheduleLocalStoreSave();
    }, NOTIFY_COALESCE_MS);
  }

  /**
   * Persists the cache on a debounce, and not at all while the app is hidden —
   * a backgrounded helper still receives snapshots, and serialising the whole
   * store for each one was pure battery cost with nobody looking. The pending
   * work is flushed on the way out (see the visibility handler in the
   * constructor), so a cold start still finds a warm cache.
   */
  private scheduleLocalStoreSave() {
    if (typeof document !== 'undefined' && !isAppVisible()) {
      this._saveDeferredWhileHidden = true;
      return;
    }
    if (this._saveDebounceTimer) clearTimeout(this._saveDebounceTimer);
    this._saveDebounceTimer = setTimeout(() => {
      this._saveDebounceTimer = null;
      this.saveLocalStore();
    }, SAVE_DEBOUNCE_MS);
  }

  /** Writes any debounced or deferred cache save out immediately. */
  private flushLocalStoreSave() {
    if (this._saveDebounceTimer) {
      clearTimeout(this._saveDebounceTimer);
      this._saveDebounceTimer = null;
    }
    this._saveDeferredWhileHidden = false;
    this.saveLocalStore();
  }

  // --- Actions with Firebase Persistence & Dynamic Notifications ---

  // Reconciles a signed-in user's store/helper flags with their applications.
  // An approval can fail to reach the user document (e.g. the admin's client had
  // never cached that profile), which would otherwise leave an approved store
  // owner or helper stuck on the customer interface. Returns the corrected
  // profile, or null when nothing needed changing.
  public async syncApprovedRolesForUser(profile: UserProfile): Promise<UserProfile | null> {
    if (!profile || profile.isAdmin || profile.role === 'admin') return null;
    let next = profile;
    let changed = false;

    // ── Store applications & Direct Shop Assignment & Shop Existence ────────
    try {
      // 1. Check direct shop assignment (admin assigned shop where ownerUserId === profile.uid or assignedUserIds contains profile.uid)
      // Collect ALL assigned shops (multi-store support)
      const assignedShops: Shop[] = [];
      for (const s of Array.from(this.shops.values())) {
        if (s.ownerUserId === profile.uid || (s.assignedUserIds && s.assignedUserIds.includes(profile.uid))) {
          assignedShops.push(s);
        }
      }

      // Also fetch from Firestore if not found locally
      if (assignedShops.length === 0 && profile.uid) {
        try {
          const shopByOwnerSnap = await getDocs(
            query(collection(db, 'shops'), where('ownerUserId', '==', profile.uid), limit(10))
          );
          if (shopByOwnerSnap && !shopByOwnerSnap.empty) {
            shopByOwnerSnap.docs.forEach((d) => {
              const s = d.data() as Shop;
              this.shops.set(s.id, s);
              assignedShops.push(s);
            });
          }
          const shopByAssignedSnap = await getDocs(
            query(collection(db, 'shops'), where('assignedUserIds', 'array-contains', profile.uid), limit(10))
          );
          if (shopByAssignedSnap && !shopByAssignedSnap.empty) {
            shopByAssignedSnap.docs.forEach((d) => {
              const s = d.data() as Shop;
              if (!assignedShops.find((existing) => existing.id === s.id)) {
                this.shops.set(s.id, s);
                assignedShops.push(s);
              }
            });
          }
        } catch (_) { }
      } else if (assignedShops.length > 0 && profile.uid) {
        // Also check Firestore for any additional shops not in local cache
        try {
          const shopByAssignedSnap = await getDocs(
            query(collection(db, 'shops'), where('assignedUserIds', 'array-contains', profile.uid), limit(10))
          );
          if (shopByAssignedSnap && !shopByAssignedSnap.empty) {
            shopByAssignedSnap.docs.forEach((d) => {
              const s = d.data() as Shop;
              if (!assignedShops.find((existing) => existing.id === s.id)) {
                this.shops.set(s.id, s);
                assignedShops.push(s);
              }
            });
          }
        } catch (_) { }
      }

      if (assignedShops.length > 0) {
        const allStoreIds = assignedShops.map((s) => s.id);
        // Use existing storeId if it's still valid, otherwise pick the first
        const effectiveStoreId = (next.storeId && allStoreIds.includes(next.storeId))
          ? next.storeId
          : allStoreIds[0];

        if (
          !next.isStore ||
          !next.isStoreApproved ||
          next.storeId !== effectiveStoreId ||
          next.role !== 'store' ||
          next.lastActiveMode !== 'store' ||
          JSON.stringify(next.storeIds?.slice().sort()) !== JSON.stringify(allStoreIds.slice().sort())
        ) {
          next = {
            ...next,
            isStore: true,
            isStoreApproved: true,
            storeId: effectiveStoreId,
            storeIds: allStoreIds,
            role: 'store',
            lastActiveMode: 'store',
          };
          changed = true;
        }
      } else if (next.isStore || next.isStoreApproved || next.storeId || next.role === 'store' || next.lastActiveMode === 'store') {
        // Shop was deleted or user was unassigned/removed — clean up store applications and reset user to customer
        try {
          const snap = await getDocs(
            query(collection(db, 'storeApplications'), where('userId', '==', profile.uid), limit(10))
          );
          snap.forEach((docSnap) => {
            const a = docSnap.data() as StoreApplication;
            if (a && a.id) {
              this.storeApplications.delete(a.id);
              deleteDoc(doc(db, 'storeApplications', a.id)).catch(() => { });
            }
          });
        } catch (_) { }

        next = {
          ...next,
          isStore: false,
          isStoreApproved: false,
          storeId: undefined,
          role: next.role === 'store' ? 'customer' : next.role,
          lastActiveMode: next.lastActiveMode === 'store' ? 'customer' : next.lastActiveMode,
        };
        changed = true;

        try {
          await setDoc(
            doc(db, 'users', profile.uid),
            {
              isStore: false,
              isStoreApproved: false,
              storeId: null,
              role: next.role,
              lastActiveMode: next.lastActiveMode,
            },
            { merge: true }
          );
        } catch (_) { }
      }
    } catch (e: any) {
      console.warn('[Firestore] syncApprovedRolesForUser store note:', e?.message || e);
    }

    // ── Helper applications ───────────────────────────────────────────────────
    // Promote only: commuter helpers enable themselves without ever filing an
    // application, so a missing/rejected application must never revoke isHelper.
    try {
      const snap = await getDocs(
        query(collection(db, 'helperApplications'), where('userId', '==', profile.uid), limit(10))
      );
      const apps: HelperApplication[] = [];
      snap.forEach((docSnap) => {
        const a = docSnap.data() as HelperApplication;
        if (a && a.id) {
          this.helperApplications.set(a.id, a);
          apps.push(a);
        }
      });

      const approved = apps.find((a) => a.status === 'APPROVED');
      if (approved) {
        const isDedicated = approved.applicationType === 'dedicated' || !approved.applicationType;
        const targetType = isDedicated ? 'dedicated' : next.helperType || 'commuter';
        if (!next.isHelper || next.helperType !== targetType) {
          next = { ...next, isHelper: true, helperType: targetType };
          changed = true;
        }

        // Sync assigned areas from approved application if not set on user
        const appAreas = approved.assignedAreaIds || (approved.preferredAreaId ? [approved.preferredAreaId] : []);
        if (appAreas.length > 0 && (!next.assignedAreaIds || next.assignedAreaIds.length === 0)) {
          next = { ...next, assignedAreaIds: appAreas };
          changed = true;
        }
      }

      // Sync any area where this helper is explicitly in assignedHelperIds
      if (next.isHelper || next.role === 'helper') {
        const fleetAreaIds = (this.pricingSettings.allowedDeliveryAreas || [])
          .filter((a) => a.assignedHelperIds?.includes(next.uid))
          .map((a) => a.id);
        if (fleetAreaIds.length > 0) {
          const currentAreas = next.assignedAreaIds || [];
          const mergedAreas = Array.from(new Set([...currentAreas, ...fleetAreaIds]));
          if (mergedAreas.length !== currentAreas.length) {
            next = { ...next, assignedAreaIds: mergedAreas };
            changed = true;
          }
        }
      }
    } catch (e: any) {
      console.warn('[Firestore] syncApprovedRolesForUser helper note:', e?.message || e);
    }

    if (!changed) return null;
    await this.saveUser(next);
    return next;
  }

  /**
   * Resolves the user id to notify for a shop.
   *
   * The local `shops` cache is a 30-minute snapshot, so a helper ordering from a
   * store the cache missed would silently notify nobody. Falls back to a direct
   * read, and then to the `store-<uid>` id convention that approveStoreApp
   * creates shops with — some older shop documents predate `ownerUserId` and
   * still have no owner field at all.
   */
  public async resolveShopOwnerId(shopId: string): Promise<string | null> {
    const cached = this.shops.get(shopId);
    if (cached?.ownerUserId) return cached.ownerUserId;

    try {
      const snap = await getDoc(doc(db, 'shops', shopId));
      if (snap.exists()) {
        const shop = snap.data() as Shop;
        this.shops.set(shopId, shop);
        if (shop.ownerUserId) return shop.ownerUserId;
      }
    } catch (e: any) {
      console.warn('[Firestore] resolveShopOwnerId note:', e?.message || e);
    }

    if (shopId.startsWith('store-')) {
      const uid = shopId.slice('store-'.length);
      return uid || null;
    }
    return null; // Helper-added shop with no owner account — nobody to notify.
  }

  // Admin listeners only cache a limited slice of the `users` collection, so a
  // profile an admin action needs to mutate is often missing locally. Always go
  // through this before updating a user from an admin flow.
  public async getUserForUpdate(uid: string): Promise<UserProfile | null> {
    const cached = this.users.get(uid);
    if (cached) return cached;
    return await this.fetchUserFromFirestore(uid);
  }

  public mergeUserProfile(userId: string, incoming: Partial<UserProfile>): UserProfile {
    const existing = this.users.get(userId);
    const merged: UserProfile = {
      ...(existing || ({} as UserProfile)),
      ...incoming,
      uid: userId,
      displayName: incoming.displayName && incoming.displayName !== '?' && incoming.displayName.trim() !== ''
        ? incoming.displayName
        : (existing?.displayName && existing.displayName !== '?' && existing.displayName.trim() !== ''
          ? existing.displayName
          : (incoming.email ? incoming.email.split('@')[0] : (existing?.email ? existing.email.split('@')[0] : 'Customer User'))),
      email: incoming.email || existing?.email || '',
      photoURL: incoming.photoURL || existing?.photoURL,
    };
    this.users.set(userId, merged);
    this.scheduleLocalStoreSave();
    return merged;
  }

  public async fetchUserFromFirestore(uid: string): Promise<UserProfile | null> {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) {
        const u = snap.data() as UserProfile;
        const current = this.users.get(uid);
        const merged = this.mergeUserProfile(uid, u);
        if (!current || JSON.stringify(current) !== JSON.stringify(merged)) {
          this.notify();
        }
        return merged;
      }
    } catch (e: any) {
      console.warn('[Firestore] fetchUserFromFirestore error:', e?.message || e);
    }
    return null;
  }

  /**
   * Updates the cached copy of a profile without a Firestore write and without
   * a notify().
   *
   * Used by the throttled helper-location path in AuthContext: the caller has
   * already put the new position into React state, and the store subscription
   * rebuilds `user` from this map, so the cache has to agree — but the change
   * is not worth a network round trip or a render pass of its own. The next
   * real write (or any other notify) persists it.
   */
  public cacheUser(user: UserProfile) {
    this.users.set(user.uid, user);
  }

  /**
   * Writes only `helperLocation`. Location is the most frequent profile write,
   * and going through saveUser() for it re-sent the whole profile and ran its
   * helper-application / order-sync side effects every time.
   */
  public async saveHelperLocation(uid: string, helperLocation: UserProfile['helperLocation']) {
    const existing = this.users.get(uid);
    if (existing) this.users.set(uid, { ...existing, helperLocation });
    try {
      await setDoc(doc(db, 'users', uid), cleanForFirestore({ helperLocation }), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] saveHelperLocation note:', e?.message || e);
    }
  }

  public async saveCustomerLocation(uid: string, location: LocationData, areaId?: string) {
    const existing = this.users.get(uid);
    const areas = this.pricingSettings?.allowedDeliveryAreas || [];
    const hasCoords = typeof location?.lat === 'number' && typeof location?.lng === 'number';
    const resolvedAreaId = areas.length > 0 && hasCoords ? areaId : (areaId || existing?.areaId);
    const updated: Partial<UserProfile> = {
      defaultDeliveryLocation: location,
      areaId: resolvedAreaId,
      // Only store customer zone in assignedAreaIds for non-helper/non-admin users
      // so helpers browsing/ordering as customers never self-assign to extra zones.
      ...(!existing?.isHelper && existing?.role !== 'helper' && !existing?.isAdmin && existing?.role !== 'admin'
        ? {
            assignedAreaIds: resolvedAreaId
              ? Array.from(new Set([...(existing?.assignedAreaIds || []), resolvedAreaId]))
              : existing?.assignedAreaIds,
          }
        : {}),
    };
    if (existing) {
      this.users.set(uid, { ...existing, ...updated });
    }
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      const firestorePayload = cleanForFirestore({
        ...updated,
        ...(areas.length > 0 && hasCoords && !resolvedAreaId ? { areaId: null } : {}),
      });
      await setDoc(doc(db, 'users', uid), firestorePayload, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] saveCustomerLocation note:', e?.message || e);
    }
  }

  public async saveUser(user: UserProfile) {
    const existing = this.users.get(user.uid);
    const mergedUser: UserProfile = {
      ...(existing || {}),
      ...user,
      isAdmin: user.isAdmin !== undefined ? user.isAdmin : existing?.isAdmin,
      isSuperAdmin: user.isSuperAdmin !== undefined ? user.isSuperAdmin : existing?.isSuperAdmin,
      role: (user.isAdmin || existing?.isAdmin) ? 'admin' : (user.role || existing?.role || 'customer'),
      coins: user.coins !== undefined ? user.coins : existing?.coins,
      totalEarnedCoins: user.totalEarnedCoins !== undefined ? user.totalEarnedCoins : existing?.totalEarnedCoins,
    };
    this.users.set(user.uid, mergedUser);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'users', user.uid), cleanForFirestore(mergedUser), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] saveUser note (stored locally):', e?.message || e);
    }

    // If user is a helper or has an application, sync application legalName, userName & whatsapp and orders
    let helperApp = Array.from(this.helperApplications.values()).find((a) => a.userId === user.uid);
    if (!helperApp) {
      try {
        const appSnap = await getDocs(query(collection(db, 'helperApplications'), where('userId', '==', user.uid)));
        if (!appSnap.empty) {
          helperApp = appSnap.docs[0].data() as HelperApplication;
          this.helperApplications.set(helperApp.id || appSnap.docs[0].id, helperApp);
        }
      } catch (_) { }
    }
    if (helperApp) {
      let appChanged = false;
      const updatedApp = { ...helperApp };
      if (mergedUser.displayName && mergedUser.displayName !== '?' && helperApp.legalName !== mergedUser.displayName) {
        updatedApp.legalName = mergedUser.displayName;
        appChanged = true;
      }
      if (mergedUser.displayName && mergedUser.displayName !== '?' && helperApp.userName !== mergedUser.displayName) {
        updatedApp.userName = mergedUser.displayName;
        appChanged = true;
      }
      const newPhone = mergedUser.alternativePhone || mergedUser.phoneNumber;
      if (newPhone && helperApp.whatsapp !== newPhone) {
        updatedApp.whatsapp = newPhone;
        appChanged = true;
      }
      if (appChanged) {
        this.helperApplications.set(helperApp.id, updatedApp);
        this.scheduleLocalStoreSave();
        this.notify();
        try {
          await setDoc(doc(db, 'helperApplications', helperApp.id), cleanForFirestore(updatedApp), { merge: true });
        } catch (_) { }
      }
    }

    if (mergedUser.isHelper || helperApp) {
      const helperName = mergedUser.displayName;
      const helperPhone = mergedUser.alternativePhone || mergedUser.phoneNumber;
      if (helperName || helperPhone) {
        this.syncHelperDataAcrossOrders(mergedUser.uid, helperName, helperPhone);
      }
    }
  }

  public async syncHelperDataAcrossOrders(helperId: string, newName?: string, newPhone?: string) {
    if (!helperId) return;
    const ordersToUpdate: Order[] = [];
    this.orders.forEach((o) => {
      if (o.helperId === helperId) {
        let changed = false;
        const updated = { ...o };
        if (newName && updated.helperName !== newName) {
          updated.helperName = newName;
          changed = true;
        }
        if (newPhone && updated.helperPhone !== newPhone) {
          updated.helperPhone = newPhone;
          changed = true;
        }
        if (changed) {
          this.orders.set(o.id, updated);
          ordersToUpdate.push(updated);
        }
      }
    });

    if (ordersToUpdate.length > 0) {
      this.scheduleLocalStoreSave();
      this.notify();
      try {
        // Only the two fields this changes — these are cached copies, and the
        // rest of each may be behind the server's.
        await Promise.all(
          ordersToUpdate.slice(0, 50).map((ord) =>
            updateDoc(doc(db, 'orders', ord.id), cleanForFirestore({ helperName: ord.helperName, helperPhone: ord.helperPhone }))
          )
        );
      } catch (err) {
        console.warn('[Firestore] syncHelperDataAcrossOrders note:', err);
      }
    }
  }

  public async blockUser(uid: string, isBlocked: boolean, reason?: string, adminName?: string) {
    const existing = this.users.get(uid);
    if (!existing) return;
    const updated: UserProfile = {
      ...existing,
      isBlocked,
      blockedReason: isBlocked ? reason || 'Blocked by administrator' : undefined,
      adminBlockNote: isBlocked ? reason || 'Blocked by administrator' : undefined,
      blockedAt: isBlocked ? new Date().toISOString() : undefined,
      blockedBy: isBlocked ? adminName || 'Admin' : undefined,
    };
    this.users.set(uid, updated);
    this.notify();
    try {
      await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] blockUser note (stored locally):', e?.message || e);
    }
  }

  public async blockShop(shopId: string, isBlocked: boolean, reason?: string, adminName?: string) {
    const existing = this.shops.get(shopId);
    if (!existing) return;
    const updated: Shop = {
      ...existing,
      isBlocked,
      status: isBlocked ? 'Rejected' : (existing.status === 'Rejected' ? 'Approved' : existing.status || 'Approved'),
      blockedReason: isBlocked ? reason || 'Blocked by administrator' : undefined,
      adminBlockNote: isBlocked ? reason || 'Blocked by administrator' : undefined,
      blockedAt: isBlocked ? new Date().toISOString() : undefined,
      blockedBy: isBlocked ? adminName || 'Admin' : undefined,
      canReceiveOrders: isBlocked ? false : (existing.canReceiveOrders !== undefined ? existing.canReceiveOrders : true),
      updatedAt: new Date().toISOString(),
    };
    this.shops.set(shopId, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'shops', shopId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] blockShop note (stored locally):', e?.message || e);
    }
  }

  public async deleteUser(uid: string) {
    this.users.delete(uid);
    this.wallets.delete(uid);
    this.walletTransactions.delete(uid);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'users', uid));
    } catch (e: any) {
      console.warn('[Firestore] deleteUser note (stored locally):', e?.message || e);
    }
  }

  public async updateUserLabels(uid: string, labels: string[]) {
    const existing = this.users.get(uid);
    if (!existing) return;
    const updated: UserProfile = {
      ...existing,
      labels,
    };
    this.users.set(uid, updated);
    this.notify();
    try {
      await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateUserLabels note (stored locally):', e?.message || e);
    }
  }

  public async setAdminRole(uid: string, isAdmin: boolean, fallbackUser?: UserProfile): Promise<UserProfile> {
    let existing = this.users.get(uid) || fallbackUser;
    if (!existing) {
      existing = (await this.fetchUserFromFirestore(uid)) || undefined;
    }
    if (!existing) {
      throw new Error(`User with UID ${uid} not found`);
    }
    const updated: UserProfile = {
      ...existing,
      isAdmin,
      isSuperAdmin: !isAdmin ? false : existing.isSuperAdmin,
      role: isAdmin ? 'admin' : (existing.isHelper ? 'helper' : 'customer'),
      lastActiveMode: isAdmin ? 'admin' : (existing.lastActiveMode === 'admin' ? 'customer' : existing.lastActiveMode),
    };
    this.users.set(uid, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    return updated;
  }

  public async setSuperAdminRole(uid: string, isSuperAdmin: boolean, fallbackUser?: UserProfile): Promise<UserProfile> {
    let existing = this.users.get(uid) || fallbackUser;
    if (!existing) {
      existing = (await this.fetchUserFromFirestore(uid)) || undefined;
    }
    if (!existing) {
      throw new Error(`User with UID ${uid} not found`);
    }
    const updated: UserProfile = {
      ...existing,
      isAdmin: isSuperAdmin ? true : existing.isAdmin,
      isSuperAdmin,
      role: isSuperAdmin ? 'admin' : (existing.isAdmin ? 'admin' : (existing.isHelper ? 'helper' : 'customer')),
      lastActiveMode: isSuperAdmin ? 'admin' : existing.lastActiveMode,
    };
    this.users.set(uid, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    return updated;
  }

  public async convertUserRole(
    uid: string,
    targetRole: 'customer' | 'helper' | 'admin',
    targetAreaIds?: string[],
    serveAllAreas?: boolean,
    fallbackUser?: UserProfile
  ): Promise<UserProfile> {
    let existing = this.users.get(uid) || fallbackUser;
    if (!existing) {
      existing = (await this.fetchUserFromFirestore(uid)) || undefined;
    }
    if (!existing) {
      throw new Error(`User with UID ${uid} not found`);
    }

    const isTargetAdmin = targetRole === 'admin';
    const isTargetHelper = targetRole === 'helper';
    const isTargetCustomer = targetRole === 'customer';

    const updated: UserProfile = {
      ...existing,
      isAdmin: isTargetAdmin,
      isSuperAdmin: isTargetAdmin ? existing.isSuperAdmin : false,
      isHelper: isTargetHelper,
      role: targetRole,
      lastActiveMode: targetRole,
      assignedAreaIds: targetAreaIds !== undefined ? targetAreaIds : (isTargetCustomer ? [] : (existing.assignedAreaIds || [])),
      serveAllAreas: serveAllAreas !== undefined ? serveAllAreas : (isTargetCustomer ? false : (existing.serveAllAreas || false)),
    };

    if (isTargetHelper && !updated.helperType) {
      updated.helperType = 'dedicated';
    }

    this.users.set(uid, updated);
    this.scheduleLocalStoreSave();

    // Sync allowedDeliveryAreas in pricingSettings
    const areas = this.pricingSettings.allowedDeliveryAreas || [];
    let areasChanged = false;
    const finalAreaIds = updated.assignedAreaIds || [];
    const isGlobal = updated.serveAllAreas === true;

    const updatedAreas = areas.map((area) => {
      const nextArea = { ...area };
      let admins = nextArea.assignedAdminIds || [];
      let helpers = nextArea.assignedHelperIds || [];

      // Admin sync
      if (!isTargetAdmin) {
        if (admins.includes(uid)) {
          admins = admins.filter((id) => id !== uid);
          areasChanged = true;
        }
      } else {
        const shouldHaveAdmin = !isGlobal && finalAreaIds.includes(area.id);
        if (shouldHaveAdmin && !admins.includes(uid)) {
          admins = [...admins, uid];
          areasChanged = true;
        } else if (!shouldHaveAdmin && admins.includes(uid)) {
          admins = admins.filter((id) => id !== uid);
          areasChanged = true;
        }
      }

      // Helper sync
      if (!isTargetHelper) {
        if (helpers.includes(uid)) {
          helpers = helpers.filter((id) => id !== uid);
          areasChanged = true;
        }
      } else {
        const shouldHaveHelper = !isGlobal && finalAreaIds.includes(area.id);
        if (shouldHaveHelper && !helpers.includes(uid)) {
          helpers = [...helpers, uid];
          areasChanged = true;
        } else if (!shouldHaveHelper && helpers.includes(uid)) {
          helpers = helpers.filter((id) => id !== uid);
          areasChanged = true;
        }
      }

      nextArea.assignedAdminIds = admins;
      nextArea.assignedHelperIds = helpers;
      return nextArea;
    });

    if (areasChanged) {
      this.pricingSettings.allowedDeliveryAreas = updatedAreas;
      await this.savePricingSettings({
        ...this.pricingSettings,
        allowedDeliveryAreas: updatedAreas,
      });
    }

    this.notify();
    await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    return updated;
  }


  public async getOrder(orderId: string): Promise<Order | undefined> {
    const result = await this.fetchOrder(orderId, 2);
    return result.state === 'found' ? result.order : undefined;
  }

  /**
   * The cached order, or failing that the server's — telling "it does not
   * exist" apart from "couldn't ask".
   *
   * getOrder() answers undefined for both, and screens took that to mean the
   * order was gone: a helper opening an order from a notification got "order
   * not found" whenever the read happened to fail — most often because it ran
   * during the reconnect the same tap had just set off (whenNetworkReady).
   */
  public async fetchOrder(orderId: string, attempts = 3): Promise<OrderFetchResult> {
    if (!orderId) return { state: 'missing' };
    for (let attempt = 0; attempt < attempts; attempt++) {
      const existing = this.orders.get(orderId);
      if (existing) return { state: 'found', order: existing };
      await this.whenNetworkReady();
      try {
        // Rejects, rather than reporting "doesn't exist", while offline.
        const snap = await getDoc(doc(db, 'orders', orderId));
        if (!snap.exists()) return { state: 'missing' };
        const order = this.resolveOrderLocations(snap.data() as Order);
        this.orders.set(orderId, order);
        this.notify();
        return { state: 'found', order };
      } catch (e: any) {
        console.warn('[Firestore] fetchOrder note:', e?.message || e);
        if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
      }
    }
    return { state: 'unreachable' };
  }

  /** Whether the helper's pending-orders stream has reported the server's state yet. */
  public isPendingOrdersPrimed(): boolean {
    return this._pendingOrdersPrimed;
  }

  /**
   * Takes in an order delivered with a native alert (see OrderPayload.java),
   * so its popup can render before this device's own listener has caught up.
   * A copy the listener already delivered is kept unless the payload is newer.
   */
  public ingestOrder(order: Order) {
    if (!order?.id) return;
    const existing = this.orders.get(order.id);
    if (existing && (existing.updatedAt || '') > (order.updatedAt || '')) return;
    this.orders.set(order.id, this.resolveOrderLocations(order));
    this.notify();
  }

  /** As ingestOrder, for the shop orders delivered with a store's native alert. */
  public ingestShopOrders(shopOrders: ShopOrder[]) {
    let changed = false;
    shopOrders.forEach((so) => {
      if (!so?.id) return;
      const existing = this.shopOrders.get(so.id);
      if (existing && (existing.updatedAt || '') > (so.updatedAt || '')) return;
      this.shopOrders.set(so.id, so);
      changed = true;
    });
    if (changed) this.notify();
  }

  /**
   * Accepts a pending order for a helper — atomically.
   *
   * The old accept read the order from this device's cache and wrote the whole
   * document back, so two helpers tapping Accept within the same second both
   * "won": each saw PENDING locally, each wrote itself in, and the last write
   * silently replaced the first helper, who was left holding an order that was
   * no longer theirs. The transaction re-reads the server copy and only claims
   * it if it is still open; Firestore retries it if anyone writes in between.
   *
   * The usual side effects (customer notification, shop-order reassignment)
   * then run against the pre-claim document, so they fire even if our own
   * listener has already delivered the claim.
   *
   * On a bad connection the SDK gives each request 15 s and retries the whole
   * transaction up to five times, so a claim can take a minute. Two things keep
   * that from misreporting: a retry that finds this very claim already
   * committed (the reply was lost, not the write) counts as accepted rather than
   * "taken", and so does a final error when the server turns out to hold it.
   * Every run is timed phase by phase into acceptLog/{orderId} — see logAccept.
   */
  public async claimOrderForHelper(
    orderId: string,
    helper: Pick<UserProfile, 'uid' | 'displayName' | 'alternativePhone'>,
    note: string
  ): Promise<'accepted' | 'taken'> {
    const ref = doc(db, 'orders', orderId);
    const startedMs = Date.now();
    const now = new Date(startedMs).toISOString();
    const historyEntry = {
      id: `sh-${startedMs}`,
      status: 'ACCEPTED' as const,
      timestamp: now,
      actor: `${getCachedHelperLabel()} (${helper.displayName})`,
      note,
    };
    const claim = (o: Order): Order => ({
      ...o,
      status: 'ACCEPTED',
      helperId: helper.uid,
      helperName: helper.displayName,
      helperPhone: helper.alternativePhone,
      acceptedAt: now,
      statusHistory: [...(o.statusHistory || []), historyEntry],
    });
    // `now` is unique to this run, so a server copy carrying it is this run's
    // own commit — not an order the helper took some other time.
    const isThisClaim = (o: Order) => o.helperId === helper.uid && o.acceptedAt === now;
    // The order as it was before a commit whose reply never arrived.
    const unclaimed = (o: Order): Order => ({
      ...o,
      status: 'PENDING',
      helperId: undefined,
      helperName: undefined,
      helperPhone: undefined,
      acceptedAt: undefined,
      statusHistory: (o.statusHistory || []).filter((h) => h.id !== historyEntry.id),
    });

    const timing: AcceptTiming = { startedMs, note, attempts: 0, attemptMs: [] };
    const mark = () => Date.now() - startedMs;

    await this.whenNetworkReady();
    timing.networkReadyMs = mark();
    // Every request waits for the sign-in token, and one that expired while
    // the phone slept is refreshed over the network first. Fetched here so its
    // share of the wait shows up on its own.
    try {
      await auth.currentUser?.getIdToken();
    } catch {
      /* the transaction will report it */
    }
    timing.authMs = mark();

    type Claimed =
      | { kind: 'claimed'; before: Order }
      | { kind: 'landed'; before: Order }
      | { kind: 'mine'; current: Order }
      | { kind: 'taken'; current: Order | null };
    let result: Claimed;
    try {
      result = await runTransaction(db, async (tx): Promise<Claimed> => {
        const attemptStart = Date.now();
        timing.attempts++;
        const snap = await tx.get(ref);
        timing.attemptMs.push(Date.now() - attemptStart);
        if (!snap.exists()) return { kind: 'taken', current: null };
        const current = snap.data() as Order;
        if (isThisClaim(current)) return { kind: 'landed', before: unclaimed(current) };
        if (!isOrderOpen(current)) {
          return { kind: current.helperId === helper.uid ? 'mine' : 'taken', current };
        }
        tx.set(ref, cleanForFirestore({ ...claim(current), updatedAt: now }), { merge: true });
        // The customer's "accepted" notice goes out in the same commit — see
        // customerStatusNotification. Rebuilt identically below from `now`.
        const statusNotif = this.customerStatusNotification(current, claim(current), now);
        if (statusNotif) tx.set(doc(db, 'notifications', statusNotif.id), cleanForFirestore(statusNotif));
        return { kind: 'claimed', before: current };
      });
    } catch (e: any) {
      timing.error = String(e?.code || e?.message || e);
      // The write may have landed and only its reply been lost. Asked with a
      // deadline: on the same dead connection the answer may never come, and
      // the helper must not be left waiting on it.
      const server = await Promise.race([
        this.getOrderFromServer(orderId).catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000)),
      ]);
      if (!server || !isThisClaim(server)) {
        timing.outcome = 'failed';
        timing.totalMs = mark();
        this.logAccept(orderId, helper.uid, timing);
        throw e;
      }
      result = { kind: 'landed', before: unclaimed(server) };
    }
    timing.committedMs = mark();

    if (result.kind === 'taken' || result.kind === 'mine') {
      // Make the cache agree with the server at once, so every list and popup
      // on this device drops it without waiting for the listener.
      if (result.current) {
        this.orders.set(orderId, this.resolveOrderLocations(result.current));
        this.notify();
      } else if (this.orders.delete(orderId)) {
        this.notify();
      }
      timing.outcome = result.kind;
      timing.totalMs = mark();
      this.logAccept(orderId, helper.uid, timing);
      // Already this helper's from an earlier accept: nothing to announce again.
      return result.kind === 'mine' ? 'accepted' : 'taken';
    }

    const { before } = result;
    const claimed: Order = { ...claim(before), updatedAt: now };
    this.orders.set(orderId, this.resolveOrderLocations(claimed));
    this.notify();
    timing.outcome = result.kind;
    // The order is this helper's from here on, whatever becomes of the
    // notifications below — a failure there must not read as a failed accept.
    try {
      // 'claimed' and 'landed' alike: the commit was this run's transaction,
      // and that wrote the notice. Same inputs and `now`, so the same document.
      const committedStatusNotif = this.customerStatusNotification(before, claim(before), now);
      await this.runOrderSideEffects(orderId, before, claimed, committedStatusNotif);
    } catch (e: any) {
      console.warn('[Firestore] claimOrderForHelper side effects note:', e?.message || e);
    }
    timing.totalMs = mark();
    this.logAccept(orderId, helper.uid, timing);
    return 'accepted';
  }

  /**
   * Where the time of one accept went, in ms from the tap's claim starting:
   * network ready → sign-in token → transaction (per attempt: the read) →
   * committed → side effects queued. Logged to the console and saved to
   * acceptLog/{orderId}, together with the server's clock at the time, so the
   * other devices' receipts (noteAcceptSeen) can be compared without skew.
   * Never awaited, and a failure to save is ignored.
   */
  private logAccept(orderId: string, uid: string, timing: AcceptTiming) {
    const line =
      `[accept] #${orderId} ${timing.outcome} in ${timing.totalMs}ms — network ${timing.networkReadyMs}ms, ` +
      `token ${timing.authMs}ms, committed ${timing.committedMs ?? '-'}ms, ` +
      `${timing.attempts} attempt(s) [${timing.attemptMs.join(', ')}]${timing.error ? `, error ${timing.error}` : ''}`;
    if (timing.outcome === 'failed' || (timing.totalMs || 0) > 5000) console.warn(line);
    else console.info(line);
    // cleanForFirestore goes through JSON, which would destroy the timestamp
    // sentinel — so it is added afterwards.
    const entry = {
      ...cleanForFirestore({ uid, ...timing, startedAt: new Date(timing.startedMs).toISOString() }),
      loggedAt: serverTimestamp(),
    };
    setDoc(doc(db, 'acceptLog', orderId), { claims: { [`${uid}_${timing.startedMs}`]: entry } }, { merge: true }).catch(() => { });
  }

  /**
   * Records when this device first showed an order as accepted, for the
   * accept-latency log (see logAccept). Only a change seen live counts — an
   * order that was open here and now has a helper — and only for a recent
   * accept, so loading old orders writes nothing.
   */
  private noteAcceptSeen(previous: Order | undefined, incoming: Order, role: string) {
    if (!previous || !isOrderOpen(previous) || isOrderOpen(incoming) || !incoming.helperId || !incoming.acceptedAt) return;
    const sinceAccept = Date.now() - Date.parse(incoming.acceptedAt);
    if (!(sinceAccept >= 0 && sinceAccept < 10 * 60 * 1000)) return;
    const who = `${role}_${this.currentUserId || 'anon'}`;
    console.info(`[accept] #${incoming.id} shown as accepted on this ${role} device ${sinceAccept}ms after the tap`);
    setDoc(
      doc(db, 'acceptLog', incoming.id),
      { seen: { [who]: { sinceAcceptMs: sinceAccept, at: serverTimestamp() } } },
      { merge: true }
    ).catch(() => { });
  }

  /**
   * Re-reads one order from the server into the cache (missing → removed).
   * Rejects when the server can't be reached, so callers can tell "gone" from
   * "couldn't check".
   */
  public async getOrderFromServer(orderId: string): Promise<Order | undefined> {
    await this.whenNetworkReady();
    const snap = await getDocFromServer(doc(db, 'orders', orderId));
    if (!snap.exists()) {
      if (this.orders.delete(orderId)) this.notify();
      return undefined;
    }
    const order = this.resolveOrderLocations(snap.data() as Order);
    this.orders.set(orderId, order);
    this.notify();
    return order;
  }

  /**
   * Admin: search orders on the server by ID, customer phone, customer name, etc.
   * Ensures that searching on the admin panel finds orders even if they were created outside
   * the currently loaded date range.
   */
  public async searchAdminOrdersFromServer(searchTerm: string): Promise<Order[]> {
    const raw = searchTerm.trim();
    const cleanId = raw.replace(/^#/, '');
    if (!cleanId) return [];
    await this.whenNetworkReady();
    const ordersCol = collection(db, 'orders');
    const matched = new Map<string, Order>();

    const addDocs = (snapDocs: QueryDocumentSnapshot<DocumentData>[]) => {
      snapDocs.forEach((d) => {
        const o = this.resolveOrderLocations(d.data() as Order);
        if (o) {
          const id = o.id || d.id;
          matched.set(id, o);
          this.orders.set(id, o);
        }
      });
    };

    // 1. Direct document ID lookup
    try {
      const snapDoc = await getDocFromServer(doc(db, 'orders', cleanId));
      if (snapDoc.exists()) {
        const o = this.resolveOrderLocations(snapDoc.data() as Order);
        if (o) {
          const id = o.id || snapDoc.id;
          matched.set(id, o);
          this.orders.set(id, o);
        }
      }
    } catch { }

    // 2. Exact or normalized phone lookup
    const digitsOnly = raw.replace(/\D/g, '');
    const phoneCandidates = Array.from(new Set([
      raw,
      cleanId,
      digitsOnly,
      digitsOnly.length === 10 ? `0${digitsOnly}` : digitsOnly,
      `+88${digitsOnly.startsWith('88') ? digitsOnly.slice(2) : digitsOnly}`,
      digitsOnly.startsWith('88') ? digitsOnly.slice(2) : digitsOnly,
    ])).filter((p) => p && p.length >= 6);

    for (const phone of phoneCandidates) {
      try {
        const [snap1, snap2] = await Promise.all([
          getDocs(query(ordersCol, where('customerPhone', '==', phone), limit(25))),
          getDocs(query(ordersCol, where('alternativePhone', '==', phone), limit(25))),
        ]);
        addDocs(snap1.docs);
        addDocs(snap2.docs);
      } catch { }
    }

    // 3. Customer name search
    try {
      const snapName = await getDocs(query(ordersCol, where('customerName', '==', raw), limit(25)));
      addDocs(snapName.docs);
    } catch { }

    if (matched.size > 0) {
      this.notify();
    }
    return Array.from(matched.values());
  }

  /**
   * Fetches customer or helper orders from server for details and history modals
   */
  public async fetchOrdersForUser(userId: string, role?: 'customer' | 'helper' | 'both'): Promise<Order[]> {
    if (!userId || !db) return [];
    await this.whenNetworkReady();
    const ordersCol = collection(db, 'orders');
    const matched = new Map<string, Order>();
    try {
      if (role !== 'helper') {
        const snap = await getDocs(query(ordersCol, where('customerId', '==', userId), limit(100)));
        snap.docs.forEach((d) => {
          const o = this.resolveOrderLocations(d.data() as Order);
          if (o) {
            const id = o.id || d.id;
            this.orders.set(id, o);
            matched.set(id, o);
          }
        });
      }
      if (role !== 'customer') {
        const snap = await getDocs(query(ordersCol, where('helperId', '==', userId), limit(100)));
        snap.docs.forEach((d) => {
          const o = this.resolveOrderLocations(d.data() as Order);
          if (o) {
            const id = o.id || d.id;
            this.orders.set(id, o);
            matched.set(id, o);
          }
        });
      }
      if (matched.size > 0) {
        this.notify();
      }
    } catch (e: any) {
      console.warn('[Firestore] fetchOrdersForUser note:', e?.message || e);
    }
    return Array.from(matched.values());
  }

  /**
   * Whether `customerId` has no order other than `orderId`. Answered from this
   * device's copy when it already holds one, else by one read (limit 2).
   * null when the server can't say quickly — the flag is then left unset and
   * helpers fall back to what they can see.
   */
  private async _isCustomersFirstOrder(customerId: string, orderId: string): Promise<boolean | null> {
    if (!customerId) return null;
    if (Array.from(this.orders.values()).some((o) => o.customerId === customerId && o.id !== orderId)) return false;
    try {
      const read = getDocs(query(collection(db, 'orders'), where('customerId', '==', customerId), limit(2)));
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500));
      const snap = await Promise.race([read, timeout]);
      if (!snap) return null;
      return !snap.docs.some((d) => d.id !== orderId);
    } catch {
      return null;
    }
  }

  public async addOrder(order: Order) {
    if (!order.orderPlatform || !order.clientOs) {
      const detected = detectClientOrderContext();
      order = {
        ...order,
        orderPlatform: order.orderPlatform || detected.orderPlatform,
        clientOs: order.clientOs || detected.clientOs,
      };
    }

    const customer = this.users.get(order.customerId);
    const isBlockedCustomer = Boolean(
      customer?.isBlocked ||
      (typeof window !== 'undefined' && localStorage.getItem('jamanot_active_user_blocked') === 'true') ||
      order.isBlockedUserOrder
    );

    if (isBlockedCustomer) {
      const blockedOrder: Order = {
        ...order,
        isBlockedUserOrder: true,
      };

      // 1. Store in local memory so UI immediately displays it
      this.orders.set(blockedOrder.id, blockedOrder);

      // 2. Persist to localStorage (never sent to server)
      if (typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('jamanot_blocked_user_orders');
          const existingList: [string, Order][] = raw ? JSON.parse(raw) : [];
          const filtered = existingList.filter(([id]) => id !== blockedOrder.id);
          filtered.push([blockedOrder.id, blockedOrder]);
          localStorage.setItem('jamanot_blocked_user_orders', JSON.stringify(filtered));
        } catch (err) {
          console.warn('[LocalStorage] Error persisting blocked order:', err);
        }
      }

      this.scheduleLocalStoreSave();
      this.notify();
      return;
    }

    // Whether this is the customer's first order, decided once here and saved
    // on the order. Helpers used to work it out from the newest 150 orders on
    // the whole platform, which every helper listened to only for this — 150
    // reads per helper session start (see the helper branch of
    // initListenersForRole).
    if (order.isFirstOrder === undefined) {
      const first = await this._isCustomersFirstOrder(order.customerId, order.id);
      if (first !== null) order = { ...order, isFirstOrder: first };
    }

    // Attach pending referral referrer if present and not already set
    if (!order.referredBy && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('jamanot_pending_referral');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.referrerId && parsed.referrerId !== order.customerId) {
            order = { ...order, referredBy: parsed.referrerId };
          }
        }
      } catch (e) {
        // ignore
      }
    }

    // Tag matching service zones on the order (prefer delivery location — customer's zone;
    // fall back to pickup location only if delivery location does not match any zone).
    if (this.pricingSettings.allowedDeliveryAreas && this.pricingSettings.allowedDeliveryAreas.length > 0) {
      const areas = this.pricingSettings.allowedDeliveryAreas;
      const deliveryAreas = order.deliveryLocation?.lat && order.deliveryLocation?.lng
        ? getAreasForPoint({ lat: order.deliveryLocation.lat, lng: order.deliveryLocation.lng }, areas)
        : [];
      const matchedAreas = deliveryAreas.length > 0
        ? deliveryAreas
        : getAreasForOrder(order, areas);
      if (matchedAreas.length > 0) {
        order = {
          ...order,
          areaId: order.areaId || matchedAreas[0].id,
          areaName: order.areaName || matchedAreas[0].name,
          areaIds: Array.from(new Set([...(order.areaIds || []), ...matchedAreas.map((a) => a.id)])),
        };
      }
    }

    // 1. Temporarily place in local memory
    this.orders.set(order.id, order);
    this.notify();

    const isScheduledOrder = order.status === 'SCHEDULED' || order.isScheduled === true;
    const announcement = !isScheduledOrder
      ? this.newOrderAnnouncement(order, `notif-${new Date(order.createdAt).getTime()}-new-${order.id}`)
      : null;
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'orders', order.id), cleanForFirestore(order));
      if (announcement) {
        batch.set(doc(db, 'notifications', announcement.id), cleanForFirestore(announcement));
      }
      await batch.commit();
      trackMetaPurchase(order);
    } catch (e: any) {
      // Rollback local memory so app state matches server truth
      this.orders.delete(order.id);
      this.notify();
      console.error('[Firestore] addOrder failed to persist to Firestore:', e?.message || e);
      throw e;
    }
  }

  /**
   * Activates a scheduled order when its scheduled time arrives, updating its status to PENDING
   * and alerting helpers.
   */
  public async activateScheduledOrder(orderId: string) {
    const existing = this.orders.get(orderId);
    if (!existing) return;
    if (existing.status !== 'SCHEDULED' || existing.isDeleted || this._deletedOrderIds.has(orderId)) {
      if (existing.isScheduled) {
        this.updateOrder(orderId, (o) => ({ ...o, isScheduled: false }));
      }
      return;
    }

    const hadDeliveredOrCanceled = (existing.statusHistory || []).some(
      (sh) => sh.status === 'DELIVERED' || sh.status === 'CANCELED' || (sh.status as string) === 'CANCELLED'
    );
    if (hadDeliveredOrCanceled) {
      this.updateOrder(orderId, (o) => ({ ...o, isScheduled: false }));
      return;
    }

    const now = new Date().toISOString();
    const updated: Order = {
      ...existing,
      status: 'PENDING',
      isScheduled: false,
      createdAt: now,
      updatedAt: now,
      statusHistory: [
        ...(existing.statusHistory || []),
        {
          id: `sh-scheduled-dispatched-${Date.now()}`,
          status: 'PENDING',
          timestamp: now,
          actor: 'System',
          note: 'নির্ধারিত সময় হওয়ায় শিডিউল করা অর্ডারটি স্বয়ংক্রিয়ভাবে সার্ভারে সক্রিয় হয়েছে',
        },
      ],
    };

    this.orders.set(orderId, updated);
    this.notify();

    const announcement = this.newOrderAnnouncement(updated, `notif-${new Date(now).getTime()}-new-${orderId}`);
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'orders', orderId), cleanForFirestore(updated), { merge: true });
      batch.set(doc(db, 'notifications', announcement.id), cleanForFirestore(announcement));
      await batch.commit();
    } catch (e: any) {
      console.error('[Firestore] activateScheduledOrder failed:', e?.message || e);
      throw e;
    }
  }

  /**
   * The new-order broadcast for an order, addressed to the helper group the
   * receiver rule picks. `id` must be derived from the order (and, for a
   * reopen, the moment it reopened) so a retry rewrites the same document
   * instead of announcing twice.
   */
  private newOrderAnnouncement(order: Order, id: string): AppNotification {
    const rule = this.pricingSettings.orderReceiverRule || 'commuter_first';
    const targetGroup =
      rule === 'dedicated_first'
        ? 'all-dedicated-helpers'
        : rule === 'both_simultaneous'
          ? 'all-helpers'
          : 'all-commuter-helpers';
    const itemDesc = (order.items || []).map((i) => i.name).join(', ') || order.title;
    return {
      id: canonicalNotifId(id, order.createdAt),
      userId: targetGroup,
      title: `নতুন সার্ভিস রিকোয়েস্ট: ${order.title}`,
      body: `বিবরণ: ${itemDesc} (${order.pickupLocation?.address ? 'পিকআপ: ' + order.pickupLocation.address + ' | ' : ''}ডেলিভারি: ${order.deliveryLocation?.address || ''})`,
      orderId: order.id,
      areaId: order.areaId,
      areaIds: order.areaIds,
      read: false,
      createdAt: new Date().toISOString(),
      targetRole: 'helper',
      type: 'new_order',
    };
  }

  public async deleteOrder(orderId: string) {
    // 1. Mark as permanently deleted in memory and localStorage
    this._deletedOrderIds.add(orderId);
    try {
      if (typeof localStorage !== 'undefined') {
        const ids = Array.from(this._deletedOrderIds);
        localStorage.setItem('jamanot_deleted_order_ids', JSON.stringify(ids.slice(-500)));
      }
    } catch (_) {}

    // 2. Remove from active cache and invalidate range caches
    this.orders.delete(orderId);
    this._rangeReads.clear();
    this.scheduleLocalStoreSave();
    this.notify();

    // 3. Mark in Firestore as deleted/cancelled and delete document
    try {
      await this.cancelShopOrdersForOrder(orderId);
      await updateDoc(doc(db, 'orders', orderId), {
        isDeleted: true,
        status: 'CANCELED',
        isScheduled: false,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
      await deleteDoc(doc(db, 'orders', orderId));

      // Remove related notifications
      getDocs(query(collection(db, 'notifications'), where('orderId', '==', orderId)))
        .then((snap) => {
          snap.forEach((d) => deleteDoc(d.ref).catch(() => {}));
        })
        .catch(() => {});
    } catch (e: any) {
      console.warn('[Firestore] deleteOrder note:', e?.message || e);
    }
  }

  /**
   * Subscribes to order changes that were refused: `conflict` when the order
   * had moved on since this device last saw it, `missing` when it no longer
   * exists. The screen has already been put back to the server's version; this
   * is for telling the user why their tap did nothing.
   */
  public onOrderWriteIssue(listener: (issue: 'conflict' | 'missing', orderId: string) => void): () => void {
    this._orderWriteIssueListeners.add(listener);
    return () => {
      this._orderWriteIssueListeners.delete(listener);
    };
  }

  /**
   * Changes an order: `updater` receives the current order and returns the
   * new one.
   *
   * The change is shown on this device at once, then committed in a
   * transaction that runs `updater` again on the server's copy and writes only
   * the fields it changed (see changedFields). So an edit made from a copy that
   * has fallen behind can no longer undo what happened in between — a customer
   * editing an order a helper accepted a moment ago changes the details, not
   * the status and the helper. `updater` must therefore be a pure function of
   * its argument; it runs more than once.
   *
   * A change of status or helper made from a copy that was behind on exactly
   * that is refused instead (isStaleOrderAction) and reported through
   * onOrderWriteIssue.
   *
   * Without a connection the transaction cannot run, and the changed fields
   * are queued for the SDK to send on reconnect, as before.
   */
  public async updateOrder(orderId: string, updater: (order: Order) => Order): Promise<OrderWriteOutcome> {
    const cached = this.orders.get(orderId);
    let optimistic: Order | undefined;
    if (cached?.isBlockedUserOrder) {
      optimistic = { ...this.withDeliveryFlags(cached, updater(cached)), updatedAt: new Date().toISOString() };
      this.orders.set(orderId, optimistic);
      if (typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('jamanot_blocked_user_orders');
          const existingList: [string, Order][] = raw ? JSON.parse(raw) : [];
          const filtered = existingList.filter(([id]) => id !== orderId);
          filtered.push([orderId, optimistic]);
          localStorage.setItem('jamanot_blocked_user_orders', JSON.stringify(filtered));
        } catch (err) {
          console.warn('[LocalStorage] update blocked order error:', err);
        }
      }
      this.scheduleLocalStoreSave();
      this.notify();
      return 'saved';
    }
    if (cached) {
      optimistic = { ...this.withDeliveryFlags(cached, updater(cached)), updatedAt: new Date().toISOString() };
      this.orders.set(orderId, optimistic);
      this.notify();
    }

    // One at a time per order: a second change must find the first one on the
    // server, or its own baseline would look stale.
    const previous = this._orderWrites.get(orderId) ?? Promise.resolve();
    const run: Promise<OrderWriteOutcome> = previous
      .catch(() => { })
      .then(() => this.commitOrderUpdate(orderId, updater, cached, optimistic, () => this._orderWrites.get(orderId) === run));
    this._orderWrites.set(orderId, run);
    run.catch(() => { }).finally(() => {
      if (this._orderWrites.get(orderId) === run) this._orderWrites.delete(orderId);
    });
    return run;
  }

  /**
   * @param cached the order as this device held it before the change
   * @param optimistic `cached` with the change applied, already on screen
   * @param isLatest false once a later change to the same order is waiting
   *   behind this one — its optimistic copy is on screen and must stay there
   */
  private async commitOrderUpdate(
    orderId: string,
    updater: (order: Order) => Order,
    cached: Order | undefined,
    optimistic: Order | undefined,
    isLatest: () => boolean
  ): Promise<OrderWriteOutcome> {
    const ref = doc(db, 'orders', orderId);
    const now = new Date().toISOString();
    type Commit =
      | { kind: 'saved'; before: Order; after: Order; statusNotif: AppNotification | null }
      | { kind: 'unchanged' | 'conflict'; before: Order }
      | { kind: 'missing' };

    let commit: Commit | null = null;
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        await this.whenNetworkReady();
        // A change to this order queued while offline goes first, if it can
        // be sent now: until it has landed, the server's copy is behind this
        // device's, and that must not be mistaken for the reverse.
        const queued = this._queuedOrderWrites.get(orderId);
        if (queued) await Promise.race([queued, new Promise((resolve) => setTimeout(resolve, 4000))]);
        commit = await runTransaction(db, async (tx): Promise<Commit> => {
          const snap = await tx.get(ref);
          if (!snap.exists()) return { kind: 'missing' };
          const stored = snap.data() as Order;
          // An order left PENDING with a helper on it (see the self-healing in
          // resolveOrderLocations) is read as accepted, as every screen
          // already shows it, and is put right by this write.
          const before: Order = stored.helperId && stored.status === 'PENDING' ? { ...stored, status: 'ACCEPTED' } : stored;
          let after: Order;
          try {
            after = this.withDeliveryFlags(before, updater(before));
          } catch (_) {
            // The server's copy lacks what this action builds on.
            return { kind: 'conflict', before };
          }
          if (this.isStaleOrderAction(cached, optimistic, before, after)) return { kind: 'conflict', before };
          const patch = changedFields(stored, after);
          if (Object.keys(patch).length === 0) return { kind: 'unchanged', before };
          tx.update(ref, { ...patch, updatedAt: now });
          // Committed with the change — see customerStatusNotification.
          const statusNotif = this.customerStatusNotification(before, after, now);
          if (statusNotif) tx.set(doc(db, 'notifications', statusNotif.id), cleanForFirestore(statusNotif));
          return { kind: 'saved', before, after: { ...after, updatedAt: now }, statusNotif };
        });
      } catch (e: any) {
        console.warn('[Firestore] updateOrder: server not reached, queueing the change:', e?.message || e);
      }
    }

    if (commit?.kind === 'missing') {
      if (this.orders.delete(orderId)) this.notify();
      this._orderWriteIssueListeners.forEach((l) => l('missing', orderId));
      return 'missing';
    }
    if (commit?.kind === 'conflict' || commit?.kind === 'unchanged') {
      if (isLatest()) {
        this.orders.set(orderId, this.resolveOrderLocations(commit.before));
        this.notify();
      }
      if (commit.kind === 'conflict') this._orderWriteIssueListeners.forEach((l) => l('conflict', orderId));
      return commit.kind;
    }

    let before: Order;
    let after: Order;
    let committedStatusNotif: AppNotification | null | undefined;
    if (commit?.kind === 'saved') {
      ({ before, after } = commit);
      committedStatusNotif = commit.statusNotif;
      if (isLatest()) this.orders.set(orderId, this.resolveOrderLocations(after));
    } else {
      if (!cached || !optimistic) return 'failed';
      before = cached;
      after = optimistic;
      const patch = changedFields(before, after);
      // Appended rather than replaced: this device's copy of a history may be
      // missing entries others have added since.
      (['statusHistory', 'editHistory'] as const).forEach((key) => {
        const was: unknown[] = before[key] || [];
        const is: unknown[] = after[key] || [];
        if (key in patch && is.length > was.length && JSON.stringify(is.slice(0, was.length)) === JSON.stringify(was)) {
          patch[key] = arrayUnion(...cleanForFirestore(is.slice(was.length)));
        }
      });
      // Not awaited: offline, the SDK holds the write and sends it on reconnect.
      const earlier = this._queuedOrderWrites.get(orderId) ?? Promise.resolve();
      const sent: Promise<void> = Promise.all([
        earlier,
        updateDoc(ref, patch).catch((e) => console.warn('[Firestore] updateOrder queued write note:', e?.message || e)),
      ]).then(() => {
        if (this._queuedOrderWrites.get(orderId) === sent) this._queuedOrderWrites.delete(orderId);
      });
      this._queuedOrderWrites.set(orderId, sent);
    }

    try {
      await this.runOrderSideEffects(orderId, before, after, committedStatusNotif);
    } catch (e: any) {
      console.warn('[Firestore] updateOrder side effects note:', e?.message || e);
    }
    this.notify();
    return commit ? 'saved' : 'queued';
  }

  /**
   * Marks, on the change that delivers an order, the coin movements that go
   * with it. They are part of that same write so that the order is never seen
   * DELIVERED without them: the customer's own device deducts the coins itself
   * when it sees that (see the customer orders listener), and neither movement
   * can be repeated safely. runOrderSideEffects then moves the coins.
   */
  private withDeliveryFlags(existing: Order, updated: Order): Order {
    if (updated.status !== 'DELIVERED' || existing.status === 'DELIVERED' || !updated.customerId) return updated;
    const now = new Date().toISOString();
    const flagged = { ...updated };
    if ((flagged.isFreeDelivery || (flagged.coinsRedeemedForDelivery || 0) > 0) && !flagged.coinsDeductedForDelivery) {
      flagged.coinsDeductedForDelivery = true;
      flagged.coinsDeductedAt = now;
    }
    if (!flagged.coinsAwarded) {
      flagged.coinsAwarded = getCoinsForService(flagged.service, this.pricingSettings);
      flagged.coinsAwardedAt = now;
    }
    return flagged;
  }

  /**
   * Whether a change must be refused because the device making it had fallen
   * behind: `cached` is what it saw and `intended` what it meant to make of
   * that; `server` is what is true and `next` what the change makes of it.
   *
   * Only changes of status or helper are judged — anything else is merged
   * field by field and cannot do harm. A customer cancelling an order they
   * still see as PENDING, or a helper moving on an order that was cancelled or
   * given to someone else meanwhile, is acting on something that is no longer
   * so; they are shown the real state and can decide again. An admin's status
   * change is a deliberate override and goes through; only an assignment that
   * would replace a helper the admin had not seen yet is held back.
   */
  private isStaleOrderAction(cached: Order | undefined, intended: Order | undefined, server: Order, next: Order): boolean {
    const uid = this.currentUserId;
    const helperOf = (o: Order) => o.helperId || '';
    const asAdmin = Boolean(this._listenersRole?.startsWith('admin:')) || Boolean(uid && this.users.get(uid)?.isAdmin);

    // A helper, on an order that is someone else's by now.
    if (
      !asAdmin && uid && this._listenersRole === `helper:${uid}` &&
      server.customerId !== uid && helperOf(server) !== '' && helperOf(server) !== uid
    ) {
      return true;
    }

    if (!cached) return false;
    // Judged on what the user meant as well as on what it comes to: marking
    // an order delivered that already is, from a screen still showing it on
    // the way, changes nothing on the server but was a status change to them.
    const changesHelper =
      helperOf(next) !== helperOf(server) || Boolean(intended && helperOf(intended) !== helperOf(cached));
    const changesStatus = next.status !== server.status || Boolean(intended && intended.status !== cached.status);
    const staleHelper = helperOf(cached) !== helperOf(server);
    const staleStatus = cached.status !== server.status;
    if (asAdmin) return changesHelper && staleHelper;
    return (changesStatus || changesHelper) && (staleStatus || staleHelper);
  }

  /**
   * The customer's notice of a status change from `existing` to `updated`, or
   * null when the change has none.
   *
   * Built apart from runOrderSideEffects so the transaction that commits the
   * change can write it in the same commit: the notice can never exist without
   * the change, and it reaches the server — and so the push — with the change
   * instead of one round trip later. Measured in production (2026-10-12..18),
   * the separate write put the customer's "accepted" notice on the server
   * 4.9 s after the accept at the median, 2.5 s of it after the commit.
   *
   * `at` fixes the id, so every attempt of one transaction, and a retry that
   * finds its commit already landed, name the same document.
   */
  private customerStatusNotification(existing: Order, updated: Order, at: string): AppNotification | null {
    if (updated.status === existing.status || !updated.customerId) return null;

    let notifTitle = '';
    let notifBody = '';

    const helperLabel = getCachedHelperLabel();
    const bnPlain = bnHelper('');
    if (updated.status === 'ACCEPTED') {
      notifTitle = 'রিকোয়েস্ট একসেপ্ট করা হয়েছে!';
      notifBody = `${updated.helperName || bnPlain} আপনার অর্ডার #${updated.id} গ্রহণ করেছেন।`;
    } else if (updated.status === 'PURCHASED_EXECUTED') {
      notifTitle = `${helperLabel} Purchasing/Executing your task.`;
      notifBody = `${updated.helperName || helperLabel} is purchasing/executing your task right now. Please wait!`;
    } else if (updated.status === 'ON_THE_WAY') {
      notifTitle = `${bnPlain} আপনার পথে আছেন!`;
      notifBody = `${updated.helperName || bnPlain} ডেলিভারি দিতে রওনা হয়েছেন।`;
    } else if (updated.status === 'ARRIVED') {
      notifTitle = `${bnPlain} আপনার ঠিকানায় পৌঁছেছেন!`;
      notifBody = `আপনার বাসার সামনে ${bnPlain} উপস্থিত আছেন।`;
    } else if (updated.status === 'DELIVERED') {
      notifTitle = 'অর্ডার সম্পন্ন হয়েছে!';
      notifBody = `ধন্যবাদ! আপনার অর্ডার #${updated.id} সফলভাবে ডেলিভারি হয়েছে।`;
    } else if (updated.status === 'CANCELED') {
      notifTitle = 'অর্ডার বাতিল হয়েছে';
      notifBody = `অর্ডার #${updated.id} বাতিল করা হয়েছে।`;
    }
    if (!notifTitle) return null;

    const id = coalescedNotifId(`status-${updated.status}`, updated.id, Date.parse(at) || Date.now());
    return {
      id: canonicalNotifId(id, at),
      userId: updated.customerId,
      title: notifTitle,
      body: notifBody,
      orderId: updated.id,
      read: false,
      createdAt: at,
      targetRole: 'customer',
      type: 'order_update',
    };
  }

  /**
   * Everything that follows from an order having changed from `existing` to
   * `updated`: notifications, shop orders, the helper's wallet, coins.
   *
   * @param committedStatusNotif the customer's status notice the change's own
   *   transaction already wrote (null: it had none); undefined when the change
   *   went out without one — queued offline — and it is written from here.
   */
  private async runOrderSideEffects(
    orderId: string,
    existing: Order,
    updated: Order,
    committedStatusNotif?: AppNotification | null
  ) {
    const previousStatus = existing.status;
    const previousHelperId = existing.helperId;

    // The one way an existing order announces itself to helpers again: it
    // went from not open (taken, cancelled) to open — PENDING, nobody on it.
    // Any other edit or status change is an update for the people already on
    // the order and never reaches the new-order flow. `existing` and `updated`
    // are the server's copies from the write's transaction.
    if (!isOrderOpen(existing) && isOrderOpen(updated)) {
      const reopenedAt = Date.parse(updated.updatedAt || '') || Date.now();
      const notif = this.newOrderAnnouncement(updated, `notif-${reopenedAt}-reopen-${updated.id}`);
      this.addNotification(notif).catch(() => { });
    }

    // The helper it was taken from is told. Their order used to just vanish
    // from the Running list.
    if (previousHelperId && updated.helperId !== previousHelperId && updated.status !== 'CANCELED') {
      this.addNotification({
        id: coalescedNotifId('unassign', updated.id),
        userId: previousHelperId,
        title: 'অর্ডারটি আপনার কাছ থেকে সরানো হয়েছে',
        body: `অর্ডার #${updated.id} এডমিন কর্তৃক ${updated.helperId ? `অন্য একজন ${bnHelper('কে')} দেওয়া হয়েছে` : 'আপনার কাছ থেকে সরিয়ে নেওয়া হয়েছে'}।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'helper',
        type: 'order_update',
      });
    }

    // If helper changed (e.g. reassigned or assigned to a new helper), reassign existing shopOrders to the new helper
    if (updated.helperId && updated.helperId !== previousHelperId) {
      this.reassignShopOrdersForOrder(orderId, updated.helperId, updated.helperName || getCachedHelperLabel());
    }

    // Dynamic Notifications based on Order Status changes
    if (updated.status !== previousStatus) {
      // Already written by the transaction that made the change, when it could
      // (committedStatusNotif); recorded on this device only, then.
      const statusNotif =
        committedStatusNotif !== undefined
          ? committedStatusNotif
          : this.customerStatusNotification(existing, updated, new Date().toISOString());
      if (statusNotif) {
        this.addNotification(statusNotif, { persisted: committedStatusNotif !== undefined });
      }

      // If order canceled, notify assigned helper ONLY if the order was accepted (has helperId)
      if (updated.status === 'CANCELED') {
        const helperTarget = updated.helperId || existing.helperId;
        if (helperTarget) {
          const isCustomerCancel = updated.cancellationRequest?.requestedBy === 'customer' || updated.statusHistory?.some(h => h.actor === 'Customer');
          const notifTitle = isCustomerCancel ? 'কাস্টমার অর্ডার বাতিল করেছেন' : 'অর্ডার বাতিল করা হয়েছে';
          const notifBody = isCustomerCancel
            ? `কাস্টমার আপনার অ্যাসাইন করা অর্ডার #${updated.id.slice(-6).toUpperCase() || updated.id} বাতিল করেছেন।`
            : `অর্ডার #${updated.id.slice(-6).toUpperCase() || updated.id} বাতিল করা হয়েছে।`;

          this.addNotification({
            id: coalescedNotifId('cancel-hlp', updated.id),
            userId: helperTarget,
            title: notifTitle,
            body: notifBody,
            orderId: updated.id,
            read: false,
            createdAt: new Date().toISOString(),
            targetRole: 'helper',
            type: 'order_update',
          });
        }

        // Notify connected stores/shops involved in this order when main order is cancelled by anyone
        const relatedShopOrders = this.getShopOrdersForOrder(updated.id);
        relatedShopOrders.forEach((so) => {
          const shop = this.shops.get(so.shopId);
          const ownerId = shop?.ownerUserId || (so.shopId.startsWith('store-') ? so.shopId.replace('store-', '') : null);
          if (ownerId) {
            this.addNotification({
              id: coalescedNotifId('store-canc', so.id),
              userId: ownerId,
              title: 'অর্ডার বাতিল হয়েছে!',
              body: `মূল অর্ডার #${updated.id.slice(-6).toUpperCase()} বাতিল হওয়ায় আপনার স্টোরের অর্ডারটি বাতিল করা হয়েছে।`,
              orderId: updated.id,
              read: false,
              createdAt: new Date().toISOString(),
              targetRole: 'store',
              type: 'order_update',
            });
          }
        });
      }

      // Notify stores/shops involved in this order when completed (Requirement 4)
      if (updated.status === 'DELIVERED') {
        const relatedShopOrders = this.getShopOrdersForOrder(updated.id);
        relatedShopOrders.forEach(async (so) => {
          const shopOwnerId = await this.resolveShopOwnerId(so.shopId);
          if (shopOwnerId) {
            this.addNotification({
              id: coalescedNotifId('store-comp', so.id),
              userId: shopOwnerId,
              title: 'অর্ডার সম্পন্ন হয়েছে!',
              body: `আপনার স্টোরের অর্ডার #${updated.id.slice(-6).toUpperCase()} সফলভাবে সম্পন্ন এবং ডেলিভারি হয়েছে।`,
              orderId: updated.id,
              read: false,
              createdAt: new Date().toISOString(),
              targetRole: 'store',
              type: 'order_update',
            });
          }
        });
      }

      // Update related shop orders status when main order is DELIVERED or CANCELED
      if (updated.status === 'DELIVERED' || updated.status === 'CANCELED' || (updated.status as string) === 'CANCELLED') {
        const relatedShopOrders = this.getShopOrdersForOrder(updated.id);
        const targetStatus: ShopOrderStatus = updated.status === 'DELIVERED' ? 'DELIVERED' : 'CANCELED';
        relatedShopOrders.forEach((so) => {
          if (so.status !== targetStatus) {
            if (updated.status === 'CANCELED' || (updated.status as string) === 'CANCELLED' || so.status === 'HANDOVER' || so.status === 'READY' || so.status === 'PREPARING' || so.status === 'ACCEPTED' || so.status === 'PENDING') {
              this.updateShopOrder(so.id, (prev) => ({
                ...prev,
                status: targetStatus,
                statusHistory: [
                  ...prev.statusHistory,
                  {
                    status: targetStatus,
                    timestamp: new Date().toISOString(),
                    actor: 'System',
                    note: `Main order #${updated.id} ${updated.status === 'DELIVERED' ? 'delivered' : 'canceled'}.`,
                  },
                ],
              }));
            }
          }
        });
        if (updated.status === 'CANCELED' || (updated.status as string) === 'CANCELLED') {
          this.cancelShopOrdersForOrder(updated.id).catch((e) => console.warn('[Firestore] cancelShopOrdersForOrder err:', e));
        }
      }
    }

    // Order is only considered accepted if it has moved past PENDING and has a helper assigned
    const isOrderAccepted = updated.status !== 'PENDING' && !!updated.helperId;

    // Product cost addition / update notification to customer
    // Suppressed if updated by customer themselves, by the helper, or before order is accepted by a helper
    if (
      updated.productCost !== undefined &&
      existing.productCost !== updated.productCost &&
      updated.customerId &&
      updated.lastEditedBy !== 'customer' &&
      updated.lastEditedBy !== 'helper' &&
      isOrderAccepted
    ) {
      this.addNotification({
        id: coalescedNotifId('cost', updated.id),
        userId: updated.customerId,
        title: 'পণ্যের খরচ যোগ/আপডেট করা হয়েছে',
        body: `আপনার অর্ডার #${updated.id} এর পণ্যের খরচ যোগ/আপডেট করা হয়েছে।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'customer',
        type: 'order_update',
      });
    }

    // Delivery fee update notification to customer & helper
    // Suppressed if updated by customer themselves, by the helper, or before order is accepted by a helper
    if (
      existing.deliveryFee !== undefined &&
      (existing.deliveryFee !== updated.deliveryFee || existing.originalDeliveryFee !== updated.originalDeliveryFee)
    ) {
      if (updated.customerId && updated.lastEditedBy !== 'customer' && updated.lastEditedBy !== 'helper' && isOrderAccepted) {
        this.addNotification({
          id: coalescedNotifId('fee-change', updated.id),
          userId: updated.customerId,
          title: 'ডেলিভারি ফি আপডেট করা হয়েছে',
          body: `আপনার অর্ডার #${updated.id} এর ডেলিভারি চার্জ ৳${updated.deliveryFee} টাকা করা হয়েছে।${updated.feeAdjustment?.reason ? ` (${updated.feeAdjustment.reason})` : ''}`,
          orderId: updated.id,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'customer',
          type: 'order_update',
        });
      }

      const helperTarget = updated.helperId || existing.helperId;
      if (helperTarget && isOrderAccepted) {
        this.addNotification({
          id: coalescedNotifId('fee-change-hlp', updated.id),
          userId: helperTarget,
          title: 'ডেলিভারি ফি পরিবর্তিত হয়েছে',
          body: `অর্ডার #${updated.id} এর ডেলিভারি ফি ৳${existing.deliveryFee || 0} থেকে ৳${updated.deliveryFee || 0} এ সমন্বয় করা হয়েছে।${(updated.status === 'DELIVERED' || previousStatus === 'DELIVERED') ? ' আপনার ওয়ালেটেও নতুন ফি অনুযায়ী সমন্বয় করা হয়েছে।' : ''}`,
          orderId: updated.id,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'helper',
          type: 'order_update',
        });
      }
    }

    // Customer edit notification to helper
    // Suppressed before order is accepted by a helper: an unassigned/pending order update is seen in the open list
    if (
      updated.lastEditedBy === 'customer' &&
      existing.lastEditedAt !== updated.lastEditedAt &&
      isOrderAccepted
    ) {
      const helperTarget = updated.helperId;
      if (helperTarget) this.addNotification({
        id: coalescedNotifId('cust-edit', updated.id),
        userId: helperTarget,
        title: 'অর্ডার পরিবর্তন (Order Updated)',
        body: `গ্রাহক অর্ডার #${updated.id} এর তথ্য/বিবরণ আপডেট করেছেন।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'helper',
        type: 'order_update',
      });
    }

    // Helper/Admin address edit notification to customer
    if (
      (updated.lastEditedBy === 'helper' || updated.lastEditedBy === 'admin') &&
      (existing.deliveryLocation.address !== updated.deliveryLocation.address ||
        existing.pickupLocation?.address !== updated.pickupLocation?.address)
    ) {
      const editorName = updated.lastEditedBy === 'helper' ? (updated.helperName || bnHelper('')) : 'এডমিন';
      const isDeliveryChanged = existing.deliveryLocation.address !== updated.deliveryLocation.address;
      const isPickupChanged = existing.pickupLocation?.address !== updated.pickupLocation?.address;
      let changeText = '';
      if (isDeliveryChanged && isPickupChanged) {
        changeText = 'পিকআপ ও ডেলিভারি ঠিকানা';
      } else if (isDeliveryChanged) {
        changeText = 'ডেলিভারি ঠিকানা';
      } else {
        changeText = 'পিকআপ ঠিকানা';
      }

      this.addNotification({
        id: coalescedNotifId('addr-edit', updated.id),
        userId: updated.customerId,
        title: 'ঠিকানা পরিবর্তন করা হয়েছে (Address Updated)',
        body: `${editorName} অর্ডার #${updated.id} এর ${changeText} আপডেট করেছেন।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'customer',
        type: 'order_update',
      });

      // Save updated delivery address to customer's saved address history in localStorage & Firestore
      if (isDeliveryChanged && updated.customerId && updated.deliveryLocation?.address) {
        try {
          import('./storage').then(({ addSavedDeliveryAddress }) => {
            addSavedDeliveryAddress(updated.customerId, updated.deliveryLocation);
          });
          saveCustomerSavedAddressToFirestore(updated.customerId, updated.deliveryLocation).catch(() => { });
        } catch (e) {
          console.warn('[Firestore] Error saving updated address to customer history:', e);
        }
      }

      // Save updated pickup address to customer's saved pickup address history & per-service in localStorage & Firestore
      if (isPickupChanged && updated.customerId && updated.pickupLocation?.address && updated.pickupLocation.address !== 'Local Helper Area') {
        try {
          import('./storage').then(({ addSavedPickupAddress, saveServicePickupLocation }) => {
            addSavedPickupAddress(updated.customerId, updated.pickupLocation!);
            if (updated.service) {
              saveServicePickupLocation(updated.service, updated.pickupLocation!, updated.customerId);
            }
          });
          saveCustomerPickupAddressToFirestore(updated.customerId, updated.pickupLocation, updated.service).catch(() => { });
        } catch (e) {
          console.warn('[Firestore] Error saving updated pickup address to customer history:', e);
        }
      }
    }

    // Admin items or general info edit notification to customer (suppressed if edited by helper)
    if (
      updated.lastEditedBy === 'admin' &&
      existing.lastEditedAt !== updated.lastEditedAt &&
      updated.customerId &&
      (JSON.stringify(existing.items) !== JSON.stringify(updated.items) ||
        existing.title !== updated.title ||
        existing.additionalNote !== updated.additionalNote)
    ) {
      this.addNotification({
        id: coalescedNotifId('general-edit', updated.id),
        userId: updated.customerId,
        title: 'অর্ডার আপডেট করা হয়েছে (Order Updated)',
        body: `এডমিন আপনার অর্ডার #${updated.id} এর বিবরণ বা পণ্য তালিকা পরিবর্তন করেছেন।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'customer',
        type: 'order_update',
      });
    }

    // Admin changes regarding order - notification to helper (Requirement 3)
    if (
      updated.lastEditedBy === 'admin' &&
      existing.lastEditedAt !== updated.lastEditedAt
    ) {
      const helperTarget = updated.helperId || existing.helperId;
      if (helperTarget) {
        let changes = [];
        if (existing.status !== updated.status) changes.push(`অবস্থা (স্ট্যাটাস: ${updated.status})`);
        if (existing.productCost !== updated.productCost) changes.push('পণ্যের দাম');
        if (existing.deliveryFee !== updated.deliveryFee) changes.push('ডেলিভারি ফি');
        if (JSON.stringify(existing.items) !== JSON.stringify(updated.items)) changes.push('পণ্য তালিকা');
        if (existing.deliveryLocation.address !== updated.deliveryLocation.address || existing.pickupLocation?.address !== updated.pickupLocation?.address) changes.push('ঠিকানা');

        const changeDesc = changes.length > 0 ? changes.join(', ') + ' পরিবর্তন করা হয়েছে।' : 'তথ্য পরিবর্তন করা হয়েছে।';
        this.addNotification({
          id: coalescedNotifId('admin-change', updated.id),
          userId: helperTarget,
          title: 'এডমিন অর্ডার পরিবর্তন করেছেন',
          body: `এডমিন অর্ডার #${updated.id} এর ${changeDesc}`,
          orderId: updated.id,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'helper',
          type: 'order_update',
        });
      }
    }

    // Helper Wallet Management (Order completion, cancellation reversals, or admin fee adjustments)
    if ((previousStatus === 'DELIVERED' || updated.status === 'DELIVERED') && (updated.helperId || existing.helperId)) {
      const helperId = updated.helperId || existing.helperId;
      const minFee = this.pricingSettings.feeCalculatorMinFee ?? 0;

      if (helperId) {
        if (updated.status === 'DELIVERED' && previousStatus !== 'DELIVERED') {
          // Newly delivered: Credit helper earnings & platform commission
          const baseFeeForHelper = updated.isFreeDelivery
            ? Math.max(updated.originalDeliveryFee || 0, minFee)
            : Math.max(updated.deliveryFee || 0, minFee);
          const helperShare = calculateHelperCommission(baseFeeForHelper, this.pricingSettings);
          await this.creditHelperEarning(helperId, helperShare, baseFeeForHelper, updated.id, updated.processingFee || 0);
        } else if (previousStatus === 'DELIVERED' && updated.status !== 'DELIVERED') {
          // Status reverted/canceled from DELIVERED: Reverse previously credited earnings
          const baseFeeForHelper = existing.isFreeDelivery
            ? Math.max(existing.originalDeliveryFee || 0, minFee)
            : Math.max(existing.deliveryFee || 0, minFee);
          const helperShare = calculateHelperCommission(baseFeeForHelper, this.pricingSettings);
          const platformShare = Math.max(0, baseFeeForHelper - helperShare);
          await this.adjustHelperWalletForOrder(helperId, -helperShare, -platformShare, baseFeeForHelper, 0, updated.id, 'reversal');
        } else if (previousStatus === 'DELIVERED' && updated.status === 'DELIVERED') {
          // Already DELIVERED order was edited
          if (previousHelperId && updated.helperId && previousHelperId !== updated.helperId) {
            // Helper was reassigned on an already delivered order
            const prevFee = existing.isFreeDelivery
              ? Math.max(existing.originalDeliveryFee || 0, minFee)
              : Math.max(existing.deliveryFee || 0, minFee);
            const prevHelperShare = calculateHelperCommission(prevFee, this.pricingSettings);
            const prevPlatformShare = Math.max(0, prevFee - prevHelperShare);
            await this.adjustHelperWalletForOrder(previousHelperId, -prevHelperShare, -prevPlatformShare, prevFee, 0, updated.id, 'reversal');

            const newFee = updated.isFreeDelivery
              ? Math.max(updated.originalDeliveryFee || 0, minFee)
              : Math.max(updated.deliveryFee || 0, minFee);
            const newHelperShare = calculateHelperCommission(newFee, this.pricingSettings);
            await this.creditHelperEarning(updated.helperId, newHelperShare, newFee, updated.id, updated.processingFee || 0);
          } else {
            // Delivery fee or free-delivery settings adjusted on an already delivered order
            const oldBaseFee = existing.isFreeDelivery
              ? Math.max(existing.originalDeliveryFee || 0, minFee)
              : Math.max(existing.deliveryFee || 0, minFee);
            const newBaseFee = updated.isFreeDelivery
              ? Math.max(updated.originalDeliveryFee || 0, minFee)
              : Math.max(updated.deliveryFee || 0, minFee);

            const oldHelperShare = calculateHelperCommission(oldBaseFee, this.pricingSettings);
            const newHelperShare = calculateHelperCommission(newBaseFee, this.pricingSettings);

            const oldPlatformShare = Math.max(0, oldBaseFee - oldHelperShare);
            const newPlatformShare = Math.max(0, newBaseFee - newHelperShare);

            const diffHelperShare = newHelperShare - oldHelperShare;
            const diffPlatformShare = newPlatformShare - oldPlatformShare;

            if (diffHelperShare !== 0 || diffPlatformShare !== 0) {
              await this.adjustHelperWalletForOrder(helperId, diffHelperShare, diffPlatformShare, oldBaseFee, newBaseFee, updated.id, 'adjustment');
            }
          }
        }
      }
    }

    // Deduct coins for free delivery reward when order is DELIVERED
    if (
      updated.status === 'DELIVERED' &&
      previousStatus !== 'DELIVERED' &&
      updated.customerId &&
      updated.coinsDeductedForDelivery &&
      !existing.coinsDeductedForDelivery
    ) {
      // Flagged by withDeliveryFlags in the write that delivered the order.
      const coinsToDeduct = updated.coinsRedeemedForDelivery || this.pricingSettings.freeDeliveryRequiredCoins || 50;
      await this.deductCoinsForFreeDelivery(updated.customerId, coinsToDeduct, updated.id);

      this.addNotification({
        id: `notif-${Date.now()}-free-delivery-deduct`,
        userId: updated.customerId,
        title: '🎁 ফ্রি ডেলিভারি রিওয়ার্ড সম্পন্ন',
        body: `আপনার অর্ডার #${updated.id} সফলভাবে ডেলিভারি হওয়ায় ফ্রি ডেলিভারির জন্য ${coinsToDeduct} কয়েন কাটা হয়েছে।`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'customer',
        // Goes out with the completion notice — no buzz of its own.
        type: ORDER_FOLLOWUP_TYPE,
      });
    }

    // Award customer gamification coins on order completion
    if (updated.status === 'DELIVERED' && previousStatus !== 'DELIVERED' && updated.customerId && updated.coinsAwarded && !existing.coinsAwarded) {
      const earnedCoins = updated.coinsAwarded;

      await this.awardCoinsToCustomer(updated.customerId, earnedCoins, updated.id);

      // Add coin notification to customer
      this.addNotification({
        id: `notif-${Date.now()}-coins`,
        userId: updated.customerId,
        title: '🪙 আপনি জামানত কয়েন জিতেছেন!',
        body: `অভিনন্দন! অর্ডার #${updated.id} সম্পন্ন করায় আপনি +${earnedCoins} কয়েন পেয়েছেন। আপনার কয়েন দিয়ে ফ্রি ডেলিভারি ও আকর্ষণীয় গিফট ক্লেইম করুন!`,
        orderId: updated.id,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'customer',
        // Goes out with the completion notice — no buzz of its own.
        type: ORDER_FOLLOWUP_TYPE,
      });
    }

    // Process referral reward for referrer when order is successfully DELIVERED
    if (updated.status === 'DELIVERED' && previousStatus !== 'DELIVERED') {
      this.processOrderReferralReward(updated).catch((e) =>
        console.warn('[Firestore] Error processing referral reward:', e)
      );
    }

    // Auto-settle previous due payments when an order with appliedDuePayment is DELIVERED
    if (updated.status === 'DELIVERED' && updated.appliedDuePayment?.sourceOrderIds?.length) {
      for (const srcId of updated.appliedDuePayment.sourceOrderIds) {
        const srcOrder = this.orders.get(srcId);
        if (srcOrder && srcOrder.duePayment && srcOrder.duePayment.status !== 'PAID') {
          const updatedSrc: Order = {
            ...srcOrder,
            duePayment: {
              ...srcOrder.duePayment,
              status: 'PAID',
              paidInOrderId: updated.id,
              updatedAt: new Date().toISOString(),
            },
            updatedAt: new Date().toISOString(),
          };
          this.orders.set(srcId, updatedSrc);
          updateDoc(doc(db, 'orders', srcId), {
            duePayment: cleanForFirestore(updatedSrc.duePayment),
            updatedAt: updatedSrc.updatedAt,
          }).catch((e) => console.warn('[Firestore] error updating source due payment status:', e?.message || e));
        }
      }
    }
  }

  public async removeOrderDuePayment(orderId: string) {
    let existing = this.orders.get(orderId);
    if (!existing) {
      existing = await this.getOrder(orderId);
    }
    if (!existing) return;

    const updated: Order = { ...existing };
    delete updated.duePayment;
    updated.updatedAt = new Date().toISOString();
    this.orders.set(orderId, updated);
    this.notify();

    try {
      if (db) {
        await updateDoc(doc(db, 'orders', orderId), {
          duePayment: deleteField(),
          updatedAt: updated.updatedAt,
        });
      }
    } catch (e: any) {
      console.warn('[Firestore] removeOrderDuePayment note:', e?.message || e);
    }
  }

  public getCustomerUnpaidDuePayments(customerId: string): { totalAmount: number; notes: string[]; sourceOrderIds: string[] } {
    let totalAmount = 0;
    const notes: string[] = [];
    const sourceOrderIds: string[] = [];

    this.orders.forEach((ord) => {
      if (
        ord.customerId === customerId &&
        ord.status === 'DELIVERED' &&
        ord.duePayment &&
        ord.duePayment.amount > 0 &&
        ord.duePayment.status !== 'PAID'
      ) {
        totalAmount += ord.duePayment.amount;
        if (ord.duePayment.note) {
          notes.push(ord.duePayment.note);
        }
        sourceOrderIds.push(ord.id);
      }
    });

    return {
      totalAmount,
      notes,
      sourceOrderIds,
    };
  }

  // ─── Shop Orders (Helper → Store ordering system) ──────────────────────────

  public markShopOrderViewed(id: string) {
    const existing = this.shopOrders.get(id);
    if (!existing || existing.viewedByStore) return;
    this.updateShopOrder(id, (so) => ({ ...so, viewedByStore: true }), 'store');
  }

  /**
   * Sends a helper's request to a store. Resolves 'sent' once the server has
   * it, or 'queued' if the network is too slow to confirm within
   * SHOP_ORDER_SEND_WAIT_MS — the request then stays in the outbox and is sent
   * as soon as the connection allows, including after a restart. Rejects with
   * a ShopOrderError when the store can't take it, or with the write error.
   *
   * This used to show the request as sent the moment Send was pressed and only
   * then write it. When that write never finished (a slow network, or the app
   * frozen in the background while the helper phoned the store) the request was
   * lost, yet the helper's phone kept showing it as sent, even across restarts,
   * since it sat in the local cache. Hence "sometimes the request doesn't go".
   *
   * Calling this again with the same id (Send pressed again after an error) is
   * safe: it is the same request, never a second one.
   */
  public async addShopOrder(shopOrder: ShopOrder): Promise<'sent' | 'queued'> {
    const shop = this.shops.get(shopOrder.shopId) || Array.from(this.shops.values()).find(s => s.id === shopOrder.shopId || s.ownerUserId === shopOrder.shopId);
    const isStoreNonAccepting = shop?.canReceiveOrders === false;
    if (isStoreNonAccepting) {
      shopOrder.status = 'ACCEPTED';
      shopOrder.isPaid = true;
      if (!shopOrder.paidAt) shopOrder.paidAt = new Date().toISOString();
      shopOrder.viewedByStore = true;
      if (!shopOrder.statusHistory || shopOrder.statusHistory.length === 0) {
        const helperLabel = getCachedHelperLabel();
        shopOrder.statusHistory = [{ status: 'ACCEPTED', timestamp: new Date().toISOString(), actor: shopOrder.helperName || helperLabel, note: `${helperLabel} ordered and bought items directly` }];
      }
    }

    if (shopOrder.shopId !== 'myself') await this._checkShopAcceptsOrders(shopOrder.shopId);

    const isRetry = this._shopOrderOutbox.has(shopOrder.id);
    this.shopOrders.set(shopOrder.id, shopOrder);
    this._shopOrderOutbox.set(shopOrder.id, shopOrder);
    this._saveShopOrderOutbox();
    this.notify();

    const sending = this._sendShopOrder(shopOrder, isRetry);
    try {
      await withTimeout(sending, SHOP_ORDER_SEND_WAIT_MS);
      return 'sent';
    } catch (e: any) {
      if (e?.message === 'timeout') return 'queued'; // still sending in the background
      throw e;
    }
  }

  /** True while a shop order is saved on this device but not yet on the server. */
  public isShopOrderUnsent(shopOrderId: string): boolean {
    return this._shopOrderOutbox.has(shopOrderId);
  }

  /**
   * Checks the store against the server before a request goes to it: the
   * helper's list of stores is cached for up to 30 minutes, and a store
   * deleted or blocked since then would take the request and never see it.
   * Offline, the cached copy decides.
   */
  private async _checkShopAcceptsOrders(shopId: string) {
    let shop = this.shops.get(shopId);
    try {
      const snap = await withTimeout(getDocFromServer(doc(db, 'shops', shopId)), 5000);
      if (!snap.exists()) {
        this.shops.delete(shopId);
        this.notify();
        throw new ShopOrderError('এই দোকানটি আর পাওয়া যাচ্ছে না। অনুগ্রহ করে অন্য দোকান নির্বাচন করুন।');
      }
      shop = { ...(snap.data() as Shop), id: shopId };
      this.shops.set(shopId, shop);
    } catch (e) {
      if (e instanceof ShopOrderError) throw e;
      // Offline or slow: go on with the cached store.
    }
    if (shop?.isBlocked) {
      throw new ShopOrderError('এই স্টোরটি বর্তমানে সাময়িকভাবে স্থগিত রয়েছে।');
    }
  }

  /**
   * Writes one outbox entry and, once the server has it, alerts the store.
   * Concurrent calls for the same request share one send. A retry checks the
   * server first: an earlier attempt may have landed without this device
   * hearing back, and the store may already have accepted it, which writing
   * the original again would undo.
   */
  private _sendShopOrder(shopOrder: ShopOrder, isRetry: boolean): Promise<void> {
    const inFlight = this._shopOrderSends.get(shopOrder.id);
    if (inFlight) return inFlight;

    const send = (async () => {
      const ref = doc(db, 'shopOrders', shopOrder.id);
      try {
        const alreadyThere = isRetry ? (await getDocFromServer(ref)).exists() : false;
        if (!alreadyThere) await setDoc(ref, cleanForFirestore(shopOrder));
      } catch (e: any) {
        console.error('[Firestore] shop order send failed:', e?.code || '', e?.message || e);
        if (PERMANENT_WRITE_ERRORS.includes(e?.code)) {
          // Retrying cannot fix it; don't leave a request that will never arrive.
          this._shopOrderOutbox.delete(shopOrder.id);
          this._saveShopOrderOutbox();
          this.shopOrders.delete(shopOrder.id);
          this.notify();
        }
        throw e;
      }

      this._shopOrderOutbox.delete(shopOrder.id);
      this._saveShopOrderOutbox();
      this.notify();
      await this._alertStoreOfShopOrder(shopOrder);
    })().finally(() => {
      this._shopOrderSends.delete(shopOrder.id);
    });

    this._shopOrderSends.set(shopOrder.id, send);
    return send;
  }

  /**
   * Tells the store owner about a new request. Runs only after the server has
   * confirmed the request, so a retried request was never alerted before. The
   * id is still pinned to the request's createdAt, not the time of sending, so
   * a repeat would overwrite the same document instead of pushing again.
   */
  private async _alertStoreOfShopOrder(shopOrder: ShopOrder) {
    try {
      const shop = this.shops.get(shopOrder.shopId) || Array.from(this.shops.values()).find(s => s.id === shopOrder.shopId || s.ownerUserId === shopOrder.shopId);
      // If store cannot accept orders, or order is already accepted/paid by helper (bought at counter),
      // do not send any accept/reject notification to the store.
      if (shop?.canReceiveOrders === false || shopOrder.status === 'ACCEPTED' || shopOrder.isPaid) {
        return;
      }

      const ownerUserId = await this.resolveShopOwnerId(shopOrder.shopId);
      if (ownerUserId) {
        await this.addNotification({
          id: coalescedNotifId('shop-order', shopOrder.id, Date.parse(shopOrder.createdAt) || Date.now()),
          userId: ownerUserId,
          title: `নতুন অর্ডার: ${shopOrder.helperName}`,
          body: `${bnHelper('')} অর্ডার করেছেন: ${shopOrder.requestText.substring(0, 80)}`,
          orderId: shopOrder.parentOrderId,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'store',
          type: 'new_order',
        });
      }
    } catch (notifErr: any) {
      console.warn('[Firestore] Broadcast shop order notification note:', notifErr?.message || notifErr);
    }
  }

  /**
   * Sends whatever is still in the outbox. Runs when listeners start, when the
   * app returns to the foreground and when the device comes back online.
   */
  public retryShopOrderOutbox() {
    if (typeof window === 'undefined') return;
    this._shopOrderOutbox.forEach((so) => {
      this._sendShopOrder(so, true).catch(() => { /* stays in the outbox */ });
    });
  }

  private _loadShopOrderOutbox() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => this.retryShopOrderOutbox());
    const saved = this.safeParse<ShopOrder[]>(SHOP_ORDER_OUTBOX_KEY);
    if (!Array.isArray(saved)) return;
    saved.forEach((so) => {
      if (!so?.id) return;
      this._shopOrderOutbox.set(so.id, so);
      this.shopOrders.set(so.id, so);
    });
  }

  private _saveShopOrderOutbox() {
    if (typeof window === 'undefined') return;
    try {
      if (this._shopOrderOutbox.size === 0) localStorage.removeItem(SHOP_ORDER_OUTBOX_KEY);
      else localStorage.setItem(SHOP_ORDER_OUTBOX_KEY, JSON.stringify(Array.from(this._shopOrderOutbox.values())));
    } catch (_) { }
  }

  public async updateShopOrder(
    shopOrderId: string,
    updater: (so: ShopOrder) => ShopOrder,
    actorRole?: 'helper' | 'store' | 'silent'
  ): Promise<void> {
    let existing = this.shopOrders.get(shopOrderId);
    if (!existing) {
      try {
        const snap = await getDoc(doc(db, 'shopOrders', shopOrderId));
        if (snap.exists()) {
          existing = snap.data() as ShopOrder;
          this.shopOrders.set(shopOrderId, existing);
        } else {
          return;
        }
      } catch (e) {
        return;
      }
    }
    const updated = updater(existing);
    updated.updatedAt = new Date().toISOString();
    this.shopOrders.set(shopOrderId, updated);

    // 1. Notify helper when status changes (triggered by store actions like accept, prepare)
    if (updated.status !== existing.status && updated.helperId && actorRole === 'store') {
      const statusLabels: Record<ShopOrderStatus, string> = {
        PENDING: 'অপেক্ষমাণ',
        ACCEPTED: 'গ্রহণ করা হয়েছে',
        PREPARING: 'প্রস্তুত হচ্ছে',
        READY: 'প্রস্তুত',
        HANDOVER: 'হস্তান্তর',
        DELIVERED: 'ডেলিভার্ড',
        CANCELED: 'বাতিল',
      };
      // Spelled out per status: the helper reads this on a lock screen and needs
      // to know what to do next without opening the app.
      const statusBodies: Record<ShopOrderStatus, string> = {
        PENDING: 'দোকান অর্ডারটি আবার অপেক্ষমাণ অবস্থায় রেখেছে।',
        ACCEPTED: 'দোকান আপনার অর্ডারটি গ্রহণ করেছে।',
        PREPARING: 'দোকান আপনার অর্ডার প্রস্তুত করছে।',
        READY: 'অর্ডার প্রস্তুত — এখন সংগ্রহ করতে পারেন।',
        HANDOVER: 'অর্ডার আপনাকে হস্তান্তর করা হয়েছে।',
        DELIVERED: 'অর্ডারটি ডেলিভারি সম্পন্ন হয়েছে।',
        CANCELED: 'দুঃখিত, দোকান অর্ডারটি বাতিল করেছে।',
      };
      const itemText = (updated.requestText || '').trim().substring(0, 60);
      const statusBody = [
        statusBodies[updated.status],
        itemText ? `“${itemText}”` : '',
        (updated.note || '').trim(),
      ]
        .filter(Boolean)
        .join(' · ');

      this.addNotification({
        id: coalescedNotifId(`shop-status-${updated.status}`, shopOrderId),
        userId: updated.helperId,
        title: `${updated.shopName}: অর্ডার ${statusLabels[updated.status]}`,
        body: statusBody,
        orderId: updated.parentOrderId,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'helper',
        type: 'order_update',
      });
    }

    // 2. Notify helper when store sets/updates price
    if (updated.price !== existing.price && updated.helperId && actorRole === 'store') {
      this.addNotification({
        id: coalescedNotifId('shop-price', shopOrderId),
        userId: updated.helperId,
        title: `${updated.shopName}: মূল্য নির্ধারণ করা হয়েছে`,
        body:
          updated.price !== undefined
            ? [`দোকানদার পণ্যের মূল্য নির্ধারণ করেছেন।`, (updated.requestText || '').trim().substring(0, 60)]
              .filter(Boolean)
              .join(' · ')
            : `দোকানদার মূল্য পরিবর্তন করেছেন।`,
        orderId: updated.parentOrderId,
        read: false,
        createdAt: new Date().toISOString(),
        targetRole: 'helper',
        type: 'order_update',
      });
    }

    // 3. Notify store owner when helper edits request text or price
    if (actorRole === 'helper') {
      const editOwnerId =
        updated.requestText !== existing.requestText || updated.price !== existing.price
          ? await this.resolveShopOwnerId(updated.shopId)
          : null;
      if (editOwnerId) {
        this.addNotification({
          id: coalescedNotifId('shop-order-edit', shopOrderId),
          userId: editOwnerId,
          title: `অর্ডার এডিট করা হয়েছে: ${updated.helperName}`,
          body: `${bnHelper('')} অর্ডার এডিট করেছেন: ${updated.requestText.substring(0, 80)}${updated.price !== existing.price ? ' (মূল্য পরিবর্তন করা হয়েছে)' : ''}`,
          orderId: updated.parentOrderId,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'store',
          type: 'order_update',
        });
      }
    }

    this.notify();
    try {
      await setDoc(doc(db, 'shopOrders', shopOrderId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateShopOrder note (saved locally):', e?.message || e);
    }
  }

  public async deleteShopOrder(shopOrderId: string): Promise<void> {
    const existing = this.shopOrders.get(shopOrderId);
    this.shopOrders.delete(shopOrderId);
    this.scheduleLocalStoreSave();
    this.notify();

    if (existing) {
      const deleteOwnerId = await this.resolveShopOwnerId(existing.shopId);
      if (deleteOwnerId) {
        this.addNotification({
          id: coalescedNotifId('shop-order-delete', shopOrderId),
          userId: deleteOwnerId,
          title: `অর্ডার মুছে ফেলা হয়েছে: ${existing.helperName}`,
          body: `${bnHelper('')} অর্ডারটি মুছে ফেলেছেন: ${existing.requestText.substring(0, 80)}`,
          orderId: existing.parentOrderId,
          read: false,
          createdAt: new Date().toISOString(),
          targetRole: 'store',
          type: 'order_update',
        });
      }
    }

    try {
      await deleteDoc(doc(db, 'shopOrders', shopOrderId));
    } catch (e: any) {
      console.warn('[Firestore] deleteShopOrder note (saved locally):', e?.message || e);
    }
  }

  // Shop orders grouped by their parent order, rebuilt when the collection
  // changes. Screens ask for one order's shop orders inside loops over orders
  // (a helper's history, their wallet breakdown), and filtering the whole
  // collection each time made those loops orders × shop orders.
  private _shopOrdersByParent: { version: number; index: Map<string, ShopOrder[]> } | null = null;

  public getShopOrdersForOrder(parentOrderId: string): ShopOrder[] {
    if (!parentOrderId || typeof parentOrderId !== 'string' || !parentOrderId.trim()) {
      return [];
    }
    const version = versionOf(this.shopOrders);
    if (!this._shopOrdersByParent || this._shopOrdersByParent.version !== version) {
      const index = new Map<string, ShopOrder[]>();
      this.shopOrders.forEach((so) => {
        if (!so.parentOrderId) return;
        const siblings = index.get(so.parentOrderId);
        if (siblings) siblings.push(so);
        else index.set(so.parentOrderId, [so]);
      });
      this._shopOrdersByParent = { version, index };
    }
    const found = this._shopOrdersByParent.index.get(parentOrderId);
    return found ? found.slice() : [];
  }

  public async reassignShopOrdersForOrder(parentOrderId: string, newHelperId: string, newHelperName: string) {
    try {
      const toUpdate: ShopOrder[] = [];

      // Update in-memory shopOrders
      this.shopOrders.forEach((so) => {
        if (so.parentOrderId === parentOrderId && so.helperId !== newHelperId) {
          const updatedSo: ShopOrder = {
            ...so,
            helperId: newHelperId,
            helperName: newHelperName,
            updatedAt: new Date().toISOString(),
          };
          this.shopOrders.set(so.id, updatedSo);
          toUpdate.push(updatedSo);
        }
      });

      // Fetch from Firestore by parentOrderId to catch any shopOrders not yet loaded in memory
      const snap = await getDocs(
        query(collection(db, 'shopOrders'), where('parentOrderId', '==', parentOrderId))
      );

      snap.forEach((docSnap) => {
        const so = docSnap.data() as ShopOrder;
        if (so && so.id && so.helperId !== newHelperId) {
          const updatedSo: ShopOrder = {
            ...so,
            helperId: newHelperId,
            helperName: newHelperName,
            updatedAt: new Date().toISOString(),
          };
          this.shopOrders.set(so.id, updatedSo);
          if (!toUpdate.some((u) => u.id === so.id)) {
            toUpdate.push(updatedSo);
          }
        }
      });

      // Persist all updated shopOrders to Firestore
      for (const updatedSo of toUpdate) {
        await setDoc(doc(db, 'shopOrders', updatedSo.id), cleanForFirestore(updatedSo), { merge: true });
      }

      if (toUpdate.length > 0) {
        this.notify();
      }
    } catch (e: any) {
      console.warn('[Firestore] reassignShopOrdersForOrder note:', e?.message || e);
    }
  }

  public async cancelShopOrdersForOrder(parentOrderId: string) {
    try {
      const toUpdate: ShopOrder[] = [];

      // Update in-memory
      this.shopOrders.forEach((so) => {
        if (so.parentOrderId === parentOrderId && so.status !== 'CANCELED') {
          const updatedSo: ShopOrder = {
            ...so,
            status: 'CANCELED',
            updatedAt: new Date().toISOString(),
            statusHistory: [
              ...(so.statusHistory || []),
              {
                status: 'CANCELED',
                timestamp: new Date().toISOString(),
                actor: 'System',
                note: `Main order #${parentOrderId} canceled.`,
              },
            ],
          };
          this.shopOrders.set(so.id, updatedSo);
          toUpdate.push(updatedSo);
        }
      });

      // Fetch from Firestore by parentOrderId to catch any shopOrders not in memory
      const snap = await getDocs(
        query(collection(db, 'shopOrders'), where('parentOrderId', '==', parentOrderId))
      );

      snap.forEach((docSnap) => {
        const so = docSnap.data() as ShopOrder;
        if (so && so.id && so.status !== 'CANCELED') {
          const updatedSo: ShopOrder = {
            ...so,
            status: 'CANCELED',
            updatedAt: new Date().toISOString(),
            statusHistory: [
              ...(so.statusHistory || []),
              {
                status: 'CANCELED',
                timestamp: new Date().toISOString(),
                actor: 'System',
                note: `Main order #${parentOrderId} canceled.`,
              },
            ],
          };
          this.shopOrders.set(so.id, updatedSo);
          if (!toUpdate.some((u) => u.id === so.id)) {
            toUpdate.push(updatedSo);
          }
        }
      });

      // Persist all updated shopOrders to Firestore
      for (const updatedSo of toUpdate) {
        await setDoc(doc(db, 'shopOrders', updatedSo.id), cleanForFirestore(updatedSo), { merge: true });
      }

      if (toUpdate.length > 0) {
        this.notify();
      }
    } catch (e: any) {
      console.warn('[Firestore] cancelShopOrdersForOrder note:', e?.message || e);
    }
  }

  public async fetchShopOrdersForOrder(parentOrderId: string, currentHelperId?: string, currentHelperName?: string): Promise<ShopOrder[]> {
    try {
      const snap = await getDocs(
        query(collection(db, 'shopOrders'), where('parentOrderId', '==', parentOrderId))
      );
      const fetched: ShopOrder[] = [];
      const updatesToPersist: ShopOrder[] = [];

      snap.forEach((docSnap) => {
        let so = docSnap.data() as ShopOrder;
        if (so && so.id) {
          if (currentHelperId && so.helperId !== currentHelperId) {
            so = {
              ...so,
              helperId: currentHelperId,
              helperName: currentHelperName || so.helperName || getCachedHelperLabel(),
              updatedAt: new Date().toISOString(),
            };
            updatesToPersist.push(so);
          }
          this.shopOrders.set(so.id, so);
          fetched.push(so);
        }
      });

      for (const updatedSo of updatesToPersist) {
        await setDoc(doc(db, 'shopOrders', updatedSo.id), cleanForFirestore(updatedSo), { merge: true });
      }

      // A request held on this device that the server doesn't have, and that
      // isn't waiting in the outbox, was never delivered (or was deleted since).
      // Keeping it showed the helper a store as "requested" that never got the
      // request, so it goes, and the helper can send it again.
      let evicted = false;
      if (!snap.metadata.fromCache) {
        const onServer = new Set(snap.docs.map((d) => d.id));
        this.getShopOrdersForOrder(parentOrderId).forEach((so) => {
          if (onServer.has(so.id) || this._shopOrderOutbox.has(so.id) || this._shopOrderSends.has(so.id)) return;
          this.shopOrders.delete(so.id);
          evicted = true;
        });
      }

      if (snap.size > 0 || evicted) {
        this.notify();
      }
      return fetched.length > 0 ? fetched : this.getShopOrdersForOrder(parentOrderId);
    } catch (e: any) {
      console.warn('[Firestore] fetchShopOrdersForOrder note:', e?.message || e);
      return this.getShopOrdersForOrder(parentOrderId);
    }
  }

  public async getAllShopOrders(force = false): Promise<ShopOrder[]> {
    if (!force && this.isFullReadFresh('shopOrders')) return Array.from(this.shopOrders.values());
    try {
      const snap = await getDocs(query(collection(db, 'shopOrders'), orderBy('createdAt', 'desc'), limit(1000)));
      const map = new Map<string, ShopOrder>();
      snap.docs.forEach((d) => {
        const so = d.data() as ShopOrder;
        if (so && so.id) {
          map.set(d.id, so);
        }
      });
      this.shopOrders = map;
      this._fullReadAt.set('shopOrders', Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return Array.from(map.values());
    } catch (e: any) {
      try {
        const snap2 = await getDocs(query(collection(db, 'shopOrders'), limit(1000)));
        const map2 = new Map<string, ShopOrder>();
        snap2.docs.forEach((d) => {
          const so = d.data() as ShopOrder;
          if (so && so.id) {
            map2.set(d.id, so);
          }
        });
        this.shopOrders = map2;
        this._fullReadAt.set('shopOrders', Date.now());
        this.scheduleLocalStoreSave();
        this.notify();
        return Array.from(map2.values());
      } catch (err) {
        console.warn('[Firestore] getAllShopOrders fallback note:', err);
        return Array.from(this.shopOrders.values());
      }
    }
  }

  public async deleteShopOrdersBulk(shopOrderIds: string[]): Promise<void> {
    for (const id of shopOrderIds) {
      await this.deleteShopOrder(id);
    }
  }

  public async updateShopOrderDetails(
    shopOrderId: string,
    updates: Partial<ShopOrder>,
    adminName?: string
  ): Promise<void> {
    const existing = this.shopOrders.get(shopOrderId);
    if (!existing) return;

    const historyItem: import('@/types').ShopOrderStatusHistoryItem | undefined =
      updates.status && updates.status !== existing.status
        ? {
          status: updates.status,
          timestamp: new Date().toISOString(),
          actor: adminName || 'Admin',
          note: updates.note || `Status changed to ${updates.status} by Admin`,
        }
        : undefined;

    const updated: ShopOrder = {
      ...existing,
      ...updates,
      updatedAt: new Date().toISOString(),
      statusHistory: historyItem
        ? [...(existing.statusHistory || []), historyItem]
        : existing.statusHistory || [],
    };

    this.shopOrders.set(shopOrderId, updated);
    this.notify();
    try {
      await setDoc(doc(db, 'shopOrders', shopOrderId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateShopOrderDetails note:', e?.message || e);
    }
  }


  public async fetchCustomerOrders(userId: string): Promise<Order[]> {
    const own = () => Array.from(this.orders.values()).filter((o) => o.customerId === userId);
    if (!userId || !db) return own();
    const windowSize = 100; // matches the customer orders listener
    try {
      let ordered = true;
      let snap: QuerySnapshot<DocumentData>;
      try {
        snap = await getDocs(
          query(collection(db, 'orders'), where('customerId', '==', userId), orderBy('createdAt', 'desc'), limit(windowSize))
        );
      } catch (e: any) {
        if (e?.code !== 'failed-precondition') throw e;
        // Index not deployed yet (see _listenNewestFirst).
        ordered = false;
        snap = await getDocs(query(collection(db, 'orders'), where('customerId', '==', userId), limit(windowSize)));
      }
      const firestoreIds = new Set<string>();
      snap.forEach((docSnap) => {
        const orderData = docSnap.data() as Order;
        if (orderData && orderData.id) {
          this.orders.set(orderData.id, orderData);
          firestoreIds.add(orderData.id);
        }
      });
      // Evict locally-cached orders that no longer exist in Firestore (e.g.
      // deleted by admin). Only orders inside the range this read covered can
      // be judged: past the window, an order missing from the result is just
      // older, and evicting those emptied heavy accounts' history on every
      // focus — the read used to be 50 unordered orders.
      const complete = snap.size < windowSize;
      const oldestRead = ordered && snap.size > 0
        ? (snap.docs[snap.docs.length - 1].data() as Order).createdAt || ''
        : null;
      if (complete || oldestRead !== null) {
        for (const [id, order] of Array.from(this.orders.entries())) {
          if (order.customerId !== userId || firestoreIds.has(id)) continue;
          if (order.isBlockedUserOrder) continue;
          if (complete || (order.createdAt || '') >= (oldestRead as string)) this.orders.delete(id);
        }
      }
      this.notify();
      return own();
    } catch (e: any) {
      console.warn('[Firestore] fetchCustomerOrders note:', e?.message || e);
      return own();
    }
  }

  // Where each account's "load older" paging has got to, keyed `${field}:${uid}`.
  private _olderOrdersCursor: Map<string, string> = new Map();

  /**
   * Pages in an account's orders older than its live listener's window (the
   * newest 100 for a customer, 200 for a helper). Returns whether more remain.
   * Needs the same createdAt index as those listeners; until it is deployed
   * this reports nothing more rather than failing.
   */
  public async loadOlderOrders(field: 'customerId' | 'helperId', uid: string, pageSize = 50): Promise<boolean> {
    if (!uid || !db) return false;
    const key = `${field}:${uid}`;
    let cursor = this._olderOrdersCursor.get(key);
    if (!cursor) {
      // Start below the oldest finished order already held. Open orders are
      // left out: an old one still in progress would make the paging jump
      // past everything between it and the window.
      this.orders.forEach((o) => {
        if (o[field] !== uid || !o.createdAt || o.status === 'PENDING') return;
        if (o.status !== 'DELIVERED' && o.status !== 'CANCELED') return;
        if (!cursor || o.createdAt < cursor) cursor = o.createdAt;
      });
    }
    if (!cursor) return false;
    try {
      const snap = await getDocs(
        query(collection(db, 'orders'), where(field, '==', uid), orderBy('createdAt', 'desc'), startAfter(cursor), limit(pageSize))
      );
      snap.docs.forEach((d) => this.orders.set(d.id, this.resolveOrderLocations(d.data() as Order)));
      if (snap.size > 0) {
        this._olderOrdersCursor.set(key, (snap.docs[snap.docs.length - 1].data() as Order).createdAt);
        this.notify();
      }
      return snap.size === pageSize;
    } catch (e: any) {
      console.warn('[Firestore] loadOlderOrders note:', e?.message || e);
      return false;
    }
  }

  public getShopOrdersForStore(shopId: string): ShopOrder[] {
    const shop = this.shops.get(shopId);
    const ownerUserId = shop?.ownerUserId;
    return Array.from(this.shopOrders.values())
      .filter((so) =>
        so.shopId === shopId ||
        (ownerUserId && so.shopId === ownerUserId) ||
        (so.matchedShopId && (so.matchedShopId === shopId || (ownerUserId && so.matchedShopId === ownerUserId)))
      )
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getHelperWallet(helperId: string): Wallet {
    return this.getHelperWallets([helperId]).get(helperId)!;
  }

  /**
   * The wallets of several helpers, worked out together in one pass over the
   * orders, withdrawals and shop orders.
   *
   * A wallet is computed, not stored: what a helper earned and what they owe
   * the company is summed from their delivered orders. Doing that one helper
   * at a time walks every order once per helper — and the admin's helper list
   * asked once per ORDER, so opening it cost orders × orders and froze the
   * app for ten seconds. Anything that needs more than one wallet asks here.
   */
  public getHelperWallets(helperIds: Iterable<string>): Map<string, Wallet> {
    type Tally = {
      earned: number;
      platformShare: number;
      returnableStoreAmount: number;
      storeCommission: number;
      processingFee: number;
      paid: number;
      unpaidOrdersPayable: number;
    };
    const tallies = new Map<string, Tally>();
    Array.from(helperIds).forEach((id) => {
      if (id && !tallies.has(id)) {
        tallies.set(id, {
          earned: 0,
          platformShare: 0,
          returnableStoreAmount: 0,
          storeCommission: 0,
          processingFee: 0,
          paid: 0,
          unpaidOrdersPayable: 0,
        });
      }
    });

    const isDelivered = (o: Order) => o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED';
    const isOrderPaid = (o: Order) => Boolean(o.isHelperPaid || o.isPaid);
    const minFee = this.pricingSettings.feeCalculatorMinFee ?? 20;

    // Delivered orders: the helper's share is earned, the rest is the company's.
    const deliveredBy = new Map<string, string>(); // order id → the helper who delivered it
    const deliveredOrdersForTallies: Order[] = [];
    this.orders.forEach((o) => {
      const tally = o.helperId ? tallies.get(o.helperId) : undefined;
      if (!tally || !isDelivered(o)) return;
      deliveredBy.set(o.id, o.helperId!);
      deliveredOrdersForTallies.push(o);
      const baseFeeForHelper = o.isFreeDelivery
        ? Math.max(o.originalDeliveryFee || 0, minFee)
        : Math.max(o.deliveryFee || 0, minFee);
      const helperShare = calculateHelperCommission(baseFeeForHelper, this.pricingSettings);
      const platformShare = baseFeeForHelper - helperShare;
      const processingFee = o.processingFee || 0;
      tally.earned += helperShare;
      tally.platformShare += platformShare;
      tally.processingFee += processingFee;
      if (!isOrderPaid(o)) {
        tally.unpaidOrdersPayable += platformShare + processingFee;
      }
    });

    // All approved withdrawals are the single source of truth for paid commission.
    // Manual paybacks recorded by admin also create an APPROVED withdrawal record.
    this.withdrawals.forEach((w) => {
      const tally = tallies.get(w.helperId);
      if (tally && w.status === 'APPROVED') tally.paid += w.amount;
    });

    // Store Order amounts and commissions calculation
    const commissionRateByShop = new Map<string, number>();
    const ordersWithValidShopOrders = new Set<string>();
    this.shopOrders.forEach((so) => {
      if (so.status === 'CANCELED' || (so.status as string) === 'CANCELLED') return;
      if (so.parentOrderId) ordersWithValidShopOrders.add(so.parentOrderId);
      const parentOrder = this.orders.get(so.parentOrderId);
      const price = getShopOrderEffectivePrice(so, parentOrder);
      if (price <= 0) return;

      // It counts for the helper it is assigned to, and for the helper who
      // delivered its parent order — usually the same one.
      const owners: Tally[] = [];
      const assigned = tallies.get(so.helperId);
      if (assigned) owners.push(assigned);
      const deliverer = so.parentOrderId ? deliveredBy.get(so.parentOrderId) : undefined;
      if (deliverer && deliverer !== so.helperId) owners.push(tallies.get(deliverer)!);
      if (owners.length === 0) return;

      if (!parentOrder || !isDelivered(parentOrder)) return;
      const parentUnpaid = !isOrderPaid(parentOrder);

      const isMyself = so.shopId === 'myself';
      const shop = !isMyself ? findShopForReference(so.shopId, this.shops) : null;
      const canReceive = !isMyself && !!shop && shop.canReceiveOrders !== false;

      if (canReceive) {
        // Registered order-acceptable store: full store order amount is returnable to company
        owners.forEach((tally) => {
          tally.returnableStoreAmount += price;
          if (parentUnpaid) tally.unpaidOrdersPayable += price;
        });
        return;
      }

      if (isMyself) return;

      // Non-order-acceptable store: commission on store order is added to amount owed to company
      let commissionRate = commissionRateByShop.get(so.shopId);
      if (commissionRate === undefined) {
        commissionRate = resolveShopCommissionPercent(shop, this.storeApplications);
        commissionRateByShop.set(so.shopId, commissionRate);
      }
      if (commissionRate > 0) {
        const comm = Math.round(price * (commissionRate / 100));
        owners.forEach((tally) => {
          tally.storeCommission += comm;
          if (parentUnpaid) tally.unpaidOrdersPayable += comm;
        });
      }
    });

    // Match HelperWallet's selectedShopIds fallback when an order has no non-canceled shopOrders.
    deliveredOrdersForTallies.forEach((o) => {
      if (ordersWithValidShopOrders.has(o.id)) return;
      if (!o.selectedShopIds || o.selectedShopIds.length === 0) return;
      const pCost = o.productCost || 0;
      if (pCost <= 0) return;
      const tally = o.helperId ? tallies.get(o.helperId) : undefined;
      if (!tally) return;

      const unpaid = !isOrderPaid(o);
      const costPerShop = pCost / o.selectedShopIds.length;
      o.selectedShopIds.forEach((shopId) => {
        const shop = findShopForReference(shopId, this.shops);
        const canReceive = !!shop && shop.canReceiveOrders !== false;
        if (canReceive) {
          tally.returnableStoreAmount += costPerShop;
          if (unpaid) tally.unpaidOrdersPayable += costPerShop;
        } else {
          const commRate = resolveShopCommissionPercent(shop, this.storeApplications);
          if (commRate > 0) {
            const comm = Math.round(costPerShop * (commRate / 100));
            tally.storeCommission += comm;
            if (unpaid) tally.unpaidOrdersPayable += comm;
          }
        }
      });
    });

    const updatedAt = new Date().toISOString();
    const wallets = new Map<string, Wallet>();
    tallies.forEach((tally, helperId) => {
      const totalPayableToCompany = tally.platformShare + tally.returnableStoreAmount + tally.storeCommission + tally.processingFee;
      const ledgerBalance = Math.max(0, totalPayableToCompany - tally.paid);
      wallets.set(helperId, {
        userId: helperId,
        balance: Math.min(ledgerBalance, tally.unpaidOrdersPayable),
        totalEarned: tally.earned,
        totalWithdrawn: tally.paid,
        totalPaidCommission: tally.paid,
        updatedAt,
      });
    });
    return wallets;
  }

  public getStoreFinancials(
    shopOrId: Shop | string,
    cachedParentOrders?: Record<string, Order>,
    extraShopOrders?: ShopOrder[]
  ) {
    const shop = typeof shopOrId === 'string'
      ? (this.shops.get(shopOrId) || Array.from(this.shops.values()).find((s) => s.id === shopOrId || s.ownerUserId === shopOrId || s.id === `store-${shopOrId}`))
      : shopOrId;
    const targetShopId = shop?.id || (typeof shopOrId === 'string' ? shopOrId : '');
    const storeUserId = shop?.ownerUserId || (targetShopId.startsWith('store-') ? targetShopId.replace('store-', '') : targetShopId);
    const storeName = shop?.name || '';

    let commissionRate = Number(shop?.commissionPercent);
    if (isNaN(commissionRate) || shop?.commissionPercent === undefined || shop?.commissionPercent === null) {
      const app = Array.from(this.storeApplications.values()).find(
        (a) => a.userId === storeUserId || a.id === shop?.applicationId
      );
      commissionRate = Number(app?.commissionPercent) || 0;
    }

    const allShopOrdersMap = new Map<string, ShopOrder>();
    Array.from(this.shopOrders.values()).forEach((so) => allShopOrdersMap.set(so.id, so));
    if (extraShopOrders) {
      extraShopOrders.forEach((so) => allShopOrdersMap.set(so.id, so));
    }

    const effectiveShopId = shop?.id || targetShopId;

    const isStoreNonAccepting = shop?.canReceiveOrders === false;

    const storeShopOrders = Array.from(allShopOrdersMap.values()).filter((so) => {
      const matchesShop =
        so.shopId === effectiveShopId ||
        so.shopId === targetShopId ||
        so.shopId === storeUserId ||
        so.shopId === `store-${storeUserId}` ||
        (so.matchedShopId && (
          so.matchedShopId === effectiveShopId ||
          so.matchedShopId === targetShopId ||
          so.matchedShopId === storeUserId ||
          so.matchedShopId === `store-${storeUserId}`
        ));
      return matchesShop;
    });

    const seenParentOrderIds = new Set<string>();
    let completedOrders = 0;
    let runningOrders = 0;
    let canceledOrders = 0;
    let totalSales = 0;
    let deliveredSales = 0;
    let todaySales = 0;

    let disbursedGrossSales = 0;
    let disbursedCommission = 0;
    let disbursedNetSales = 0;
    let unpaidGrossSales = 0;
    let unpaidCommission = 0;
    let unpaidNetSales = 0;

    const now = new Date();
    const todayYear = now.getFullYear();
    const todayMonth = now.getMonth();
    const todayDate = now.getDate();
    const isSameDay = (dateStr?: string) => {
      if (!dateStr) return false;
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return false;
      return d.getFullYear() === todayYear && d.getMonth() === todayMonth && d.getDate() === todayDate;
    };

    storeShopOrders.forEach((so) => {
      seenParentOrderIds.add(so.parentOrderId);
      const parentOrder = this.orders.get(so.parentOrderId) || (cachedParentOrders ? cachedParentOrders[so.parentOrderId] : undefined);
      const isCanceled =
        so.status === 'CANCELED' ||
        (so.status as string) === 'CANCELLED' ||
        parentOrder?.status === 'CANCELED' ||
        (parentOrder?.status as string) === 'CANCELLED';
      const isCompleted =
        so.status === 'DELIVERED' ||
        so.status === 'HANDOVER' ||
        parentOrder?.status === 'DELIVERED' ||
        (parentOrder?.status as string) === 'COMPLETED';

      const price = getShopOrderEffectivePrice(so, parentOrder, {
        effectiveShopId,
        targetShopId,
        storeUserId,
        storeName,
      });

      if (isCanceled) {
        canceledOrders++;
      } else if (isCompleted) {
        completedOrders++;
        totalSales += price;
        deliveredSales += price;

        const comm = Math.round(price * (commissionRate / 100));
        const net = Math.max(0, price - comm);
        const isDisbursed = Boolean(so.isPaid || isStoreNonAccepting || parentOrder?.isStorePaid || parentOrder?.isPaid);
        if (isDisbursed) {
          disbursedGrossSales += price;
          disbursedCommission += comm;
          disbursedNetSales += net;
        } else {
          unpaidGrossSales += price;
          unpaidCommission += comm;
          unpaidNetSales += net;
        }

        const saleDateStr = parentOrder
          ? (parentOrder.deliveredAt || parentOrder.createdAt)
          : (so.createdAt || so.updatedAt);
        if (isSameDay(saleDateStr)) {
          todaySales += price;
        }
      } else {
        runningOrders++;
        totalSales += price;
      }
    });

    const allMainOrders = Array.from(this.orders.values());
    allMainOrders.forEach((mo) => {
      const matchesShop =
        mo.shopId === effectiveShopId ||
        mo.shopId === targetShopId ||
        mo.shopId === storeUserId ||
        mo.selectedShopIds?.includes(effectiveShopId) ||
        mo.selectedShopIds?.includes(targetShopId) ||
        mo.selectedShopIds?.includes(storeUserId) ||
        mo.items?.some((it) => it.storeId === effectiveShopId || it.storeId === targetShopId || it.storeId === storeUserId || (storeName && it.storeName === storeName));
      if (matchesShop && !seenParentOrderIds.has(mo.id)) {
        const isCanceled = mo.status === 'CANCELED' || (mo.status as string) === 'CANCELLED';
        const isCompleted = mo.status === 'DELIVERED' || (mo.status as string) === 'COMPLETED';

        const price = getOrderStoreFallbackPrice(mo, {
          effectiveShopId,
          targetShopId,
          storeUserId,
          storeName,
        });

        // If this order has 0 items for this store and shopId doesn't match, skip it
        if (price === 0 && mo.shopId !== targetShopId && mo.shopId !== storeUserId) {
          return;
        }

        if (isCanceled) {
          canceledOrders++;
        } else if (isCompleted) {
          completedOrders++;
          totalSales += price;
          deliveredSales += price;

          const comm = Math.round(price * (commissionRate / 100));
          const net = Math.max(0, price - comm);
          const isDisbursed = Boolean(mo.isStorePaid || mo.isPaid || isStoreNonAccepting);
          if (isDisbursed) {
            disbursedGrossSales += price;
            disbursedCommission += comm;
            disbursedNetSales += net;
          } else {
            unpaidGrossSales += price;
            unpaidCommission += comm;
            unpaidNetSales += net;
          }

          if (isSameDay(mo.deliveredAt || mo.createdAt)) {
            todaySales += price;
          }
        } else {
          runningOrders++;
          totalSales += price;
        }
      }
    });

    const deliveredCommission = disbursedCommission + unpaidCommission;
    const deliveredNetSales = disbursedNetSales + unpaidNetSales;

    const approvedWithdrawals = Array.from(this.withdrawals.values()).filter((w) => {
      if (w.status !== 'APPROVED') return false;
      if (w.shopId && (w.shopId === targetShopId || w.shopId === storeUserId || w.shopId === `store-${storeUserId}`)) return true;
      if (w.helperId === storeUserId || w.helperId === targetShopId || w.helperId === `store-${storeUserId}`) return true;
      if (storeUserId && w.helperId.startsWith('store-') && w.helperId.replace('store-', '') === storeUserId) return true;
      if (w.userType === 'store') {
        if (storeName && w.helperName === storeName) return true;
        if (w.helperId === targetShopId || w.helperId === storeUserId || w.shopId === targetShopId) return true;
      }
      return false;
    });

    const totalWithdrawalRecords = approvedWithdrawals.reduce((sum, w) => sum + w.amount, 0);
    // Calculated dynamically based on order statuses "disbursed" or not:
    const totalDisbursed = (completedOrders > 0 || disbursedNetSales > 0) ? disbursedNetSales : totalWithdrawalRecords;
    const unpaidBalance = unpaidNetSales;

    const wallet: Wallet = {
      userId: storeUserId,
      balance: unpaidBalance,
      totalEarned: deliveredNetSales,
      totalWithdrawn: totalDisbursed,
      totalPaidCommission: disbursedCommission,
      updatedAt: new Date().toISOString(),
    };

    return {
      shop,
      targetShopId,
      storeUserId,
      storeName,
      commissionRate,
      completedOrders,
      runningOrders,
      canceledOrders,
      totalOrders: completedOrders + runningOrders + canceledOrders,
      totalSales,
      todaySales,
      deliveredSales,
      deliveredCommission,
      deliveredNetSales,
      totalDisbursed,
      unpaidBalance,
      disbursedGrossSales,
      disbursedCommission,
      disbursedNetSales,
      unpaidGrossSales,
      unpaidCommission,
      unpaidNetSales,
      wallet,
    };
  }

  public getStoreWallet(
    storeUserId: string,
    storeId?: string,
    cachedParentOrders?: Record<string, Order>,
    extraShopOrders?: ShopOrder[]
  ): Wallet {
    const fin = this.getStoreFinancials(storeId || storeUserId, cachedParentOrders, extraShopOrders);
    return fin.wallet;
  }


  public async creditHelperEarning(helperId: string, helperShare: number, deliveryFee: number, orderId: string, processingFee: number = 0) {
    const platformShare = Math.max(0, deliveryFee - helperShare) + processingFee;
    const commissionPercent = 100 - (this.pricingSettings.helperCommissionPercent ?? 80);

    // ── Wallet: purely additive increment ──────────────────────────────────
    // NEVER recompute from the order list — it's query-limited and will give
    // wrong results for helpers with many orders. Instead, increment on top
    // of the current stored Firestore wallet so totals always grow correctly.
    const existing = this.wallets.get(helperId);
    const updatedWallet: Wallet = {
      userId: helperId,
      totalEarned: (existing?.totalEarned ?? 0) + helperShare,
      balance: (existing?.balance ?? 0) + platformShare,
      totalPaidCommission: existing?.totalPaidCommission ?? 0,
      totalWithdrawn: existing?.totalWithdrawn ?? 0,
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(helperId, updatedWallet);

    // Transaction ledger entry
    const txs = this.walletTransactions.get(helperId) || [];
    const newTx: WalletTransaction = {
      id: `tx-${Date.now()}`,
      userId: helperId,
      amount: helperShare,
      type: 'EARNING',
      orderId: orderId,
      description: `Order #${orderId} completed — Earned ৳${helperShare} (${commissionPercent}% platform commission ৳${platformShare} due)`,
      createdAt: new Date().toISOString(),
    };
    txs.unshift(newTx);
    this.walletTransactions.set(helperId, txs);
    this.notify();

    try {
      await setDoc(doc(db, 'wallets', helperId), cleanForFirestore(updatedWallet), { merge: true });
      await setDoc(doc(db, 'walletTransactions', newTx.id), cleanForFirestore(newTx));
    } catch (e: any) {
      console.warn('[Firestore] creditHelperEarning note (saved locally):', e?.message || e);
    }
  }

  public async adjustHelperWalletForOrder(
    helperId: string,
    diffHelperShare: number,
    diffPlatformShare: number,
    oldFee: number,
    newFee: number,
    orderId: string,
    mode: 'adjustment' | 'reversal' = 'adjustment'
  ) {
    const existing = this.wallets.get(helperId);
    const updatedWallet: Wallet = {
      userId: helperId,
      totalEarned: Math.max(0, (existing?.totalEarned ?? 0) + diffHelperShare),
      balance: Math.max(0, (existing?.balance ?? 0) + diffPlatformShare),
      totalPaidCommission: existing?.totalPaidCommission ?? 0,
      totalWithdrawn: existing?.totalWithdrawn ?? 0,
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(helperId, updatedWallet);

    const desc = mode === 'reversal'
      ? `Order #${orderId} status changed/reverted by Admin — Reversed earning ৳${Math.abs(diffHelperShare)}`
      : `Order #${orderId} fee adjusted by Admin (৳${oldFee} → ৳${newFee}) — Net earning: ${diffHelperShare >= 0 ? '+' : ''}৳${diffHelperShare}`;

    const txs = this.walletTransactions.get(helperId) || [];
    const newTx: WalletTransaction = {
      id: `tx-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: helperId,
      amount: diffHelperShare,
      type: 'ADJUSTMENT',
      orderId: orderId,
      description: desc,
      createdAt: new Date().toISOString(),
    };
    txs.unshift(newTx);
    this.walletTransactions.set(helperId, txs);
    this.notify();

    try {
      await setDoc(doc(db, 'wallets', helperId), cleanForFirestore(updatedWallet), { merge: true });
      await setDoc(doc(db, 'walletTransactions', newTx.id), cleanForFirestore(newTx));
    } catch (e: any) {
      console.warn('[Firestore] adjustHelperWalletForOrder note (saved locally):', e?.message || e);
    }
  }

  /**
   * Sends field changes for many orders / shop orders, a batch at a time.
   *
   * Only the named fields are written. The paid markers used to be saved by
   * writing each document's whole cached copy back, one awaited write per
   * document: a payout covering a few hundred orders was a few hundred round
   * trips, and every one of them put the rest of the document back to what
   * this device last saw — including the status of an order still on its way.
   * Changes to the same document are combined.
   */
  private async commitFieldUpdates(
    updates: { collection: 'orders' | 'shopOrders'; id: string; fields: Record<string, unknown> }[],
    label: string
  ): Promise<void> {
    const byDocument = new Map<string, { collection: 'orders' | 'shopOrders'; id: string; fields: Record<string, unknown> }>();
    updates.forEach((u) => {
      const key = `${u.collection}/${u.id}`;
      const existing = byDocument.get(key);
      if (existing) Object.assign(existing.fields, u.fields);
      else byDocument.set(key, { ...u, fields: { ...u.fields } });
    });
    const all = Array.from(byDocument.values());
    for (let i = 0; i < all.length; i += 400) {
      const chunk = all.slice(i, i + 400);
      try {
        const batch = writeBatch(db);
        chunk.forEach((u) => batch.update(doc(db, u.collection, u.id), u.fields));
        await batch.commit();
      } catch (e: any) {
        // A single document that no longer exists fails its whole batch, so
        // the rest of that batch is sent one by one.
        console.warn(`[Firestore] ${label}: batch failed, writing individually:`, e?.message || e);
        await Promise.all(
          chunk.map((u) =>
            updateDoc(doc(db, u.collection, u.id), u.fields).catch((err) =>
              console.warn(`[Firestore] ${label} ${u.collection}/${u.id}:`, err?.message || err)
            )
          )
        );
      }
    }
  }

  public async markStoreOrdersAsPaid(
    shopId: string,
    storeUserId: string,
    amount: number,
    disbursementId: string
  ): Promise<string[]> {
    const paidOrderIds: string[] = [];
    const targetShopId = shopId;
    const targetUserId = storeUserId || (shopId.startsWith('store-') ? shopId.replace('store-', '') : shopId);
    const now = new Date().toISOString();

    const shopDoc = this.shops.get(targetShopId) || Array.from(this.shops.values()).find(
      (s) => s.id === targetShopId || s.ownerUserId === targetUserId || s.id === `store-${targetUserId}`
    );
    const effectiveShopId = shopDoc?.id || targetShopId;
    const storeName = shopDoc?.name || '';

    let commissionRate = Number(shopDoc?.commissionPercent);
    if (isNaN(commissionRate) || shopDoc?.commissionPercent === undefined || shopDoc?.commissionPercent === null) {
      const app = Array.from(this.storeApplications.values()).find(
        (a) => a.userId === targetUserId || a.id === shopDoc?.applicationId
      );
      commissionRate = Number(app?.commissionPercent) || 0;
    }

    const allShopOrders = Array.from(this.shopOrders.values());
    const seenParentOrderIds = new Set<string>();

    // Register all parentOrderIds from all shop orders for this store
    allShopOrders.forEach((so) => {
      const matches =
        so.shopId === effectiveShopId ||
        so.shopId === targetShopId ||
        so.shopId === targetUserId ||
        so.shopId === `store-${targetUserId}` ||
        (targetUserId && so.shopId === targetUserId.replace('store-', ''));
      if (matches && so.parentOrderId) {
        seenParentOrderIds.add(so.parentOrderId);
      }
    });

    // 1. Gather all UNPAID delivered shop orders for this store
    const storeShopOrders = allShopOrders.filter((so) => {
      const matches =
        so.shopId === effectiveShopId ||
        so.shopId === targetShopId ||
        so.shopId === targetUserId ||
        so.shopId === `store-${targetUserId}` ||
        (targetUserId && so.shopId === targetUserId.replace('store-', ''));
      if (!matches) return false;
      const parent = this.orders.get(so.parentOrderId);
      const isDelivered = parent?.status === 'DELIVERED' || (parent?.status as string) === 'COMPLETED' || so.status === 'DELIVERED' || so.status === 'HANDOVER';
      const isDisbursed = Boolean(so.isPaid || parent?.isStorePaid || parent?.isPaid);
      return isDelivered && !isDisbursed;
    });

    // 2. Gather parent orders for this store not already covered by shop orders
    const allOrders = Array.from(this.orders.values());
    const storeOrders = allOrders.filter((o) => {
      const matches =
        o.shopId === effectiveShopId ||
        o.shopId === targetShopId ||
        o.shopId === targetUserId ||
        o.shopId === `store-${targetUserId}` ||
        o.selectedShopIds?.includes(effectiveShopId) ||
        o.selectedShopIds?.includes(targetShopId) ||
        o.selectedShopIds?.includes(targetUserId) ||
        o.items?.some((it) => it.storeId === effectiveShopId || it.storeId === targetShopId || it.storeId === targetUserId || (storeName && it.storeName === storeName));
      if (!matches) return false;
      const isDelivered = o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED';
      const isDisbursed = Boolean(o.isStorePaid || o.isPaid);
      return isDelivered && !isDisbursed && !seenParentOrderIds.has(o.id);
    });

    const orderEntries: {
      orderId: string;
      shopOrder?: ShopOrder;
      order?: Order;
      createdAt: string;
      netAmount: number;
    }[] = [];

    storeShopOrders.forEach((so) => {
      const parent = this.orders.get(so.parentOrderId);

      const gross = getShopOrderEffectivePrice(so, parent, {
        effectiveShopId,
        targetShopId,
        storeUserId: targetUserId,
        storeName,
      });

      const comm = Math.round(gross * (commissionRate / 100));
      const net = Math.max(0, gross - comm);
      orderEntries.push({
        orderId: so.parentOrderId || so.id,
        shopOrder: so,
        order: parent,
        createdAt: so.createdAt || parent?.createdAt || now,
        netAmount: net,
      });
    });

    storeOrders.forEach((o) => {
      const gross = getOrderStoreFallbackPrice(o, {
        effectiveShopId,
        targetShopId,
        storeUserId: targetUserId,
        storeName,
      });

      const comm = Math.round(gross * (commissionRate / 100));
      const net = Math.max(0, gross - comm);
      orderEntries.push({
        orderId: o.id,
        order: o,
        createdAt: o.createdAt || now,
        netAmount: net,
      });
    });

    // Sort oldest first (FIFO)
    orderEntries.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    let remaining = amount;
    const totalUnpaidNet = orderEntries.reduce((sum, e) => sum + e.netAmount, 0);
    const markAll = (amount >= (totalUnpaidNet - 1) && totalUnpaidNet > 0) || (orderEntries.length > 0 && Math.abs(amount - totalUnpaidNet) < 1);

    const writes: Parameters<FallbackStore['commitFieldUpdates']>[0] = [];
    for (const entry of orderEntries) {
      if (remaining <= 0 && !markAll) break;

      if (entry.shopOrder) {
        const paid = { isPaid: true, paidAt: now, disbursementId };
        this.shopOrders.set(entry.shopOrder.id, { ...entry.shopOrder, ...paid });
        writes.push({ collection: 'shopOrders', id: entry.shopOrder.id, fields: paid });
      }

      const parentOrderId = entry.order?.id || (entry.shopOrder?.parentOrderId ? entry.shopOrder.parentOrderId : (entry.orderId !== entry.shopOrder?.id ? entry.orderId : undefined));
      const parentOrder = entry.order || (parentOrderId ? this.orders.get(parentOrderId) : undefined);
      if (parentOrder) {
        const hasHelper = Boolean(parentOrder.helperId);
        const fullyPaid = !hasHelper || Boolean(parentOrder.isHelperPaid);
        const paid = {
          isStorePaid: true,
          storePaidAt: now,
          storeDisbursementId: disbursementId,
          ...(fullyPaid ? { isPaid: true, paidAt: now } : {}),
        };
        this.orders.set(parentOrder.id, { ...parentOrder, ...paid });
        paidOrderIds.push(parentOrder.id);
        writes.push({ collection: 'orders', id: parentOrder.id, fields: paid });
      } else if (parentOrderId) {
        paidOrderIds.push(parentOrderId);
        writes.push({
          collection: 'orders',
          id: parentOrderId,
          fields: {
            isStorePaid: true,
            storePaidAt: now,
            storeDisbursementId: disbursementId,
          },
        });
      } else {
        paidOrderIds.push(entry.orderId);
      }

      remaining -= (entry.netAmount > 0 ? entry.netAmount : 0);
    }

    this.notify();
    await this.commitFieldUpdates(writes, 'markStoreOrdersAsPaid');
    return paidOrderIds;
  }

  public async markHelperOrdersAsPaid(
    helperId: string,
    amount: number,
    withdrawalId: string
  ): Promise<string[]> {
    const paidOrderIds: string[] = [];
    const now = new Date().toISOString();

    const allOrders = Array.from(this.orders.values());
    const helperOrders = allOrders.filter((o) => {
      const isDelivered = o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED';
      return o.helperId === helperId && isDelivered && !o.isHelperPaid && !o.isPaid;
    });

    // Sort oldest first (FIFO)
    helperOrders.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    const orderEntries = helperOrders.map((o) => {
      const fin = calculateHelperOrderFinancials(
        o,
        this.getShopOrdersForOrder(o.id),
        this.shops,
        this.storeApplications,
        this.pricingSettings
      );
      return {
        order: o,
        totalOwed: fin.orderPayback,
      };
    });

    const totalUnpaidOwed = orderEntries.reduce((sum, e) => sum + e.totalOwed, 0);
    // Check helper's live balance after the newly approved withdrawal has been recorded:
    // if remaining balance is cleared (<= 0.5) or this payment covers all unpaid orders,
    // settle every remaining unpaid order.
    const remainingWalletBalance = this.getHelperWallet(helperId).balance;
    const markAll =
      remainingWalletBalance <= 0.5 ||
      (amount >= totalUnpaidOwed - 1 && totalUnpaidOwed > 0) ||
      (orderEntries.length > 0 && Math.abs(amount - totalUnpaidOwed) < 1);
    let remaining = amount;

    const writes: Parameters<FallbackStore['commitFieldUpdates']>[0] = [];
    for (const entry of orderEntries) {
      if (!markAll) {
        if (entry.totalOwed <= 0) {
          if (remaining <= 0) break;
        } else if (remaining + 0.01 < entry.totalOwed) {
          break;
        }
      }

      const o = entry.order;
      const hasStore = Boolean(o.shopId || (o.selectedShopIds && o.selectedShopIds.length > 0));
      const fullyPaid = !hasStore || Boolean(o.isStorePaid);

      const paid = {
        isHelperPaid: true,
        helperPaidAt: now,
        helperPaidWdId: withdrawalId,
        ...(fullyPaid ? { isPaid: true, paidAt: now } : {}),
      };

      this.orders.set(o.id, { ...o, ...paid });
      paidOrderIds.push(o.id);
      writes.push({ collection: 'orders', id: o.id, fields: paid });

      remaining -= entry.totalOwed > 0 ? entry.totalOwed : 0;
    }

    this.notify();
    await this.commitFieldUpdates(writes, 'markHelperOrdersAsPaid');
    return paidOrderIds;
  }

  public async unmarkOrdersPaidForWithdrawal(withdrawalId: string): Promise<void> {
    // The cleared fields are deleted on the server (deleteField). Leaving them
    // out of a merging write, as this used to, clears nothing: the order kept
    // its paid date and the id of the withdrawal that no longer covers it.
    const writes: Parameters<FallbackStore['commitFieldUpdates']>[0] = [];

    Array.from(this.shopOrders.values()).forEach((so) => {
      if (so.disbursementId !== withdrawalId) return;
      this.shopOrders.set(so.id, { ...so, isPaid: false, paidAt: undefined, disbursementId: undefined });
      writes.push({
        collection: 'shopOrders',
        id: so.id,
        fields: { isPaid: false, paidAt: deleteField(), disbursementId: deleteField() },
      });
    });

    Array.from(this.orders.values()).forEach((o) => {
      const storePart = o.storeDisbursementId === withdrawalId;
      const helperPart = o.helperPaidWdId === withdrawalId;
      if (!storePart && !helperPart) return;

      this.orders.set(o.id, {
        ...o,
        ...(storePart ? { isStorePaid: false, storePaidAt: undefined, storeDisbursementId: undefined } : {}),
        ...(helperPart ? { isHelperPaid: false, helperPaidAt: undefined, helperPaidWdId: undefined } : {}),
        isPaid: false,
        paidAt: undefined,
      });
      writes.push({
        collection: 'orders',
        id: o.id,
        fields: {
          ...(storePart ? { isStorePaid: false, storePaidAt: deleteField(), storeDisbursementId: deleteField() } : {}),
          ...(helperPart ? { isHelperPaid: false, helperPaidAt: deleteField(), helperPaidWdId: deleteField() } : {}),
          isPaid: false,
          paidAt: deleteField(),
        },
      });
    });

    this.notify();
    await this.commitFieldUpdates(writes, 'unmarkOrdersPaidForWithdrawal');
  }

  public async toggleOrderPaidStatus(orderId: string, paid?: boolean): Promise<Order | undefined> {
    const order = this.orders.get(orderId);
    if (!order) return undefined;
    const now = new Date().toISOString();
    const newPaid = paid !== undefined ? paid : !order.isPaid;
    const updated: Order = {
      ...order,
      isPaid: newPaid,
      paidAt: newPaid ? (order.paidAt || now) : undefined,
      isStorePaid: newPaid,
      storePaidAt: newPaid ? (order.storePaidAt || now) : undefined,
      isHelperPaid: newPaid,
      helperPaidAt: newPaid ? (order.helperPaidAt || now) : undefined,
    };
    this.orders.set(updated.id, updated);
    this.notify();
    // The six paid fields only, and a cleared date is deleted, not left behind.
    await this.commitFieldUpdates(
      [{
        collection: 'orders',
        id: updated.id,
        fields: {
          isPaid: newPaid,
          paidAt: updated.paidAt ?? deleteField(),
          isStorePaid: newPaid,
          storePaidAt: updated.storePaidAt ?? deleteField(),
          isHelperPaid: newPaid,
          helperPaidAt: updated.helperPaidAt ?? deleteField(),
        },
      }],
      'toggleOrderPaidStatus'
    );
    return updated;
  }

  public async recordHelperPayback(helperId: string, amount: number, note: string, paymentMethod: string = 'Manual Record') {
    await this.ensureHelperWalletData(helperId, true);

    const txs = this.walletTransactions.get(helperId) || [];
    const newTx: WalletTransaction = {
      id: `tx-${Date.now()}`,
      userId: helperId,
      amount: -amount,
      type: 'PAYBACK',
      description: `Paid back commission to platform: ৳${amount} (${paymentMethod}${note ? ` - ${note}` : ''})`,
      createdAt: new Date().toISOString(),
    };
    txs.unshift(newTx);
    this.walletTransactions.set(helperId, txs);

    const user = this.users.get(helperId);
    const helperName = user?.displayName || getCachedHelperLabel();
    const req: WithdrawalRequest = {
      id: `wd-manual-${Date.now()}`,
      helperId,
      helperName,
      amount,
      status: 'APPROVED',
      paymentMethod,
      accountNumber: note || 'Admin recorded payment',
      createdAt: new Date().toISOString(),
      processedAt: new Date().toISOString(),
    };
    this.withdrawals.set(req.id, req);

    // Settle helper orders immediately in local memory & queue remote writes
    await this.markHelperOrdersAsPaid(helperId, amount, req.id);

    const updatedWallet = this.getHelperWallet(helperId);
    this.wallets.set(helperId, updatedWallet);
    this.notify();

    try {
      await setDoc(doc(db, 'wallets', helperId), cleanForFirestore(updatedWallet), { merge: true });
      await setDoc(doc(db, 'walletTransactions', newTx.id), cleanForFirestore(newTx));
      await setDoc(doc(db, 'withdrawals', req.id), cleanForFirestore(req));
    } catch (e: any) {
      console.warn('[Firestore] recordHelperPayback note (saved locally):', e?.message || e);
    }
  }

  public async recordStoreDisbursement(
    shopId: string,
    amount: number,
    paymentMethod: string = 'Bank Transfer',
    refNote: string = '',
    targetUserId?: string
  ): Promise<WithdrawalRequest> {
    const shop = this.shops.get(shopId) || Array.from(this.shops.values()).find((s) => s.id === shopId);
    const storeUserId = targetUserId || shop?.ownerUserId || (shopId.startsWith('store-') ? shopId.replace('store-', '') : shopId);
    const storeName = shop?.name || 'Store';

    const txId = `tx-store-${Date.now()}`;
    const newTx: WalletTransaction = {
      id: txId,
      userId: storeUserId,
      amount: -amount,
      type: 'PAYBACK',
      description: `Store payout disbursement by admin: ৳${amount} (${paymentMethod}${refNote ? ` - ${refNote}` : ''})`,
      createdAt: new Date().toISOString(),
    };

    const userTxs = this.walletTransactions.get(storeUserId) || [];
    userTxs.unshift(newTx);
    this.walletTransactions.set(storeUserId, userTxs);

    const reqId = `wd-store-${Date.now()}`;
    const req: WithdrawalRequest = {
      id: reqId,
      helperId: storeUserId,
      helperName: storeName,
      amount,
      status: 'APPROVED',
      paymentMethod: paymentMethod || 'Bank Transfer',
      accountNumber: refNote || 'Admin store disbursement',
      userType: 'store',
      shopId: shopId,
      createdAt: new Date().toISOString(),
      processedAt: new Date().toISOString(),
    };
    this.withdrawals.set(req.id, req);

    // Also associate with effectiveShopId if different
    if (shop?.id && shop.id !== storeUserId) {
      const shopTxs = this.walletTransactions.get(shop.id) || [];
      shopTxs.unshift({ ...newTx, userId: shop.id });
      this.walletTransactions.set(shop.id, shopTxs);
    }

    await this.markStoreOrdersAsPaid(shopId, storeUserId, amount, req.id);

    // Compute wallet dynamically based on updated order statuses "disbursed" or not:
    const fin = this.getStoreFinancials(shopId || storeUserId);
    const updatedWallet: Wallet = {
      userId: storeUserId,
      totalEarned: fin.deliveredNetSales,
      balance: fin.unpaidBalance,
      totalPaidCommission: fin.disbursedCommission,
      totalWithdrawn: fin.totalDisbursed,
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(storeUserId, updatedWallet);
    if (shop?.id && shop.id !== storeUserId) {
      this.wallets.set(shop.id, { ...updatedWallet, userId: shop.id });
    }

    this.notify();

    try {
      await setDoc(doc(db, 'wallets', storeUserId), cleanForFirestore(updatedWallet), { merge: true });
      if (shop?.id && shop.id !== storeUserId) {
        await setDoc(doc(db, 'wallets', shop.id), cleanForFirestore({ ...updatedWallet, userId: shop.id }), { merge: true });
      }
      await setDoc(doc(db, 'walletTransactions', newTx.id), cleanForFirestore(newTx));
      await setDoc(doc(db, 'withdrawals', req.id), cleanForFirestore(req));
    } catch (e: any) {
      console.warn('[Firestore] recordStoreDisbursement note:', e?.message || e);
    }

    return req;
  }

  public async submitWithdrawalRequest(
    helperId: string,
    helperName: string,
    amount: number,
    paymentMethod: string,
    accountNumber: string,
    userType?: 'helper' | 'store'
  ) {
    const req: WithdrawalRequest = {
      id: `wd-${Date.now()}`,
      helperId,
      helperName,
      amount,
      status: 'PENDING',
      paymentMethod,
      accountNumber,
      userType,
      createdAt: new Date().toISOString(),
    };
    this.withdrawals.set(req.id, req);
    this.notify();
    try {
      await setDoc(doc(db, 'withdrawals', req.id), cleanForFirestore(req));
    } catch (e: any) {
      console.warn('[Firestore] submitWithdrawal note (saved locally):', e?.message || e);
    }
    return req;
  }

  public async updateWithdrawalRequest(
    withdrawalId: string,
    updates: { status?: 'PENDING' | 'APPROVED' | 'REJECTED'; amount?: number }
  ) {
    const initialReq = this.withdrawals.get(withdrawalId);
    if (!initialReq) return;

    const isStoreReq =
      initialReq.userType === 'store' ||
      Boolean(initialReq.shopId) ||
      initialReq.helperId.startsWith('store-');
    const touchesApproval = updates.status === 'APPROVED' || initialReq.status === 'APPROVED';

    if (!isStoreReq && touchesApproval && initialReq.helperId) {
      // Load every order, shopOrder, withdrawal, shop, storeApplication, and pricing
      // for this helper before settling so admin approvals don't miss older orders
      // or store orders that aren't in the admin dashboard's initial 100-order slice.
      await this.ensureHelperWalletData(initialReq.helperId, true);
    }

    const req = this.withdrawals.get(withdrawalId) || initialReq;

    const oldStatus = req.status;
    const oldAmount = req.amount;

    const newStatus = updates.status !== undefined ? updates.status : oldStatus;
    const newAmount = updates.amount !== undefined && !isNaN(updates.amount) && updates.amount > 0 ? updates.amount : oldAmount;

    req.status = newStatus;
    req.amount = newAmount;
    req.processedAt = new Date().toISOString();
    this.withdrawals.set(withdrawalId, req);

    const existingWallet = this.wallets.get(req.helperId);
    let currentBalance = existingWallet?.balance ?? 0;
    let currentTotalPaid = existingWallet?.totalPaidCommission ?? 0;
    let currentTotalWithdrawn = existingWallet?.totalWithdrawn ?? 0;

    // Adjust wallet if transitions occurred between APPROVED and non-APPROVED, or if APPROVED amount changed
    if (oldStatus === 'APPROVED' && newStatus !== 'APPROVED') {
      // Revert previous approval
      currentBalance = currentBalance + oldAmount;
      currentTotalPaid = Math.max(0, currentTotalPaid - oldAmount);
      currentTotalWithdrawn = Math.max(0, currentTotalWithdrawn - oldAmount);
      await this.unmarkOrdersPaidForWithdrawal(req.id);
    } else if (oldStatus !== 'APPROVED' && newStatus === 'APPROVED') {
      // Apply new approval
      currentBalance = Math.max(0, currentBalance - newAmount);
      currentTotalPaid = currentTotalPaid + newAmount;
      currentTotalWithdrawn = currentTotalWithdrawn + newAmount;

      // Add transaction ledger entry
      const txs = this.walletTransactions.get(req.helperId) || [];
      const newTx: WalletTransaction = {
        id: `tx-${Date.now()}`,
        userId: req.helperId,
        amount: -newAmount,
        type: 'PAYBACK',
        description: `Commission payback approved (#${req.id})`,
        createdAt: new Date().toISOString(),
      };
      txs.unshift(newTx);
      this.walletTransactions.set(req.helperId, txs);
      try {
        await setDoc(doc(db, 'walletTransactions', newTx.id), cleanForFirestore(newTx));
      } catch (e) { }

      // Mark the orders from which this payment came as paid
      if (isStoreReq) {
        await this.markStoreOrdersAsPaid(req.shopId || req.helperId, req.helperId, newAmount, req.id);
      } else {
        await this.markHelperOrdersAsPaid(req.helperId, newAmount, req.id);
      }
    } else if (oldStatus === 'APPROVED' && newStatus === 'APPROVED' && oldAmount !== newAmount) {
      // Amount changed while remaining approved
      const diff = newAmount - oldAmount;
      currentBalance = Math.max(0, currentBalance - diff);
      currentTotalPaid = Math.max(0, currentTotalPaid + diff);
      currentTotalWithdrawn = Math.max(0, currentTotalWithdrawn + diff);

      // The orders the old amount covered are released first. Marking for the
      // new amount on top of them covered old + new worth of orders with a
      // payment of just the new amount.
      await this.unmarkOrdersPaidForWithdrawal(req.id);
      if (isStoreReq) {
        await this.markStoreOrdersAsPaid(req.shopId || req.helperId, req.helperId, newAmount, req.id);
      } else {
        await this.markHelperOrdersAsPaid(req.helperId, newAmount, req.id);
      }
    }

    const updatedWallet: Wallet = !isStoreReq
      ? this.getHelperWallet(req.helperId)
      : {
          userId: req.helperId,
          totalEarned: existingWallet?.totalEarned ?? 0,
          balance: currentBalance,
          totalPaidCommission: currentTotalPaid,
          totalWithdrawn: currentTotalWithdrawn,
          updatedAt: new Date().toISOString(),
        };
    this.wallets.set(req.helperId, updatedWallet);
    this.notify();

    try {
      await setDoc(doc(db, 'wallets', req.helperId), cleanForFirestore(updatedWallet), { merge: true });
      await setDoc(doc(db, 'withdrawals', withdrawalId), cleanForFirestore(req), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateWithdrawalRequest note:', e?.message || e);
    }
  }

  public async approveWithdrawal(withdrawalId: string) {
    return this.updateWithdrawalRequest(withdrawalId, { status: 'APPROVED' });
  }

  public async rejectWithdrawal(withdrawalId: string) {
    return this.updateWithdrawalRequest(withdrawalId, { status: 'REJECTED' });
  }

  public async submitHelperApp(app: HelperApplication) {
    this.helperApplications.set(app.id, app);
    this.notify();

    try {
      await setDoc(doc(db, 'helperApplications', app.id), cleanForFirestore(app));
    } catch (e: any) {
      console.warn('[Firestore] submitHelperApp note (saved locally):', e?.message || e);
    }
  }

  public migrateUserUid(oldUid: string, newUid: string) {
    if (!oldUid || !newUid || oldUid === newUid) return;

    // 1. Migrate user profile key if exists under oldUid
    const oldUser = this.users.get(oldUid);
    if (oldUser) {
      this.users.delete(oldUid);
      const updatedUser = { ...oldUser, uid: newUid };
      this.users.set(newUid, updatedUser);
      this.saveUser(updatedUser);
    }

    // 2. Orders
    this.orders.forEach((o) => {
      const moved: { customerId?: string; helperId?: string } = {};
      if (o.customerId === oldUid) { o.customerId = newUid; moved.customerId = newUid; }
      if (o.helperId === oldUid) { o.helperId = newUid; moved.helperId = newUid; }
      if (moved.customerId || moved.helperId) {
        this.orders.set(o.id, o);
        updateDoc(doc(db, 'orders', o.id), moved).catch(() => { });
      }
    });

    // 3. Helper Applications
    this.helperApplications.forEach((app) => {
      if (app.userId === oldUid) {
        app.userId = newUid;
        this.helperApplications.set(app.id, app);
        try { setDoc(doc(db, 'helperApplications', app.id), cleanForFirestore(app), { merge: true }); } catch (_) { }
      }
    });

    // 3b. Store Applications
    this.storeApplications.forEach((app) => {
      if (app.userId === oldUid) {
        app.userId = newUid;
        this.storeApplications.set(app.id, app);
        try { setDoc(doc(db, 'storeApplications', app.id), cleanForFirestore(app), { merge: true }); } catch (_) { }
      }
    });

    // 4. Wallets
    const oldWallet = this.wallets.get(oldUid);
    if (oldWallet) {
      this.wallets.delete(oldUid);
      const updatedWallet = { ...oldWallet, userId: newUid };
      this.wallets.set(newUid, updatedWallet);
      try { setDoc(doc(db, 'wallets', newUid), cleanForFirestore(updatedWallet)); } catch (_) { }
    }

    // 5. Wallet Transactions
    const oldTxs = this.walletTransactions.get(oldUid);
    if (oldTxs) {
      this.walletTransactions.delete(oldUid);
      const updatedTxs = oldTxs.map((tx) => ({ ...tx, userId: newUid }));
      this.walletTransactions.set(newUid, updatedTxs);
      updatedTxs.forEach((tx) => {
        try { setDoc(doc(db, 'walletTransactions', tx.id), cleanForFirestore(tx), { merge: true }); } catch (_) { }
      });
    }

    // 6. Withdrawals
    this.withdrawals.forEach((w) => {
      if (w.helperId === oldUid) {
        w.helperId = newUid;
        this.withdrawals.set(w.id, w);
        try { setDoc(doc(db, 'withdrawals', w.id), cleanForFirestore(w), { merge: true }); } catch (_) { }
      }
    });

    // 7. Notifications
    const oldNotifs = this.notifications.get(oldUid);
    if (oldNotifs) {
      this.notifications.delete(oldUid);
      const updatedNotifs = oldNotifs.map((n) => ({ ...n, userId: newUid }));
      this.notifications.set(newUid, updatedNotifs);
    }

    // 8. Order Feedbacks
    this.orderFeedbacks.forEach((fb) => {
      let changed = false;
      if (fb.customerId === oldUid) { fb.customerId = newUid; changed = true; }
      if (fb.helperId === oldUid) { fb.helperId = newUid; changed = true; }
      if (changed) {
        this.orderFeedbacks.set(fb.id, fb);
        try { setDoc(doc(db, 'orderFeedbacks', fb.id), cleanForFirestore(fb), { merge: true }); } catch (_) { }
      }
    });

    this.notify();
  }

  public async approveHelperApp(
    appId: string,
    assignedAreaIds?: string[],
    serveAllAreas?: boolean
  ) {
    const app = this.helperApplications.get(appId);
    if (!app) return;
    app.status = 'APPROVED';
    if (assignedAreaIds && assignedAreaIds.length > 0) {
      app.assignedAreaIds = assignedAreaIds;
    }
    this.helperApplications.set(appId, app);

    const applicant = await this.getUserForUpdate(app.userId);
    if (applicant) {
      const isDedicated = app.applicationType === 'dedicated' || !app.applicationType;
      const zones = assignedAreaIds && assignedAreaIds.length > 0
        ? assignedAreaIds
        : (applicant.assignedAreaIds || []);

      const updatedUser: UserProfile = {
        ...applicant,
        isHelper: true,
        helperType: isDedicated ? 'dedicated' : (applicant.helperType || 'commuter'),
        alternativePhone: app.whatsapp || applicant.alternativePhone,
        assignedAreaIds: zones,
        serveAllAreas: serveAllAreas === true,
        bkashNumber: app.bkashNumber || applicant.bkashNumber,
        bkashType: app.bkashType || applicant.bkashType,
        nagadNumber: app.nagadNumber || applicant.nagadNumber,
        nagadType: app.nagadType || applicant.nagadType,
        bankName: app.bankName || applicant.bankName,
        bankAccountName: app.bankAccountName || applicant.bankAccountName,
        bankAccountNumber: app.bankAccountNumber || applicant.bankAccountNumber,
        bankBranch: app.bankBranch || applicant.bankBranch,
        bankRouting: app.bankRouting || applicant.bankRouting,
      };
      this.users.set(app.userId, updatedUser);
      await this.saveUser(updatedUser);

      // Sync with pricingSettings.allowedDeliveryAreas to add helper to each zone's assignedHelperIds
      if (zones.length > 0 && this.pricingSettings.allowedDeliveryAreas) {
        let changed = false;
        const updatedAreas = this.pricingSettings.allowedDeliveryAreas.map((area) => {
          if (zones.includes(area.id)) {
            const currentHelpers = area.assignedHelperIds || [];
            if (!currentHelpers.includes(app.userId)) {
              changed = true;
              return { ...area, assignedHelperIds: [...currentHelpers, app.userId] };
            }
          }
          return area;
        });
        if (changed) {
          const updatedPricing = {
            ...this.pricingSettings,
            allowedDeliveryAreas: updatedAreas,
          };
          await this.savePricingSettings(updatedPricing);
        }
      }
    }
    this.notify();

    try {
      await setDoc(doc(db, 'helperApplications', appId), cleanForFirestore(app), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] approveHelperApp note (saved locally):', e?.message || e);
    }
  }

  public async removeHelperEligibility(uid: string) {
    const existing = await this.getUserForUpdate(uid);
    if (!existing) return;
    const updated: UserProfile = {
      ...existing,
      isHelper: false,
      role: existing.isAdmin ? 'admin' : 'customer',
      lastActiveMode: existing.lastActiveMode === 'helper' ? 'customer' : existing.lastActiveMode,
    };
    this.users.set(uid, updated);

    const app = Array.from(this.helperApplications.values()).find((a) => a.userId === uid);
    if (app) {
      app.status = 'REJECTED';
      this.helperApplications.set(app.id, app);
      try {
        await setDoc(doc(db, 'helperApplications', app.id), cleanForFirestore(app), { merge: true });
      } catch (e) {
        console.warn(e);
      }
    }

    this.notify();
    try {
      await setDoc(doc(db, 'users', uid), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] removeHelperEligibility note (stored locally):', e?.message || e);
    }
  }

  public doesUserMatchSegment(u: UserProfile, segName: string): boolean {
    const userOrders = Array.from(this.orders.values()).filter((o) => o.customerId === u.uid);
    const orderCount = userOrders.length;
    const lastOrder = orderCount > 0
      ? [...userOrders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
      : null;
    const daysSinceLastOrder = lastOrder
      ? Math.floor((Date.now() - new Date(lastOrder.createdAt).getTime()) / (24 * 3600 * 1000))
      : null;

    const userCreatedTime = u.createdAt
      ? new Date(u.createdAt).getTime()
      : (orderCount > 0 ? new Date(userOrders[orderCount - 1].createdAt).getTime() : Date.now());
    const weeksElapsed = Math.max(1, (Date.now() - userCreatedTime) / (7 * 24 * 3600 * 1000));
    const weeklyOrderRate = orderCount / weeksElapsed;
    const monthlyOrderRate = orderCount / (weeksElapsed / 4.33);

    // ── Preset segments ──────────────────────────────────────────────────────
    if (segName === 'MULTIPLE_ORDERS') return orderCount >= 2;
    if (segName === 'WEEKLY_2_ORDERS') return weeklyOrderRate >= 2;
    if (segName === 'WEEKLY_1_ORDERS') return weeklyOrderRate >= 1;
    if (segName === 'RARE_ORDERS_WEEK') return orderCount > 0 && weeklyOrderRate < 1;
    if (segName === 'RARE_ORDERS_MONTH') return orderCount > 0 && monthlyOrderRate < 1;
    if (segName === 'INACTIVE_1_WEEK') return orderCount > 0 && daysSinceLastOrder !== null && daysSinceLastOrder >= 7;
    if (segName === 'INACTIVE_2_WEEKS') return orderCount > 0 && daysSinceLastOrder !== null && daysSinceLastOrder >= 14;
    if (segName === 'NEVER_ORDERED') return orderCount === 0;
    if (segName === 'NEW_REGISTERED') {
      const registeredDaysAgo = Math.floor((Date.now() - userCreatedTime) / (24 * 3600 * 1000));
      return registeredDaysAgo <= 7;
    }

    // ── Custom compound segment (CUSTOM:key=val:key=val:...) ─────────────────
    // Encoded by the AdminPushNotificationModal filter builder.
    // All specified conditions must pass (AND logic).
    if (segName.startsWith('CUSTOM:')) {
      const params = segName.slice('CUSTOM:'.length).split(':');
      const parsed: Record<string, number> = {};
      for (const p of params) {
        const [k, v] = p.split('=');
        if (k && v !== undefined) parsed[k] = parseFloat(v);
      }

      const coinBalance = typeof u.coins === 'number' ? u.coins : 0;
      const registeredDaysAgo = Math.floor((Date.now() - userCreatedTime) / (24 * 3600 * 1000));

      // minOrders: total orders >= N
      if (parsed.minOrders !== undefined && orderCount < parsed.minOrders) return false;
      // maxOrders: total orders <= N
      if (parsed.maxOrders !== undefined && orderCount > parsed.maxOrders) return false;
      // lastOrderWithinDays: must have ordered within the last N days
      if (parsed.lastOrderWithinDays !== undefined) {
        if (daysSinceLastOrder === null || daysSinceLastOrder > parsed.lastOrderWithinDays) return false;
      }
      // lastOrderOlderThanDays: last order must be more than N days ago (inactive targeting)
      if (parsed.lastOrderOlderThanDays !== undefined) {
        if (daysSinceLastOrder === null || daysSinceLastOrder < parsed.lastOrderOlderThanDays) return false;
      }
      // weeklyRateGte: weekly order rate >= N
      if (parsed.weeklyRateGte !== undefined && weeklyOrderRate < parsed.weeklyRateGte) return false;
      // weeklyRateLt: weekly order rate < N
      if (parsed.weeklyRateLt !== undefined && weeklyOrderRate >= parsed.weeklyRateLt) return false;
      // minCoins: coin balance >= N
      if (parsed.minCoins !== undefined && coinBalance < parsed.minCoins) return false;
      // maxCoins: coin balance <= N
      if (parsed.maxCoins !== undefined && coinBalance > parsed.maxCoins) return false;
      // registeredWithinDays: user registered within last N days
      if (parsed.registeredWithinDays !== undefined && registeredDaysAgo > parsed.registeredWithinDays) return false;

      return true; // all conditions passed
    }

    return false;
  }

  /**
   * @param opts.persisted the document is already on the server (written in
   *   the transaction that made the change it reports); only this device's
   *   copy is recorded. Writing it again would be one more round trip for
   *   nothing — the push fires on the create alone.
   * @param opts.confirmSend chime and buzz on this device to confirm the send.
   *   Only for an admin pressing Send. Every other notification is a side
   *   effect of something this device did (delivering an order writes four or
   *   five), and buzzing for each made the phone that completed an order
   *   vibrate again and again with nothing new for its user.
   */
  public async addNotification(notif: AppNotification, opts: { persisted?: boolean; confirmSend?: boolean } = {}) {
    // The id doubles as the sort key whenever the listener falls back to
    // document-id order, so it has to start with a fixed-width timestamp.
    // Ids like `notif-shop-status-<ms>` sort above every `notif-<ms>` id
    // (letters beat digits), which would let one family crowd the rest out of
    // the window. Callers keep their descriptive suffix — it just moves after
    // the timestamp.
    notif = { ...notif, id: canonicalNotifId(notif.id, notif.createdAt) };
    const target = notif.userId;
    const radiusKm = this.pricingSettings.helperRadiusKm || 3.5;
    const targetOrder = notif.orderId ? this.orders.get(notif.orderId) : undefined;
    const zoneFilterIds = notif.areaIds && notif.areaIds.length > 0
      ? notif.areaIds
      : (notif.areaId ? [notif.areaId] : null);
    const allOrdersList = Array.from(this.orders.values());

    if (target === 'all-helpers') {
      this.users.forEach((u) => {
        if (u.isHelper && !u.isBlocked) {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isHelperInAnyZone(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas)) {
              return;
            }
          }
          if (targetOrder) {
            if (this.pricingSettings.allowedDeliveryAreas && this.pricingSettings.allowedDeliveryAreas.length > 0) {
              if (!isHelperEligibleForOrder(u, targetOrder, this.pricingSettings.allowedDeliveryAreas, this.pricingSettings.allowedDeliveryAreasEnabled)) {
                return;
              }
            }
            if (!isHelperWithinOrderRadius(u.helperLocation, targetOrder, radiusKm)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else if (target === 'all-commuter-helpers') {
      this.users.forEach((u) => {
        if (u.isHelper && !u.isBlocked && u.helperType !== 'dedicated') {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isHelperInAnyZone(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas)) {
              return;
            }
          }
          if (targetOrder) {
            if (this.pricingSettings.allowedDeliveryAreas && this.pricingSettings.allowedDeliveryAreas.length > 0) {
              if (!isHelperEligibleForOrder(u, targetOrder, this.pricingSettings.allowedDeliveryAreas, this.pricingSettings.allowedDeliveryAreasEnabled)) {
                return;
              }
            }
            if (!isHelperWithinOrderRadius(u.helperLocation, targetOrder, radiusKm)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else if (target === 'all-dedicated-helpers') {
      this.users.forEach((u) => {
        if (u.isHelper && !u.isBlocked && u.helperType === 'dedicated') {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isHelperInAnyZone(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas)) {
              return;
            }
          }
          if (targetOrder) {
            if (this.pricingSettings.allowedDeliveryAreas && this.pricingSettings.allowedDeliveryAreas.length > 0) {
              if (!isHelperEligibleForOrder(u, targetOrder, this.pricingSettings.allowedDeliveryAreas, this.pricingSettings.allowedDeliveryAreasEnabled)) {
                return;
              }
            }
            if (!isHelperWithinOrderRadius(u.helperLocation, targetOrder, radiusKm)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else if (target === 'all-customers') {
      this.users.forEach((u) => {
        if (!u.isBlocked && (!u.isHelper || u.role === 'customer')) {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else if (target.startsWith('segment:')) {
      const segName = target.replace('segment:', '');
      this.users.forEach((u) => {
        if (!u.isBlocked && this.doesUserMatchSegment(u, segName)) {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else if (target === 'all') {
      this.users.forEach((u) => {
        if (!u.isBlocked) {
          if (zoneFilterIds && zoneFilterIds.length > 0) {
            if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
              return;
            }
          }
          const userList = this.notifications.get(u.uid) || [];
          userList.unshift({ ...notif, userId: u.uid });
          this.notifications.set(u.uid, userList);
        }
      });
    } else {
      const list = this.notifications.get(notif.userId) || [];
      list.unshift(notif);
      this.notifications.set(notif.userId, list);
    }

    this.adminNotificationsHistory.set(notif.id, notif);
    this.scheduleLocalStoreSave();
    this.notify();

    // In-app feedback: sound + vibration on the device that sent a manual admin notification
    if (opts.confirmSend) {
      playNotificationSound();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate([200, 100, 200, 100, 200]); } catch (_) { /* ignore */ }
      }
    }

    // NOTE: We no longer fire reg.showNotification() here because that would
    // only show a popup on the device that CREATED the notification (wrong device).
    // Instead, each target device fires its own popup via two channels:
    //   1. Foreground: Firestore onSnapshot → triggerBrowserNotification()
    //   2. Background/Closed: FCM push → SW onBackgroundMessage → showNotification()

    if (!opts.persisted) {
      try {
        await setDoc(doc(db, 'notifications', notif.id), cleanForFirestore(notif));
      } catch (e: any) {
        console.warn('[Firestore] addNotification note (saved locally):', e?.message || e);
      }
    }

    // ─── FCM Push Fan-out ─────────────────────────────────────────────────────
    // Collect FCM tokens of all target users and send a background push.
    // This ensures delivery even when the target device has the app closed.
    try {
      const targetTokens: string[] = [];
      const allUsers = Array.from(this.users.values());
      const t = notif.userId;

      if (t === 'all-helpers' || t === 'all-commuter-helpers' || t === 'all-dedicated-helpers') {
        allUsers.forEach((u) => {
          if (u.isHelper && u.fcmToken) {
            if (t === 'all-commuter-helpers' && u.helperType === 'dedicated') return;
            if (t === 'all-dedicated-helpers' && u.helperType !== 'dedicated') return;
            if (zoneFilterIds && zoneFilterIds.length > 0) {
              if (!isHelperInAnyZone(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas)) {
                return;
              }
            }
            if (targetOrder && this.pricingSettings.allowedDeliveryAreas && this.pricingSettings.allowedDeliveryAreas.length > 0) {
              if (!isHelperEligibleForOrder(u, targetOrder, this.pricingSettings.allowedDeliveryAreas, this.pricingSettings.allowedDeliveryAreasEnabled)) {
                return;
              }
            }
            targetTokens.push(u.fcmToken);
          }
        });
      } else if (t === 'all-customers') {
        allUsers.forEach((u) => {
          if (!u.isHelper && u.role !== 'admin' && u.fcmToken) {
            if (zoneFilterIds && zoneFilterIds.length > 0) {
              if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
                return;
              }
            }
            targetTokens.push(u.fcmToken);
          }
        });
      } else if (t === 'all') {
        allUsers.forEach((u) => {
          if (u.fcmToken) {
            if (zoneFilterIds && zoneFilterIds.length > 0) {
              if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
                return;
              }
            }
            targetTokens.push(u.fcmToken);
          }
        });
      } else if (t.startsWith('segment:')) {
        const segName = t.replace('segment:', '');
        allUsers.forEach((u) => {
          if (u.fcmToken && this.doesUserMatchSegment(u, segName)) {
            if (zoneFilterIds && zoneFilterIds.length > 0) {
              if (!isUserInZoneScope(u, zoneFilterIds, this.pricingSettings.allowedDeliveryAreas, allOrdersList)) {
                return;
              }
            }
            targetTokens.push(u.fcmToken);
          }
        });
      } else {
        const targetUser = this.users.get(t);
        if (targetUser?.fcmToken) targetTokens.push(targetUser.fcmToken);
      }

      if (targetTokens.length > 0) {
        // sendFcmPushToTokens is a no-op — see its docblock. On web, background
        // delivery relies on the service worker; in the Android app the Java
        // duty service picks this same notification doc up directly.
        const targetUrl = notif.orderId ? `/?orderId=${notif.orderId}` : '/';
        sendFcmPushToTokens(targetTokens, notif.title, notif.body || '', notif.id, targetUrl, notif.imageUrl);
      }
    } catch (e: any) {
      console.warn('[FCM] Push fan-out note:', e?.message || e);
    }
  }

  public async sendAdminPushNotification(
    targetAudience: 'helpers' | 'customers' | 'all' | string,
    title: string,
    body: string,
    orderId?: string,
    imageUrl?: string,
    scheduledAt?: string,
    repeatFrequency?: 'NONE' | 'DAILY' | 'WEEKLY',
    repeatTime?: string,
    targetZoneIds?: string[] | null
  ) {
    const notifId = `admin-notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    let mappedAudience = targetAudience;
    if (targetAudience === 'helpers') mappedAudience = 'all-helpers';
    if (targetAudience === 'customers') mappedAudience = 'all-customers';

    const isFutureScheduled = scheduledAt ? new Date(scheduledAt).getTime() > Date.now() : false;

    const notif: AppNotification = {
      id: notifId,
      userId: mappedAudience,
      title: title,
      body: body,
      orderId: orderId,
      read: false,
      createdAt: new Date().toISOString(),
      imageUrl: imageUrl,
      scheduledAt: scheduledAt,
      isScheduled: isFutureScheduled || (repeatFrequency && repeatFrequency !== 'NONE'),
      repeatFrequency: repeatFrequency || 'NONE',
      repeatTime: repeatTime,
      isAdminPush: true,
      createdByAdmin: true,
      areaIds: targetZoneIds || undefined,
      areaId: targetZoneIds && targetZoneIds.length > 0 ? targetZoneIds[0] : undefined,
    };

    if (isFutureScheduled || (repeatFrequency && repeatFrequency !== 'NONE')) {
      this.scheduledNotifications.set(notif.id, notif);
      this.notify();
      this.scheduleLocalStoreSave();
      try {
        await setDoc(doc(db, 'scheduledNotifications', notif.id), cleanForFirestore(notif));
      } catch (e) {
        console.warn('[Firestore] saveScheduledNotification note:', e);
      }
    } else {
      await this.addNotification(notif, { confirmSend: true });
    }
    return notif;
  }

  public async updateScheduledNotification(notifId: string, updatedFields: Partial<AppNotification>) {
    const existing = this.scheduledNotifications.get(notifId);
    if (!existing) return null;
    const updated: AppNotification = {
      ...existing,
      ...updatedFields,
      isAdminPush: true,
      createdByAdmin: true,
    };
    this.scheduledNotifications.set(notifId, updated);
    this.notify();
    this.scheduleLocalStoreSave();
    try {
      await setDoc(doc(db, 'scheduledNotifications', notifId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateScheduledNotification note (saved locally):', e?.message || e);
    }
    return updated;
  }

  public async deleteScheduledNotification(notifId: string) {
    this.scheduledNotifications.delete(notifId);
    this.notify();
    this.scheduleLocalStoreSave();
    try {
      await deleteDoc(doc(db, 'scheduledNotifications', notifId));
    } catch (e: any) {
      console.warn('[Firestore] deleteScheduledNotification note (saved locally):', e?.message || e);
    }
  }

  public async publishScheduledNotificationNow(notifId: string) {
    const notif = this.scheduledNotifications.get(notifId);
    if (!notif) return;

    // Dispatch immediately
    const dispatchNotif: AppNotification = {
      ...notif,
      id: `notif-disp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      createdAt: new Date().toISOString(),
      isScheduled: false,
      isAdminPush: true,
      createdByAdmin: true,
    };
    await this.addNotification(dispatchNotif, { confirmSend: true });

    if (notif.repeatFrequency === 'DAILY' || notif.repeatFrequency === 'WEEKLY') {
      const nextInterval = notif.repeatFrequency === 'DAILY' ? 24 * 3600 * 1000 : 7 * 24 * 3600 * 1000;
      notif.scheduledAt = new Date(Date.now() + nextInterval).toISOString();
      this.scheduledNotifications.set(notif.id, notif);
      try {
        await setDoc(doc(db, 'scheduledNotifications', notif.id), cleanForFirestore(notif), { merge: true });
      } catch (_) { }
    } else {
      this.scheduledNotifications.delete(notif.id);
      try {
        await deleteDoc(doc(db, 'scheduledNotifications', notif.id));
      } catch (_) { }
    }
    this.notify();
    this.scheduleLocalStoreSave();
  }

  public async deleteNotification(notifId: string) {
    this.adminNotificationsHistory.delete(notifId);
    this.notifications.forEach((list, uid) => {
      const filtered = list.filter((n) => n.id !== notifId);
      if (filtered.length !== list.length) {
        this.notifications.set(uid, filtered);
      }
    });
    this.notify();
    this.scheduleLocalStoreSave();
    try {
      await deleteDoc(doc(db, 'notifications', notifId));
    } catch (e: any) {
      console.warn('[Firestore] deleteNotification note (saved locally):', e?.message || e);
    }
  }

  /**
   * Marks notifications read for this user, on this device and — where the
   * document belongs to them alone — in Firestore.
   *
   * Read state has two homes on purpose. A notification addressed to a single
   * uid gets `read: true` on its document, so every device of that user agrees.
   * A broadcast ('all', 'all-helpers', …) is ONE document shared by everyone:
   * writing read:true there would mark it read for the entire audience, so it is
   * recorded only in the device-local read set, which the snapshot handler
   * overlays when it rebuilds the list. Without that set the broadcast came back
   * unread on the next snapshot and was re-announced on the next launch.
   */
  private async _markRead(userId: string, ids: string[] | null) {
    const list = this.notifications.get(userId) || [];
    const wanted = ids ? new Set(ids) : null;
    const unread = list.filter((n) => !n.read && (!wanted || wanted.has(n.id)));
    if (unread.length === 0) return;

    this._ensureNotifState(userId);
    unread.forEach((n) => {
      this._readNotifIds.add(n.id);
      // Seen counts as announced: never pop this one up again.
      this._knownNotifIds.add(n.id);
    });
    this._persistReadNotifIds();
    this._persistKnownNotifIds();

    const readIds = new Set(unread.map((n) => n.id));
    this.notifications.set(
      userId,
      list.map((n) => (readIds.has(n.id) ? { ...n, read: true } : n))
    );
    this.notify();

    // Personal documents only — see the docblock.
    const ownDocs = unread.filter((n) => n.userId === userId);
    if (ownDocs.length === 0) return;
    try {
      const batch = writeBatch(db);
      for (const n of ownDocs) {
        batch.set(doc(db, 'notifications', n.id), { read: true }, { merge: true });
      }
      await batch.commit();
    } catch (e: any) {
      console.warn('[Firestore] markNotificationsRead note (saved locally):', e?.message || e);
    }
  }

  public async markNotificationsRead(userId: string) {
    return this._markRead(userId, null);
  }

  /** Read state for a single notification — used when one is tapped. */
  public async markNotificationRead(userId: string, notifId: string) {
    return this._markRead(userId, [notifId]);
  }

  public async savePricingSettings(settings: PricingSettings) {
    this.pricingSettings = settings;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem('jamanot_pricing_store', JSON.stringify(this.pricingSettings));
      }
    } catch { }
    this.notify();
    try {
      await setDoc(doc(db, 'settings', 'pricing'), cleanForFirestore(settings), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] savePricingSettings note (saved locally):', e?.message || e);
    }
  }

  /**
   * Fetches the admin-configured helper display name (e.g. "Agent") once on
   * login and caches it in localStorage until the next login. Never attaches
   * a realtime listener so server reads happen only on login.
   */
  public async fetchHelperDisplayNameOnLogin(uid: string, options?: { force?: boolean }): Promise<string> {
    if (!uid) return getCachedHelperLabel();

    // If a fetch for this uid is already in progress (e.g. login method +
    // onAuthStateChanged firing together), reuse the single server request.
    if (this._helperLabelFetchPromise && this._helperLabelFetchedUidInMemory === uid) {
      return this._helperLabelFetchPromise;
    }

    // On normal page reloads while already logged in, return the cached value
    // without touching Firestore.
    if (!options?.force && hasCachedHelperLabelForLogin(uid)) {
      const cached = getCachedHelperLabel();
      this.helperDisplayName = cached;
      return cached;
    }

    // If we just fetched for this uid during the current login flow, skip duplicate read.
    if (this._helperLabelFetchedUidInMemory === uid && hasCachedHelperLabelForLogin(uid)) {
      return getCachedHelperLabel();
    }

    this._helperLabelFetchedUidInMemory = uid;
    let promise!: Promise<string>;
    promise = (async () => {
      try {
        const ref = doc(db, 'settings', 'terminology');
        const snap = await getDocFromServer(ref).catch(() => getDoc(ref));
        const raw = snap.exists() ? (snap.data()?.helperDisplayName as string | undefined) : undefined;
        const resolved = normalizeHelperLabel(raw);
        this.helperDisplayName = resolved;
        setCachedHelperLabel(resolved, uid);
        this.notify();
        return resolved;
      } catch (e: any) {
        console.warn('[Firestore] fetchHelperDisplayNameOnLogin note (using cache):', e?.message || e);
        const fallback = getCachedHelperLabel();
        this.helperDisplayName = fallback;
        return fallback;
      } finally {
        if (this._helperLabelFetchPromise === promise) {
          this._helperLabelFetchPromise = null;
        }
      }
    })();

    this._helperLabelFetchPromise = promise;
    return promise;
  }

  public resetHelperDisplayNameSession(): void {
    this._helperLabelFetchedUidInMemory = null;
    this._helperLabelFetchPromise = null;
    clearHelperLabelLoginSession();
  }

  /**
   * Saves the admin-configured helper display name to Firestore and updates
   * the local cache immediately for the current session.
   */
  public async saveHelperDisplayName(rawLabel: string): Promise<string> {
    const resolved = normalizeHelperLabel(rawLabel || DEFAULT_HELPER_LABEL);
    this.helperDisplayName = resolved;
    setCachedHelperLabel(resolved, this.currentUserId || undefined);
    this.notify();
    try {
      await setDoc(
        doc(db, 'settings', 'terminology'),
        { helperDisplayName: resolved, updatedAt: new Date().toISOString() },
        { merge: true }
      );
    } catch (e: any) {
      console.warn('[Firestore] saveHelperDisplayName note (saved locally):', e?.message || e);
    }
    return resolved;
  }

  public async addHelperAppAdmin(app: HelperApplication) {
    this.helperApplications.set(app.id, app);
    if (app.status === 'APPROVED') {
      const user = this.users.get(app.userId);
      if (user) {
        const isDedicated = app.applicationType === 'dedicated' || !app.applicationType;
        const updatedUser: UserProfile = {
          ...user,
          isHelper: true,
          helperType: isDedicated ? 'dedicated' : (user.helperType || 'commuter'),
          alternativePhone: app.whatsapp || user.alternativePhone,
        };
        this.users.set(app.userId, updatedUser);
        await this.saveUser(updatedUser);
      }
    }
    this.notify();
    try {
      await setDoc(doc(db, 'helperApplications', app.id), cleanForFirestore(app));
    } catch (e: any) {
      console.warn('[Firestore] addHelperAppAdmin note (saved locally):', e?.message || e);
    }
  }

  public async updateHelperApp(appId: string, updatedFields: Partial<HelperApplication>) {
    const existing = this.helperApplications.get(appId);
    if (!existing) return;
    const updated = { ...existing, ...updatedFields };
    this.helperApplications.set(appId, updated);

    const user = this.users.get(updated.userId);
    if (updated.status === 'APPROVED' && existing.status !== 'APPROVED') {
      if (user) {
        const isDedicated = updated.applicationType === 'dedicated' || !updated.applicationType;
        const updatedUser: UserProfile = {
          ...user,
          displayName: updated.legalName ? updated.legalName.trim() : user.displayName,
          isHelper: true,
          helperType: isDedicated ? 'dedicated' : (user.helperType || 'commuter'),
          alternativePhone: updated.whatsapp ? updated.whatsapp.trim() : user.alternativePhone,
        };
        this.users.set(updated.userId, updatedUser);
        await this.saveUser(updatedUser);
      }
    } else if (updated.status !== 'APPROVED' && existing.status === 'APPROVED') {
      if (user) {
        const updatedUser = {
          ...user,
          displayName: updated.legalName ? updated.legalName.trim() : user.displayName,
          isHelper: false,
          alternativePhone: updated.whatsapp ? updated.whatsapp.trim() : user.alternativePhone,
        };
        this.users.set(updated.userId, updatedUser);
        await this.saveUser(updatedUser);
      }
    } else if (user) {
      const needsNameUpdate = updatedFields.legalName && updatedFields.legalName.trim() !== user.displayName;
      const needsPhoneUpdate = updatedFields.whatsapp && updatedFields.whatsapp.trim() !== user.alternativePhone;
      if (needsNameUpdate || needsPhoneUpdate) {
        const updatedUser: UserProfile = {
          ...user,
          displayName: updatedFields.legalName ? updatedFields.legalName.trim() : user.displayName,
          alternativePhone: updatedFields.whatsapp ? updatedFields.whatsapp.trim() : user.alternativePhone,
        };
        this.users.set(updated.userId, updatedUser);
        await this.saveUser(updatedUser);
      }
    }

    this.notify();
    try {
      await setDoc(doc(db, 'helperApplications', appId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateHelperApp note (saved locally):', e?.message || e);
    }
  }

  public async deleteHelperApp(appId: string) {
    const existing = this.helperApplications.get(appId);
    if (existing && existing.status === 'APPROVED') {
      const user = this.users.get(existing.userId);
      if (user) {
        const updatedUser = {
          ...user,
          isHelper: false,
        };
        this.users.set(existing.userId, updatedUser);
        await this.saveUser(updatedUser);
      }
    }
    this.helperApplications.delete(appId);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'helperApplications', appId));
    } catch (e: any) {
      console.warn('[Firestore] deleteHelperApp note (saved locally):', e?.message || e);
    }
  }

  public async cancelHelperApp(appId: string) {
    const existing = this.helperApplications.get(appId);
    if (!existing) return;
    const updated: HelperApplication = {
      ...existing,
      status: 'CANCELED',
    };
    this.helperApplications.set(appId, updated);
    this.notify();
    try {
      await setDoc(doc(db, 'helperApplications', appId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] cancelHelperApp note (saved locally):', e?.message || e);
    }
  }

  public async saveShop(shop: Shop) {
    const normalizedShop = normalizeShopZoneFields(
      shop,
      this.pricingSettings?.allowedDeliveryAreas
    );
    const shopToSave: Shop = {
      ...normalizedShop,
      status: normalizedShop.status || 'Approved',
      isOpen: normalizedShop.isOpen !== undefined ? normalizedShop.isOpen : true,
      canReceiveOrders: normalizedShop.canReceiveOrders !== undefined ? normalizedShop.canReceiveOrders : true,
    };
    this.shops.set(shopToSave.id, shopToSave);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'shops', shopToSave.id), cleanForFirestore(shopToSave));
    } catch (e: any) {
      console.warn('[Firestore] saveShop note (saved locally):', e?.message || e);
    }
  }

  public async updateShop(shopId: string, updates: Partial<Shop>) {
    const existing = this.shops.get(shopId);
    if (!existing) return;
    const updated: Shop = normalizeShopZoneFields(
      { ...existing, ...updates, updatedAt: new Date().toISOString() },
      this.pricingSettings?.allowedDeliveryAreas
    );
    this.shops.set(shopId, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'shops', shopId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateShop note (saved locally):', e?.message || e);
    }
  }

  public async toggleShopOpenStatus(shopId: string, isOpen: boolean) {
    const existing = this.shops.get(shopId);
    if (!existing) return;
    const updated: Shop = { ...existing, isOpen, isActive: isOpen, updatedAt: new Date().toISOString() };
    this.shops.set(shopId, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'shops', shopId), { isOpen, isActive: isOpen, updatedAt: updated.updatedAt }, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] toggleShopOpenStatus note (saved locally):', e?.message || e);
    }
  }

  public async toggleShopActiveStatus(shopId: string, isActive: boolean) {
    return this.toggleShopOpenStatus(shopId, isActive);
  }

  public async toggleShopFeaturedStatus(shopId: string, isFeatured: boolean, featuredOrder?: number) {
    const existing = this.shops.get(shopId);
    if (!existing) return;
    const now = new Date().toISOString();
    const updates: Partial<Shop> = {
      isFeatured,
      updatedAt: now,
      featuredAt: isFeatured ? (existing.featuredAt || now) : undefined,
    };
    if (featuredOrder !== undefined) {
      updates.featuredOrder = featuredOrder;
    }
    const updated: Shop = { ...existing, ...updates };
    this.shops.set(shopId, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'shops', shopId), cleanForFirestore(updates), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] toggleShopFeaturedStatus note (saved locally):', e?.message || e);
    }
  }

  public async saveStoreProduct(product: StoreProduct) {
    const cleanProduct: StoreProduct = { ...product };
    const hasDiscount = typeof cleanProduct.discountRate === 'number' && cleanProduct.discountRate > 0;
    if (!hasDiscount) {
      delete cleanProduct.discountRate;
    }
    if (!cleanProduct.photoUrl) {
      delete cleanProduct.photoUrl;
    }
    if (!cleanProduct.category) {
      delete cleanProduct.category;
    }
    if (!cleanProduct.description) {
      delete cleanProduct.description;
    }
    if (!cleanProduct.priceOptions || cleanProduct.priceOptions.length === 0) {
      delete cleanProduct.priceOptions;
    }

    this.storeProducts.set(cleanProduct.id, cleanProduct);
    this._storeProductsCachedAt = 0;
    if (cleanProduct.storeId) {
      this._shopProductsFetchedAt.delete(cleanProduct.storeId);
    }
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      const firestoreData: Record<string, any> = cleanForFirestore(cleanProduct);
      if (!hasDiscount) {
        firestoreData.discountRate = deleteField();
      }
      if (!cleanProduct.photoUrl) {
        firestoreData.photoUrl = deleteField();
      }
      if (!cleanProduct.category) {
        firestoreData.category = deleteField();
      }
      if (!cleanProduct.description) {
        firestoreData.description = deleteField();
      }
      if (!cleanProduct.priceOptions || cleanProduct.priceOptions.length === 0) {
        firestoreData.priceOptions = deleteField();
      }

      await setDoc(doc(db, 'store_products', cleanProduct.id), firestoreData, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] saveStoreProduct note (saved locally):', e?.message || e);
    }
  }

  public async deleteStoreProduct(productId: string) {
    const existing = this.storeProducts.get(productId);
    if (existing?.storeId) {
      this._shopProductsFetchedAt.delete(existing.storeId);
    }
    this.storeProducts.delete(productId);
    this._storeProductsCachedAt = 0; // force fresh Firestore fetch on next loadStoreProducts()
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'store_products', productId));
    } catch (e: any) {
      console.warn('[Firestore] deleteStoreProduct note (saved locally):', e?.message || e);
    }
  }

  public async toggleProductStock(productId: string, inStock?: boolean) {
    const existing = this.storeProducts.get(productId);
    if (!existing) return;
    if (existing.storeId) {
      this._shopProductsFetchedAt.delete(existing.storeId);
    }
    const newStock = inStock !== undefined ? inStock : !existing.inStock;
    const updated: StoreProduct = {
      ...existing,
      inStock: newStock,
      updatedAt: new Date().toISOString(),
    };
    this.storeProducts.set(productId, updated);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'store_products', productId), { inStock: newStock, updatedAt: updated.updatedAt }, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] toggleProductStock note (saved locally):', e?.message || e);
    }
  }


  public async updateShopStatus(shopId: string, status: 'Approved' | 'Pending' | 'Rejected') {
    const existing = this.shops.get(shopId);
    const normalizedStatus: 'Approved' | 'Pending' | 'Rejected' = status;
    const appStatus: 'APPROVED' | 'PENDING' | 'REJECTED' =
      status === 'Approved' ? 'APPROVED' : status === 'Pending' ? 'PENDING' : 'REJECTED';

    if (existing) {
      const updatedShop: Shop = { ...existing, status: normalizedStatus, updatedAt: new Date().toISOString() };
      this.shops.set(shopId, updatedShop);
      try {
        await setDoc(doc(db, 'shops', shopId), cleanForFirestore(updatedShop), { merge: true });
      } catch (e: any) {
        console.warn('[Firestore] updateShopStatus note (saved locally):', e?.message || e);
      }
    }

    // Update associated StoreApplication if present
    const storeApp = Array.from(this.storeApplications.values()).find(
      (a) => a.id === existing?.applicationId || (existing?.ownerUserId && a.userId === existing.ownerUserId)
    );
    if (storeApp) {
      const updatedApp: StoreApplication = {
        ...storeApp,
        status: appStatus,
        reviewedAt: new Date().toISOString(),
      };
      this.storeApplications.set(storeApp.id, updatedApp);
      try {
        await setDoc(doc(db, 'storeApplications', storeApp.id), cleanForFirestore(updatedApp), { merge: true });
      } catch (_) { }
    }

    // Update owner user profile if present
    if (existing?.ownerUserId) {
      const storeOwner = await this.getUserForUpdate(existing.ownerUserId);
      if (storeOwner) {
        const isApproved = status === 'Approved';
        const isPending = status === 'Pending';
        const updatedUser: UserProfile = {
          ...storeOwner,
          isStore: isApproved || isPending,
          isStoreApproved: isApproved,
          storeId: isApproved || isPending ? shopId : undefined,
          lastActiveMode: isApproved ? 'store' : (storeOwner.lastActiveMode === 'store' ? 'customer' : storeOwner.lastActiveMode),
        };
        this.users.set(existing.ownerUserId, updatedUser);
        try { await this.saveUser(updatedUser); } catch (_) { }
      }
    }

    this.notify();
  }

  public async deleteShop(shopId: string) {
    let existing = this.shops.get(shopId);
    if (!existing) {
      try {
        const snap = await getDoc(doc(db, 'shops', shopId));
        if (snap.exists()) {
          existing = snap.data() as Shop;
        }
      } catch (_) { }
    }
    this.shops.delete(shopId);
    this.notify();

    try {
      await deleteDoc(doc(db, 'shops', shopId));
    } catch (e: any) {
      console.warn('[Firestore] deleteShop note (saved locally):', e?.message || e);
    }

    // Identify owner user ID(s)
    let ownerUserId = existing?.ownerUserId;
    if (!ownerUserId && shopId.startsWith('store-')) {
      ownerUserId = shopId.replace('store-', '');
    }

    const userIdsToRevoke = new Set<string>();
    if (ownerUserId) userIdsToRevoke.add(ownerUserId);

    this.users.forEach((u) => {
      if (u.storeId === shopId || (ownerUserId && u.uid === ownerUserId)) {
        userIdsToRevoke.add(u.uid);
      }
    });

    try {
      const uSnap = await getDocs(query(collection(db, 'users'), where('storeId', '==', shopId)));
      uSnap.forEach((d) => userIdsToRevoke.add(d.id));
    } catch (_) { }

    // Remove or cancel associated store applications
    const appIdsToDelete: string[] = [];
    this.storeApplications.forEach((app) => {
      if (app.id === existing?.applicationId || (ownerUserId && app.userId === ownerUserId)) {
        appIdsToDelete.push(app.id);
      }
    });

    try {
      if (existing?.applicationId) {
        await deleteDoc(doc(db, 'storeApplications', existing.applicationId));
      }
      if (ownerUserId) {
        const appSnap = await getDocs(query(collection(db, 'storeApplications'), where('userId', '==', ownerUserId)));
        appSnap.forEach((d) => {
          appIdsToDelete.push(d.id);
          deleteDoc(doc(db, 'storeApplications', d.id)).catch(() => { });
        });
      }
    } catch (_) { }

    appIdsToDelete.forEach((id) => this.storeApplications.delete(id));

    // Revoke store role and store flags on all associated users
    for (const uid of Array.from(userIdsToRevoke)) {
      const storeOwner = await this.getUserForUpdate(uid);
      const updatedUser: UserProfile = storeOwner
        ? {
          ...storeOwner,
          isStore: false,
          isStoreApproved: false,
          storeId: undefined,
          role: storeOwner.role === 'store' ? 'customer' : storeOwner.role,
          lastActiveMode: storeOwner.lastActiveMode === 'store' ? 'customer' : storeOwner.lastActiveMode,
        }
        : {
          uid,
          displayName: existing?.name || 'User',
          email: existing?.ownerUserEmail || '',
          role: 'customer',
          isHelper: false,
          isStore: false,
          isStoreApproved: false,
          storeId: undefined,
          lastActiveMode: 'customer',
          createdAt: new Date().toISOString(),
        };

      this.users.set(uid, updatedUser);
      try {
        await this.saveUser(updatedUser);
      } catch (_) { }

      try {
        await setDoc(
          doc(db, 'users', uid),
          {
            isStore: false,
            isStoreApproved: false,
            storeId: null,
            role: 'customer',
            lastActiveMode: 'customer',
          },
          { merge: true }
        );
      } catch (_) { }

      // Add a notification for the store owner
      this.addNotification({
        id: `notif-store-del-${Date.now()}`,
        userId: uid,
        title: 'স্টোর মুছে ফেলা হয়েছে',
        body: existing?.name
          ? `আপনার "${existing.name}" স্টোরটি মুছে ফেলা হয়েছে এবং আপনার অ্যাকাউন্ট সাধারণ কাস্টমার অ্যাকাউন্টে ফিরিয়ে দেওয়া হয়েছে।`
          : 'আপনার স্টোরটি মুছে ফেলা হয়েছে এবং আপনার অ্যাকাউন্ট সাধারণ কাস্টমার অ্যাকাউন্টে ফিরিয়ে দেওয়া হয়েছে।',
        read: false,
        createdAt: new Date().toISOString(),
      });
    }

    this.scheduleLocalStoreSave();
    this.notify();
  }

  public async submitOrderFeedback(feedback: OrderFeedback) {
    this.orderFeedbacks.set(feedback.id, feedback);
    const ord = this.orders.get(feedback.orderId);
    if (ord) {
      ord.feedback = feedback;
      this.orders.set(ord.id, ord);
      try {
        await updateDoc(doc(db, 'orders', ord.id), { feedback: cleanForFirestore(feedback) });
      } catch (e) {
        console.warn(e);
      }
    }
    this.notify();
    try {
      localStorage.setItem('jamanot_feedbacks_store', JSON.stringify(Array.from(this.orderFeedbacks.entries())));
    } catch (_) { }
    try {
      await setDoc(doc(db, 'orderFeedbacks', feedback.id), cleanForFirestore(feedback));
    } catch (e: any) {
      console.warn('[Firestore] submitOrderFeedback note (saved locally):', e?.message || e);
    }
  }

  public async deleteOrderFeedback(feedbackId: string) {
    const fb = this.orderFeedbacks.get(feedbackId);
    this.orderFeedbacks.delete(feedbackId);
    if (fb && fb.orderId) {
      const ord = this.orders.get(fb.orderId);
      if (ord) {
        delete ord.feedback;
        this.orders.set(ord.id, ord);
        try {
          await updateDoc(doc(db, 'orders', ord.id), { feedback: deleteField() });
        } catch (e: any) {
          console.warn('[Firestore] deleteOrderFeedback order update note:', e?.message || e);
        }
      }
    }
    this.notify();
    try {
      localStorage.setItem('jamanot_feedbacks_store', JSON.stringify(Array.from(this.orderFeedbacks.entries())));
    } catch (_) { }
    try {
      await deleteDoc(doc(db, 'orderFeedbacks', feedbackId));
    } catch (e: any) {
      console.warn('[Firestore] deleteOrderFeedback note (saved locally):', e?.message || e);
    }
  }

  public async updateOrderFeedbackReply(feedbackId: string, replyText: string, showUntil?: string, showFrom?: string) {
    const fb = this.orderFeedbacks.get(feedbackId);
    if (!fb) return;
    const updated: OrderFeedback = {
      ...fb,
      adminReply: replyText,
      adminReplyAt: new Date().toISOString(),
      adminReplyShowFrom: showFrom || undefined,
      adminReplyShowUntil: showUntil || undefined,
      adminReplyShownToCustomer: false, // reset so customer sees it again
    };
    this.orderFeedbacks.set(feedbackId, updated);
    this.notify();
    try {
      localStorage.setItem('jamanot_feedbacks_store', JSON.stringify(Array.from(this.orderFeedbacks.entries())));
    } catch (_) { }
    try {
      await setDoc(doc(db, 'orderFeedbacks', feedbackId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateOrderFeedbackReply error:', e?.message || e);
    }
  }

  public async markFeedbackReplyShown(feedbackId: string) {
    const fb = this.orderFeedbacks.get(feedbackId);
    if (!fb) return;
    const updated: OrderFeedback = { ...fb, adminReplyShownToCustomer: true };
    this.orderFeedbacks.set(feedbackId, updated);
    try {
      localStorage.setItem('jamanot_feedbacks_store', JSON.stringify(Array.from(this.orderFeedbacks.entries())));
    } catch (_) { }
    try {
      await setDoc(doc(db, 'orderFeedbacks', feedbackId), { adminReplyShownToCustomer: true }, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] markFeedbackReplyShown error:', e?.message || e);
    }
  }

  public async updateOrderFeedbackMutuallyDiscussed(feedbackId: string, mutuallyDiscussed: boolean = true) {
    const fb = this.orderFeedbacks.get(feedbackId);
    if (!fb) return;
    const updated: OrderFeedback = {
      ...fb,
      mutuallyDiscussed,
    };
    this.orderFeedbacks.set(feedbackId, updated);

    // Also update order mutuallyDiscussed flag and order.feedback if available
    if (fb.orderId) {
      const ord = this.orders.get(fb.orderId);
      if (ord) {
        ord.mutuallyDiscussed = mutuallyDiscussed;
        if (ord.feedback) {
          ord.feedback.mutuallyDiscussed = mutuallyDiscussed;
        }
        this.orders.set(ord.id, ord);
        try {
          await updateDoc(
            doc(db, 'orders', ord.id),
            cleanForFirestore({ mutuallyDiscussed, ...(ord.feedback ? { feedback: ord.feedback } : {}) })
          );
        } catch (e: any) {
          console.warn('[Firestore] updateOrderFeedbackMutuallyDiscussed order update note:', e?.message || e);
        }
      }
    }

    this.notify();
    try {
      localStorage.setItem('jamanot_feedbacks_store', JSON.stringify(Array.from(this.orderFeedbacks.entries())));
    } catch (_) { }
    try {
      await setDoc(doc(db, 'orderFeedbacks', feedbackId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateOrderFeedbackMutuallyDiscussed error:', e?.message || e);
    }
  }

  public async saveCustomModal(config: AdminCustomModalConfig) {
    const previous = this.customModals.get(config.id);
    this.customModals.set(config.id, config);
    this._modalsCachedAt = Date.now();
    this._fullReadAt.set('customModals', Date.now());
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      // Replace full document so cleared optional fields (startDate/endDate/startTime/endTime/linkUrl) are removed in Firestore
      await setDoc(doc(db, 'customModals', config.id), cleanForFirestore(config));
    } catch (e: any) {
      console.error('[Firestore] saveCustomModal failed:', e?.message || e);
      if (previous) {
        this.customModals.set(config.id, previous);
      } else {
        this.customModals.delete(config.id);
      }
      this.scheduleLocalStoreSave();
      this.notify();
      throw e;
    }
  }

  public async deleteCustomModal(modalId: string) {
    const previous = this.customModals.get(modalId);
    this.customModals.delete(modalId);
    this._modalsCachedAt = Date.now();
    this._fullReadAt.set('customModals', Date.now());
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'customModals', modalId));
    } catch (e: any) {
      console.error('[Firestore] deleteCustomModal failed:', e?.message || e);
      if (previous) {
        this.customModals.set(modalId, previous);
      }
      this.scheduleLocalStoreSave();
      this.notify();
      throw e;
    }
  }

  public async addFeeSuggestion(suggestion: FeeSuggestion) {
    this.feeSuggestions.set(suggestion.id, suggestion);
    this.notify();
    try {
      await setDoc(doc(db, 'feeSuggestions', suggestion.id), cleanForFirestore(suggestion));
    } catch (e: any) {
      console.warn('[Firestore] addFeeSuggestion note (saved locally):', e?.message || e);
    }
  }

  public async deleteFeeSuggestion(id: string) {
    this.feeSuggestions.delete(id);
    this.notify();
    try {
      await deleteDoc(doc(db, 'feeSuggestions', id));
    } catch (e: any) {
      console.warn('[Firestore] deleteFeeSuggestion note (saved locally):', e?.message || e);
    }
  }

  // ─── Gamification & Rewards CRUD ──────────────────────────────────────────

  public async submitRewardClaim(claimData: Omit<RewardClaim, 'id' | 'createdAt' | 'status'>): Promise<RewardClaim> {
    // Check if user already has an active pending claim for the same prize
    const hasPending = Array.from(this.rewardClaims.values()).some(
      (c) => c.userId === claimData.userId && c.prizeId === claimData.prizeId && c.status === 'PENDING'
    );
    if (hasPending) {
      throw new Error('এই পুরস্কারের একটি দাবি ইতোমধ্যে অপেক্ষমাণ রয়েছে। এডমিনের অনুমোদন বা বাতিলের পর পুনরায় চেষ্টা করুন।');
    }

    const claim: RewardClaim = {
      ...claimData,
      id: `claim-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    };
    this.rewardClaims.set(claim.id, claim);
    this.notify();
    try {
      await setDoc(doc(db, 'rewardClaims', claim.id), cleanForFirestore(claim));
    } catch (e: any) {
      console.warn('[Firestore] submitRewardClaim note (saved locally):', e?.message || e);
    }
    return claim;
  }

  public async approveRewardClaim(claimId: string, reviewNote?: string, reviewedBy?: string): Promise<boolean> {
    const claim = this.rewardClaims.get(claimId);
    if (!claim) return false;

    // Deduct coins from user profile
    let user = this.users.get(claim.userId);
    if (!user) {
      user = (await this.fetchUserFromFirestore(claim.userId)) || undefined;
    }
    const reqCoins = Number(claim.requiredCoins) || 0;
    const currentCoins = typeof user?.coins === 'number' ? user.coins : 0;
    const updatedCoins = Math.max(0, currentCoins - reqCoins);
    if (user) {
      const updatedUser: UserProfile = {
        ...user,
        coins: updatedCoins,
      };
      this.users.set(claim.userId, updatedUser);
      this.notify();
    }
    try {
      await setDoc(doc(db, 'users', claim.userId), { coins: updatedCoins }, { merge: true });
    } catch (e) {
      console.warn('[Firestore] approveRewardClaim user coins update error:', e);
    }

    const updatedClaim: RewardClaim = {
      ...claim,
      status: 'APPROVED',
      reviewedAt: new Date().toISOString(),
      reviewNote: reviewNote || 'অনুমোদিত',
      reviewedBy: reviewedBy || 'Admin',
    };
    this.rewardClaims.set(claimId, updatedClaim);
    this.notify();

    try {
      await setDoc(doc(db, 'rewardClaims', claimId), cleanForFirestore(updatedClaim), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] approveRewardClaim note:', e);
    }

    // Send notification to customer
    await this.addNotification({
      id: `notif-reward-${Date.now()}`,
      userId: claim.userId,
      title: '🎉 পুরস্কার দাবি অনুমোদিত হয়েছে!',
      body: `অভিনন্দন! আপনার "${claim.prizeTitle}" পুরস্কার দাবিটি সফলভাবে অনুমোদিত হয়েছে। আপনার অ্যাকাউন্ট থেকে ${claim.requiredCoins} কয়েন কর্তন করা হয়েছে।${reviewNote ? ` (নোট: ${reviewNote})` : ''}`,
      read: false,
      createdAt: new Date().toISOString(),
      type: 'reward_approved',
    });

    return true;
  }

  public async rejectRewardClaim(claimId: string, reason?: string, reviewedBy?: string): Promise<boolean> {
    const claim = this.rewardClaims.get(claimId);
    if (!claim) return false;

    const updatedClaim: RewardClaim = {
      ...claim,
      status: 'REJECTED',
      reviewedAt: new Date().toISOString(),
      reviewNote: reason || 'বাতিল করা হয়েছে',
      reviewedBy: reviewedBy || 'Admin',
    };
    this.rewardClaims.set(claimId, updatedClaim);
    this.notify();

    try {
      await setDoc(doc(db, 'rewardClaims', claimId), cleanForFirestore(updatedClaim), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] rejectRewardClaim note:', e);
    }

    // Send notification to customer
    await this.addNotification({
      id: `notif-reward-${Date.now()}`,
      userId: claim.userId,
      title: '❌ পুরস্কার দাবি বাতিল করা হয়েছে',
      body: `আপনার "${claim.prizeTitle}" পুরস্কার দাবিটি বাতিল করা হয়েছে। কারণ: ${reason || 'অনুরোধটি প্রক্রিয়াকরণ করা সম্ভব হয়নি। বিস্তারিত জানতে যোগাযোগ করুন।'}`,
      read: false,
      createdAt: new Date().toISOString(),
      type: 'reward_rejected',
    });

    return true;
  }

  public async saveRewardPrize(prize: RewardPrize): Promise<void> {
    this.rewardPrizes.set(prize.id, prize);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'rewardPrizes', prize.id), cleanForFirestore(prize), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] saveRewardPrize note (saved locally):', e?.message || e);
    }
  }

  public async deleteRewardPrize(prizeId: string): Promise<void> {
    this.rewardPrizes.delete(prizeId);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'rewardPrizes', prizeId));
    } catch (e: any) {
      console.warn('[Firestore] deleteRewardPrize note (saved locally):', e?.message || e);
    }
  }

  public async awardCoinsToCustomer(userId: string, earnedCoins: number, orderId?: string) {
    if (!userId || !earnedCoins || earnedCoins <= 0) return;

    // 1. Update in-memory user if present
    const customer = this.users.get(userId);
    if (customer) {
      const credited = new Set(customer.creditedOrderIds || []);
      if (orderId) credited.add(orderId);
      const newCoinBalance = (customer.coins || 0) + earnedCoins;
      const newTotalEarned = (customer.totalEarnedCoins || 0) + earnedCoins;
      const updatedCustomer: UserProfile = {
        ...customer,
        coins: newCoinBalance,
        totalEarnedCoins: newTotalEarned,
        creditedOrderIds: Array.from(credited),
      };
      this.users.set(userId, updatedCustomer);
      this.notify();
    }

    if (orderId && typeof localStorage !== 'undefined') {
      localStorage.setItem(`credited_order_coins_${userId}_${orderId}`, 'true');
    }

    // 2. Atomic Firestore update so it always succeeds regardless of memory state
    try {
      const payload: any = {
        coins: increment(earnedCoins),
        totalEarnedCoins: increment(earnedCoins),
      };
      if (orderId) {
        payload.creditedOrderIds = arrayUnion(orderId);
      }
      await setDoc(doc(db, 'users', userId), payload, { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] awardCoinsToCustomer error:', e?.message || e);
    }
  }

  public async ensureCustomerOrderCoinsAwarded(_userId: string, _order: Order) {
    // Coins for orders are awarded strictly on completion status change (DELIVERED) in updateOrder/updateOrderStatus.
    // Kept as a safe no-op to prevent retroactively inflating coins on settings changes or snapshot fetches.
    return;
  }

  public async reconcileCustomerCoins(_userId: string) {
    // Coins for orders are awarded strictly on completion status change (DELIVERED) in updateOrder/updateOrderStatus.
    // Kept as a safe no-op to prevent retroactively re-awarding coins when service coins are updated in Admin panel.
    return;
  }

  public async updateUserCoins(
    userId: string,
    newCoins: number,
    reason?: string
  ): Promise<{ success: boolean; user?: UserProfile; delta: number }> {
    if (!userId) return { success: false, delta: 0 };
    let user = this.users.get(userId);
    if (!user) {
      user = (await this.fetchUserFromFirestore(userId)) || undefined;
      if (!user) return { success: false, delta: 0 };
    }

    const cleanCoins = Math.max(0, Math.floor(newCoins));
    const oldCoins = typeof user.coins === 'number' ? user.coins : 0;
    const delta = cleanCoins - oldCoins;

    let updatedLifetime = user.totalEarnedCoins || 0;
    if (delta > 0) {
      updatedLifetime = Math.max(updatedLifetime, oldCoins) + delta;
    }

    const updatedUser: UserProfile = {
      ...user,
      coins: cleanCoins,
      totalEarnedCoins: updatedLifetime,
    };

    this.users.set(userId, updatedUser);
    this.notify();

    // 1. Sync to Firestore
    try {
      await setDoc(
        doc(db, 'users', userId),
        {
          coins: cleanCoins,
          totalEarnedCoins: updatedLifetime,
        },
        { merge: true }
      );
    } catch (e: any) {
      console.warn('[Firestore] updateUserCoins sync error:', e?.message || e);
    }

    // 2. Add in-app notification to the user so they know their coins were modified
    try {
      const notifTitle =
        delta > 0
          ? `🎁 +${delta} জামানত কয়েন যোগ হয়েছে!`
          : delta < 0
            ? `🪙 ${delta} জামানত কয়েন সমন্বয় করা হয়েছে`
            : `🪙 জামানত কয়েন আপডেট করা হয়েছে`;

      const notifBody =
        delta > 0
          ? `এডমিন আপনার অ্যাকাউন্টে +${delta} কয়েন যোগ করেছেন। বর্তমান কয়েন ব্যালেন্স: ${cleanCoins} কয়েন।${reason ? ` (নোট: ${reason})` : ''}`
          : delta < 0
            ? `এডমিন আপনার অ্যাকাউন্টের কয়েন ব্যালেন্স সমন্বয় করে ${cleanCoins} কয়েন নির্ধারণ করেছেন (${delta} কয়েন)।${reason ? ` (নোট: ${reason})` : ''}`
            : `এডমিন আপনার অ্যাকাউন্টের কয়েন ব্যালেন্স ${cleanCoins} কয়েন নিশ্চিত করেছেন।${reason ? ` (নোট: ${reason})` : ''}`;

      await this.addNotification({
        id: `notif-${Date.now()}-coins-adj`,
        userId: userId,
        title: notifTitle,
        body: notifBody,
        createdAt: new Date().toISOString(),
        read: false,
        type: 'coins_earned',
      });
    } catch (e) {
      console.warn('[Firestore] updateUserCoins notif error:', e);
    }

    return { success: true, user: updatedUser, delta };
  }

  public async deductCoinsForFreeDelivery(userId: string, coinsToDeduct: number, orderId: string): Promise<boolean> {
    if (!userId || !coinsToDeduct || coinsToDeduct <= 0) return false;

    try {
      // Always fetch fresh coin balance from Firestore — do NOT rely on local cache.
      // This ensures correctness when called from any device (helper, admin, etc.)
      // where the customer's profile may not be loaded locally.
      const userSnap = await getDoc(doc(db, 'users', userId));
      if (!userSnap.exists()) {
        console.warn('[deductCoinsForFreeDelivery] User not found:', userId);
        return false;
      }
      const freshUser = userSnap.data() as UserProfile;
      const currentCoins = typeof freshUser.coins === 'number' ? freshUser.coins : 0;
      const updatedCoins = Math.max(0, currentCoins - coinsToDeduct);

      // Update locally if the user is cached
      const cachedUser = this.users.get(userId);
      if (cachedUser) {
        this.users.set(userId, { ...cachedUser, coins: updatedCoins });
        this.notify();
      }

      // Persist to Firestore
      await setDoc(doc(db, 'users', userId), { coins: updatedCoins }, { merge: true });

      // Record a coin transaction for the deduction
      const txId = `ctx-free-delivery-${orderId}-${Date.now()}`;
      const tx: CoinTransaction = {
        id: txId,
        userId,
        amount: -coinsToDeduct,
        type: 'FREE_DELIVERY',
        description: `Free delivery redeemed for order #${orderId}`,
        orderId,
        createdAt: new Date().toISOString(),
      };
      setDoc(doc(db, 'coinTransactions', txId), cleanForFirestore(tx)).catch(() => { });

      return true;
    } catch (e) {
      console.warn('[Firestore] deductCoinsForFreeDelivery error:', e);
      return false;
    }
  }

  // ─── Referral System ───────────────────────────────────────────────────────

  public async createReferral(data: {
    referrerId: string;
    referrerName: string;
    friendPhone: string;
    referrerPhone?: string;
    referrerEmail?: string;
  }): Promise<Referral> {
    const normalized = normalizePhoneNumber(data.friendPhone);
    if (!normalized || normalized.length < 10) {
      throw new Error('দয়া করে সঠিক মোবাইল/হোয়াটসঅ্যাপ নম্বর দিন');
    }

    // Check if referral for this number already exists by this referrer
    const existing = Array.from(this.referrals.values()).find(
      (r) => r.referrerId === data.referrerId && r.normalizedPhone === normalized
    );
    if (existing) {
      return existing;
    }

    const id = `ref_${data.referrerId}_${normalized}`;
    const referral: Referral = {
      id,
      referrerId: data.referrerId,
      referrerName: data.referrerName,
      referrerPhone: data.referrerPhone,
      referrerEmail: data.referrerEmail,
      friendPhone: data.friendPhone.trim(),
      normalizedPhone: normalized,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    };

    this.referrals.set(id, referral);
    this.scheduleLocalStoreSave();
    this.notify();

    try {
      await setDoc(doc(db, 'referrals', id), cleanForFirestore(referral), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] createReferral save note:', e?.message || e);
    }

    return referral;
  }

  public async fetchReferralsForUser(userId: string): Promise<Referral[]> {
    if (!userId) return [];
    try {
      const q = query(
        collection(db, 'referrals'),
        where('referrerId', '==', userId),
        limit(200)
      );
      const snap = await getDocs(q);
      const list: Referral[] = [];
      snap.docs.forEach((d) => {
        const ref = d.data() as Referral;
        this.referrals.set(d.id, ref);
        list.push(ref);
      });
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] fetchReferralsForUser error:', e);
      return Array.from(this.referrals.values()).filter((r) => r.referrerId === userId);
    }
  }

  public async fetchAllReferrals(): Promise<Referral[]> {
    try {
      const q = query(collection(db, 'referrals'), orderBy('createdAt', 'desc'), limit(500));
      const snap = await getDocs(q);
      const list: Referral[] = [];
      snap.docs.forEach((d) => {
        const ref = d.data() as Referral;
        this.referrals.set(d.id, ref);
        list.push(ref);
      });
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] fetchAllReferrals error:', e);
      return Array.from(this.referrals.values());
    }
  }

  public async hasUserCompletedOrder(userId: string): Promise<boolean> {
    if (!userId) return false;
    const user = this.users.get(userId);
    if (user?.creditedOrderIds && user.creditedOrderIds.length > 0) return true;
    if (
      Array.from(this.orders.values()).some(
        (o) => o.customerId === userId && (o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED')
      )
    ) {
      return true;
    }
    try {
      const q = query(
        collection(db, 'orders'),
        where('customerId', '==', userId),
        where('status', '==', 'DELIVERED'),
        limit(1)
      );
      const snap = await getDocs(q);
      return !snap.empty;
    } catch {
      return false;
    }
  }

  public async processOrderReferralReward(order: Order): Promise<void> {
    if (!order || !order.id || !order.customerId) return;

    // Collect candidate phone numbers for the customer who placed this order
    const candidatePhones = new Set<string>();
    if (order.customerPhone) candidatePhones.add(normalizePhoneNumber(order.customerPhone));
    if (order.alternativePhone) candidatePhones.add(normalizePhoneNumber(order.alternativePhone));

    const customer = this.users.get(order.customerId);
    if (customer?.phoneNumber) candidatePhones.add(normalizePhoneNumber(customer.phoneNumber));
    if (customer?.alternativePhone) candidatePhones.add(normalizePhoneNumber(customer.alternativePhone));

    candidatePhones.delete('');

    const referredBy = order.referredBy || customer?.referredBy;

    // 1. Check in-memory pending referrals first
    let matchingReferral: Referral | undefined = Array.from(this.referrals.values()).find(
      (r) =>
        r.status === 'PENDING' &&
        r.referrerId !== order.customerId &&
        (candidatePhones.has(r.normalizedPhone) || (referredBy && r.referrerId === referredBy))
    );

    // 2. Check in-memory completed referrals for repeat eligible orders
    let existingCompletedReferral: Referral | undefined = Array.from(this.referrals.values()).find(
      (r) =>
        r.status === 'COMPLETED' &&
        r.referrerId !== order.customerId &&
        (r.referredUserId === order.customerId || candidatePhones.has(r.normalizedPhone) || (referredBy && r.referrerId === referredBy))
    );

    // 3. If not found in memory, query Firestore for pending referral
    if (!matchingReferral) {
      try {
        const phoneList = Array.from(candidatePhones);
        if (phoneList.length > 0) {
          const q = query(
            collection(db, 'referrals'),
            where('status', '==', 'PENDING'),
            where('normalizedPhone', 'in', phoneList.slice(0, 10)),
            limit(1)
          );
          const snap = await getDocs(q);
          if (!snap.empty) {
            const found = snap.docs[0].data() as Referral;
            if (found.referrerId !== order.customerId) {
              matchingReferral = found;
            }
          }
        }
      } catch (e) {
        console.warn('[Firestore] processOrderReferralReward query note:', e);
      }
    }

    // 4. Also check by referredBy query if still not found
    if (!matchingReferral && referredBy && referredBy !== order.customerId) {
      try {
        const q = query(
          collection(db, 'referrals'),
          where('referrerId', '==', referredBy),
          where('status', '==', 'PENDING'),
          limit(10)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
          matchingReferral = snap.docs[0].data() as Referral;
        }
      } catch (e) {
        console.warn('[Firestore] processOrderReferralReward referredBy query note:', e);
      }
    }

    // 5. If still no referral found, check if customer was already linked in completed referrals
    if (!matchingReferral && !existingCompletedReferral && !referredBy) {
      try {
        const q = query(
          collection(db, 'referrals'),
          where('status', '==', 'COMPLETED'),
          where('referredUserId', '==', order.customerId),
          limit(1)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
          existingCompletedReferral = snap.docs[0].data() as Referral;
        }
      } catch (e) {
        // ignore
      }
    }

    // If no referral record and no referral link exists for this customer, nothing to do
    if (!matchingReferral && !existingCompletedReferral && !referredBy) return;

    const now = new Date().toISOString();

    // ── A. REFERRER REWARD: Award coins to the referrer on the 1st completed order ──
    if (matchingReferral && matchingReferral.status === 'PENDING') {
      const rewardCoins = this.pricingSettings.referralRewardCoins ?? 20;

      const updatedReferral: Referral = {
        ...matchingReferral,
        status: 'COMPLETED',
        completedAt: now,
        completedOrderId: order.id,
        referredUserId: order.customerId,
        referredUserName: order.customerName || customer?.displayName || 'Customer',
        rewardedCoins: rewardCoins,
      };

      this.referrals.set(updatedReferral.id, updatedReferral);
      this.scheduleLocalStoreSave();
      this.notify();

      // Award coins to referrer
      await this.awardCoinsToCustomer(updatedReferral.referrerId, rewardCoins, order.id);

      // Persist completed referral in Firestore
      try {
        await setDoc(doc(db, 'referrals', updatedReferral.id), cleanForFirestore(updatedReferral), { merge: true });
      } catch (e) {
        console.warn('[Firestore] update referral note:', e);
      }

      // Send celebration notification to referrer
      this.addNotification({
        id: `notif-${Date.now()}-ref-reward-${order.id}`,
        userId: updatedReferral.referrerId,
        title: '🎉 রেফারেল রিওয়ার্ড পেয়েছেন!',
        body: `আপনার রেফার করা বন্ধু (${order.customerName || updatedReferral.friendPhone}) অর্ডার সফলভাবে ডেলিভারি সম্পন্ন করেছেন! আপনি +${rewardCoins} জামানত কয়েন রিওয়ার্ড পেয়েছেন।`,
        orderId: order.id,
        read: false,
        createdAt: now,
        targetRole: 'customer',
        type: 'coins_earned',
      });
    }

    // ── B. REFERRED CUSTOMER REWARD: Award coins to the newly referred customer ──
    const customerId = order.customerId;
    const referredCustomerBonus = this.pricingSettings.referredUserRewardCoins ?? 10;
    const orderLimit = Math.max(1, this.pricingSettings.referredUserRewardOrderLimit ?? 1);

    // Count how many orders this customer already received referredUserCoinsAwarded for
    const previousRewardedCount = Array.from(this.orders.values()).filter(
      (o) => o.customerId === customerId && o.id !== order.id && Boolean(o.referredUserCoinsAwarded)
    ).length;

    if (!order.referredUserCoinsAwarded && previousRewardedCount < orderLimit && referredCustomerBonus > 0) {
      // Award coins to the newly referred customer
      await this.awardCoinsToCustomer(customerId, referredCustomerBonus, order.id);

      // Record on this order
      order.referredUserCoinsAwarded = referredCustomerBonus;
      this.orders.set(order.id, { ...order, referredUserCoinsAwarded: referredCustomerBonus });
      try {
        await setDoc(doc(db, 'orders', order.id), { referredUserCoinsAwarded: referredCustomerBonus }, { merge: true });
      } catch (e) {
        console.warn('[Firestore] update order referredUserCoinsAwarded note:', e);
      }

      // Update customer profile with referredBy and incremented count
      const referrerUid = matchingReferral?.referrerId || existingCompletedReferral?.referrerId || referredBy;
      const newRewardedCount = previousRewardedCount + 1;
      const custProfile = this.users.get(customerId);
      if (custProfile) {
        this.users.set(customerId, {
          ...custProfile,
          referredOrdersRewardedCount: newRewardedCount,
          referredBy: custProfile.referredBy || referrerUid,
        });
      }
      try {
        await setDoc(
          doc(db, 'users', customerId),
          {
            referredOrdersRewardedCount: newRewardedCount,
            referredBy: custProfile?.referredBy || referrerUid,
          },
          { merge: true }
        );
      } catch (e) {
        console.warn('[Firestore] update user referredOrdersRewardedCount note:', e);
      }

      // Celebration notification to the newly referred customer. It arrives
      // with their order's completion notice, so it has no buzz of its own.
      this.addNotification({
        id: `notif-${Date.now()}-ref-customer-bonus-${order.id}`,
        userId: customerId,
        title: '🎉 রেফারেল বোনাস কয়েন পেয়েছেন!',
        body: `রেফারেল সুবিধার মাধ্যমে সফলভাবে ডেলিভারি সম্পন্ন করায় আপনি পেয়েছেন +${referredCustomerBonus} জামানত কয়েন! (${newRewardedCount}/${orderLimit} অর্ডার)`,
        orderId: order.id,
        read: false,
        createdAt: now,
        targetRole: 'customer',
        type: ORDER_FOLLOWUP_TYPE,
      });
    }

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem('jamanot_pending_referral');
      } catch (_) { }
    }
  }

  // ─── Store Application CRUD ───────────────────────────────────────────────

  public async submitStoreApp(app: StoreApplication) {
    this.storeApplications.set(app.id, app);
    this.notify();
    try {
      await setDoc(doc(db, 'storeApplications', app.id), cleanForFirestore(app));
    } catch (e: any) {
      console.warn('[Firestore] submitStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async updateStoreApp(appId: string, updatedFields: Partial<StoreApplication>) {
    const existing = this.storeApplications.get(appId);
    if (!existing) return;
    const updated = { ...existing, ...updatedFields };
    this.storeApplications.set(appId, updated);
    if (updatedFields.photoUrl !== undefined) {
      const shopId = `store-${existing.userId}`;
      const shop = this.shops.get(shopId) || Array.from(this.shops.values()).find(s => s.applicationId === appId || s.ownerUserId === existing.userId);
      if (shop) {
        this.updateShop(shop.id, { photoUrl: updatedFields.photoUrl });
      }
    }
    this.notify();
    try {
      await setDoc(doc(db, 'storeApplications', appId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] updateStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async cancelStoreApp(appId: string) {
    const existing = this.storeApplications.get(appId);
    if (!existing) return;
    const updated: StoreApplication = { ...existing, status: 'CANCELED' };
    this.storeApplications.set(appId, updated);
    this.notify();
    try {
      await setDoc(doc(db, 'storeApplications', appId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] cancelStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async approveStoreApp(appId: string, reviewNote?: string) {
    const existing = this.storeApplications.get(appId);
    if (!existing) return;
    const updated: StoreApplication = {
      ...existing,
      status: 'APPROVED',
      reviewedAt: new Date().toISOString(),
      reviewNote: reviewNote || '',
    };
    this.storeApplications.set(appId, updated);

    // Create / update Shop document so this store appears in the helpers' shop list
    const shopId = `store-${existing.userId}`;
    const shop: Shop = normalizeShopZoneFields(
      {
        id: shopId,
        name: existing.storeName,
        type: resolveStoreTypeValue(existing.storeType, this.pricingSettings?.storeTypes),
        description: existing.storeDescription,
        photoUrl: existing.photoUrl,
        contactPerson: existing.ownerName,
        whatsapp: existing.ownerWhatsapp,
        managerName: existing.managerName,
        managerWhatsapp: existing.managerWhatsapp,
        location: existing.location,
        addedByHelperId: existing.userId,
        addedByHelperName: existing.userName,
        ownerUserId: existing.userId,
        ownerUserEmail: existing.userEmail,
        applicationId: existing.id,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
        commissionPercent: existing.commissionPercent,
        status: 'Approved',
        canReceiveOrders: true,
        areaId: existing.areaId,
        areaIds: existing.areaIds,
        isGlobal: existing.isGlobal,
        bkashNumber: existing.bkashNumber,
        bkashType: existing.bkashType,
        nagadNumber: existing.nagadNumber,
        nagadType: existing.nagadType,
        bankName: existing.bankName,
        bankAccountName: existing.bankAccountName,
        bankAccountNumber: existing.bankAccountNumber,
        bankBranch: existing.bankBranch,
        bankRouting: existing.bankRouting,
      },
      this.pricingSettings?.allowedDeliveryAreas
    );
    this.shops.set(shopId, shop);

    // Update user profile: mark as approved store
    const storeOwner = await this.getUserForUpdate(existing.userId);
    if (storeOwner) {
      const updatedUser: UserProfile = {
        ...storeOwner,
        isStore: true,
        isStoreApproved: true,
        storeId: shopId,
        lastActiveMode: 'store',
      };
      this.users.set(existing.userId, updatedUser);
      try { await this.saveUser(updatedUser); } catch (_) { }
    } else {
      // Owner's profile document is missing — still persist the store flags so the
      // owner lands on the store dashboard the next time they sign in.
      try {
        await setDoc(
          doc(db, 'users', existing.userId),
          cleanForFirestore({
            uid: existing.userId,
            email: existing.userEmail,
            displayName: existing.userName,
            isStore: true,
            isStoreApproved: true,
            storeId: shopId,
            lastActiveMode: 'store',
          }),
          { merge: true }
        );
      } catch (_) { }
    }

    // Notify store owner that application was approved (Requirement 4)
    this.addNotification({
      id: coalescedNotifId('store-approve', appId),
      userId: existing.userId,
      title: 'আপনার স্টোর অ্যাপ্লিকেশন অনুমোদন করা হয়েছে!',
      body: `অভিনন্দন! আপনার স্টোর "${existing.storeName}" এডমিন দ্বারা অনুমোদিত হয়েছে। এখন আপনি অর্ডার পেতে পারেন।`,
      read: false,
      createdAt: new Date().toISOString(),
    });

    this.notify();
    try {
      await setDoc(doc(db, 'storeApplications', appId), cleanForFirestore(updated), { merge: true });
      await setDoc(doc(db, 'shops', shopId), cleanForFirestore(shop), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] approveStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async rejectStoreApp(appId: string, reviewNote?: string) {
    const existing = this.storeApplications.get(appId);
    if (!existing) return;
    const updated: StoreApplication = {
      ...existing,
      status: 'REJECTED',
      reviewedAt: new Date().toISOString(),
      reviewNote: reviewNote || '',
    };
    this.storeApplications.set(appId, updated);

    // Notify store owner that application was rejected (Requirement 4)
    this.addNotification({
      id: coalescedNotifId('store-reject', appId),
      userId: existing.userId,
      title: 'আপনার স্টোর অ্যাপ্লিকেশন বাতিল করা হয়েছে',
      body: `দুঃখিত, আপনার স্টোর "${existing.storeName}" এর অ্যাপ্লিকেশনটি বাতিল করা হয়েছে। ${reviewNote ? 'কারণ: ' + reviewNote : ''}`,
      read: false,
      createdAt: new Date().toISOString(),
    });

    this.notify();
    try {
      await setDoc(doc(db, 'storeApplications', appId), cleanForFirestore(updated), { merge: true });
    } catch (e: any) {
      console.warn('[Firestore] rejectStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async deleteStoreApp(appId: string) {
    const existing = this.storeApplications.get(appId);
    // If the app was APPROVED, revoke user's store flags and remove the linked shop
    if (existing && existing.status === 'APPROVED') {
      const shopId = `store-${existing.userId}`;
      this.shops.delete(shopId);
      try { await deleteDoc(doc(db, 'shops', shopId)); } catch (_) { }

      const storeOwner = await this.getUserForUpdate(existing.userId);
      if (storeOwner) {
        const updatedUser: UserProfile = {
          ...storeOwner,
          isStore: false,
          isStoreApproved: false,
          storeId: undefined,
          role: storeOwner.role === 'store' ? 'customer' : storeOwner.role,
          lastActiveMode: storeOwner.lastActiveMode === 'store' ? 'customer' : storeOwner.lastActiveMode,
        };
        this.users.set(existing.userId, updatedUser);
        try { await this.saveUser(updatedUser); } catch (_) { }
      }
    }
    this.storeApplications.delete(appId);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await deleteDoc(doc(db, 'storeApplications', appId));
    } catch (e: any) {
      console.warn('[Firestore] deleteStoreApp note (saved locally):', e?.message || e);
    }
  }

  public async blockStoreUser(userId: string, reason: string) {
    const storeOwner = await this.getUserForUpdate(userId);
    if (!storeOwner) return;
    const updatedUser: UserProfile = {
      ...storeOwner,
      isBlocked: true,
      blockedReason: reason,
      isStore: false,
      isStoreApproved: false,
    };
    this.users.set(userId, updatedUser);
    // Also block any shops owned by this user
    Array.from(this.shops.entries()).forEach(([id, s]) => {
      if (s.ownerUserId === userId || id === `store-${userId}`) {
        this.blockShop(id, true, reason, 'Admin');
      }
    });
    this.scheduleLocalStoreSave();
    this.notify();
    try { await this.saveUser(updatedUser); } catch (_) { }
  }

  /**
   * Admin: every user. Read in pages (_scanCollection) and kept for the session,
   * since the user and helper tabs call this on each search and page change and
   * the admin modals on each open. Pass force to read it again.
   */
  public async getAllUsers(force = false): Promise<UserProfile[]> {
    if (!this._allUsersPromise || force) {
      const load = async () => {
        try {
          const docs = await this._scanCollection('users');
          // The admin left admin mode while this was reading: every user's
          // profile has no place in another role's store (or its cache).
          if (!this._listenersRole?.startsWith('admin:')) {
            this._allUsersPromise = null;
            return;
          }
          const map = new Map<string, UserProfile>();
          docs.forEach((d) => {
            const u = d.data() as UserProfile;
            const uid = u.uid || d.id;
            if (uid) map.set(uid, { ...u, uid });
          });
          this.users = map;
          this.scheduleLocalStoreSave();
          this.notify();
        } catch (e) {
          console.warn('[Firestore] getAllUsers error:', e);
          this._allUsersPromise = null; // let the next call try again
        }
      };
      this._allUsersPromise = load();
    }
    await this._allUsersPromise;
    return Array.from(this.users.values());
  }

  /**
   * Whether `collection` was read in full recently enough to answer from the
   * store instead of downloading it again.
   *
   * The admin's lists fetch the whole collection as soon as a filter, a search
   * or a later page is used, and did so again on every change of any of them:
   * typing a search, then picking a status, then turning a page downloaded
   * every withdrawal three times. After a full read the store holds the
   * collection, and this device's own edits keep it current, so the store is
   * the answer for the next couple of minutes. Refresh asks again regardless.
   */
  private isFullReadFresh(collectionName: string): boolean {
    const at = this._fullReadAt.get(collectionName);
    return at !== undefined && Date.now() - at < FULL_READ_TTL_MS;
  }

  public async getAllShops(force = false): Promise<Shop[]> {
    if (!force && this.isFullReadFresh('shops')) return Array.from(this.shops.values());
    try {
      const snap = await getDocs(collection(db, 'shops'));
      const list: Shop[] = [];
      const map = new Map<string, Shop>();
      snap.forEach((docSnap) => {
        const s = docSnap.data() as Shop;
        const id = s.id || docSnap.id;
        if (id) {
          const shopObj = { ...s, id };
          map.set(id, shopObj);
          list.push(shopObj);
        }
      });
      this.shops = map;
      this._fullReadAt.set('shops', Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] getAllShops error:', e);
      return Array.from(this.shops.values());
    }
  }

  public async getAllHelperApplications(): Promise<HelperApplication[]> {
    try {
      const snap = await getDocs(collection(db, 'helperApplications'));
      const list: HelperApplication[] = [];
      const map = new Map<string, HelperApplication>();
      snap.forEach((docSnap) => {
        const app = docSnap.data() as HelperApplication;
        const id = app.id || docSnap.id;
        if (id) {
          const appObj = { ...app, id };
          map.set(id, appObj);
          list.push(appObj);
        }
      });
      this.helperApplications = map;
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] getAllHelperApplications error:', e);
      return Array.from(this.helperApplications.values());
    }
  }

  public async getAllWithdrawals(force = false): Promise<WithdrawalRequest[]> {
    if (!force && this.isFullReadFresh('withdrawals')) return Array.from(this.withdrawals.values());
    try {
      const snap = await getDocs(collection(db, 'withdrawals'));
      const list: WithdrawalRequest[] = [];
      const map = new Map<string, WithdrawalRequest>();
      snap.forEach((docSnap) => {
        const w = docSnap.data() as WithdrawalRequest;
        const id = w.id || docSnap.id;
        if (id) {
          const wdObj = { ...w, id };
          map.set(id, wdObj);
          list.push(wdObj);
        }
      });
      this.withdrawals = map;
      this._fullReadAt.set('withdrawals', Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] getAllWithdrawals error:', e);
      return Array.from(this.withdrawals.values());
    }
  }

  /**
   * Every order feedback — what the home screen ranks shops by
   * (sortShopsByFeedbackAndNew) and the admin's feedback list pages through.
   *
   * The whole collection used to be read on every launch by every customer,
   * store and visitor who saw the home screen: 181 documents in October 2026,
   * one more per rated order. The feedbacks are kept in localStorage anyway, so
   * outside the admin panel the full read now happens once a day per device;
   * in between, only feedbacks newer than the newest one held are read, plus
   * the signed-in customer's own (an admin reply to them must show promptly —
   * see the pending-reply check in page-client). A feedback deleted or edited
   * by someone else is caught up with at the next daily read; the ranking only
   * counts them.
   */
  public async getAllOrderFeedbacks(force = false): Promise<OrderFeedback[]> {
    if (!force && this.isFullReadFresh('orderFeedbacks')) return Array.from(this.orderFeedbacks.values());
    const asAdmin = Boolean(this._listenersRole?.startsWith('admin:'));
    const fullDue =
      force || asAdmin || this.orderFeedbacks.size === 0 ||
      Date.now() - this._readNumber(FEEDBACK_FULL_READ_KEY) > FEEDBACK_FULL_READ_TTL_MS;
    if (!fullDue) {
      try {
        let newest = '';
        this.orderFeedbacks.forEach((f) => {
          if (typeof f.createdAt === 'string' && f.createdAt > newest) newest = f.createdAt;
        });
        const uid = this.currentUserId;
        const [fresh, own] = await Promise.all([
          getDocs(query(collection(db, 'orderFeedbacks'), where('createdAt', '>', newest))),
          uid ? getDocs(query(collection(db, 'orderFeedbacks'), where('customerId', '==', uid), limit(50))) : null,
        ]);
        [...fresh.docs, ...(own ? own.docs : [])].forEach((docSnap) => {
          const f = docSnap.data() as OrderFeedback;
          const id = f.id || docSnap.id;
          if (id) this.orderFeedbacks.set(id, { ...f, id });
        });
        this._fullReadAt.set('orderFeedbacks', Date.now());
        if (fresh.size > 0 || (own && own.size > 0)) {
          this.scheduleLocalStoreSave();
          this.notify();
        }
        return Array.from(this.orderFeedbacks.values());
      } catch (e) {
        console.warn('[Firestore] getAllOrderFeedbacks (new only) note:', e);
        return Array.from(this.orderFeedbacks.values());
      }
    }
    try {
      const snap = await getDocs(collection(db, 'orderFeedbacks'));
      const list: OrderFeedback[] = [];
      const map = new Map<string, OrderFeedback>();
      snap.forEach((docSnap) => {
        const f = docSnap.data() as OrderFeedback;
        const id = f.id || docSnap.id;
        if (id) {
          const fbObj = { ...f, id };
          map.set(id, fbObj);
          list.push(fbObj);
        }
      });
      this.orderFeedbacks = map;
      this._fullReadAt.set('orderFeedbacks', Date.now());
      this._writeNumber(FEEDBACK_FULL_READ_KEY, Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] getAllOrderFeedbacks error:', e);
      return Array.from(this.orderFeedbacks.values());
    }
  }

  public async getAllCustomModals(force = false): Promise<AdminCustomModalConfig[]> {
    if (!force && this.isFullReadFresh('customModals')) return Array.from(this.customModals.values());
    try {
      const snap = await getDocs(collection(db, 'customModals'));
      const list: AdminCustomModalConfig[] = [];
      const map = new Map<string, AdminCustomModalConfig>();
      snap.forEach((docSnap) => {
        const c = docSnap.data() as AdminCustomModalConfig;
        const id = docSnap.id;
        if (id) {
          const modalObj = { ...c, id };
          map.set(id, modalObj);
          list.push(modalObj);
        }
      });
      this.customModals = map;
      this._modalsCachedAt = Date.now();
      this._fullReadAt.set('customModals', Date.now());
      this.scheduleLocalStoreSave();
      this.notify();
      return list;
    } catch (e) {
      console.warn('[Firestore] getAllCustomModals error:', e);
      return Array.from(this.customModals.values());
    }
  }

  public async addServerAddress(addr: ServerAddress): Promise<void> {
    this.serverAddresses.set(addr.id, addr);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'server_addresses', addr.id), { ...cleanForFirestore(addr), syncAt: serverTimestamp() }, { merge: true });
    } catch (e) {
      console.warn('[Firestore] addServerAddress error:', e);
    }
  }

  public resolveLocation(loc?: LocationData): LocationData | undefined {
    if (!loc) return loc;
    if (loc.addressId && this.serverAddresses.has(loc.addressId)) {
      const sa = this.serverAddresses.get(loc.addressId)!;
      return {
        ...loc,
        address: sa.address,
        name: sa.shortName || loc.name,
        lat: typeof sa.lat === 'number' ? sa.lat : loc.lat,
        lng: typeof sa.lng === 'number' ? sa.lng : loc.lng,
        details: sa.details || loc.details,
        addressId: sa.id,
      };
    }
    if (loc.address) {
      const norm = loc.address.trim().toLowerCase();
      const matched = Array.from(this.serverAddresses.values()).find(
        (s) => s.address && s.address.trim().toLowerCase() === norm
      );
      if (matched) {
        return {
          ...loc,
          address: matched.address,
          name: matched.shortName || loc.name,
          lat: typeof matched.lat === 'number' ? matched.lat : loc.lat,
          lng: typeof matched.lng === 'number' ? matched.lng : loc.lng,
          details: matched.details || loc.details,
          addressId: matched.id,
        };
      }
    }
    return loc;
  }

  public resolveOrderLocations(order: Order): Order {
    if (!order) return order;
    // Self-healing 1: If an order has a helper assigned (helperId) but status is still PENDING, ensure it reflects ACCEPTED
    let effectiveStatus = (order.helperId && order.status === 'PENDING') ? 'ACCEPTED' : order.status;

    // Self-healing 2: If order was mistakenly reverted to PENDING by past scheduled cron despite being completed/canceled
    if (effectiveStatus === 'PENDING' && Array.isArray(order.statusHistory) && order.statusHistory.length > 1) {
      const hadDelivered = order.statusHistory.some((sh) => sh.status === 'DELIVERED');
      const hadCanceled = order.statusHistory.some((sh) => sh.status === 'CANCELED' || (sh.status as string) === 'CANCELLED');
      if (hadDelivered) {
        effectiveStatus = 'DELIVERED';
      } else if (hadCanceled) {
        effectiveStatus = 'CANCELED';
      }
    }

    // Self-healing 3: If an order's status is not CANCELED (e.g. Admin restored a cancelled
    // order back to ACCEPTED/active), a leftover APPROVED cancellationRequest or cancelledAt
    // must not keep hiding the order from the helper's running list or customer views.
    const isCanceledStatus = effectiveStatus === 'CANCELED' || (effectiveStatus as string) === 'CANCELLED';
    const cancellationRequest =
      !isCanceledStatus && order.cancellationRequest?.status === 'APPROVED'
        ? undefined
        : order.cancellationRequest;
    const cancelledAt = !isCanceledStatus ? undefined : order.cancelledAt;

    return {
      ...order,
      status: effectiveStatus,
      cancellationRequest,
      cancelledAt,
      isScheduled: (effectiveStatus === 'DELIVERED' || effectiveStatus === 'CANCELED') ? false : order.isScheduled,
      deliveryLocation: order.deliveryLocation ? this.resolveLocation(order.deliveryLocation)! : order.deliveryLocation,
      pickupLocation: order.pickupLocation ? this.resolveLocation(order.pickupLocation) : order.pickupLocation,
    };
  }

  public async updateServerAddress(id: string, updates: Partial<ServerAddress>): Promise<void> {
    const existing = this.serverAddresses.get(id);
    if (!existing) return;
    const oldAddressText = existing.address.trim().toLowerCase();
    const updated: ServerAddress = {
      ...existing,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.serverAddresses.set(id, updated);
    const newAddressText = updated.address.trim();

    // 1. Update all matching orders in store and sync to Firestore
    const orderPromises: Promise<void>[] = [];
    this.orders.forEach((ord, orderId) => {
      let isChanged = false;
      let newDeliv = ord.deliveryLocation;
      let newPickup = ord.pickupLocation;

      if (newDeliv) {
        const isMatch = (newDeliv.addressId && newDeliv.addressId === id) ||
          (newDeliv.address && newDeliv.address.trim().toLowerCase() === oldAddressText);
        if (isMatch) {
          newDeliv = {
            ...newDeliv,
            address: newAddressText,
            name: updated.shortName || newDeliv.name,
            lat: typeof updated.lat === 'number' ? updated.lat : newDeliv.lat,
            lng: typeof updated.lng === 'number' ? updated.lng : newDeliv.lng,
            addressId: id,
          };
          isChanged = true;
        }
      }

      if (newPickup) {
        const isMatch = (newPickup.addressId && newPickup.addressId === id) ||
          (newPickup.address && newPickup.address.trim().toLowerCase() === oldAddressText);
        if (isMatch) {
          newPickup = {
            ...newPickup,
            address: newAddressText,
            name: updated.shortName || newPickup.name,
            lat: typeof updated.lat === 'number' ? updated.lat : newPickup.lat,
            lng: typeof updated.lng === 'number' ? updated.lng : newPickup.lng,
            addressId: id,
          };
          isChanged = true;
        }
      }

      if (isChanged) {
        const newOrd: Order = {
          ...ord,
          deliveryLocation: newDeliv,
          pickupLocation: newPickup,
          updatedAt: new Date().toISOString(),
        };
        this.orders.set(orderId, newOrd);
        orderPromises.push(
          updateDoc(
            doc(db, 'orders', orderId),
            cleanForFirestore({ deliveryLocation: newDeliv, ...(newPickup ? { pickupLocation: newPickup } : {}), updatedAt: newOrd.updatedAt })
          ).then(() => { }).catch(() => { })
        );
      }
    });

    // 2. Update user default locations in users map & Firestore
    this.users.forEach((user, uid) => {
      if (user.defaultDeliveryLocation) {
        const isMatch = (user.defaultDeliveryLocation.addressId && user.defaultDeliveryLocation.addressId === id) ||
          (user.defaultDeliveryLocation.address && user.defaultDeliveryLocation.address.trim().toLowerCase() === oldAddressText);
        if (isMatch) {
          const updatedUser: UserProfile = {
            ...user,
            defaultDeliveryLocation: {
              ...user.defaultDeliveryLocation,
              address: newAddressText,
              name: updated.shortName || user.defaultDeliveryLocation.name,
              lat: typeof updated.lat === 'number' ? updated.lat : user.defaultDeliveryLocation.lat,
              lng: typeof updated.lng === 'number' ? updated.lng : user.defaultDeliveryLocation.lng,
              addressId: id,
            },
          };
          this.users.set(uid, updatedUser);
          orderPromises.push(
            setDoc(doc(db, 'users', uid), cleanForFirestore(updatedUser), { merge: true }).then(() => { }).catch(() => { })
          );
        }
      }
    });

    // 3. Update localStorage saved keys
    if (typeof window !== 'undefined') {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('jamanot_')) {
            const raw = localStorage.getItem(key);
            if (raw && (raw.includes(id) || raw.toLowerCase().includes(oldAddressText))) {
              try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                  let arrChanged = false;
                  const newArr = parsed.map((item) => {
                    if (item && typeof item === 'object' && ('address' in item || 'addressId' in item)) {
                      if (item.addressId === id || (item.address && item.address.trim().toLowerCase() === oldAddressText)) {
                        arrChanged = true;
                        return {
                          ...item,
                          address: newAddressText,
                          name: updated.shortName || item.name,
                          lat: typeof updated.lat === 'number' ? updated.lat : item.lat,
                          lng: typeof updated.lng === 'number' ? updated.lng : item.lng,
                          addressId: id,
                        };
                      }
                    }
                    return item;
                  });
                  if (arrChanged) {
                    localStorage.setItem(key, JSON.stringify(newArr));
                  }
                } else if (parsed && typeof parsed === 'object' && ('address' in parsed || 'addressId' in parsed)) {
                  if (parsed.addressId === id || (parsed.address && parsed.address.trim().toLowerCase() === oldAddressText)) {
                    localStorage.setItem(key, JSON.stringify({
                      ...parsed,
                      address: newAddressText,
                      name: updated.shortName || parsed.name,
                      lat: typeof updated.lat === 'number' ? updated.lat : parsed.lat,
                      lng: typeof updated.lng === 'number' ? updated.lng : parsed.lng,
                      addressId: id,
                    }));
                  }
                }
              } catch (_) { }
            }
          }
        }
      } catch (_) { }
    }

    this.scheduleLocalStoreSave();
    this.notify();
    try {
      await setDoc(doc(db, 'server_addresses', id), { ...cleanForFirestore(updated), syncAt: serverTimestamp() }, { merge: true });
      await Promise.all(orderPromises);
    } catch (e) {
      console.warn('[Firestore] updateServerAddress error:', e);
    }
  }

  public async deleteServerAddress(id: string): Promise<void> {
    this.serverAddresses.delete(id);
    this.scheduleLocalStoreSave();
    this.notify();
    try {
      // Soft delete: other devices only listen for changes, and a removed
      // document would never reach them (see _syncServerAddresses).
      await setDoc(
        doc(db, 'server_addresses', id),
        { deleted: true, updatedAt: new Date().toISOString(), syncAt: serverTimestamp() },
        { merge: true }
      );
    } catch (e) {
      console.warn('[Firestore] deleteServerAddress error:', e);
    }
  }

  public async getAllServerAddresses(): Promise<ServerAddress[]> {
    try {
      const snap = await getDocs(collection(db, 'server_addresses'));
      this.serverAddresses = new Map();
      snap.forEach((docSnap) => this._ingestServerAddress(docSnap.id, docSnap.data()));
      const map = this.serverAddresses;
      this._writeNumber(ADDRESS_FULL_AT_KEY, Date.now());
      this._advanceAddressCursor(snap.docs);
      this.orders.forEach((ord, id) => {
        this.orders.set(id, this.resolveOrderLocations(ord));
      });
      this.scheduleLocalStoreSave();
      this.notify();
      return Array.from(map.values());
    } catch (e) {
      console.warn('[Firestore] getAllServerAddresses error:', e);
      return Array.from(this.serverAddresses.values());
    }
  }

  public async searchServerAddresses(query: string, maxResults = 4): Promise<ServerAddress[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    try {
      await this._loadServerAddressesCached();
    } catch (_) { }

    const tokens = q.split(/[\s,]+/).filter(Boolean);
    const results = Array.from(this.serverAddresses.values())
      .map((item) => {
        const itemText = (item.address || '').toLowerCase();
        const itemShort = (item.shortName || '').toLowerCase();
        const itemDetails = (item.details || '').toLowerCase();
        const full = `${itemText} ${itemShort} ${itemDetails}`;

        let score = 0;
        if (itemText.startsWith(q)) score += 100;
        else if (itemShort.startsWith(q)) score += 90;
        else if (itemText.includes(q)) score += 60;
        else if (full.includes(q)) score += 50;
        else if (tokens.length > 0) {
          let tokenMatches = 0;
          for (const token of tokens) {
            if (full.includes(token)) tokenMatches++;
          }
          if (tokenMatches > 0) {
            score += (tokenMatches / tokens.length) * 40;
            if (tokenMatches === tokens.length) score += 25;
          }
        }
        if (score === 0) return { item, score: 0 };
        if (item.lat && item.lng) score += 5;
        score += Math.min(item.usageCount || 1, 10);
        return { item, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.item)
      .slice(0, maxResults);

    return results;
  }

  public async recordOrUpsertServerAddress(
    addressText: string,
    coords?: { lat?: number; lng?: number; shortName?: string; details?: string }
  ): Promise<ServerAddress> {
    const cleanText = addressText.trim();
    if (!cleanText) throw new Error('Address is empty');

    // Check if an existing address matches cleanText
    const matched = Array.from(this.serverAddresses.values()).find(
      (a) => a.address.trim().toLowerCase() === cleanText.toLowerCase()
    );

    if (matched) {
      const shouldUpdate =
        (coords?.lat && coords?.lat !== matched.lat) ||
        (coords?.lng && coords?.lng !== matched.lng) ||
        (coords?.shortName && coords?.shortName !== matched.shortName) ||
        (coords?.details && coords?.details !== matched.details);

      if (shouldUpdate) {
        const updated: ServerAddress = {
          ...matched,
          lat: coords?.lat ?? matched.lat,
          lng: coords?.lng ?? matched.lng,
          shortName: coords?.shortName ?? matched.shortName,
          details: coords?.details ?? matched.details,
          usageCount: (matched.usageCount || 1) + 1,
          updatedAt: new Date().toISOString(),
        };
        this.serverAddresses.set(matched.id, updated);
        this.scheduleLocalStoreSave();
        this.notify();
        setDoc(doc(db, 'server_addresses', matched.id), { ...cleanForFirestore(updated), syncAt: serverTimestamp() }, { merge: true }).catch(() => { });
        return updated;
      }
      return matched;
    }

    // Create new ServerAddress
    const id = `addr-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const newAddr: ServerAddress = {
      id,
      address: cleanText,
      shortName: coords?.shortName || undefined,
      lat: coords?.lat || undefined,
      lng: coords?.lng || undefined,
      details: coords?.details || undefined,
      usageCount: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.serverAddresses.set(id, newAddr);
    this.scheduleLocalStoreSave();
    this.notify();
    setDoc(doc(db, 'server_addresses', id), { ...cleanForFirestore(newAddr), syncAt: serverTimestamp() }, { merge: true }).catch(() => { });
    return newAddr;
  }
}

export const fallbackStore = new FallbackStore();

export function playNotificationSound() {
  if (typeof window === 'undefined') return;
  // Fix 3: Use the shared AudioContext instead of creating a new one each time.
  // Creating a new AudioContext on every sound call exhausts the browser's context
  // limit (~6) and is a known source of memory leaks on mobile.
  try {
    const ctx = getSharedAudioCtx();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    // Friendly 2-tone chime: E5 (659.25Hz) -> A5 (880Hz)
    osc.frequency.setValueAtTime(659.25, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);

    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch (e) {
    // Ignore audio context block
  }
}

export async function requestBrowserNotificationPermission(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission === 'granted') {
    return true;
  }
  try {
    let res: string = Notification.permission;
    const req = Notification.requestPermission((permission) => {
      res = permission;
    });
    if (req && typeof (req as any).then === 'function') {
      res = await req;
    }
    return (Notification.permission as string) === 'granted' || res === 'granted';
  } catch (err) {
    console.warn('[Notification] requestPermission note:', err);
    return false;
  }
}


