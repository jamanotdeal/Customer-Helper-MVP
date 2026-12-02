/**
 * Saved copies of whole collections, kept on the device between visits and
 * brought up to date from the server change log (see FallbackStore._syncedRead):
 * the admin's orders and shop orders, and the product catalogue. IndexedDB,
 * because the admin history is several MB and localStorage holds about 5M
 * characters in the WebView, shared with everything else.
 *
 * Best effort throughout: if IndexedDB is missing, blocked or full, loads
 * return null and saves do nothing, and the caller reads the full collection
 * as it always did.
 */

/** A change-log `syncAt` stamp, as plain numbers (structured-clone safe). */
export type Stamp = { s: number; n: number };

export type SavedHistory = {
  /** Whose copy it is (an admin's uid, or PUBLIC_COPY); another owner starts afresh. */
  uid: string;
  /** Newest change-log entry this copy includes (null: the log was empty). */
  cursor: Stamp | null;
  /** When the whole collection was last read (ms). */
  fullAt: number;
  /** Document id → its data. */
  docs: Record<string, any>;
};

/** Owner of copies anyone may hold, like the product catalogue. */
export const PUBLIC_COPY = '*';

const DB_NAME = 'jamanot_synced_copies';
const STORE = 'collections';

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return open().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const tx = db.transaction(STORE, mode);
          const req = op(tx.objectStore(STORE));
          tx.oncomplete = () => {
            db.close();
            resolve(req.result ?? null);
          };
          tx.onerror = tx.onabort = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      })
  );
}

export async function loadHistory(collection: string, uid: string): Promise<SavedHistory | null> {
  const saved = await run<SavedHistory>('readonly', (s) => s.get(collection));
  return saved && saved.uid === uid && saved.docs ? saved : null;
}

export async function saveHistory(collection: string, history: SavedHistory): Promise<void> {
  await run('readwrite', (s) => s.put(history, collection));
}

/** On sign-out: the admin's copy holds customers' orders, so nothing stays behind. */
export async function clearHistory(): Promise<void> {
  await run('readwrite', (s) => s.clear());
}

export const stampOf = (t: { seconds: number; nanoseconds: number } | null | undefined): Stamp | null =>
  t && typeof t.seconds === 'number' && typeof t.nanoseconds === 'number' ? { s: t.seconds, n: t.nanoseconds } : null;

/** Negative when a is older than b; a missing stamp is the oldest. */
export function compareStamps(a: Stamp | null, b: Stamp | null): number {
  if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
  return a.s - b.s || a.n - b.n;
}
