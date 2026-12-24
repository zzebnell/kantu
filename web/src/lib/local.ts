import { dev } from '$app/env';
import { http, HttpError, type User } from '#lib/http.ts';
import { deviceKey, options, selection, type Scope } from '#lib/scope.ts';

type Variant = { variantId: string; name: string; sku: string; barcode: string | null; price: number };
export type Snapshot = {
  lost: boolean;
  cursor: number;
  variants: Variant[];
  customers: { contactId: string; name: string; phone: string | null }[];
  stock: { variantId: string; onHand: string; mode: 'strict' | 'optimistic'; quotaId: string | null; remaining: string }[];
  permissions: { canCredit: boolean; canExpense: boolean };
  shift: { shiftId: string; opening: number; expected: number } | null;
};
export type Location = Scope & { userId: string; deviceId: string };
export type Local = Snapshot & Location & { review?: string; pendingCount: number; locationName: string; session: string };

function marker() {
  return document.cookie.match(/(?:^|; *)kantu_local=([^;]+)/)?.[1];
}

function key({ userId, businessId, branchId }: Location) {
  return deviceKey(userId, businessId, branchId);
}

export function database(location: Location) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(key(location) + ':' + location.deviceId, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const commands = db.createObjectStore('commands', { keyPath: 'sequence' });
      commands.createIndex('operationId', 'operationId', { unique: true });
      db.createObjectStore('receipts', { keyPath: 'saleId' });
      if (db.objectStoreNames.contains('snapshot')) return;
      db.createObjectStore('snapshot');
      const variants = db.createObjectStore('variants', { keyPath: 'variantId' });
      variants.createIndex('sku', 'sku');
      variants.createIndex('barcode', 'barcode');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function complete(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

const active = 'kantu.prepared';

export function current(location: Location & { session: string }) {
  return location.session === marker() && localStorage.getItem(key(location)) === location.deviceId;
}

export async function prepare(deviceId: string): Promise<void> {
  const session = marker();
  if (dev || !session || !navigator.onLine || !navigator.serviceWorker) throw new Error('offline');
  const { userId } = await http<User>('/me');
  const { business, branch } = await selection(userId);
  if (!branch) throw new Error('branch');
  const location = { businessId: business.businessId, branchId: branch.branchId, userId, deviceId, session };
  if (!current(location)) throw new Error('device');
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('shell')), 15000))
  ]);
  await navigator.locks.request('kantu.copy:' + deviceId, async () => {
    const key = 'kantu.token:' + deviceId;
    // Retain both ends of the rotation until the server confirms it. A
    // restart can replay the same request whether or not it committed.
    const previousToken = localStorage.getItem(key) ?? undefined;
    const pending = localStorage.getItem(key + ':pending');
    const token = pending && pending !== previousToken ? pending : crypto.randomUUID();
    localStorage.setItem(key + ':pending', token);
    try {
      await http('/copies', { deviceId, token, previousToken, paused: false },
        options(location.businessId, location.branchId));
      localStorage.setItem(key, token);
      localStorage.removeItem(key + ':pending');
    } catch (error) {
      // A recovered register can still submit its original queue for review.
      if (!(error instanceof HttpError && error.code === 'device_lost' && await previousCount(location))) throw error;
    }
    await saveCopy({ ...location, locationName: business.name + ' · ' + branch.name });
  });
  localStorage.setItem(active, JSON.stringify(location));
}

type Prepared = Location & { session: string; locationName: string };

// Serialize the network read as well as the write across all tabs. A slow
// response cannot replace a newer snapshot for this device.
export async function pauseCopy(saved: Local) {
  const { deviceId, businessId, branchId } = saved;
  await navigator.locks.request('kantu.copy:' + deviceId, async () => {
    const db = await database(saved);
    try {
      const tx = db.transaction(['commands', 'snapshot'], 'readwrite', { durability: 'strict' });
      if (await read(tx.objectStore('commands').count()) || !current(saved)) throw new Error('pending');
      // Revoke local spending first. Even a stale tab must reread this key
      // inside its enqueue transaction. On network failure prepare and retry.
      tx.objectStore('snapshot').delete('current');
      await complete(tx);
    } finally {
      db.close();
    }
    const key = 'kantu.token:' + deviceId;
    const token = localStorage.getItem(key) ?? crypto.randomUUID();
    if (localStorage.getItem(key + ':pending') === token) localStorage.removeItem(key + ':pending');
    await http('/copies', { deviceId, token, paused: true }, options(businessId, branchId));
    localStorage.removeItem(key);
  });
}

export function updateCopy(saved: Prepared) {
  return navigator.locks.request('kantu.copy:' + saved.deviceId, async () => {
    const active = await restore();
    if (active?.deviceId === saved.deviceId) await saveCopy(saved);
  });
}

async function saveCopy({ userId, businessId, branchId, deviceId, session, locationName }: Prepared) {
  const location = { userId, businessId, branchId, deviceId, session };
  if (!current(location)) throw new Error('session');
  const { headers } = options(location.businessId, location.branchId);
  const { variants, ...snapshot } = await http<Snapshot>('/bootstrap', undefined, {
    headers: { ...headers, 'X-Device-Id': deviceId }
  });
  const db = await database(location);
  try {
    if (!current(location)) throw new Error('session');
    const tx = db.transaction(['snapshot', 'variants'], 'readwrite');
    const snapshots = tx.objectStore('snapshot');
    const previous = await read<Local | undefined>(snapshots.get('current'));
    if (!current(location)) throw new Error('session');
    if (previous?.pendingCount) {
      // Reauthorize the same device after login without erasing unsent changes.
      snapshots.put({ ...previous, session, lost: snapshot.lost, permissions: snapshot.permissions }, 'current');
      await complete(tx);
      return;
    }
    const store = tx.objectStore('variants');
    store.clear();
    for (const item of variants) store.put(item);
    tx.objectStore('snapshot').put({ ...snapshot, ...location, locationName, pendingCount: 0 }, 'current');
    await complete(tx);
    if (!current(location)) throw new Error('session');
  } finally {
    db.close();
  }
}

export function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function activeLocation() {
  const last: Location & { session: string } | null = JSON.parse(localStorage.getItem(active) ?? 'null');
  if (!last || last.session !== marker()) return;
  const { userId } = last;
  const { businessId, branchId }: Scope = JSON.parse(sessionStorage.getItem('scope:' + userId) ?? 'null') ?? last;
  const deviceId = localStorage.getItem(deviceKey(userId, businessId, branchId));
  if (!deviceId) return;
  return { userId, businessId, branchId, deviceId, session: last.session };
}

export async function restore(): Promise<Local | undefined> {
  const location = activeLocation();
  if (!location) return;
  const db = await database(location);
  try {
    const tx = db.transaction(['snapshot', 'variants']);
    const snapshot = tx.objectStore('snapshot').get('current');
    const variants = tx.objectStore('variants').getAll();
    await complete(tx);
    const saved = snapshot.result as Local | undefined;
    if (saved && key(saved) === key(location) && saved.deviceId === location.deviceId && current(saved)) {
      return { ...saved, pendingCount: saved.pendingCount ?? 0, variants: variants.result };
    }
  } finally {
    db.close();
  }
}

// After /me and branch selection, reveal only the count until the user
// explicitly prepares this register in the new session.
export async function previousCount(location: Location): Promise<number> {
  if (!window.indexedDB) return 0;
  const db = await database(location);
  try {
    return await read(db.transaction('commands').objectStore('commands').count());
  } finally {
    db.close();
  }
}
