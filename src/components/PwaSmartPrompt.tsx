'use client';

import React, { useEffect, useState } from 'react';
import { fallbackStore } from '@/lib/firebase';
import { PricingSettings } from '@/types';
import { detectClientOrderContext } from '@/lib/clientPlatform';
import { isNativeApp } from '@/lib/native';
import {
  X,
  Sparkles,
  Smartphone,
  ExternalLink,
  Zap,
  Bell,
  MapPin,
  CheckCircle2,
} from 'lucide-react';
import Image from 'next/image';

// Global holder for beforeinstallprompt event
let globalDeferredPrompt: any = null;

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    globalDeferredPrompt = e;
    window.dispatchEvent(new CustomEvent('pwa-install-available'));
  });

  window.addEventListener('appinstalled', () => {
    globalDeferredPrompt = null;
    try {
      localStorage.setItem('jamanot_pwa_installed', 'true');
    } catch (_) {}
    window.dispatchEvent(new CustomEvent('pwa-installed-success'));
  });
}

// Check if currently running inside native Play Store app / TWA / Cordova / Capacitor
export const isNativeAndroidApp = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (isNativeApp()) return true;

  const isTwaOrAndroidApp =
    document.referrer.includes('android-app://com.jamanot.app') ||
    document.referrer.includes('com.jamanot.app');
  const isCapacitorOrCordova =
    !!(window as any).Capacitor?.isNativePlatform?.() ||
    !!(window as any).Cordova ||
    !!(window as any).AndroidInterface ||
    (window as any).isNativeApp === true ||
    (window as any).isApp === true ||
    (typeof document !== 'undefined' && document.documentElement.classList.contains('capacitor')) ||
    window.location.protocol === 'capacitor:' ||
    window.location.protocol === 'ionic:' ||
    (window.location.hostname === 'localhost' && !window.location.port);
  const isAppUserAgent = /Capacitor|AndroidApp|JamanotApp/i.test(navigator.userAgent || '');

  return Boolean(isTwaOrAndroidApp || isCapacitorOrCordova || isAppUserAgent);
};

// Check if currently running in standalone PWA / Native / TWA mode
export const isPwaInstalled = (): boolean => {
  if (typeof window === 'undefined') return false;
  const isStandaloneMatch =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    window.matchMedia('(display-mode: twa)').matches;
  const isNavigatorStandalone = (window.navigator as any).standalone === true;

  return Boolean(
    isStandaloneMatch || isNavigatorStandalone || isNativeAndroidApp()
  );
};

// Check if device is iOS (iPhone/iPad/iPod)
export const isIosDevice = (): boolean => {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
};

// Check if device is Android
export const isAndroidDevice = (): boolean => {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || window.navigator.vendor || '';
  return /android/i.test(ua);
};

// Official Google Play Store app link
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.jamanot.app';

// Google Play Store SVG Icon
export const PlayStoreIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 466 512"
    className={className}
    fill="none"
  >
    <g fillRule="nonzero">
      {/* Red Section (Bottom Left) */}
      <path
        fill="#EA4335"
        d="M199.9 237.8 1.4 470.17c7.22 24.57 30.16 41.81 55.8 41.81 11.16 0 20.93-2.79 29.3-8.37l244.16-139.46L199.9 237.8z"
      />
      {/* Yellow Section (Right) */}
      <path
        fill="#FBBC04"
        d="m433.91 205.1-104.65-60-111.61 110.22 113.01 108.83 104.64-58.6c18.14-9.77 30.7-29.3 30.7-50.23-1.4-20.93-13.95-40.46-32.09-50.22z"
      />
      {/* Green Section (Top Left) */}
      <path
        fill="#34A853"
        d="M199.42 273.45 329.27 145.1 87.9 8.37C79.53 2.79 68.36 0 57.2 0 30.7 0 6.98 18.14 1.4 41.86l198.02 231.59z"
      />
      {/* Blue Section (Far Left Wing) */}
      <path
        fill="#4285F4"
        d="M1.39 41.86C0 46.04 0 51.63 0 57.2v397.64c0 5.57 0 9.76 1.4 15.34l216.27-214.86L1.39 41.86z"
      />
    </g>
  </svg>
);

// Check if current browser environment supports installation
export const isPwaSupported = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

  const ua = navigator.userAgent || navigator.vendor || '';

  // Android devices support installation via Google Play Store
  if (/android/i.test(ua)) {
    return true;
  }

  // 1. Service Worker is a hard requirement for PWA
  if (!('serviceWorker' in navigator)) return false;

  // 2. Chromium-based browsers with native install prompt support
  if ('onbeforeinstallprompt' in window || globalDeferredPrompt) {
    return true;
  }

  // 3. iOS devices (iPhone, iPad, iPod) - Safari/WebKit supports Add to Home Screen PWA
  if (isIosDevice()) {
    return true;
  }

  // 4. Desktop Safari 17+ on macOS Sonoma supports PWA ("Add to Dock")
  const isMacSafari = /Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
  if (isMacSafari) {
    const versionMatch = ua.match(/Version\/(\d+)/i);
    const safariVersion = versionMatch ? parseInt(versionMatch[1], 10) : 0;
    if (safariVersion >= 17) {
      return true;
    }
  }

  return false;
};

// Detect if user is running inside an in-app browser (FB, Messenger, Instagram, TikTok, etc.)
export const isInAppBrowser = (): boolean => {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || window.navigator.vendor || '';
  return /FBAN|FBAV|Instagram|Messenger|TikTok|Line|MicroMessenger|Snapchat|musical_ly|Twitter|FB_IAB/i.test(
    ua
  );
};

export const PwaSmartPrompt: React.FC = () => {
  const [isEligibleAndroidWeb, setIsEligibleAndroidWeb] = useState<boolean>(false);
  const [pricingSettings, setPricingSettings] = useState<PricingSettings>(
    () => fallbackStore.pricingSettings
  );
  const [showPromptModal, setShowPromptModal] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Live-sync admin settings so turning the option on/off applies immediately
    setPricingSettings({ ...fallbackStore.pricingSettings });
    const unsub = fallbackStore.subscribe(() => {
      setPricingSettings({ ...fallbackStore.pricingSettings });
    });

    // Show ONLY for users on the website (not inside native/TWA/installed app) AND on an Android device (never iOS, never Desktop)
    const clientCtx = detectClientOrderContext();
    const isAndroid = isAndroidDevice() && !isIosDevice() && clientCtx.clientOs === 'android';
    const isInsideApp =
      isNativeAndroidApp() ||
      isPwaInstalled() ||
      clientCtx.orderPlatform === 'MOBILE_APP';

    if (!isAndroid || isInsideApp) {
      setIsEligibleAndroidWeb(false);
      return () => unsub();
    }

    setIsEligibleAndroidWeb(true);

    // Show on every website reload when eligible (admin toggle checked at render & timer fire)
    const timer = setTimeout(() => {
      const stillOutsideApp = !isNativeAndroidApp() && !isPwaInstalled();
      const adminAllowed = fallbackStore.pricingSettings?.pwaInstallPromptEnabled !== false;
      if (stillOutsideApp && adminAllowed) {
        setShowPromptModal(true);
      }
    }, 900);

    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, []);

  // Admin toggle: must be enabled
  const isEnabled = pricingSettings.pwaInstallPromptEnabled !== false;

  // Strict guard: only show for Android website users when admin turned the popup on
  if (!isEligibleAndroidWeb || !isEnabled || !showPromptModal) {
    return null;
  }

  const modalTitle =
    pricingSettings.pwaInstallPromptTitle?.trim() || 'Jamanot Android অ্যাপ ইনস্টল করুন';
  const modalDescription =
    pricingSettings.pwaInstallPromptDescription?.trim() ||
    'ওয়েবসাইটের চেয়ে অনেক দ্রুত, সহজ ও ঝামেলামুক্ত অভিজ্ঞতার জন্য আপনার Android ফোনে অফিসিয়াল Jamanot অ্যাপ ব্যবহার করুন!';
  const installBtnText =
    pricingSettings.pwaInstallButtonText?.trim() || 'Play Store থেকে ইনস্টল করুন';

  const handleDismiss = () => {
    // Dismiss for current view only — shows again on next website reload
    setShowPromptModal(false);
  };

  const handleOpenApp = (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    setShowPromptModal(false);
    // Launch Android App via standard intent URI
    const intentUrl =
      'intent://jamanot.com#Intent;package=com.jamanot.app;scheme=https;launchFlags=0x10000000;end;';
    window.location.href = intentUrl;

    // Fallback: If app is not installed or intent fails, redirect to Play Store after timeout
    setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        window.location.href = PLAY_STORE_URL;
      }
    }, 1800);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-200"
    >
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-emerald-100 overflow-hidden relative animate-in slide-in-from-bottom-8 duration-300 p-5 space-y-4 max-h-[92dvh] overflow-y-auto">
        {/* Dismiss Close Button */}
        <button
          type="button"
          onClick={handleDismiss}
          className="absolute top-4 right-4 p-2 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-700 transition-colors cursor-pointer"
          aria-label="বন্ধ করুন"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header / Brand */}
        <div className="flex items-start gap-3.5 pr-8">
          <div className="relative w-14 h-14 rounded-2xl overflow-hidden shadow-lg border border-emerald-200 bg-emerald-700 flex items-center justify-center shrink-0">
            <Image
              src="/Jamanot-Logo.png"
              alt="Jamanot App"
              fill
              className="object-cover"
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-800 border border-emerald-200/90 text-[10px] font-black px-2 py-0.5 rounded-full shadow-2xs">
                <PlayStoreIcon className="w-2.5 h-2.5 shrink-0" />
                <span>Google Play Official App</span>
              </span>
            </div>
            <h3 className="font-black text-base sm:text-lg text-gray-900 leading-snug mt-1">
              {modalTitle}
            </h3>
            <p className="text-xs text-gray-600 mt-1 leading-relaxed font-medium">
              {modalDescription}
            </p>
          </div>
        </div>

        {/* Why App is Better — Clear Value Points */}
        <div className="rounded-2xl bg-gradient-to-br from-emerald-50/90 via-teal-50/50 to-white border border-emerald-200/80 p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-black text-emerald-900">
            <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span>ব্রাউজারের বদলে অ্যাপ ব্যবহারের সুবিধা:</span>
          </div>
          <div className="space-y-1.5 text-[11px] sm:text-xs text-gray-700 font-semibold">
            <div className="flex items-start gap-2">
              <Zap className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>ব্রাউজার ছাড়াই ১ ট্যাপে সুপার-ফাস্ট লোডিং ও সহজ অর্ডার</span>
            </div>
            <div className="flex items-start gap-2">
              <Bell className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>অর্ডার ও রাইডারের লাইভ আপডেট সাথে সাথে নোটিফিকেশনে পান</span>
            </div>
            <div className="flex items-start gap-2">
              <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>বারবার লগইন ও লোকেশন সেট করার ঝামেলা ছাড়াই নির্ভুল ডেলিভারি</span>
            </div>
          </div>
        </div>

        {/* Clear Step-by-Step Guide */}
        <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-black text-slate-800">
            <Smartphone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>সহজ নির্দেশিকা (কিভাবে ব্যবহার করবেন):</span>
          </div>
          <div className="space-y-1 text-[11px] text-slate-600 font-medium leading-relaxed">
            <p className="flex items-start gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                <strong>নতুন হলে:</strong> নিচের কালো বাটনে চাপ দিয়ে Play Store থেকে <strong>Install</strong> করুন।
              </span>
            </p>
            <p className="flex items-start gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                <strong>আগেই ইনস্টল থাকলে:</strong> <strong>&ldquo;সরাসরি অ্যাপে খুলুন&rdquo;</strong> বাটনে ট্যাপ করুন।
              </span>
            </p>
          </div>
        </div>

        {/* Main Action Buttons */}
        <div className="space-y-2 pt-0.5">
          <a
            href={PLAY_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              setShowPromptModal(false);
            }}
            className="w-full py-3.5 px-4 rounded-2xl bg-slate-950 hover:bg-black active:scale-98 text-white font-extrabold text-sm shadow-xl shadow-slate-900/25 flex items-center justify-center gap-3 transition-all cursor-pointer border border-slate-800 group"
          >
            <div className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center shrink-0 p-1 transition-transform group-hover:scale-110">
              <PlayStoreIcon className="w-full h-full" />
            </div>
            <div className="text-left flex-1">
              <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider leading-none">
                GET IT ON GOOGLE PLAY
              </div>
              <div className="text-sm font-black text-white leading-tight mt-0.5">
                {installBtnText}
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-gray-400 group-hover:text-white transition-colors shrink-0" />
          </a>

          <button
            type="button"
            onClick={handleOpenApp}
            className="w-full py-2.5 px-4 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold cursor-pointer flex items-center justify-center gap-1.5 transition-all active:scale-98"
          >
            <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
            <span>অ্যাপ আগেই ইনস্টল থাকলে: সরাসরি অ্যাপে খুলুন</span>
          </button>
        </div>

        {/* Bottom Dismiss */}
        <div className="pt-0.5 text-center">
          <button
            type="button"
            onClick={handleDismiss}
            className="text-xs font-semibold text-gray-400 hover:text-gray-600 py-1 px-3 cursor-pointer"
          >
            এখন নয়, ওয়েবসাইটেই থাকুন
          </button>
        </div>
      </div>
    </div>
  );
};
