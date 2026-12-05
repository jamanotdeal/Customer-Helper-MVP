'use client';

import { useEffect, useState } from 'react';

interface UseFloatingBottomOffsetOptions {
  /** Whether the bottom navigation bar is expected to be shown (e.g. logged-in user). */
  hasBottomNav: boolean;
  /** When true, positions the element above #missing-item-floating-button if present. */
  aboveMissingButton?: boolean;
  /** Extra gap in pixels above the anchor element. */
  gapPx?: number;
}

interface FloatingBottomOffsetResult {
  bottom: string;
  hasMissingButton: boolean;
}

/**
 * Computes a CSS `bottom` value for fixed floating bars so they always clear
 * BottomNav (including the protruding center "+" button and safe-area insets)
 * across desktop and mobile devices.
 */
export function useFloatingBottomOffset({
  hasBottomNav,
  aboveMissingButton = false,
  gapPx = 10,
}: UseFloatingBottomOffsetOptions): FloatingBottomOffsetResult {
  const [measuredBottom, setMeasuredBottom] = useState<string | null>(null);
  const [hasMissingButton, setHasMissingButton] = useState(false);

  useEffect(() => {
    let resizeObserver: ResizeObserver | null = null;
    let missingAttrObserver: MutationObserver | null = null;
    let prevNavEl: Element | null = null;
    let prevAddBtnEl: Element | null = null;
    let prevMissingEl: Element | null = null;
    let rafId = 0;

    const attachObservers = (): boolean => {
      const navEl = document.getElementById('bottom-nav');
      const addBtnEl = document.getElementById('nav-add-request');
      const missingEl = aboveMissingButton
        ? document.getElementById('missing-item-floating-button')
        : null;

      if (navEl === prevNavEl && addBtnEl === prevAddBtnEl && missingEl === prevMissingEl) {
        return false;
      }

      prevNavEl = navEl;
      prevAddBtnEl = addBtnEl;
      prevMissingEl = missingEl;

      resizeObserver?.disconnect();
      missingAttrObserver?.disconnect();

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(scheduleCompute);
        if (navEl) resizeObserver.observe(navEl);
        if (addBtnEl) resizeObserver.observe(addBtnEl);
        if (missingEl) resizeObserver.observe(missingEl);
      }

      if (missingEl) {
        missingAttrObserver = new MutationObserver(scheduleCompute);
        missingAttrObserver.observe(missingEl, {
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }

      return true;
    };

    const compute = () => {
      const navEl = document.getElementById('bottom-nav');
      const addBtnEl = document.getElementById('nav-add-request');
      const missingEl = document.getElementById('missing-item-floating-button');

      setHasMissingButton(Boolean(missingEl));

      const navRect = navEl ? navEl.getBoundingClientRect() : null;
      const hasVisibleNav = Boolean(navRect && navRect.height > 0);

      // Anchor to navRect.bottom (fixed bottom:0) so mobile browser URL bars /
      // dynamic viewports never cause coordinate drift vs window.innerHeight.
      const viewportBottom = hasVisibleNav
        ? navRect!.bottom
        : document.documentElement.clientHeight || window.innerHeight;

      if (aboveMissingButton && missingEl) {
        const missingRect = missingEl.getBoundingClientRect();
        if (missingRect.height > 0) {
          const offset = Math.max(0, Math.ceil(viewportBottom - missingRect.top) + gapPx);
          setMeasuredBottom(`${offset}px`);
          return;
        }
      }

      if (hasVisibleNav && navRect) {
        const addRect = addBtnEl ? addBtnEl.getBoundingClientRect() : null;
        const highestTop =
          addRect && addRect.height > 0
            ? Math.min(navRect.top, addRect.top)
            : navRect.top;
        const offset = Math.max(0, Math.ceil(viewportBottom - highestTop) + gapPx);
        setMeasuredBottom(`${offset}px`);
        return;
      }

      setMeasuredBottom(null);
    };

    const scheduleCompute = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(compute);
    };

    const handleDomChange = () => {
      if (attachObservers()) {
        scheduleCompute();
      }
    };

    attachObservers();
    compute();

    const bodyObserver = new MutationObserver(handleDomChange);
    bodyObserver.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('resize', scheduleCompute);
    window.visualViewport?.addEventListener('resize', scheduleCompute);

    let active = true;
    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(() => {
        if (active) scheduleCompute();
      }).catch(() => {});
    }

    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      bodyObserver.disconnect();
      resizeObserver?.disconnect();
      missingAttrObserver?.disconnect();
      window.removeEventListener('resize', scheduleCompute);
      window.visualViewport?.removeEventListener('resize', scheduleCompute);
    };
  }, [hasBottomNav, aboveMissingButton, gapPx]);

  if (measuredBottom) {
    return { bottom: measuredBottom, hasMissingButton };
  }

  // Safe CSS fallback prior to client measurement
  if (aboveMissingButton && hasMissingButton) {
    return {
      bottom: hasBottomNav
        ? 'calc(max(8px, env(safe-area-inset-bottom, 0px)) + 144px)'
        : 'calc(max(20px, env(safe-area-inset-bottom, 0px) + 12px) + 56px)',
      hasMissingButton,
    };
  }

  return {
    bottom: hasBottomNav
      ? 'calc(max(8px, env(safe-area-inset-bottom, 0px)) + 82px)'
      : 'calc(max(20px, env(safe-area-inset-bottom, 0px) + 12px))',
    hasMissingButton,
  };
}
