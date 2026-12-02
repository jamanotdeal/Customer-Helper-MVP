'use client';

import { useEffect, useState } from 'react';
import {
  DEFAULT_HELPER_LABEL,
  BanglaHelperSuffix,
  bnHelper,
  formatHelperText,
  getCachedHelperLabel,
  lowerHelperLabel,
  pluralizeHelperLabel,
  subscribeHelperLabel,
} from '@/lib/helperLabel';

export interface UseHelperLabelResult {
  label: string;
  plural: string;
  lower: string;
  lowerPlural: string;
  bn: (suffix?: BanglaHelperSuffix) => string;
  format: (text: string) => string;
}

/**
 * SSR-safe React hook returning the cached helper display name and formatting helpers.
 * Starts with DEFAULT_HELPER_LABEL during SSR/hydration and syncs from localStorage
 * in useEffect to prevent hydration mismatches.
 */
export function useHelperLabel(): UseHelperLabelResult {
  const [label, setLabel] = useState<string>(DEFAULT_HELPER_LABEL);

  useEffect(() => {
    setLabel(getCachedHelperLabel());
    return subscribeHelperLabel((next) => setLabel(next));
  }, []);

  const plural = pluralizeHelperLabel(label);
  const lower = lowerHelperLabel(label);
  const lowerPlural = /^[\x20-\x7E]+$/.test(plural) ? plural.toLowerCase() : plural;

  return {
    label,
    plural,
    lower,
    lowerPlural,
    bn: (suffix: BanglaHelperSuffix = '') => bnHelper(suffix, label),
    format: (text: string) => formatHelperText(text, label),
  };
}
