'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { Bell, User, LogOut, ShieldCheck, Bike, ShoppingBag, PlusCircle, CheckCircle2, HeartHandshake, Store, Clock, XCircle, Edit, Share2, ChevronRight, MapPin } from 'lucide-react';
import { HelperApplicationModal } from './HelperApplicationModal';
import { StoreApplicationModal } from './StoreApplicationModal';
import { EditStoreModal } from './EditStoreModal';
import { AuthModal } from './AuthModal';
import { RewardStoreModal, SingleCoinIcon } from './RewardStoreModal';
import { ReferralModal } from './ReferralModal';
import { ZoneSelectModal } from './ZoneSelectModal';
import { fallbackStore } from '@/lib/firebase';
import { hasHelperAnyZoneAssignment, isAreaAssignedToHelper } from '@/lib/geofenceUtils';
import { useCustomerZone } from '@/hooks/useCustomerZone';
import { useHelperLabel } from '@/hooks/useHelperLabel';

import { useModal } from './CustomModal';

interface AppHeaderProps {
  onOpenNotifications: () => void;
  onNavigate?: (tab: string) => void;
}

export const AppHeader: React.FC<AppHeaderProps> = ({ onOpenNotifications, onNavigate }) => {
  const { user, loading, activeMode, setActiveMode, enableCommuterHelperWithLocation, loginWithGoogle, openAuthModal, logout, activeStoreId, setActiveStoreId } = useAuth();
  const { showAlert, showPermissionModal, showConfirm } = useModal();
  const { label: helperLabel } = useHelperLabel();
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showZoneSelectModal, setShowZoneSelectModal] = useState(false);
  const {
    hasZones,
    allowedAreas,
    selectedZoneId,
    selectedZoneName,
    setSelectedZone,
  } = useCustomerZone();

  // Google serves a generated letter-avatar for accounts with no photo, so
  // photoURL is usually set even then. It can still fail to load — offline, or a
  // dead URL — and a broken <img> shows nothing at all, so fall back to the
  // initial on error as well as on a missing URL.
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => { setAvatarFailed(false); }, [user?.photoURL]);

  // Guard against an empty (or placeholder '?') displayName, which would render
  // an empty circle.
  const displayNameTrimmed = user?.displayName?.trim();
  const initial = (
    (displayNameTrimmed && displayNameTrimmed !== '?' ? displayNameTrimmed.charAt(0) : '') ||
    user?.email?.trim()?.charAt(0) ||
    '?'
  ).toUpperCase();
  const [showHelperModal, setShowHelperModal] = useState(false);
  const [showStoreModal, setShowStoreModal] = useState(false);
  const [showRewardModal, setShowRewardModal] = useState(false);
  const [showReferralModal, setShowReferralModal] = useState(false);
  const [hasCompletedOrder, setHasCompletedOrder] = useState<boolean>(() => {
    if (!user) return false;
    if (user.creditedOrderIds && user.creditedOrderIds.length > 0) return true;
    return Array.from(fallbackStore.orders.values()).some(
      (o) => o.customerId === user.uid && (o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED')
    );
  });
  const [unreadCount, setUnreadCount] = useState(0);
  const [storeAppStatus, setStoreAppStatus] = useState<string | null>(null);
  const [helperAppStatus, setHelperAppStatus] = useState<string | null>(null);
  const [showEditStoreModal, setShowEditStoreModal] = useState(false);
  const [storeInfo, setStoreInfo] = useState<any>(null);
  const [showBecomeHelperOption, setShowBecomeHelperOption] = useState<boolean>(
    Boolean(fallbackStore.pricingSettings?.showBecomeHelper)
  );

  useEffect(() => {
    if (!user) {
      setHasCompletedOrder(false);
      return;
    }
    const check = () => {
      if (user.creditedOrderIds && user.creditedOrderIds.length > 0) {
        setHasCompletedOrder(true);
        return;
      }
      const done = Array.from(fallbackStore.orders.values()).some(
        (o) => o.customerId === user.uid && (o.status === 'DELIVERED' || (o.status as string) === 'COMPLETED')
      );
      if (done) {
        setHasCompletedOrder(true);
      } else {
        fallbackStore.hasUserCompletedOrder(user.uid).then((res) => {
          if (res) setHasCompletedOrder(true);
        });
      }
    };
    check();
    const unsub = fallbackStore.subscribe(check);
    return () => unsub();
  }, [user]);

  useEffect(() => {
    const syncNotifs = () => {
      setShowBecomeHelperOption(Boolean(fallbackStore.pricingSettings?.showBecomeHelper));
      if (user) {
        const notifs = fallbackStore.notifications.get(user.uid) || [];
        setUnreadCount(notifs.filter((n) => !n.read).length);
        // Check store application status
        const latestStoreApp = Array.from(fallbackStore.storeApplications.values())
          .filter((a) => a.userId === user.uid)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
        setStoreAppStatus(latestStoreApp?.status || null);

        // Check dedicated helper application status
        const latestHelperApp = Array.from(fallbackStore.helperApplications.values())
          .filter((a) => a.userId === user.uid)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
        setHelperAppStatus(latestHelperApp?.status || null);

        // Fetch/sync store info — use activeStoreId if set, otherwise fallback to user.storeId
        const effectiveStoreId = activeStoreId || user.storeId;
        if (effectiveStoreId) {
          setStoreInfo(fallbackStore.shops.get(effectiveStoreId) || null);
        } else {
          setStoreInfo(null);
        }
      }
    };
    syncNotifs();
    const unsub = fallbackStore.subscribe(syncNotifs);
    return () => { unsub(); };
  }, [user, activeStoreId]);

  const isAdminView = Boolean(
    user && (user.isAdmin || user.role === 'admin' || activeMode === 'admin' || (user.email && (user.email.toLowerCase().includes('admin') || user.email === 'ajnasim72@gmail.com' || user.email === 'contact.jamanot@gmail.com')))
  );

  const isStoreUser = Boolean(
    user && (
      user.isStoreApproved ||
      user.role === 'store' ||
      user.isStore ||
      Boolean(user.storeId) ||
      activeMode === 'store'
    )
  );

  const isHelperUser = Boolean(
    user && (
      user.isHelper ||
      user.role === 'helper' ||
      activeMode === 'helper' ||
      helperAppStatus === 'APPROVED'
    )
  );

  // Rewards coins is strictly for Customer mode (not helper, store, or admin)
  const isCustomerMode = Boolean(
    user && !isAdminView && !isStoreUser && (activeMode === 'customer' || (!activeMode && !user.isHelper && user.role !== 'helper'))
  );
  const showCustomerZoneInNav = Boolean(
    hasZones &&
      !isAdminView &&
      !isStoreUser &&
      (!user || (activeMode !== 'helper' && !user.isHelper))
  );

  return (
    <>
      <header
        className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-emerald-100 shadow-sm"
        style={{
          // Respect iOS notch / Dynamic Island
          paddingTop: 'max(12px, env(safe-area-inset-top))',
        }}
      >
        <div className={isAdminView ? "max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between" : "content-container px-4 py-3 flex items-center justify-between"}>
          {/* Logo & Tagline */}
          <div className="flex items-center space-x-3">
            <div className="relative w-10 h-10 rounded-none overflow-hidden shadow-sm border border-emerald-200 flex-shrink-0 bg-emerald-50">
              <Image
                src="/Jamanot-Logo.png"
                alt="Jamanot Logo"
                fill
                className="object-cover"
                priority
              />
            </div>
            <div>
              <div className="flex items-center space-x-1.5">
                <span className="font-extrabold text-xl tracking-tight text-gray-900 font-sans">
                  Jamanot
                </span>
              </div>
              <p className="text-xs font-medium text-emerald-700 font-sans">
                Ask. Relax. Done.
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center space-x-2">
            {loading ? (
              <div className="w-8 h-8 rounded-xl bg-gray-200 animate-pulse" />
            ) : user ? (
              <>
                {/* Notifications Bell */}
                <button
                  onClick={onOpenNotifications}
                  className="relative p-2.5 rounded-2xl bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition-colors"
                  aria-label="Notifications"
                >
                  <Bell className="w-5 h-5 text-emerald-700" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-white animate-pulse" />
                  )}
                </button>

                {/* Coin Badge Trigger (Beside Profile Avatar) - Customer only */}
                {isCustomerMode && (
                  <button
                    onClick={() => setShowRewardModal(true)}
                    className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-2xl bg-emerald-50/90 hover:bg-emerald-100 border border-emerald-200 text-emerald-950 transition-all shadow-xs active:scale-95 cursor-pointer"
                    aria-label="Coins & Rewards"
                    title="Jamanot Coins & Rewards"
                  >
                    <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-amber-400 to-yellow-300 flex items-center justify-center shadow-xs shrink-0 ring-1 ring-amber-300/60">
                      <SingleCoinIcon className="w-3.5 h-3.5 text-amber-950" />
                    </div>
                    <span className="text-xs font-black tracking-tight font-sans text-emerald-950">
                      {user.coins || 0}
                    </span>
                  </button>
                )}

                {/* Profile Trigger */}
                <button
                  onClick={() => setShowProfileMenu(!showProfileMenu)}
                  className="flex items-center space-x-1.5 p-1 rounded-2xl border border-emerald-200 hover:border-emerald-400 bg-white transition-all shadow-sm cursor-pointer"
                >
                  {user.photoURL && !avatarFailed ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'User'}
                      onError={() => setAvatarFailed(true)}
                      className="w-8 h-8 rounded-xl object-cover"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-sm">
                      {initial}
                    </div>
                  )}
                </button>
              </>
            ) : (
              <div className="flex items-center space-x-2">
                {showCustomerZoneInNav && (
                  <button
                    type="button"
                    onClick={() => setShowZoneSelectModal(true)}
                    className="h-9 flex items-center space-x-1.5 px-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-900 font-extrabold text-xs shadow-xs active:scale-95 transition-all cursor-pointer max-w-[135px]"
                    title="এলাকা পরিবর্তন করুন"
                  >
                    <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate">
                      {selectedZoneName || 'এলাকা'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openAuthModal()}
                  className="h-9 group flex items-center space-x-1.5 bg-gradient-to-r from-emerald-50 via-white to-emerald-50 hover:from-emerald-100 hover:to-emerald-100 text-gray-900 font-black text-xs px-3 rounded-xl border-2 border-emerald-500/60 hover:border-emerald-600 shadow-[0_2px_10px_rgba(16,185,129,0.18)] hover:shadow-[0_4px_14px_rgba(16,185,129,0.28)] transition-all active:scale-95 cursor-pointer ring-2 ring-emerald-500/20"
                >
                  {/* Official Google multicolour G logo */}
                  <div className="w-5 h-5 rounded-lg bg-white flex items-center justify-center shadow-xs border border-gray-150 group-hover:scale-105 transition-transform shrink-0">
                    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05" />
                      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335" />
                    </svg>
                  </div>
                  <span className="group-hover:text-emerald-800 transition-colors">Login</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Profile & Role Drawer / Modal */}
      {showProfileMenu && user && (
        <div
          className="fixed inset-0 z-[10010] bg-black/40 backdrop-blur-xs flex justify-end"
          onClick={() => setShowProfileMenu(false)}
        >
          <div
            className="w-full max-w-xs bg-white h-screen h-[100dvh] max-h-screen max-h-[100dvh] shadow-2xl px-5 flex flex-col justify-between overflow-y-auto animate-in slide-in-from-right duration-200"
            style={{
              paddingTop: 'max(20px, calc(env(safe-area-inset-top) + 12px))',
              paddingBottom: 'max(20px, calc(env(safe-area-inset-bottom) + 12px))',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              {/* User Identity Info */}
              <div className="flex items-center space-x-3 pb-4 border-b border-gray-100">
                {user.photoURL && !avatarFailed ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User'}
                    onError={() => setAvatarFailed(true)}
                    className="w-12 h-12 rounded-2xl object-cover ring-2 ring-emerald-500/20"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-lg">
                    {initial}
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-1.5">
                    <h3 className="font-bold text-gray-900 text-base leading-tight">
                      {user.displayName && user.displayName !== '?' ? user.displayName : (user.email ? user.email.split('@')[0] : 'User')}
                    </h3>
                    {user.isEduVerified && (
                      <span
                        title="Verified Education Profile"
                        className="inline-flex items-center gap-0.5 text-[10px] font-extrabold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 px-1.5 py-0.5 rounded-full border border-blue-200 dark:border-blue-800"
                      >
                        <CheckCircle2 className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                        <span>Verified Edu</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 truncate">{user.email}</p>
                  {user.isHelper && (
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      <span
                        className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${user.helperType === 'dedicated'
                          ? 'bg-purple-100 text-purple-800 border border-purple-200'
                          : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                          }`}
                      >
                        {user.helperType === 'dedicated' ? '⚡ Dedicated Rider' : `🚲 Commuter ${helperLabel}`}
                      </span>
                      <span className="text-[10px] text-gray-500 font-extrabold">
                        (Max {fallbackStore.pricingSettings.helperActiveOrderLimit ?? 5} active)
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Refer & Earn Sidebar Option - Placed BEFORE Mode Selection (strictly for customer who completed an order) */}
              {isCustomerMode && hasCompletedOrder && (
                <div className="mt-4">
                  <button
                    onClick={() => {
                      setShowProfileMenu(false);
                      setShowReferralModal(true);
                    }}
                    className="w-full flex items-center justify-between p-3 rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 via-yellow-50 to-amber-50/50 hover:bg-amber-100/60 text-amber-950 font-bold transition-all text-left shadow-xs cursor-pointer active:scale-98"
                  >
                    <div className="flex items-center space-x-2.5">
                      <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-400 to-yellow-300 flex items-center justify-center text-amber-950 shadow-xs ring-1 ring-amber-300 shrink-0">
                        <Share2 className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-extrabold flex items-center gap-1.5 leading-tight">
                          <span>Refer & Earn</span>
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-200 text-amber-900 font-black">
                            +{fallbackStore.pricingSettings.referralRewardCoins ?? 20}
                          </span>
                        </div>
                        <div className="text-[11px] text-amber-800/80 font-normal">বন্ধু রেফার করুন ও কয়েন পান</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-amber-600 shrink-0" />
                  </button>
                </div>
              )}

              {/* Mode Switcher */}
              <div className="mt-5">
                <label className="text-xs font-semibold text-gray-400 uppercase tracking-wider block mb-2">
                  {isAdminView ? 'Admin View' : isStoreUser ? 'Store Account' : 'Select Mode'}
                </label>
                <div className="space-y-2">
                  {isAdminView ? (
                    <div className="w-full flex items-center justify-between p-3 rounded-2xl border border-purple-500 bg-purple-50/70 text-purple-900 font-bold shadow-sm text-left">
                      <div className="flex items-center space-x-2.5">
                        <ShieldCheck className="w-5 h-5 text-purple-600" />
                        <div>
                          <div className="text-sm font-semibold">Admin Panel</div>
                          <div className="text-[11px] text-gray-500 font-normal">Exceptions & Operations</div>
                        </div>
                      </div>
                      <CheckCircle2 className="w-5 h-5 text-purple-600" />
                    </div>
                  ) : isStoreUser ? (
                    /* Store User - Store details with multi-store switcher */
                    <div className="w-full p-3 rounded-2xl border border-orange-400 bg-orange-50/70 text-orange-950 shadow-sm space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <Store className="w-4 h-4 text-orange-600" />
                          <div>
                            <div className="text-xs font-black text-orange-850">
                              {storeInfo?.name || 'My Store'}
                            </div>
                            <div className="text-[10px] text-gray-600 font-medium">Approved store mode active</div>
                          </div>
                        </div>
                        <CheckCircle2 className="w-4.5 h-4.5 text-orange-600" />
                      </div>

                      <button
                        onClick={() => {
                          setShowProfileMenu(false);
                          setShowEditStoreModal(true);
                        }}
                        className="w-full py-1.5 px-3 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-extrabold text-[10px] flex items-center justify-center gap-1.5 transition-all shadow-sm active:scale-95"
                      >
                        <Edit className="w-3 h-3 text-white" />
                        <span>Edit Store Info</span>
                      </button>

                      {/* Multi-store switcher */}
                      {user.storeIds && user.storeIds.length > 1 && (
                        <>
                          <div className="text-[9px] font-bold text-orange-700 uppercase tracking-wider pt-1 border-t border-orange-200">
                            Switch Store ({user.storeIds.length} stores)
                          </div>
                          <div className="space-y-1">
                            {user.storeIds.map((sid) => {
                              const shop = fallbackStore.shops.get(sid);
                              const isCurrentStore = activeStoreId === sid || (!activeStoreId && sid === user.storeId);
                              if (!shop) return null;
                              return (
                                <button
                                  key={sid}
                                  onClick={() => {
                                    setActiveStoreId(sid);
                                    setShowProfileMenu(false);
                                  }}
                                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-all text-left ${isCurrentStore
                                    ? 'border-orange-500 bg-orange-100 text-orange-900'
                                    : 'border-orange-100 bg-white hover:bg-orange-50 hover:border-orange-300 text-gray-700'
                                    }`}
                                >
                                  <div className={`w-6 h-6 rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden ${isCurrentStore ? 'bg-orange-200' : 'bg-gray-100'
                                    }`}>
                                    {shop.photoUrl ? (
                                      <img src={shop.photoUrl} alt={shop.name} className="w-full h-full object-cover rounded-lg" />
                                    ) : (
                                      <Store className={`w-3.5 h-3.5 ${isCurrentStore ? 'text-orange-700' : 'text-gray-500'}`} />
                                    )}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className={`text-[11px] font-bold leading-tight truncate ${isCurrentStore ? 'text-orange-900' : 'text-gray-800'
                                      }`}>
                                      {shop.name}
                                    </div>
                                    <div className={`text-[9px] font-medium ${shop.isOpen !== false ? 'text-emerald-600' : 'text-gray-400'
                                      }`}>
                                      {shop.isOpen !== false ? '🟢 Open' : '🔴 Closed'}
                                    </div>
                                  </div>
                                  {isCurrentStore && (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-orange-500 flex-shrink-0" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      {/* Customer Mode option (hidden for helpers) */}
                      {!user.isHelper && activeMode !== 'helper' && (
                        <button
                          onClick={() => {
                            setActiveMode('customer');
                            setShowProfileMenu(false);
                          }}
                          className={`w-full flex items-center justify-between p-3 rounded-2xl border transition-all text-left ${activeMode === 'customer'
                            ? 'border-emerald-500 bg-emerald-50/70 text-emerald-900 font-bold shadow-sm'
                            : 'border-gray-100 text-gray-700 hover:bg-gray-50'
                            }`}
                        >
                          <div className="flex items-center space-x-2.5">
                            <ShoppingBag className="w-5 h-5 text-emerald-600" />
                            <div>
                              <div className="text-sm font-semibold">Customer Mode</div>
                              <div className="text-[11px] text-gray-500 font-normal">Request errands & deliveries</div>
                            </div>
                          </div>
                          {activeMode === 'customer' && <CheckCircle2 className="w-5 h-5 text-emerald-600" />}
                        </button>
                      )}

                      {/* Store Application Option — for non-helpers and non-stores */}
                      {!isHelperUser && user.helperType !== 'dedicated' && (
                        <div className="ml-3 pl-3 border-l-2 border-emerald-100 space-y-1.5">
                          {storeAppStatus === 'PENDING' ? (
                            <button
                              onClick={() => { setShowProfileMenu(false); setShowStoreModal(true); }}
                              className="w-full flex items-center justify-between p-2.5 rounded-2xl border border-amber-300 bg-amber-50/70 text-amber-900 text-left"
                            >
                              <div className="flex items-center space-x-2">
                                <Clock className="w-4 h-4 text-amber-600 animate-pulse" />
                                <div>
                                  <div className="text-xs font-semibold">Become a Store</div>
                                  <div className="text-[10px] text-amber-700 font-semibold">আবেদন পর্যালোচনাধীন...</div>
                                </div>
                              </div>
                            </button>
                          ) : storeAppStatus === 'REJECTED' || storeAppStatus === 'CANCELED' ? (
                            <button
                              onClick={() => { setShowProfileMenu(false); setShowStoreModal(true); }}
                              className="w-full flex items-center justify-between p-2.5 rounded-2xl border border-gray-100 text-gray-700 hover:bg-orange-50/50 hover:border-orange-200 transition-all text-left"
                            >
                              <div className="flex items-center space-x-2">
                                <Store className="w-4 h-4 text-orange-500" />
                                <div>
                                  <div className="text-xs font-semibold">Become a Store</div>
                                  <div className="text-[10px] text-red-500 font-semibold">আবেদন প্রত্যাখ্যাত — পুনরায় আবেদন করুন</div>
                                </div>
                              </div>
                              <XCircle className="w-3.5 h-3.5 text-red-400" />
                            </button>
                          ) : (
                            <button
                              onClick={() => { setShowProfileMenu(false); setShowStoreModal(true); }}
                              className="w-full flex items-center justify-between p-2.5 rounded-2xl border border-gray-100 text-gray-700 hover:bg-orange-50/50 hover:border-orange-200 transition-all text-left"
                            >
                              <div className="flex items-center space-x-2">
                                <Store className="w-4 h-4 text-orange-500" />
                                <div>
                                  <div className="text-xs font-semibold">Become a Store</div>
                                  <div className="text-[10px] text-gray-500 font-normal">দোকান নিবন্ধন করে স্টোর মোড পান</div>
                                </div>
                              </div>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Helper Option: "Helper Mode" if user is helper, "Become Helper" if enabled by admin for non-helpers */}
                      {user.isHelper ? (
                        <button
                          onClick={() => {
                            setShowProfileMenu(false);
                            setActiveMode('helper');
                            onNavigate?.('helper_tasks');
                          }}
                          className={`w-full flex items-center justify-between p-3 rounded-2xl border transition-all text-left ${activeMode === 'helper'
                            ? 'border-emerald-500 bg-emerald-50/70 text-emerald-900 font-bold shadow-sm'
                            : 'border-gray-100 text-gray-700 hover:bg-gray-50'
                            }`}
                        >
                          <div className="flex items-center space-x-2.5">
                            <Bike className="w-5 h-5 text-emerald-600" />
                            <div>
                              <div className="text-sm font-semibold">{helperLabel} Mode</div>
                              <div className="text-[11px] text-gray-500 font-normal">
                                {user.helperType === 'dedicated' ? 'Dedicated Rider' : `Commuter ${helperLabel}`} • Accept requests &amp; earn
                              </div>
                            </div>
                          </div>
                          {activeMode === 'helper' && <CheckCircle2 className="w-5 h-5 text-emerald-600" />}
                        </button>
                      ) : showBecomeHelperOption ? (
                        helperAppStatus === 'PENDING' ? (
                          <button
                            onClick={() => { setShowProfileMenu(false); setShowHelperModal(true); }}
                            className="w-full flex items-center justify-between p-3 rounded-2xl border border-amber-300 bg-amber-50/70 text-amber-900 text-left"
                          >
                            <div className="flex items-center space-x-2.5">
                              <Clock className="w-5 h-5 text-amber-600 animate-pulse" />
                              <div>
                                <div className="text-sm font-semibold">Become {helperLabel}</div>
                                <div className="text-[11px] text-amber-700 font-semibold">আবেদন পর্যালোচনাধীন...</div>
                              </div>
                            </div>
                          </button>
                        ) : helperAppStatus === 'REJECTED' || helperAppStatus === 'CANCELED' ? (
                          <button
                            onClick={() => { setShowProfileMenu(false); setShowHelperModal(true); }}
                            className="w-full flex items-center justify-between p-3 rounded-2xl border border-gray-100 text-gray-700 hover:bg-emerald-50/50 hover:border-emerald-200 transition-all text-left"
                          >
                            <div className="flex items-center space-x-2.5">
                              <PlusCircle className="w-5 h-5 text-emerald-500" />
                              <div>
                                <div className="text-sm font-semibold">Become {helperLabel}</div>
                                <div className="text-[11px] text-red-500 font-semibold">আবেদন প্রত্যাখ্যাত — পুনরায় আবেদন করুন</div>
                              </div>
                            </div>
                            <XCircle className="w-4 h-4 text-red-400" />
                          </button>
                        ) : (
                          <button
                            onClick={() => { setShowProfileMenu(false); setShowHelperModal(true); }}
                            className="w-full flex items-center justify-between p-3 rounded-2xl border border-gray-100 text-gray-700 hover:bg-emerald-50/50 hover:border-emerald-200 transition-all text-left"
                          >
                            <div className="flex items-center space-x-2.5">
                              <PlusCircle className="w-5 h-5 text-emerald-500" />
                              <div>
                                <div className="text-sm font-semibold">Become {helperLabel}</div>
                                <div className="text-[11px] text-gray-500 font-normal">রাইডার/{helperLabel} হয়ে আয় করুন</div>
                              </div>
                            </div>
                          </button>
                        )
                      ) : null}
                    </>
                  )}
                </div>
              </div>

              {/* Helper Assigned Service Zone Block inside Sidebar */}
              {!isAdminView && !isStoreUser && user?.isHelper && activeMode === 'helper' && (() => {
                const configuredAreas = fallbackStore.pricingSettings.allowedDeliveryAreas || [];
                if (configuredAreas.length === 0) return null;

                const hasZoneAssignment = hasHelperAnyZoneAssignment(user, configuredAreas);
                if (!hasZoneAssignment) {
                  return (
                    <div className="mt-4 pt-3 border-t border-gray-100">
                      <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 flex items-start space-x-2.5">
                        <MapPin className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <span className="text-[10px] font-black text-amber-800 uppercase block tracking-wider">
                            নির্ধারিত সার্ভিস এলাকা:
                          </span>
                          <span className="text-xs font-extrabold text-amber-950 block">
                            কোনো জোন নির্ধারিত হয়নি
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }

                const assignedAreaNames = user?.serveAllAreas
                  ? 'সকল এলাকা (Global Coverage)'
                  : configuredAreas
                      .filter((a) => isAreaAssignedToHelper(a, user))
                      .map((a) => a.name)
                      .join(', ') || 'নির্ধারিত জোন';

                return (
                  <div className="mt-4 pt-3 border-t border-gray-100">
                    <div className="bg-emerald-50/90 border border-emerald-200 rounded-2xl px-3.5 py-2.5 flex items-center justify-between text-xs text-emerald-950 font-bold shadow-xs">
                      <div className="flex items-center space-x-2 min-w-0">
                        <div className="p-1.5 rounded-xl bg-emerald-600 text-white shrink-0">
                          <MapPin className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0">
                          <span className="text-[10px] text-emerald-700 font-black uppercase block tracking-wider">
                            নির্ধারিত সার্ভিস এলাকা:
                          </span>
                          <span className="text-xs font-extrabold text-emerald-950 break-words block">
                            {assignedAreaNames}
                          </span>
                        </div>
                      </div>
                      <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-200/80 text-emerald-900 shrink-0 ml-2">
                        Active
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* Customer Selected Zone inside Sidebar (always changeable) */}
              {showCustomerZoneInNav && (
                <div className="mt-4 pt-3 border-t border-gray-100">
                  <CustomerZoneSidebarCard
                    selectedZoneName={selectedZoneName}
                    onChangeClick={() => {
                      setShowProfileMenu(false);
                      setShowZoneSelectModal(true);
                    }}
                  />
                </div>
              )}

              {/* Helper Center Sidebar Option - General, placed below select mode options (for customer/helper only) */}
              {!isAdminView && !isStoreUser && fallbackStore.pricingSettings.helperCenterEnabled !== false && (
                <div className="mt-4 pt-3 border-t border-gray-100">
                  <button
                    onClick={() => {
                      setShowProfileMenu(false);
                      onNavigate?.('helper_center');
                    }}
                    className="w-full flex items-center justify-between p-3 rounded-2xl border border-gray-100 hover:bg-emerald-50/50 text-gray-700 transition-all text-left"
                  >
                    <div className="flex items-center space-x-2.5">
                      <HeartHandshake className="w-5 h-5 text-emerald-600" />
                      <div>
                        <div className="text-sm font-semibold">{helperLabel} Center</div>
                        <div className="text-[11px] text-gray-500 font-normal">অফিস ও যোগাযোগের তথ্য</div>
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            {/* Logout Footer */}
            <div className="pt-4 border-t border-gray-100">
              <button
                onClick={async () => {
                  const confirmed = await showConfirm(
                    'লগআউট নিশ্চিত করুন',
                    'আপনি কি নিশ্চিতভাবে লগআউট করতে চান?',
                    'লগআউট করুন',
                    'বাতিল'
                  );
                  if (confirmed) {
                    logout();
                    setShowProfileMenu(false);
                  }
                }}
                className="w-full flex items-center justify-center space-x-2 p-3 rounded-2xl bg-red-50 text-red-600 hover:bg-red-100 font-semibold text-sm transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span>Log Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Customer Zone Selection Modal */}
      {showCustomerZoneInNav && (
        <ZoneSelectModal
          isOpen={showZoneSelectModal}
          areas={allowedAreas}
          selectedZoneId={selectedZoneId}
          onSelect={(zoneId) => {
            setSelectedZone(zoneId);
            setShowZoneSelectModal(false);
          }}
          onClose={() => setShowZoneSelectModal(false)}
        />
      )}

      {/* Become a Helper Modal */}
      {showHelperModal && (
        <HelperApplicationModal onClose={() => setShowHelperModal(false)} />
      )}

      {/* Become a Store Modal */}
      {showStoreModal && (
        <StoreApplicationModal onClose={() => setShowStoreModal(false)} />
      )}

      {/* Edit Store Information Modal */}
      {showEditStoreModal && storeInfo && (
        <EditStoreModal shop={storeInfo} onClose={() => setShowEditStoreModal(false)} />
      )}

      {/* Auth Modal (Google Sign In & Optional Email/Password Login & Registration) */}
      <AuthModal />

      {/* Rewards & Coins Wallet Modal (Customer Only) */}
      {isCustomerMode && (
        <RewardStoreModal
          isOpen={showRewardModal}
          onClose={() => setShowRewardModal(false)}
        />
      )}

      {/* Refer & Earn Modal (Customer Only) */}
      {isCustomerMode && showReferralModal && (
        <ReferralModal
          isOpen={showReferralModal}
          onClose={() => setShowReferralModal(false)}
        />
      )}
    </>
  );
};

const CustomerZoneSidebarCard: React.FC<{
  selectedZoneName: string | null;
  onChangeClick: () => void;
}> = ({ selectedZoneName, onChangeClick }) => (
  <div className="bg-emerald-50/90 border border-emerald-200 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-emerald-950 font-bold shadow-xs">
    <div className="flex items-center space-x-2 min-w-0">
      <div className="p-1.5 rounded-xl bg-emerald-600 text-white shrink-0">
        <MapPin className="w-3.5 h-3.5" />
      </div>
      <div className="min-w-0">
        <span className="text-[10px] text-emerald-700 font-black uppercase block tracking-wider">
          আপনার এলাকা (Zone):
        </span>
        <span className="text-xs font-extrabold text-emerald-950 break-words block">
          {selectedZoneName || 'নির্বাচন করা হয়নি'}
        </span>
      </div>
    </div>
    <button
      type="button"
      onClick={onChangeClick}
      className="text-[11px] font-black px-2.5 py-1 rounded-xl bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0 cursor-pointer transition-colors"
    >
      পরিবর্তন
    </button>
  </div>
);
