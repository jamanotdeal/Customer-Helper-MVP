export const DEFAULT_HELPER_LABEL = 'Agent';

const STORAGE_KEY_LABEL = 'jamanot_helper_display_name';
const STORAGE_KEY_LOGIN_UID = 'jamanot_helper_display_name_login_uid';

type Listener = (label: string) => void;
const listeners = new Set<Listener>();

let memoryCachedLabel: string | null = null;

function isAsciiWord(text: string): boolean {
  return /^[\x20-\x7E]+$/.test(text);
}

export function normalizeHelperLabel(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_HELPER_LABEL;
}

/**
 * Reads the cached helper display name from memory/localStorage without
 * triggering any server request. Falls back to DEFAULT_HELPER_LABEL ('Agent').
 */
export function getCachedHelperLabel(): string {
  if (memoryCachedLabel) return memoryCachedLabel;
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY_LABEL);
      if (stored && stored.trim()) {
        memoryCachedLabel = stored.trim();
        return memoryCachedLabel;
      }
    } catch {
      // localStorage may be unavailable in restricted WebViews
    }
  }
  return DEFAULT_HELPER_LABEL;
}

/**
 * Returns true if we already fetched and cached the helper label for this login uid.
 */
export function hasCachedHelperLabelForLogin(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    const cachedUid = window.localStorage.getItem(STORAGE_KEY_LOGIN_UID);
    const cachedVal = window.localStorage.getItem(STORAGE_KEY_LABEL);
    return cachedUid === uid && Boolean(cachedVal && cachedVal.trim());
  } catch {
    return false;
  }
}

/**
 * Saves the helper display name to memory + localStorage and notifies subscribers.
 * When `loginUid` is provided, marks it as fetched for that login session.
 */
export function setCachedHelperLabel(rawLabel: string, loginUid?: string): string {
  const resolved = normalizeHelperLabel(rawLabel);
  memoryCachedLabel = resolved;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY_LABEL, resolved);
      if (loginUid) {
        window.localStorage.setItem(STORAGE_KEY_LOGIN_UID, loginUid);
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  listeners.forEach((cb) => {
    try {
      cb(resolved);
    } catch {
      // Ignore listener errors
    }
  });
  return resolved;
}

/**
 * Clears the login-session marker on logout so the next login fetches once from
 * the server again, while keeping the last display label cached for logged-out UI.
 */
export function clearHelperLabelLoginSession(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY_LOGIN_UID);
    } catch {
      // Ignore
    }
  }
}

export function subscribeHelperLabel(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pluralizeHelperLabel(rawLabel?: string): string {
  const label = normalizeHelperLabel(rawLabel ?? getCachedHelperLabel());
  if (!isAsciiWord(label)) return label;
  if (/(?:s|x|z|ch|sh)$/i.test(label)) return `${label}es`;
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  return `${label}s`;
}

export function lowerHelperLabel(rawLabel?: string): string {
  const label = normalizeHelperLabel(rawLabel ?? getCachedHelperLabel());
  return isAsciiWord(label) ? label.toLowerCase() : label;
}

export type BanglaHelperSuffix = '' | 'এর' | 'কে' | 'রা' | 'দের' | 'এ';

export function bnHelper(suffix: BanglaHelperSuffix = '', rawLabel?: string): string {
  const label = normalizeHelperLabel(rawLabel ?? getCachedHelperLabel());
  if (!suffix) return label;
  return `${label}-${suffix}`;
}

/**
 * Replaces hardcoded Helper/helper/হেলপার/হেল্পার terms inside dynamic
 * admin-configurable or stored strings using the configured display name.
 */
export function formatHelperText(text: string, rawLabel?: string): string {
  if (!text) return text;
  const label = normalizeHelperLabel(rawLabel ?? getCachedHelperLabel());
  const plural = pluralizeHelperLabel(label);
  const lower = lowerHelperLabel(label);
  const lowerPlural = isAsciiWord(plural) ? plural.toLowerCase() : plural;

  let out = text;
  // Bengali inflected forms first (longest match first)
  out = out.replace(/হেল[্পপ]ারদের/g, `${label}-দের`);
  out = out.replace(/হেল[্পপ]ারেরা|হেল[্পপ]াররা|হেল[্পপ]ারগণ/g, `${label}-রা`);
  out = out.replace(/হেল[্পপ]ারের/g, `${label}-এর`);
  out = out.replace(/হেল[্পপ]ারকে/g, `${label}-কে`);
  out = out.replace(/হেল[্পপ]ারে/g, `${label}-এ`);
  out = out.replace(/হেল[্পপ]ার/g, label);

  // English forms (avoid touching URLs/emails/identifiers like foo_helper or helper@)
  out = out.replace(/(^|[^/@._a-zA-Z0-9-])Helpers(?![._a-zA-Z0-9-@])/g, `$1${plural}`);
  out = out.replace(/(^|[^/@._a-zA-Z0-9-])helpers(?![._a-zA-Z0-9-@])/g, `$1${lowerPlural}`);
  out = out.replace(/(^|[^/@._a-zA-Z0-9-])Helper(?![._a-zA-Z0-9-@])/g, `$1${label}`);
  out = out.replace(/(^|[^/@._a-zA-Z0-9-])helper(?![._a-zA-Z0-9-@])/g, `$1${lower}`);

  return out;
}
