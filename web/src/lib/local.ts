import { dev } from '$app/env';
import { http, type User } from '#lib/http.ts';
import { deviceKey, options, selection, type Scope } from '#lib/scope.ts';

type Variant = { variantId: string; name: string; sku: string; barcode: string | null; price: number };
type Snapshot = {
  cursor: number;
  variants: Variant[];
  customers: { contactId: string; name: string; phone: string | null }[];
  stock: { variantId: string; onHand: string }[];
  permissions: { canCredit: boolean; canExpense: boolean };
  shift: { shiftId: string; opening: number; expected: number } | null;
};
type Location = Scope & { userId: string; deviceId: string };
export type Local = Snapshot & Location & { locationName: string; session: string };

function marker() {
  return document.cookie.match(/(?:^|; *)kantu_local=([^;]+)/)?.[1];
}

function key({ userId, businessId, branchId }: Location) {
  return deviceKey(userId, businessId, branchId);
}

function database(location: Location) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(key(location) + ':' + location.deviceId, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('snapshot');
      const variants = db.createObjectStore('variants', { keyPath: 'variantId' });
      variants.createIndex('sku', 'sku');
      variants.createIndex('barcode', 'barcode');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function complete(tx: IDBTransaction) {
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
  await updateCopy({ ...location, locationName: business.name + ' · ' + branch.name });
  localStorage.setItem(active, JSON.stringify(location));
}

type Prepared = Location & { session: string; locationName: string };

// Serialize the network read as well as the write across all tabs. A slow
// response cannot replace a newer snapshot for this device.
export function updateCopy(saved: Prepared) {
  return navigator.locks.request('kantu.copy:' + saved.deviceId, () => saveCopy(saved));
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
    const store = tx.objectStore('variants');
    store.clear();
    for (const item of variants) store.put(item);
    tx.objectStore('snapshot').put({ ...snapshot, ...location, locationName }, 'current');
    await complete(tx);
    if (!current(location)) throw new Error('session');
  } finally {
    db.close();
  }
}

export async function restore(): Promise<Local | undefined> {
  const last: Location & { session: string } | null = JSON.parse(localStorage.getItem(active) ?? 'null');
  if (!last || last.session !== marker()) return;
  const { userId } = last;
  const { businessId, branchId }: Scope = JSON.parse(sessionStorage.getItem('scope:' + userId) ?? 'null') ?? last;
  const deviceId = localStorage.getItem(deviceKey(userId, businessId, branchId));
  if (!deviceId) return;
  const location = { userId, businessId, branchId, deviceId };
  const db = await database(location);
  try {
    const tx = db.transaction(['snapshot', 'variants']);
    const snapshot = tx.objectStore('snapshot').get('current');
    const variants = tx.objectStore('variants').getAll();
    await complete(tx);
    const saved = snapshot.result as Local | undefined;
    if (saved && key(saved) === key(location) && saved.deviceId === deviceId && current(saved)) {
      return { ...saved, variants: variants.result };
    }
  } finally {
    db.close();
  }
}
