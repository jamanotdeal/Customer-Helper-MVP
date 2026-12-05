'use client';

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { AdminCustomModalConfig } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { X, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import {
  ACTION_MODAL_FRESHNESS_MS,
  STICKY_MODAL_TRIGGERS,
  doesModalMatchAudience,
  doesModalMatchPlatform,
  formatLocalDateStr,
  getNextModalScheduleCheckDelayMs,
  isCurrentClientMobileApp,
  isModalEnabled,
  isModalInSchedule,
  normalizeModalFrequency,
  normalizeModalTrigger,
} from '@/lib/customModalUtils';

interface CustomModalInjectorProps {
  currentEvent?: string; // e.g. 'FIRST_VISIT', 'LOGIN', 'REQUEST_SUBMIT', 'ORDER_COMPLETE', 'DASHBOARD_OPEN'
}

interface FiredEventRecord {
  token: number;
  firedAt: number;
}

// Buffer events fired before CustomModalInjector mounts so none are ever lost
const pendingPreMountEvents: string[] = [];
let injectorMountedCount = 0;

/**
 * Global helper to trigger custom modals on demand from any component in the app.
 * Usage: triggerCustomModal('ADD_TO_CART');
 */
export function triggerCustomModal(eventName: string) {
  if (typeof window === 'undefined' || !eventName) return;
  const normalized = normalizeModalTrigger(eventName);
  if (injectorMountedCount === 0) {
    pendingPreMountEvents.push(normalized);
  }
  window.dispatchEvent(new CustomEvent('modal_trigger', { detail: normalized }));
}

function preloadImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(false);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      resolve(true);
    }
  });
}

function getModalVersionKey(modal: AdminCustomModalConfig): string {
  const link =
    modal.linkUrl ||
    modal.actionUrl ||
    (modal.buttons && modal.buttons[0]?.actionUrl) ||
    '';
  return [
    modal.updatedAt || '',
    modal.imageUrl || '',
    link,
    normalizeModalTrigger(modal.triggerEvent),
    normalizeModalFrequency(modal),
    modal.startDate || '',
    modal.endDate || '',
    modal.startTime || modal.scheduledTime || '',
    modal.endTime || modal.expiryTime || '',
    modal.expiresAt || '',
  ].join('|');
}

function getModalListRenderSignature(modals: AdminCustomModalConfig[]): string {
  return modals
    .map((m) => `${m.id}:${isModalEnabled(m) ? '1' : '0'}:${getModalVersionKey(m)}`)
    .join('||');
}

export const CustomModalInjector: React.FC<CustomModalInjectorProps> = ({
  currentEvent = 'FIRST_VISIT',
}) => {
  const { user, activeMode } = useAuth();
  const [activeModals, setActiveModals] = useState<AdminCustomModalConfig[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isHovered, setIsHovered] = useState(false);

  // Until the custom modal image is completely loaded in memory,
  // the modal UI (including backdrop & close button) will NOT be visible to users.
  const [isImageReady, setIsImageReady] = useState(false);

  // Dragging / swiping states for the slider
  const [isDragging, setIsDragging] = useState(false);
  const [dragStartX, setDragStartX] = useState(0);
  const [dragCurrentX, setDragCurrentX] = useState(0);
  const sliderContainerRef = useRef<HTMLDivElement>(null);

  // Occurrence tokens per trigger event & per-modal dismissed tokens
  const eventCounterRef = useRef(1);
  const firedEventsRef = useRef<Record<string, FiredEventRecord>>({
    [normalizeModalTrigger(currentEvent)]: { token: 1, firedAt: Date.now() },
  });
  const dismissedTokenByModalRef = useRef<Record<string, number>>({});
  const displayedTokenByModalRef = useRef<Record<string, number>>({});
  const prevModalMetaRef = useRef<Record<string, { enabled: boolean; versionKey: string }>>({});
  const activeModalsRef = useRef<AdminCustomModalConfig[]>([]);
  activeModalsRef.current = activeModals;
  const currentIndexRef = useRef(0);
  currentIndexRef.current = currentIndex;

  const userRef = useRef(user);
  userRef.current = user;
  const activeModeRef = useRef(activeMode);
  activeModeRef.current = activeMode;
  const currentEventRef = useRef(normalizeModalTrigger(currentEvent));
  currentEventRef.current = normalizeModalTrigger(currentEvent);

  const checkSequenceRef = useRef(0);
  const scheduleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const checkCustomModals = useCallback(() => {
    const seq = ++checkSequenceRef.current;
    const allModals = Array.from(fallbackStore.customModals.values());

    // Schedule next boundary re-evaluation so time-based modals open/close on time
    if (scheduleTimerRef.current) {
      clearTimeout(scheduleTimerRef.current);
      scheduleTimerRef.current = null;
    }
    const nextCheckMs = getNextModalScheduleCheckDelayMs(allModals);
    if (nextCheckMs !== null) {
      scheduleTimerRef.current = setTimeout(() => {
        checkCustomModals();
      }, nextCheckMs);
    }

    if (allModals.length === 0) {
      dismissedTokenByModalRef.current = {};
      displayedTokenByModalRef.current = {};
      prevModalMetaRef.current = {};
      if (activeModalsRef.current.length > 0) {
        setActiveModals([]);
        setIsImageReady(false);
      }
      return;
    }

    // Reconcile modal lifecycle transitions (delete, re-enable, or edit/update)
    const currentModalIds = new Set(allModals.map((m) => m.id));
    Object.keys(prevModalMetaRef.current).forEach((id) => {
      if (!currentModalIds.has(id)) {
        delete prevModalMetaRef.current[id];
        delete dismissedTokenByModalRef.current[id];
        delete displayedTokenByModalRef.current[id];
      }
    });
    allModals.forEach((modal) => {
      const enabledNow = isModalEnabled(modal);
      const versionKey = getModalVersionKey(modal);
      const prevMeta = prevModalMetaRef.current[modal.id];
      if (prevMeta) {
        const wasReEnabled = !prevMeta.enabled && enabledNow;
        const wasUpdated = prevMeta.versionKey !== versionKey;
        if (wasReEnabled || wasUpdated) {
          delete dismissedTokenByModalRef.current[modal.id];
        }
      }
      prevModalMetaRef.current[modal.id] = { enabled: enabledNow, versionKey };
    });

    const isMobileAppUser = isCurrentClientMobileApp();
    const now = new Date();
    const nowMs = now.getTime();
    const todayStr = formatLocalDateStr(now);
    const liveUser = userRef.current;
    const liveMode = activeModeRef.current;

    const matchingWithTokens: { modal: AdminCustomModalConfig; token: number }[] = [];

    for (const modal of allModals) {
      // 1. Enabled & valid image
      if (!isModalEnabled(modal)) continue;

      // 2. Platform match (Web vs Mobile App)
      if (!doesModalMatchPlatform(modal, isMobileAppUser)) continue;

      // 3. Target audience match
      if (
        !doesModalMatchAudience(modal, liveUser, liveMode, (u, seg) =>
          fallbackStore.doesUserMatchSegment(u, seg)
        )
      ) {
        continue;
      }

      // 4. Showing Date/Time & Closing Date/Time Check
      if (!isModalInSchedule(modal, now)) continue;

      // 5. Event trigger match
      const trigger = normalizeModalTrigger(modal.triggerEvent);
      const firedRecord = firedEventsRef.current[trigger];
      if (!firedRecord) continue;

      // Action triggers (e.g. ADD_TO_CART) only fire within freshness window unless already displayed
      const isAlreadyActive = activeModalsRef.current.some((m) => m.id === modal.id);
      if (
        !isAlreadyActive &&
        !STICKY_MODAL_TRIGGERS.has(trigger) &&
        nowMs - firedRecord.firedAt > ACTION_MODAL_FRESHNESS_MS
      ) {
        continue;
      }

      // Skip if user already dismissed this exact event occurrence (prevents ALWAYS modals from reopening on store notify)
      if (dismissedTokenByModalRef.current[modal.id] === firedRecord.token) {
        continue;
      }

      // 6. Persistent Frequency Check (ONCE_EVER, ONCE_PER_SESSION, DAILY)
      const freq = normalizeModalFrequency(modal);
      const storageKey = `custom_modal_shown_${modal.id}`;
      if (freq === 'ONCE_EVER' && typeof localStorage !== 'undefined') {
        if (localStorage.getItem(storageKey)) continue;
      } else if (freq === 'ONCE_PER_SESSION' && typeof sessionStorage !== 'undefined') {
        if (sessionStorage.getItem(storageKey)) continue;
      } else if (freq === 'DAILY' && typeof localStorage !== 'undefined') {
        const todayKey = `custom_modal_shown_daily_${modal.id}_${todayStr}`;
        if (localStorage.getItem(todayKey)) continue;
      }

      matchingWithTokens.push({ modal, token: firedRecord.token });
    }

    const matching = matchingWithTokens.map((entry) => entry.modal);

    if (matching.length === 0) {
      if (activeModalsRef.current.length > 0) {
        setActiveModals([]);
        setIsImageReady(false);
      }
      return;
    }

    // Check if matching set & content are identical to currently displayed modals (preserve slide index)
    const prevSignature = getModalListRenderSignature(activeModalsRef.current);
    const nextSignature = getModalListRenderSignature(matching);
    if (prevSignature === nextSignature && activeModalsRef.current.length > 0) {
      return;
    }

    // Record displayed tokens
    matchingWithTokens.forEach(({ modal, token }) => {
      displayedTokenByModalRef.current[modal.id] = token;
    });

    // Preload all candidate images; show every modal whose image loads cleanly
    Promise.all(matching.map((m) => preloadImage(m.imageUrl!.trim()))).then((results) => {
      if (seq !== checkSequenceRef.current) return;
      const loadedModals = matching.filter((_, idx) => results[idx]);
      if (loadedModals.length === 0) {
        setActiveModals([]);
        setIsImageReady(false);
        return;
      }

      const prev = activeModalsRef.current;
      const prevActiveId = prev[currentIndexRef.current]?.id;
      const keptIdx = prevActiveId
        ? loadedModals.findIndex((m) => m.id === prevActiveId)
        : -1;
      setCurrentIndex(keptIdx >= 0 ? keptIdx : 0);
      setActiveModals(loadedModals);
      setIsImageReady(true);
    });
  }, []);

  const recordFiredEvent = useCallback(
    (eventName: string) => {
      const normalized = normalizeModalTrigger(eventName);
      if (!normalized) return;
      const nextToken = ++eventCounterRef.current;
      firedEventsRef.current[normalized] = {
        token: nextToken,
        firedAt: Date.now(),
      };
      checkCustomModals();
    },
    [checkCustomModals]
  );

  // Re-evaluate when user, activeMode, or currentEvent prop changes
  useEffect(() => {
    const normalized = normalizeModalTrigger(currentEvent);
    if (!firedEventsRef.current[normalized]) {
      const nextToken = ++eventCounterRef.current;
      firedEventsRef.current[normalized] = {
        token: nextToken,
        firedAt: Date.now(),
      };
    }
    checkCustomModals();
  }, [user, activeMode, currentEvent, checkCustomModals]);

  // Mount-once lifecycle: store subscription, custom event listener, and smart triggers
  useEffect(() => {
    injectorMountedCount += 1;

    // 1. Fetch from Firestore / localStorage cache & evaluate immediately
    fallbackStore.loadModalsCached();
    checkCustomModals();
    const unsub = fallbackStore.subscribe(checkCustomModals);

    // Flush any triggers dispatched before mount
    if (pendingPreMountEvents.length > 0) {
      const queued = pendingPreMountEvents.splice(0, pendingPreMountEvents.length);
      queued.forEach((evt) => recordFiredEvent(evt));
    }

    // 2. Global custom event listener for instant reactive triggers
    const handleTriggerEvent = (e: Event) => {
      const customEvt = e as CustomEvent<string>;
      if (customEvt.detail) {
        recordFiredEvent(customEvt.detail);
      }
    };
    window.addEventListener('modal_trigger', handleTriggerEvent);

    // 3. Smart Trigger: 5s Time Delay (mount-stable, never reset by other events)
    const timer5s = setTimeout(() => {
      recordFiredEvent('TIME_DELAY_5S');
    }, 5000);

    // 4. Smart Trigger: 10s Time Delay (mount-stable, never reset by other events)
    const timer10s = setTimeout(() => {
      recordFiredEvent('TIME_DELAY_10S');
    }, 10000);

    // 5. Smart Trigger: Scroll 50%
    const handleScroll = () => {
      const totalScrollable = document.documentElement.scrollHeight - window.innerHeight;
      if (totalScrollable > 0 && window.scrollY / totalScrollable >= 0.5) {
        window.removeEventListener('scroll', handleScroll);
        recordFiredEvent('SCROLL_50');
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });

    // 6. Smart Trigger: Exit Intent (Cursor leaves towards top of window)
    const handleMouseLeave = (e: MouseEvent) => {
      if (e.clientY <= 15) {
        document.removeEventListener('mouseleave', handleMouseLeave);
        recordFiredEvent('EXIT_INTENT');
      }
    };
    document.addEventListener('mouseleave', handleMouseLeave);

    // 7. Re-evaluate when app returns to foreground (time/date may have changed while backgrounded)
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fallbackStore.loadModalsCached();
        checkCustomModals();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      injectorMountedCount = Math.max(0, injectorMountedCount - 1);
      unsub();
      if (scheduleTimerRef.current) {
        clearTimeout(scheduleTimerRef.current);
        scheduleTimerRef.current = null;
      }
      window.removeEventListener('modal_trigger', handleTriggerEvent);
      clearTimeout(timer5s);
      clearTimeout(timer10s);
      window.removeEventListener('scroll', handleScroll);
      document.removeEventListener('mouseleave', handleMouseLeave);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [checkCustomModals, recordFiredEvent]);

  // Autoplay functionality for multi-modal slider
  useEffect(() => {
    if (activeModals.length <= 1 || isHovered || isDragging) return;

    const interval = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % activeModals.length);
    }, 4500);

    return () => clearInterval(interval);
  }, [activeModals.length, isHovered, isDragging]);

  // Handle modal close & store frequency records
  const handleClose = () => {
    const now = new Date();
    const todayStr = formatLocalDateStr(now);

    // Mark frequency and dismissed token for all active modals in this view
    activeModals.forEach((modal) => {
      const trigger = normalizeModalTrigger(modal.triggerEvent);
      const token =
        displayedTokenByModalRef.current[modal.id] ||
        firedEventsRef.current[trigger]?.token ||
        eventCounterRef.current;
      dismissedTokenByModalRef.current[modal.id] = token;

      const storageKey = `custom_modal_shown_${modal.id}`;
      const freq = normalizeModalFrequency(modal);

      if (freq === 'ONCE_EVER' && typeof localStorage !== 'undefined') {
        localStorage.setItem(storageKey, 'true');
      } else if (freq === 'ONCE_PER_SESSION' && typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(storageKey, 'true');
      } else if (freq === 'DAILY' && typeof localStorage !== 'undefined') {
        localStorage.setItem(`custom_modal_shown_daily_${modal.id}_${todayStr}`, 'true');
      }
    });

    setIsImageReady(false);
    setActiveModals([]);
  };

  // Handle clicking on the image banner
  const handleImageClick = (modal: AdminCustomModalConfig) => {
    const dragDistance = Math.abs(dragCurrentX - dragStartX);
    if (dragDistance > 12) return;

    const targetUrl =
      modal.linkUrl ||
      modal.actionUrl ||
      (modal.buttons && modal.buttons[0]?.actionUrl);

    if (targetUrl && targetUrl.trim()) {
      const url = targetUrl.trim();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        window.location.href = url;
      }
      handleClose();
    }
  };

  // Slide navigation
  const handlePrev = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setCurrentIndex((prev) => (prev - 1 + activeModals.length) % activeModals.length);
  };

  const handleNext = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setCurrentIndex((prev) => (prev + 1) % activeModals.length);
  };

  // Drag & Swipe Handlers
  const handleDragStart = (clientX: number) => {
    if (activeModals.length <= 1) return;
    setIsDragging(true);
    setDragStartX(clientX);
    setDragCurrentX(clientX);
  };

  const handleDragMove = (clientX: number) => {
    if (!isDragging) return;
    setDragCurrentX(clientX);
  };

  const handleDragEnd = () => {
    if (!isDragging) return;
    setIsDragging(false);
    const diff = dragCurrentX - dragStartX;
    if (diff > 45) {
      handlePrev();
    } else if (diff < -45) {
      handleNext();
    }
    setDragStartX(0);
    setDragCurrentX(0);
  };

  // CRITICAL REQUIREMENT:
  // Until loading the custom modal image, the modal UI will not be visible to users.
  if (!isImageReady || activeModals.length === 0 || typeof document === 'undefined') {
    return null;
  }

  const currentModal = activeModals[currentIndex] || activeModals[0];
  const hasMultiple = activeModals.length > 1;
  const currentLink =
    currentModal.linkUrl ||
    currentModal.actionUrl ||
    (currentModal.buttons && currentModal.buttons[0]?.actionUrl);

  const dragOffset = isDragging ? dragCurrentX - dragStartX : 0;

  return createPortal(
    <div
      className="fixed inset-0 z-[999999] bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center p-4 transition-opacity duration-300 animate-in fade-in"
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
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        ref={sliderContainerRef}
        className="flex flex-col items-center justify-center relative max-w-lg w-full"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => {
          setIsHovered(false);
          if (isDragging) handleDragEnd();
        }}
      >
        {/* Main Image Banner (Image Focused Only - No card, no border, no title, no extra body) */}
        <div
          className="relative w-full flex items-center justify-center select-none"
          onTouchStart={(e) => handleDragStart(e.touches[0].clientX)}
          onTouchMove={(e) => handleDragMove(e.touches[0].clientX)}
          onTouchEnd={handleDragEnd}
          onMouseDown={(e) => handleDragStart(e.clientX)}
          onMouseMove={(e) => handleDragMove(e.clientX)}
          onMouseUp={handleDragEnd}
        >
          {/* Navigation Arrows for Multiple Modals */}
          {hasMultiple && (
            <>
              <button
                type="button"
                onClick={handlePrev}
                aria-label="Previous Slide"
                className="absolute left-1 sm:-left-5 z-20 p-2.5 rounded-full bg-black/60 hover:bg-black/85 text-white backdrop-blur-md shadow-xl transition-all hover:scale-110 active:scale-95 cursor-pointer border border-white/10"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={handleNext}
                aria-label="Next Slide"
                className="absolute right-1 sm:-right-5 z-20 p-2.5 rounded-full bg-black/60 hover:bg-black/85 text-white backdrop-blur-md shadow-xl transition-all hover:scale-110 active:scale-95 cursor-pointer border border-white/10"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          {/* Image Container */}
          <div
            onClick={() => handleImageClick(currentModal)}
            style={{
              transform: `translateX(${dragOffset}px)`,
              transition: isDragging ? 'none' : 'transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
            }}
            className={`relative max-w-full max-h-[75vh] flex items-center justify-center overflow-hidden rounded-2xl sm:rounded-3xl shadow-2xl ${
              currentLink ? 'cursor-pointer hover:opacity-95' : 'cursor-default'
            }`}
          >
            <img
              src={currentModal.imageUrl}
              alt="Modal Banner"
              draggable={false}
              className="w-auto h-auto max-w-[92vw] sm:max-w-md md:max-w-lg max-h-[72vh] object-contain rounded-2xl sm:rounded-3xl pointer-events-none drop-shadow-2xl"
            />

            {/* Slide Counter Badge for Multiple Modals */}
            {hasMultiple && (
              <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md text-white text-[11px] font-black tracking-wide border border-white/10 shadow-sm pointer-events-none">
                {currentIndex + 1} / {activeModals.length}
              </div>
            )}

            {/* Click Link Indicator if redirect URL is present */}
            {currentLink && (
              <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md text-white text-[10px] font-bold flex items-center gap-1 shadow-md border border-white/15 pointer-events-none">
                <span>ভিজিট করুন</span>
                <ExternalLink className="w-3 h-3 text-amber-400" />
              </div>
            )}
          </div>
        </div>

        {/* Slide Pagination Dots for Multiple Modals */}
        {hasMultiple && (
          <div className="flex items-center justify-center gap-1.5 pt-3">
            {activeModals.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setCurrentIndex(idx)}
                aria-label={`Go to slide ${idx + 1}`}
                className={`transition-all duration-300 rounded-full cursor-pointer ${
                  currentIndex === idx
                    ? 'w-6 h-2 bg-white shadow-sm'
                    : 'w-2 h-2 bg-white/40 hover:bg-white/70'
                }`}
              />
            ))}
          </div>
        )}

        {/* Close Button Under the Modal at the Middle (Red color medium size icon) */}
        <div className="flex justify-center pt-5">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close Custom Modal"
            className="w-12 h-12 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow-2xl transition-all duration-200 hover:scale-110 active:scale-95 cursor-pointer ring-4 ring-black/30"
          >
            <X className="w-6 h-6 stroke-[2.5]" />
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
