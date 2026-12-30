'use client';

import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { UserProfile, ActiveMode, HelperApplication, StoreApplication } from '@/types';
import { auth, googleProvider, fallbackStore, initFcmMessaging, removeFcmToken, saveFcmToken, requestBrowserNotificationPermission, loadCustomerSavedAddresses, loadCustomerSavedPickupData } from '@/lib/firebase';
import { clearHistory as clearAdminHistory } from '@/lib/syncedCache';
import {
  signInWithPopup,
  signInWithRedirect,
  signInWithCredential,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut as firebaseSignOut,
  onAuthStateChanged,
} from 'firebase/auth';
import { getSavedActiveMode, saveActiveMode, getSavedDeliveryAddresses, saveSavedDeliveryAddresses, getSavedPickupAddresses, saveSavedPickupAddresses, saveServicePickupLocation } from '@/lib/storage';
import {
  getNativePosition,
  isNativeApp,
  nativeGoogleSignIn,
  nativeGoogleSignOut,
  syncNativeUserState,
  startDutyService,
  stopDutyService,
  getNativeFcmToken,
} from '@/lib/native';
import { getAreasForPoint } from '@/lib/geofenceUtils';
import { calculateDistanceKm } from '@/lib/pricing';
import { detectInAppBrowser } from '@/lib/inAppBrowser';
import { trackMetaCompleteRegistration } from '@/lib/metaPixel';


export const isUserAuthenticated = (user: UserProfile | null | undefined): user is UserProfile => {
  if (!user || !user.uid || typeof user.uid !== 'string' || user.uid.trim() === '') return false;
  return Boolean(user.email || (user.displayName && user.displayName !== '?'));
};

interface AuthContextType {
  user: UserProfile | null;
  loading: boolean;
  activeMode: ActiveMode;
  isAuthModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  setActiveMode: (mode: ActiveMode) => void;
  enableCommuterHelperWithLocation: () => Promise<boolean>;
  loginWithGoogle: (roleOverride?: 'customer' | 'helper' | 'admin') => Promise<void>;
  loginWithEmail: (email: string, pass: string) => Promise<void>;
  registerWithEmail: (email: string, pass: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  submitHelperApplication: (appData: Omit<HelperApplication, 'id' | 'userId' | 'userName' | 'status' | 'createdAt'>) => Promise<void>;
  updateHelperApplication: (appId: string, updatedFields: Partial<HelperApplication>) => Promise<void>;
  cancelHelperApplication: (appId: string) => Promise<void>;
  submitStoreApplication: (appData: Omit<StoreApplication, 'id' | 'userId' | 'userName' | 'userEmail' | 'status' | 'createdAt'>) => Promise<void>;
  cancelStoreApplication: (appId: string) => Promise<void>;
  updateCustomerPreferences: (altPhone?: string, defaultDeliveryLocation?: any, missingItemPref?: any) => void;
  // `force` always refreshes the on-screen position — pass it for a fix the user
  // asked for (mode switch, permission grant, first mount), never for a periodic
  // poll. Saving to Firestore still requires real movement either way.
  updateHelperLocation: (
    loc: { lat: number; lng: number; address?: string },
    options?: { force?: boolean }
  ) => void;
  isUserAuthenticated: (userOverride?: UserProfile | null) => boolean;
  // Multi-store support
  activeStoreId: string | null;
  setActiveStoreId: (storeId: string) => void;
  showStorePicker: boolean;
  setShowStorePicker: (show: boolean) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ADMIN_EMAILS = ['ajnasim72@gmail.com', 'contact.jamanot@gmail.com'];
const SUPER_ADMIN_EMAILS = ['ajnasim72@gmail.com'];

// ─── Helper-location throttling (see updateHelperLocation) ──────────────────
/** Below this, a new fix is GPS drift: it changes nothing on screen and no radius verdict. */
const LOCAL_MIN_MOVE_M = 25;
/**
 * Minimum movement, from the last position saved to Firestore, before another
 * is saved. The only consumer is the order radius check (km-scale, 3.5 km by
 * default), so a finer mirror costs writes without changing who gets an order.
 * There is deliberately no time-based refresh: nothing reads helperLocation's
 * age, so re-saving an unchanged position was pure cost. Mirrors
 * MIN_DISPLACEMENT_M in LocationTracker.java.
 */
const WRITE_MIN_MOVE_M = 200;

const isUserAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return ADMIN_EMAILS.includes(normalized) || normalized.includes('admin');
};

const isUserSuperAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return SUPER_ADMIN_EMAILS.includes(normalized);
};



const checkEduVerified = (email?: string | null): boolean => {
  if (!email) return false;
  const domains = fallbackStore.pricingSettings.eduEmailDomains || ['@diu.edu.bd'];
  const lower = email.trim().toLowerCase();
  return domains.some((d) => lower.endsWith(d.toLowerCase().trim()));
};

/**
 * Mirrors the signed-in identity into Android SharedPreferences, and starts or
 * stops the duty foreground service to match.
 *
 * This is the whole role-gating mechanism for the background path: once written,
 * the Java service can decide who to alert without any JavaScript running. It
 * must therefore be called anywhere role, mode or location changes — not just at
 * login. No-op on web.
 */
const ACTIVE_ORDER_STATUSES = [
  'PENDING',
  'ACCEPTED',
  'PURCHASED_EXECUTED',
  'ON_THE_WAY',
  'ARRIVED',
  'SCHEDULED',
];

/**
 * Whether this customer has an order in flight.
 *
 * There is no server-side push in this project, so a customer with the app
 * closed can only be reached by a background listener of their own. Running one
 * permanently for every customer would be a persistent notification for no
 * reason, so it is tied to actually having an order to hear about.
 */
export function customerHasActiveOrder(uid: string): boolean {
  return Array.from(fallbackStore.orders.values()).some(
    (o) => o.customerId === uid && ACTIVE_ORDER_STATUSES.includes(o.status as string)
  );
}

async function pushNativeState(
  profile: UserProfile | null,
  listenerRole: 'customer' | 'helper' | 'admin' | 'store'
): Promise<void> {
  if (!isNativeApp()) return;

  if (!profile) {
    await syncNativeUserState({ uid: null, onDuty: false });
    await stopDutyService();
    return;
  }

  const onDuty =
    listenerRole === 'helper' ||
    listenerRole === 'store' ||
    (listenerRole === 'customer' && customerHasActiveOrder(profile.uid));

  // Store notifications are addressed to the shop's owner, and a staff
  // account's own uid never matches; Java needs the owner to accept them.
  const storeOwnerUid =
    listenerRole === 'store' && profile.storeId
      ? await fallbackStore.resolveShopOwnerId(profile.storeId).catch(() => null)
      : null;

  await syncNativeUserState({
    uid: profile.uid,
    role: listenerRole,
    isHelper: !!profile.isHelper,
    helperType: profile.helperType || 'commuter',
    isStoreApproved: !!profile.isStoreApproved,
    storeId: profile.storeId || null,
    storeOwnerUid: storeOwnerUid || '',
    activeMode: profile.lastActiveMode || listenerRole,
    onDuty,
    lat: profile.helperLocation?.lat ?? null,
    lng: profile.helperLocation?.lng ?? null,
    radiusKm: fallbackStore.pricingSettings?.helperRadiusKm ?? 3.5,
    assignedAreaIds: Array.isArray(profile.assignedAreaIds) ? profile.assignedAreaIds : [],
    serveAllAreas: !!profile.serveAllAreas,
    allowedDeliveryAreasJson: JSON.stringify(fallbackStore.pricingSettings?.allowedDeliveryAreas || []),
  });

  // Admins never run the service; customers only while an order is in flight.
  if (onDuty) {
    await startDutyService();
  } else {
    await stopDutyService();
  }
}

export async function checkLocationPermissionState(): Promise<'granted' | 'denied' | 'prompt'> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'denied';
  if ('permissions' in navigator && navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const result = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      return result.state;
    } catch (_) {
      // Permission API for geolocation might throw on Safari/iOS WebKit
    }
  }
  return 'prompt';
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeMode, setActiveModeState] = useState<ActiveMode>('customer');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  // Multi-store support
  const [activeStoreId, setActiveStoreIdState] = useState<string | null>(null);
  const [showStorePicker, setShowStorePicker] = useState<boolean>(false);

  const closeAuthModal = () => setIsAuthModalOpen(false);

  // Last position accepted into React state, and last one mirrored to Firestore.
  // Refs, not state: they gate renders and must never cause one.
  const lastLocalLocationRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastLocationWriteRef = useRef<{ lat: number; lng: number } | null>(null);

  const buildProfile = (
    fbUser: import('firebase/auth').User,
    savedMode: ActiveMode,
    nativeCredential?: { displayName?: string; email?: string; photoUrl?: string }
  ): UserProfile => {
    const rawEmail = fbUser.email || nativeCredential?.email || '';
    const isHardcodedAdmin = isUserAdminEmail(rawEmail);
    const isHardcodedSuperAdmin = isUserSuperAdminEmail(rawEmail);
    const isEduVerified = checkEduVerified(rawEmail);
    let profile = fallbackStore.users.get(fbUser.uid);

    // If not found by UID, search by email to prevent creating duplicate users on re-login
    if (!profile && rawEmail) {
      const targetEmail = rawEmail.trim().toLowerCase();
      const existingByEmail = Array.from(fallbackStore.users.values()).find(
        (u) => u.email && u.email.trim().toLowerCase() === targetEmail
      );

      if (existingByEmail) {
        const oldUid = existingByEmail.uid;
        profile = {
          ...existingByEmail,
          uid: fbUser.uid,
          displayName:
            (fbUser.displayName && fbUser.displayName !== '?' && fbUser.displayName.trim() !== '' ? fbUser.displayName.trim() : '') ||
            (nativeCredential?.displayName && nativeCredential.displayName !== '?' && nativeCredential.displayName.trim() !== '' ? nativeCredential.displayName.trim() : '') ||
            existingByEmail.displayName,
          photoURL: fbUser.photoURL || nativeCredential?.photoUrl || existingByEmail.photoURL,
          email: rawEmail || existingByEmail.email,
        };
        // Migrate all associated orders, wallets, apps, and feedbacks from oldUid to new UID
        fallbackStore.migrateUserUid(oldUid, fbUser.uid);
        fallbackStore.saveUser(profile);
      }
    }

    const effectiveDisplayName =
      (fbUser.displayName && fbUser.displayName !== '?' && fbUser.displayName.trim() !== '' ? fbUser.displayName.trim() : '') ||
      (nativeCredential?.displayName && nativeCredential.displayName !== '?' && nativeCredential.displayName.trim() !== '' ? nativeCredential.displayName.trim() : '');

    const effectivePhotoURL = fbUser.photoURL || nativeCredential?.photoUrl || profile?.photoURL || undefined;

    const fallbackDisplayName =
      effectiveDisplayName ||
      (rawEmail ? rawEmail.split('@')[0] : (profile?.email ? profile.email.split('@')[0] : 'Customer User'));

    const effectiveIsSuperAdmin = isHardcodedSuperAdmin || Boolean(profile?.isSuperAdmin);
    const effectiveIsAdmin = isHardcodedAdmin || Boolean(profile?.isAdmin) || effectiveIsSuperAdmin;

    if (!profile) {
      profile = {
        uid: fbUser.uid,
        email: rawEmail,
        displayName: fallbackDisplayName,
        photoURL: effectivePhotoURL,
        role: effectiveIsAdmin ? 'admin' : 'customer',
        isHelper: false,
        helperType: 'commuter',
        isEduVerified: isEduVerified,
        isAdmin: effectiveIsAdmin,
        isSuperAdmin: effectiveIsSuperAdmin,
        lastActiveMode: effectiveIsAdmin ? 'admin' : (savedMode || 'customer'),
        createdAt: new Date().toISOString(),
      };
      // Only cache in memory initially! Do not save to Firestore here because fetchUserFromFirestore
      // must check if the user already has admin, helper, or store roles in Firestore.
      fallbackStore.cacheUser(profile);
    } else {
      let needsSave = false;
      // A profile rebuilt from a partial user document has no uid. Without it
      // isUserAuthenticated() fails, so the app shows a signed-in drawer but
      // asks for login on every action; saving it also repairs the document.
      if (profile.uid !== fbUser.uid) {
        profile = { ...profile, uid: fbUser.uid };
        needsSave = true;
      }
      if (!profile.displayName || profile.displayName === '?' || !profile.displayName.trim()) {
        profile = { ...profile, displayName: fallbackDisplayName };
        needsSave = true;
      } else if (effectiveDisplayName && effectiveDisplayName !== profile.displayName) {
        profile = { ...profile, displayName: effectiveDisplayName };
        needsSave = true;
      }

      if ((!profile.email || !profile.email.trim()) && rawEmail) {
        profile = { ...profile, email: rawEmail };
        needsSave = true;
      }

      // Sync updated profile photo
      if (effectivePhotoURL && effectivePhotoURL !== profile.photoURL) {
        profile = { ...profile, photoURL: effectivePhotoURL };
        needsSave = true;
      }

      if (isHardcodedSuperAdmin && (!profile.isSuperAdmin || !profile.isAdmin || profile.role !== 'admin')) {
        profile = {
          ...profile,
          isAdmin: true,
          isSuperAdmin: true,
          role: 'admin',
          lastActiveMode: 'admin',
        };
        needsSave = true;
      } else if (isHardcodedAdmin && (!profile.isAdmin || profile.role !== 'admin')) {
        profile = {
          ...profile,
          isAdmin: true,
          role: 'admin',
          lastActiveMode: 'admin',
        };
        needsSave = true;
      } else if (effectiveIsSuperAdmin && !profile.isSuperAdmin) {
        profile = {
          ...profile,
          isSuperAdmin: true,
          isAdmin: true,
          role: 'admin',
        };
        needsSave = true;
      } else if (profile.isAdmin && profile.role !== 'admin') {
        profile = {
          ...profile,
          role: 'admin',
          lastActiveMode: profile.lastActiveMode === 'customer' ? 'admin' : profile.lastActiveMode,
        };
        needsSave = true;
      }
      if (profile.isEduVerified !== isEduVerified) {
        profile = {
          ...profile,
          isEduVerified: isEduVerified,
        };
        needsSave = true;
      }
      if (needsSave) {
        fallbackStore.saveUser(profile);
      }
    }
    return profile;
  };

  const applyProfile = (profile: UserProfile, savedMode: ActiveMode, isFirstLogin?: boolean) => {
    setUser(profile);
    if (profile.isAdmin || profile.role === 'admin' || isUserAdminEmail(profile.email)) {
      setActiveModeState('admin');
      saveActiveMode('admin');
    } else if (profile.isStoreApproved || profile.role === 'store') {
      // Approved stores are always locked into store mode
      setActiveModeState('store');
      saveActiveMode('store');
      // Multi-store: set active store ID
      if (profile.storeIds && profile.storeIds.length > 1) {
        // Has multiple stores — show picker on first login, or keep current selection
        if (isFirstLogin) {
          setShowStorePicker(true);
        }
        // Set activeStoreId to current storeId if not yet set
        setActiveStoreIdState((prev) => {
          if (prev && profile.storeIds?.includes(prev)) return prev;
          return profile.storeId || (profile.storeIds ?? [])[0] || null;
        });
      } else if (profile.storeId) {
        setActiveStoreIdState(profile.storeId);
      }
    } else if (profile.isHelper || profile.role === 'helper') {
      // All helper type users automatically get helper view as primary on login/load
      setActiveModeState('helper');
      saveActiveMode('helper');
    } else {
      // Regular customer
      const safeSavedMode: ActiveMode =
        savedMode === 'admin' || savedMode === 'store' || savedMode === 'helper' ? 'customer' : savedMode || 'customer';
      setActiveModeState(safeSavedMode);
      saveActiveMode(safeSavedMode);
    }
  };

  const setActiveStoreId = (storeId: string) => {
    setActiveStoreIdState(storeId);
    setShowStorePicker(false);
    // Also update user profile's primary storeId so StoreDashboard uses the right one
    setUser((prev) => {
      if (!prev) return null;
      return { ...prev, storeId };
    });
    // Update fallbackStore cache
    if (user) {
      fallbackStore.cacheUser({ ...user, storeId });
    }
    // Persist to localStorage for session continuity
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`jamanot_active_store_${user?.uid}`, storeId);
    }
    // Re-init store listeners for the new store
    if (user?.uid) {
      fallbackStore.initListenersForRole('store', user.uid, user.helperType, storeId);
      // Java alerts for the active store too; it must follow the switch.
      pushNativeState({ ...user, storeId }, 'store').catch(() => {});
    }
  };

  useEffect(() => {
    const savedMode = getSavedActiveMode();
    // Never render admin/store chrome from a persisted mode before the profile
    // that grants it has been loaded.
    setActiveModeState(savedMode === 'admin' || savedMode === 'store' ? 'customer' : savedMode);

    // Hydrate cached user from local storage immediately if available to prevent flash of logged-out UI
    if (typeof localStorage !== 'undefined') {
      const cachedUid = localStorage.getItem('jamanot_active_user_uid');
      if (cachedUid) {
        const cachedProfile = fallbackStore.users.get(cachedUid);
        // Only a complete profile: one with no name and email would render as
        // signed in while failing every isUserAuthenticated() check. Leaving it
        // out just keeps the loading state until Firebase auth answers.
        if (cachedProfile && isUserAuthenticated(cachedProfile)) {
          applyProfile(cachedProfile, savedMode);
        }
      }
    }

    const unsubscribeStore = fallbackStore.subscribe(() => {
      setUser((prevUser) => {
        if (!prevUser) return null;
        const updatedUser = fallbackStore.users.get(prevUser.uid);
        if (!updatedUser) return prevUser;

        const isStillStore = Boolean(updatedUser.isStoreApproved || updatedUser.role === 'store');
        const currentSavedMode = getSavedActiveMode();
        if ((currentSavedMode === 'store' || activeMode === 'store') && !isStillStore) {
          const nextMode = updatedUser.role === 'helper' || updatedUser.isHelper ? 'helper' : 'customer';
          setActiveModeState(nextMode);
          saveActiveMode(nextMode);
          fallbackStore.initListenersForRole(nextMode, updatedUser.uid, updatedUser.helperType);
        }

        // Live admin role promotion/revocation handling
        const isNowAdmin = Boolean(updatedUser.isAdmin || updatedUser.role === 'admin' || isUserAdminEmail(updatedUser.email));
        const wasAdmin = Boolean(prevUser.isAdmin || prevUser.role === 'admin' || isUserAdminEmail(prevUser.email));
        if (isNowAdmin && activeMode !== 'admin') {
          setActiveModeState('admin');
          saveActiveMode('admin');
          fallbackStore.initListenersForRole('admin', updatedUser.uid, updatedUser.helperType, updatedUser.storeId);
          pushNativeState(updatedUser, 'admin').catch(() => {});
        } else if (wasAdmin && !isNowAdmin && activeMode === 'admin') {
          const nextMode = updatedUser.role === 'helper' || updatedUser.isHelper ? 'helper' : 'customer';
          setActiveModeState(nextMode);
          saveActiveMode(nextMode);
          fallbackStore.initListenersForRole(nextMode, updatedUser.uid, updatedUser.helperType);
          pushNativeState(updatedUser, nextMode).catch(() => {});
        }

        // Guard against any snapshot or background update clobbering existing valid profile fields
        const safeUser: UserProfile = {
          ...prevUser,
          ...updatedUser,
          displayName:
            updatedUser.displayName && updatedUser.displayName !== '?' && updatedUser.displayName.trim() !== ''
              ? updatedUser.displayName
              : (prevUser.displayName && prevUser.displayName !== '?' && prevUser.displayName.trim() !== ''
                  ? prevUser.displayName
                  : (updatedUser.email ? updatedUser.email.split('@')[0] : (prevUser.email ? prevUser.email.split('@')[0] : 'Customer User'))),
          email: updatedUser.email || prevUser.email || '',
          photoURL: updatedUser.photoURL || prevUser.photoURL,
        };
        if (JSON.stringify(prevUser) === JSON.stringify(safeUser)) return prevUser;
        return safeUser;
      });
    });

    // Loading resolves as soon as the Firebase auth state listener fires.
    let authReady = false;
    const maybeFinishLoading = () => {
      if (authReady) {
        setLoading(false);
      }
    };

    // Safety net: if Firebase auth stalls (e.g. slow mobile network), unblock after 10s
    const safetyTimer = setTimeout(() => {
      authReady = true;
      maybeFinishLoading();
    }, 10000);

    // Synchronously process and apply authenticated user, then sync Firestore data in background
    const handleAuthenticatedUser = async (fbUser: import('firebase/auth').User, currentSavedMode: ActiveMode) => {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('jamanot_active_user_uid', fbUser.uid);
      }
      fallbackStore.currentUserId = fbUser.uid;

      // Which listeners a profile gets (step 3).
      const listenerRoleOf = (p: UserProfile): 'customer' | 'helper' | 'admin' | 'store' =>
        (p.isAdmin || p.role === 'admin' || isUserAdminEmail(fbUser.email))
          ? 'admin'
          : (p.isStoreApproved || p.role === 'store')
          ? 'store'
          : (p.isHelper || p.role === 'helper')
          ? 'helper'
          : 'customer';
      // A profile this device saved on an earlier launch (buildProfile creates
      // one otherwise).
      const knownOnDevice = isUserAuthenticated(fallbackStore.users.get(fbUser.uid));

      // 1. Immediately build and apply profile from local cache/memory so React state has user instantly
      let profile = buildProfile(fbUser, currentSavedMode);
      // Fetch admin-configured helper display name once per login session (no-op if cached for this login)
      fallbackStore.fetchHelperDisplayNameOnLogin(fbUser.uid).catch(() => {});
      if (profile.displayName && !fbUser.displayName) {
        updateProfile(fbUser, { displayName: profile.displayName }).catch(() => {});
      }
      if (profile.photoURL && !fbUser.photoURL) {
        updateProfile(fbUser, { photoURL: profile.photoURL }).catch(() => {});
      }
      // Restore persisted active store selection
      const persistedStoreId = typeof localStorage !== 'undefined'
        ? localStorage.getItem(`jamanot_active_store_${fbUser.uid}`) || null
        : null;
      if (persistedStoreId) setActiveStoreIdState(persistedStoreId);
      applyProfile(profile, currentSavedMode, false);
      setLoading(false);

      // A returning account's listeners start now, from the role and shop
      // saved on this device, rather than after step 2's two round trips to
      // the server (Firestore is in the US) — about 3-4 s of an empty screen
      // on each launch. Step 3 corrects them if the server says otherwise.
      if (knownOnDevice) {
        fallbackStore.initListenersForRole(listenerRoleOf(profile), fbUser.uid, profile.helperType, profile.storeId);
      }

      // 2. Fetch and synchronize roles/store data from Firestore
      try {
        const firestoreUser = await fallbackStore.fetchUserFromFirestore(fbUser.uid);
        profile = buildProfile(fbUser, currentSavedMode);
        // If this user was never saved to Firestore (first-time sign up), persist their initial profile now
        if (!firestoreUser) {
          await fallbackStore.saveUser(profile);
          const createdAtMs = fbUser.metadata?.creationTime ? Date.parse(fbUser.metadata.creationTime) : NaN;
          const lastSignInMs = fbUser.metadata?.lastSignInTime ? Date.parse(fbUser.metadata.lastSignInTime) : NaN;
          const isNewFirebaseUser =
            (Number.isFinite(createdAtMs) && Number.isFinite(lastSignInMs) && Math.abs(lastSignInMs - createdAtMs) < 60_000) ||
            (Number.isFinite(createdAtMs) && Date.now() - createdAtMs < 5 * 60_000);
          if (isNewFirebaseUser) {
            const method = fbUser.providerData?.some((p) => p.providerId === 'google.com') ? 'google' : 'email';
            trackMetaCompleteRegistration(method, fbUser.uid);
          }
        }
        const syncedProfile = await fallbackStore.syncApprovedRolesForUser(profile);
        if (syncedProfile) profile = syncedProfile;
        // On first-ever store login (no persisted store selected), show picker if multi-store
        const isFirstStoreLogin = !persistedStoreId && (profile.storeIds?.length ?? 0) > 1;
        applyProfile(profile, currentSavedMode, isFirstStoreLogin);
      } catch (e) {
        console.warn('[AuthContext] Background user profile sync note:', e);
      }

      // 3. Initialize role-scoped Firestore listeners. A no-op when the ones
      // started from the saved profile are already right. The role is part
      // of what identifies them, the shop is not: a store whose shop changed
      // since the saved profile has them restarted here.
      const listenerRole = listenerRoleOf(profile);
      if (
        listenerRole === 'store' &&
        profile.storeId &&
        fallbackStore.isListeningAs('store', fbUser.uid) &&
        fallbackStore.storeListenerShopId !== profile.storeId
      ) {
        fallbackStore.teardownListeners();
      }
      fallbackStore.initListenersForRole(listenerRole, fbUser.uid, profile.helperType, profile.storeId);

      // 4. On customer login: load saved delivery and pickup addresses
      if (listenerRole === 'customer') {
        const localAddresses = getSavedDeliveryAddresses(fbUser.uid);
        if (localAddresses.length === 0) {
          loadCustomerSavedAddresses(fbUser.uid).then((firestoreAddresses) => {
            if (firestoreAddresses.length > 0) {
              saveSavedDeliveryAddresses(fbUser.uid, firestoreAddresses);
            }
          }).catch(() => {});
        }

        loadCustomerSavedPickupData(fbUser.uid).then(({ addresses, serviceLocations }) => {
          if (addresses.length > 0) {
            saveSavedPickupAddresses(fbUser.uid, addresses);
          }
          if (serviceLocations && Object.keys(serviceLocations).length > 0) {
            Object.entries(serviceLocations).forEach(([svc, loc]) => {
              if (svc && loc) {
                saveServicePickupLocation(svc, loc, fbUser.uid);
              }
            });
          }
        }).catch(() => {});

        // 4.5. Request location permission on login if customer profile doesn't have map coordinates
        const hasCoords = Boolean(profile.defaultDeliveryLocation?.lat && profile.defaultDeliveryLocation?.lng);
        if (!hasCoords && typeof navigator !== 'undefined' && navigator.geolocation) {
          getNativePosition({ enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 })
            .then(async (pos) => {
              if (pos.lat && pos.lng) {
                const areas = fallbackStore.pricingSettings.allowedDeliveryAreas || [];
                const matched = getAreasForPoint({ lat: pos.lat, lng: pos.lng }, areas);
                const areaId = matched.length > 0 ? matched[0].id : undefined;
                const locData = {
                  address: profile.defaultDeliveryLocation?.address || 'Current Location',
                  lat: pos.lat,
                  lng: pos.lng,
                };
                await fallbackStore.saveCustomerLocation(fbUser.uid, locData, areaId);
              }
            })
            .catch(() => {
              // Location permission not granted on login; will be required when placing order
            });
        }
      }

      // Mirror identity into SharedPreferences and start/stop the duty
      // service so the Java background path knows who is signed in.
      pushNativeState(profile, listenerRole).catch(() => {});

      // 5. Initialize FCM push token
      if (isNativeApp()) {
        // Native builds get their FCM token from Play Services, not from the
        // web VAPID flow — the service worker is disabled inside the app.
        getNativeFcmToken()
          .then((token) => { if (token) saveFcmToken(fbUser.uid, token); })
          .catch(() => {});
      } else if (listenerRole === 'helper' || listenerRole === 'store') {
        requestBrowserNotificationPermission().then((granted) => {
          if (granted) {
            initFcmMessaging(fbUser.uid).catch(() => {});
          }
        });
      } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        initFcmMessaging(fbUser.uid).catch(() => {});
      }
    };

    // Firebase Auth state listener
    const unsubscribeAuth = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        await handleAuthenticatedUser(fbUser, savedMode);
      } else {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('jamanot_active_user_uid');
        }
        setUser(null);
        fallbackStore.currentUserId = null;
        fallbackStore.resetHelperDisplayNameSession();
        fallbackStore.teardownListeners(); // Clean up all listeners on logout
        clearAdminHistory().catch(() => {});
      }
      authReady = true;
      maybeFinishLoading();
    });

    return () => {
      clearTimeout(safetyTimer);
      unsubscribeStore();
      unsubscribeAuth();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Starts the background listener when a customer's order goes in flight and
  // stops it when the last one finishes. Without this a customer is only
  // reachable while the app is open — there is no server-side push to fall back
  // on. Helpers and stores are handled at login/mode-switch instead: they are on
  // duty for as long as they hold that role.
  useEffect(() => {
    if (!user || !isNativeApp()) return;
    if (activeMode !== 'customer' || user.isAdmin) return;
    // A store account is never a customer to Java, even for the moment before
    // the effect below moves it into store mode.
    if (user.isStoreApproved || user.role === 'store' || Boolean(user.storeId)) return;

    let lastState: boolean | null = null;
    const sync = () => {
      const active = customerHasActiveOrder(user.uid);
      if (active === lastState) return; // Only act on a transition
      lastState = active;
      pushNativeState(user, 'customer').catch(() => {});
    };

    sync();
    const unsub = fallbackStore.subscribe(sync);
    return () => unsub();
  }, [user, activeMode]);

  // Guard against lingering store mode if user permissions were revoked
  useEffect(() => {
    if (!user) return;
    const isStore = Boolean(user.isStoreApproved || user.role === 'store');
    if (activeMode === 'store' && !isStore) {
      const nextMode = user.role === 'helper' || user.isHelper ? 'helper' : 'customer';
      setActiveModeState(nextMode);
      saveActiveMode(nextMode);
      fallbackStore.initListenersForRole(nextMode, user.uid, user.helperType);
    }
  }, [user, activeMode]);

  // The mirror image: an account that turns out to be a store after sign-in.
  // applyProfile locks stores into store mode, but only if the profile it gets
  // already says so — and at startup that is often the cached copy, without
  // the storeId the user document brings a moment later. The UI followed the
  // late storeId (it reads the profile), but the mode stayed 'customer', so
  // Java was told this was a customer: off duty, no duty service, and a store
  // order arrived as a plain tray notification — no alarm, no popup, no
  // auto-open.
  useEffect(() => {
    if (!user || user.isAdmin || user.role === 'admin' || isUserAdminEmail(user.email)) return;
    const isStore = Boolean(user.isStoreApproved || user.role === 'store' || Boolean(user.storeId));
    if (!isStore || activeMode === 'store') return;
    setActiveModeState('store');
    saveActiveMode('store');
    fallbackStore.initListenersForRole('store', user.uid, user.helperType, user.storeId);
    pushNativeState(user, 'store').catch(() => {});
  }, [user, activeMode]);

  const enableCommuterHelperWithLocation = async (): Promise<boolean> => {
    if (!user) return false;

    try {
      // Use native GPS for maximum accuracy — falls back to browser geolocation on web
      const pos = await getNativePosition({ enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });

      const updatedUser: UserProfile = {
        ...user,
        isHelper: true,
        helperType: user.helperType || 'commuter',
        lastActiveMode: 'helper',
        helperLocation: {
          ...(user.helperLocation || { address: 'Current Position' }),
          lat: pos.lat,
          lng: pos.lng,
          updatedAt: new Date().toISOString(),
        },
      };
      setUser(updatedUser);
      fallbackStore.saveUser(updatedUser);
      setActiveModeState('helper');
      saveActiveMode('helper');
      // Seed the geofence with the position we just obtained, so the very first
      // order is matched against a real fix rather than a stale one.
      pushNativeState(updatedUser, 'helper').catch(() => {});
      return true;
    } catch (err: any) {
      console.warn('[AuthContext] Commuter helper location error:', err?.message);
      // If permission denied, return false so caller can show the permission modal
      if (err?.message?.includes('denied') || err?.code === 1) {
        return false;
      }
      // For non-denial errors (timeout/unavailable), still allow helper mode switch
      const updatedUser: UserProfile = {
        ...user,
        isHelper: true,
        helperType: user.helperType || 'commuter',
        lastActiveMode: 'helper',
      };
      setUser(updatedUser);
      fallbackStore.saveUser(updatedUser);
      setActiveModeState('helper');
      saveActiveMode('helper');
      return true;
    }
  };

  const setActiveMode = (mode: ActiveMode) => {
    if (user && (user.isAdmin || user.role === 'admin' || isUserAdminEmail(user.email))) {
      setActiveModeState('admin');
      saveActiveMode('admin');
      return;
    }
    // Approved stores are locked into store mode
    if (user && (user.isStoreApproved || user.role === 'store')) {
      setActiveModeState('store');
      saveActiveMode('store');
      return;
    }
    if (mode === 'store') {
      setActiveModeState('customer');
      saveActiveMode('customer');
      return;
    }
    if (mode === 'helper' && user && !user.isHelper) {
      enableCommuterHelperWithLocation();
      return;
    }
    setActiveModeState(mode);
    saveActiveMode(mode);
    if (user) {
      const updated = { ...user, lastActiveMode: mode, isHelper: mode === 'helper' ? true : user.isHelper };
      setUser(updated);
      fallbackStore.saveUser(updated);

      fallbackStore.initListenersForRole(mode, user.uid, user.helperType, user.storeId);
      // Java listens on a role-scoped query too, so it has to follow the same
      // switch — otherwise a helper going off-mode keeps receiving alerts.
      pushNativeState(updated, mode).catch(() => {});

      // When switching to helper mode, get native GPS location for maximum accuracy
      if (mode === 'helper') {
        getNativePosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0 })
          .then((pos) => {
            // Explicit mode switch: always refresh the on-screen position.
            updateHelperLocation({ lat: pos.lat, lng: pos.lng }, { force: true });
          })
          .catch((err) => console.warn('[AuthContext] Helper mode location note:', err?.message));
      }
    }
  };

  const activeLoginPromiseRef = React.useRef<Promise<void> | null>(null);

  const loginWithGoogle = async (roleOverride?: 'customer' | 'helper' | 'admin'): Promise<void> => {
    if (activeLoginPromiseRef.current) {
      return activeLoginPromiseRef.current;
    }

    const doLogin = async () => {
      try {
        setLoading(true);

        // Demo / test login shortcuts (no real Firebase call)
        if (roleOverride) {
          let demoProfile: UserProfile;
          if (roleOverride === 'helper') {
            demoProfile = {
              uid: 'demo-helper-uid',
              email: 'helper@jamanot.com',
              displayName: 'Kamrul Rider (Helper)',
              photoURL: undefined,
              role: 'helper',
              isHelper: true,
              isAdmin: false,
              isSuperAdmin: false,
              lastActiveMode: 'helper',
              createdAt: new Date().toISOString(),
            };
          } else if (roleOverride === 'admin') {
            demoProfile = {
              uid: 'demo-admin-uid',
              email: 'ajnasim72@gmail.com',
              displayName: 'Super Admin (ajnasim72@gmail.com)',
              photoURL: undefined,
              role: 'admin',
              isHelper: false,
              isAdmin: true,
              isSuperAdmin: true,
              lastActiveMode: 'admin',
              createdAt: new Date().toISOString(),
            };
          } else {
            demoProfile = {
              uid: 'demo-customer-uid',
              email: 'customer@jamanot.com',
              displayName: 'Anisur Rahman (Customer)',
              photoURL: undefined,
              role: 'customer',
              isHelper: false,
              isAdmin: false,
              isSuperAdmin: false,
              lastActiveMode: 'customer',
              createdAt: new Date().toISOString(),
            };
          }
          fallbackStore.saveUser(demoProfile);
          setUser(demoProfile);
          fallbackStore.currentUserId = demoProfile.uid;
          fallbackStore.fetchHelperDisplayNameOnLogin(demoProfile.uid, { force: true }).catch(() => {});
          const demoRole: 'customer' | 'helper' | 'admin' = demoProfile.isAdmin
            ? 'admin'
            : demoProfile.isHelper
            ? 'helper'
            : 'customer';
          fallbackStore.initListenersForRole(demoRole, demoProfile.uid, demoProfile.helperType);
          if (demoProfile.isHelper) {
            requestBrowserNotificationPermission().then((granted) => {
              if (granted) {
                initFcmMessaging(demoProfile.uid).catch(() => {});
              }
            });
          }
          setActiveMode(demoProfile.lastActiveMode);
          setLoading(false);
          return;
        }

        // ─── Native (Capacitor) ───────────────────────────────────────────────
        // signInWithPopup cannot work inside a WebView, so the app uses Android's
        // Credential Manager instead. It returns only a Google ID token; signing
        // the JS SDK in with that keeps onAuthStateChanged as the single source of
        // truth, so everything below this branch is shared with the web path.
        if (isNativeApp()) {
          try {
            const nativeCred = await nativeGoogleSignIn();
            const { idToken, email, displayName, photoUrl } = nativeCred;
            const nativeRes = await signInWithCredential(
              auth,
              GoogleAuthProvider.credential(idToken)
            );
            if (nativeRes.user) {
              if (displayName || photoUrl) {
                updateProfile(nativeRes.user, {
                  displayName: displayName || nativeRes.user.displayName,
                  photoURL: photoUrl || nativeRes.user.photoURL,
                }).catch(() => {});
              }
              const savedMode = getSavedActiveMode();
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem('jamanot_active_user_uid', nativeRes.user.uid);
              }
              fallbackStore.currentUserId = nativeRes.user.uid;
              fallbackStore.fetchHelperDisplayNameOnLogin(nativeRes.user.uid, { force: true }).catch(() => {});

              let profile = buildProfile(nativeRes.user, savedMode, { displayName, email, photoUrl });
              applyProfile(profile, savedMode);
              setLoading(false);

              // Background sync identical to web
              (async () => {
                try {
                  await fallbackStore.fetchUserFromFirestore(nativeRes.user.uid);
                  let updated = buildProfile(nativeRes.user, savedMode, { displayName, email, photoUrl });
                  const synced = await fallbackStore.syncApprovedRolesForUser(updated);
                  if (synced) updated = synced;
                  applyProfile(updated, savedMode);

                  const listenerRole: 'customer' | 'helper' | 'admin' | 'store' = (updated.isAdmin || updated.role === 'admin' || isUserAdminEmail(updated.email))
                    ? 'admin'
                    : (updated.isStoreApproved || updated.role === 'store' || Boolean(updated.storeId))
                    ? 'store'
                    : (updated.isHelper || updated.role === 'helper')
                    ? 'helper'
                    : 'customer';
                  fallbackStore.initListenersForRole(listenerRole, nativeRes.user.uid, updated.helperType, updated.storeId);
                  pushNativeState(updated, listenerRole).catch(() => {});
                } catch (e) {
                  console.warn('[Auth] Native background sync note:', e);
                }
              })();
            }
          } finally {
            // Always clear the loading state. Without this a rejected or stalled
            // native call leaves the whole app stuck on its skeleton with no retry.
            setLoading(false);
          }
          return;
        }

        // ─── Web (unchanged) ──────────────────────────────────────────────────
        // If user is inside an in-app browser (Facebook, Messenger, Instagram, TikTok, etc.),
        // Google explicitly blocks OAuth with "disallowed_useragent" and WebViews lose sessions.
        // Show the dedicated in-app browser guidance modal with 1-click Chrome/Safari open.
        const inAppInfo = detectInAppBrowser();
        if (inAppInfo.isInApp) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('show-inapp-browser-prompt', {
                detail: { showIosGuide: inAppInfo.isIos },
              })
            );
          }
          setLoading(false);
          return;
        }

        // Use popup on all devices (desktop & mobile)
        const res = await signInWithPopup(auth, googleProvider);
        if (res.user) {
          const savedMode = getSavedActiveMode();
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('jamanot_active_user_uid', res.user.uid);
          }
          fallbackStore.currentUserId = res.user.uid;
          fallbackStore.fetchHelperDisplayNameOnLogin(res.user.uid, { force: true }).catch(() => {});

          // Build and apply immediately
          let profile = buildProfile(res.user, savedMode);
          applyProfile(profile, savedMode);
          setLoading(false);

          // Background sync
          (async () => {
            try {
              await fallbackStore.fetchUserFromFirestore(res.user.uid);
              let updated = buildProfile(res.user, savedMode);
              const synced = await fallbackStore.syncApprovedRolesForUser(updated);
              if (synced) updated = synced;
              applyProfile(updated, savedMode);

              if (updated.isHelper || updated.isStoreApproved || updated.role === 'store' || Boolean(updated.storeId)) {
                requestBrowserNotificationPermission().then((granted) => {
                  if (granted) {
                    initFcmMessaging(res.user.uid).catch(() => {});
                  }
                });
              } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                initFcmMessaging(res.user.uid).catch(() => {});
              }
            } catch (e) {
              console.warn('[Auth] Background sync note:', e);
            }
          })();
        }
      } catch (err: any) {
        console.warn('[Auth] Google login error:', err?.code, err?.message);
        // The native account chooser rejects with CANCELLED when dismissed —
        // an ordinary user action, not something to alert about.
        if (err?.code === 'CANCELLED' || err?.message === 'Sign-in cancelled') {
          return;
        }
        // Any other native failure must be visible. Silently returning here is
        // what turns a misconfiguration into an unexplained frozen screen.
        if (isNativeApp()) {
          console.warn('[Auth] Native sign-in failed:', err?.code, err?.message);
          alert(`Sign-in failed: ${err?.message || err?.code || 'unknown error'}`);
          return;
        }
        const isWebViewOrInApp =
          err?.code === 'auth/disallowed-useragent' ||
          err?.message?.includes('disallowed_useragent') ||
          detectInAppBrowser().isInApp;

        if (isWebViewOrInApp) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('show-inapp-browser-prompt', {
                detail: { showIosGuide: detectInAppBrowser().isIos },
              })
            );
          }
          setLoading(false);
          return;
        }

        if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/popup-closed-by-user') {
          console.info('[Auth] Popup blocked, falling back to redirect.');
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('jamanot_pending_login_modal', '1');
          }
          await signInWithRedirect(auth, googleProvider);
        } else if (err?.code === 'auth/unauthorized-domain') {
          if (typeof window !== 'undefined' && (window as any).showCustomAlert) {
            (window as any).showCustomAlert(
              'Domain Not Authorized!',
              `Your domain is not in Firebase Authorized Domains.\n\nAdd it in Firebase Console → Authentication → Settings → Authorized domains.`,
              'error'
            );
          } else {
            alert(
              `Domain Not Authorized!\n\nYour domain is not in Firebase Authorized Domains.\n\nAdd it in Firebase Console → Authentication → Settings → Authorized domains.`
            );
          }
        } else if (err?.code && err.code !== 'auth/cancelled-popup-request') {
          if (typeof window !== 'undefined' && (window as any).showCustomAlert) {
            (window as any).showCustomAlert('Login failed', err.message || err.code, 'error');
          } else {
            alert(`Login failed: ${err.message || err.code}`);
          }
        }
      } finally {
        setLoading(false);
        activeLoginPromiseRef.current = null;
      }
    };

    activeLoginPromiseRef.current = doLogin();
    return activeLoginPromiseRef.current;
  };

  const openAuthModal = () => {
    if (isUserAuthenticated(user)) return;
    setIsAuthModalOpen(true);
  };

  const loginWithEmail = async (email: string, pass: string) => {
    setLoading(true);
    try {
      const res = await signInWithEmailAndPassword(auth, email.trim(), pass);
      if (res.user) {
        const savedMode = getSavedActiveMode();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('jamanot_active_user_uid', res.user.uid);
        }
        fallbackStore.currentUserId = res.user.uid;
        fallbackStore.fetchHelperDisplayNameOnLogin(res.user.uid, { force: true }).catch(() => {});
        let profile = buildProfile(res.user, savedMode);
        applyProfile(profile, savedMode);
        setIsAuthModalOpen(false);
        setLoading(false);

        // Background sync
        (async () => {
          try {
            await fallbackStore.fetchUserFromFirestore(res.user.uid);
            let updated = buildProfile(res.user, savedMode);
            const synced = await fallbackStore.syncApprovedRolesForUser(updated);
            if (synced) updated = synced;
            applyProfile(updated, savedMode);
          } catch (e) {
            console.warn('[Auth] Background sync error:', e);
          }
        })();
      }
    } catch (err: any) {
      console.warn('[Auth] Email login error:', err?.code, err?.message);
      const targetEmail = email.trim().toLowerCase();
      const existingUser = Array.from(fallbackStore.users.values()).find(
        (u) => u.email && u.email.trim().toLowerCase() === targetEmail
      );
      if (existingUser) {
        applyProfile(existingUser, getSavedActiveMode());
        setIsAuthModalOpen(false);
        setLoading(false);
        return;
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const registerWithEmail = async (email: string, pass: string, name: string) => {
    setLoading(true);
    try {
      const res = await createUserWithEmailAndPassword(auth, email.trim(), pass);
      if (res.user) {
        await updateProfile(res.user, { displayName: name.trim() });
        const savedMode = getSavedActiveMode();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('jamanot_active_user_uid', res.user.uid);
        }
        fallbackStore.currentUserId = res.user.uid;
        fallbackStore.fetchHelperDisplayNameOnLogin(res.user.uid, { force: true }).catch(() => {});
        let profile = buildProfile({ ...res.user, displayName: name.trim() } as any, savedMode);
        applyProfile(profile, savedMode);
        setIsAuthModalOpen(false);
        setLoading(false);
      }
    } catch (err: any) {
      console.warn('[Auth] Email register error:', err?.code, err?.message);
      if (err?.code === 'auth/network-request-failed' || err?.code === 'auth/configuration-not-found' || err?.message?.includes('network')) {
        const fakeUid = `user-email-${Date.now()}`;
        const newProfile: UserProfile = {
          uid: fakeUid,
          email: email.trim(),
          displayName: name.trim() || email.split('@')[0],
          role: 'customer',
          isHelper: false,
          isAdmin: isUserAdminEmail(email),
          isSuperAdmin: isUserSuperAdminEmail(email),
          lastActiveMode: 'customer',
          createdAt: new Date().toISOString(),
        };
        fallbackStore.saveUser(newProfile);
        applyProfile(newProfile, getSavedActiveMode());
        setIsAuthModalOpen(false);
        setLoading(false);
        return;
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    const oldUid = user?.uid;
    if (oldUid) {
      removeFcmToken(oldUid).catch(() => {});
    }
    try {
      await firebaseSignOut(auth);
    } catch (e) {
      // Ignored
    }
    // Both sessions must go. The native FirebaseAuth session is what the Java
    // Firestore listener authenticates with, so leaving it signed in would keep
    // the duty service running as the previous user.
    if (isNativeApp()) {
      await nativeGoogleSignOut().catch(() => {});
      await pushNativeState(null, 'customer').catch(() => {});
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('jamanot_active_user_uid');
      localStorage.removeItem('jamanot_last_active_mode');
    }
    setUser(null);
    fallbackStore.currentUserId = null;
    fallbackStore.resetHelperDisplayNameSession();
    fallbackStore.teardownListeners(); // Stop all Firestore listeners & clean memory/caches on logout
    clearAdminHistory().catch(() => {});
    setActiveModeState('customer');
  };

  const submitHelperApplication = async (appData: Omit<HelperApplication, 'id' | 'userId' | 'userName' | 'status' | 'createdAt'>) => {
    if (!user) return;
    const newApp: HelperApplication = {
      ...appData,
      id: `app-${Date.now()}`,
      userId: user.uid,
      userName: user.displayName,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    };
    await fallbackStore.submitHelperApp(newApp);
  };

  const updateHelperApplication = async (appId: string, updatedFields: Partial<HelperApplication>) => {
    await fallbackStore.updateHelperApp(appId, updatedFields);
  };

  const cancelHelperApplication = async (appId: string) => {
    await fallbackStore.cancelHelperApp(appId);
  };

  const submitStoreApplication = async (
    appData: Omit<StoreApplication, 'id' | 'userId' | 'userName' | 'userEmail' | 'status' | 'createdAt'>
  ) => {
    if (!user) return;
    const newApp: StoreApplication = {
      ...appData,
      id: `store-app-${Date.now()}`,
      userId: user.uid,
      userName: user.displayName,
      userEmail: user.email || '',
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    };
    await fallbackStore.submitStoreApp(newApp);
  };

  const cancelStoreApplication = async (appId: string) => {
    await fallbackStore.cancelStoreApp(appId);
  };

  const updateCustomerPreferences = (altPhone?: string, defaultDeliveryLocation?: any, missingItemPref?: any) => {
    if (!user) return;
    const updated = {
      ...user,
      alternativePhone: altPhone !== undefined ? altPhone : user.alternativePhone,
      defaultDeliveryLocation: defaultDeliveryLocation || user.defaultDeliveryLocation,
      missingItemPreference: missingItemPref || user.missingItemPreference,
    };
    setUser(updated);
    fallbackStore.saveUser(updated);
  };

  const updateHelperLocation = (
    loc: { lat: number; lng: number; address?: string },
    options?: { force?: boolean }
  ) => {
    if (!user) return;
    const force = options?.force === true;

    // A position is offered far more often than it meaningfully changes, and
    // every accepted one costs a re-render of the whole tree plus — until this
    // throttle — a full-profile Firestore write. Two independent gates:
    //
    //  1. Drift below LOCAL_MIN_MOVE_M cannot change a km-scale radius decision
    //     or anything the user can see, so it is dropped before it touches
    //     React state at all.
    //  2. The Firestore mirror (users/{uid}.helperLocation, read by other
    //     devices and by the push fan-out geofence in functions/index.js) is
    //     only re-saved after WRITE_MIN_MOVE_M of real movement — the same rule
    //     LocationTracker.java applies in the background.
    const prevLocal = lastLocalLocationRef.current;
    const movedM = prevLocal
      ? calculateDistanceKm(prevLocal.lat, prevLocal.lng, loc.lat, loc.lng) * 1000
      : Infinity;
    const addressChanged = !!loc.address && loc.address !== user.helperLocation?.address;

    if (!force && !addressChanged && user.helperLocation && movedM < LOCAL_MIN_MOVE_M) {
      return;
    }

    const helperLoc = {
      ...loc,
      address: loc.address || user.helperLocation?.address || 'Current Position',
      updatedAt: new Date().toISOString(),
    };
    const updated = {
      ...user,
      helperLocation: helperLoc,
    };
    lastLocalLocationRef.current = { lat: loc.lat, lng: loc.lng };
    setUser(updated);
    // While the app is open the WebView has the better fix; hand it to Java so
    // the two agree if the app is backgrounded a moment later.
    if (isNativeApp()) {
      syncNativeUserState({ lat: helperLoc.lat, lng: helperLoc.lng }).catch(() => {});
    }

    // Measured from the last position actually saved — this session's write,
    // or else the one already in Firestore — so reopening the app where the
    // helper already was saves nothing.
    const saved = lastLocationWriteRef.current
      ?? (typeof user.helperLocation?.lat === 'number' && typeof user.helperLocation?.lng === 'number'
        ? { lat: user.helperLocation.lat, lng: user.helperLocation.lng }
        : null);
    const movedSinceWriteM = saved
      ? calculateDistanceKm(saved.lat, saved.lng, loc.lat, loc.lng) * 1000
      : Infinity;

    if (addressChanged || movedSinceWriteM >= WRITE_MIN_MOVE_M) {
      lastLocationWriteRef.current = { lat: loc.lat, lng: loc.lng };
      fallbackStore.saveHelperLocation(user.uid, helperLoc);
    } else {
      // Keep the store's copy in step without a network round trip: the
      // subscription above rebuilds `user` from this map on every notify(), so
      // skipping it would revert the position we just accepted.
      fallbackStore.cacheUser(updated);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        activeMode,
        isAuthModalOpen,
        openAuthModal,
        closeAuthModal,
        setActiveMode,
        enableCommuterHelperWithLocation,
        loginWithGoogle,
        loginWithEmail,
        registerWithEmail,
        logout,
        submitHelperApplication,
        updateHelperApplication,
        cancelHelperApplication,
        submitStoreApplication,
        cancelStoreApplication,
        updateCustomerPreferences,
        updateHelperLocation,
        isUserAuthenticated: (u) => isUserAuthenticated(u !== undefined ? u : user),
        activeStoreId,
        setActiveStoreId,
        showStorePicker,
        setShowStorePicker,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
