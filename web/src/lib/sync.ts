import { http, HttpError } from '#lib/http.ts';
import { complete, current, database, read, restore, type Local, type Snapshot } from '#lib/local.ts';
import { pending, quantity, units, type Command } from '#lib/outbox.ts';
import { options } from '#lib/scope.ts';

type Result = { operationId: string; state: 'confirmed' | 'review'; reason?: string; result?: { saleId?: string } };

// These commands already passed checkout. Keep historical quantities and
// payments even when a price or a permission has changed since then.
function overlay(snapshot: Omit<Snapshot, 'variants'>, commands: Command[]) {
  const stock = new Map(snapshot.stock.map(item => [item.variantId, item]));
  for (const command of commands) {
    if (command.kind === 'open') {
      const { opening } = command.payload;
      snapshot.shift = { shiftId: command.shiftId, opening, expected: opening };
    } else if (command.kind === 'close') {
      snapshot.shift = null;
    } else {
      for (const line of command.payload.lines) {
        const item = stock.get(line.variantId);
        if (item && line.quotaId && item.quotaId === line.quotaId)
          item.remaining = quantity(units(item.remaining) - units(line.qty));
        if (item) item.onHand = quantity(units(item.onHand) - units(line.qty));
      }
      for (const payment of command.payload.payments) {
        if (payment.method === 'cash' && snapshot.shift?.shiftId === command.shiftId)
          snapshot.shift.expected += payment.amount;
      }
    }
  }
}

async function reconcile(local: Local, results: Result[], snapshot?: Snapshot) {
  const db = await database(local);
  try {
    const tx = db.transaction(['commands', 'snapshot', 'variants', 'receipts'], 'readwrite', { durability: 'strict' });
    const done = complete(tx);
    try {
      const queue = tx.objectStore('commands');
      const store = tx.objectStore('snapshot');
      const saved = await read<Local>(store.get('current'));
      const commands: Command[] = await read(queue.getAll());
      for (const result of results) {
        const command = commands[0];
        if (command?.operationId !== result.operationId) throw new Error('order');
        if (result.state === 'review') {
          saved.review = result.reason ?? 'review';
          break;
        }
        if (result.state !== 'confirmed') throw new Error('state');
        if (command.kind === 'sale') {
          const receipts = tx.objectStore('receipts');
          const receipt = await read(receipts.get(result.operationId));
          if (!receipt || !result.result?.saleId) throw new Error('receipt');
          receipts.put({ ...receipt, serverId: result.result.saleId });
        }
        queue.delete(command.sequence);
        commands.shift();
      }
      if (snapshot) {
        const { variants, ...remote } = snapshot;
        if (remote.cursor < saved.cursor) throw new Error('cursor');
        overlay(remote, commands);
        Object.assign(saved, remote);
        const items = tx.objectStore('variants');
        items.clear();
        for (const item of variants) items.put(item);
      }
      if (!current(saved) || !current(local)) throw new Error('session');
      store.put({ ...saved, pendingCount: commands.length }, 'current');
      await done;
    } catch (error) {
      try { tx.abort(); } catch { /* IndexedDB already aborted. */ }
      await done.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
  const channel = new BroadcastChannel('kantu.outbox');
  channel.postMessage(local.deviceId);
  channel.close();
}

async function exchange(deviceId: string) {
  const local = await restore();
  if (!local || local.review || local.deviceId !== deviceId) return false;
  const { headers } = options(local.businessId, local.branchId);
  const commands = (await pending()).slice(0, 50);
  if (!current(local) || commands.some(c => c.deviceId !== deviceId)) return false;
  const request = () => ({ headers, signal: AbortSignal.timeout(15000) });
  let results: Result[] = [];
  if (commands.length) {
    const send = async (commands: Command[]): Promise<Result[]> => {
      try {
        return (await http<{ results: Result[] }>('/sync', { commands }, request())).results;
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 409 && error.code === 'operation_conflict')) throw error;
        // A conflicting key can follow committed operations in the batch.
        if (commands.length === 1)
          return [{ operationId: commands[0].operationId, state: 'review', reason: error.code }];
        const mid = Math.ceil(commands.length / 2);
        const first = await send(commands.slice(0, mid));
        if (first.at(-1)?.state === 'review') return first;
        return first.concat(await send(commands.slice(mid)));
      }
    };
    results = await send(commands);
    if (!results.length) throw new Error('empty');
  }
  const review = results.at(-1)?.state === 'review';
  let snapshot: Snapshot | undefined;
  if (results.at(-1)?.reason !== 'forbidden') {
    // One invalidation suffices. Bootstrap replaces all pages up to its
    // own MVCC cursor, including any commits racing the changes request.
    const { items } = await http<{ items: unknown[] }>('/changes?limit=1&after=' + local.cursor, undefined, request());
    if (!items.length && !results.length) return false;
    snapshot = await http<Snapshot>('/bootstrap', undefined, {
      ...request(), headers: { ...headers, 'X-Device-Id': deviceId }
    });
  }
  await reconcile(local, results, snapshot);
  return !review && results.length > 0;
}

export async function sync(): Promise<void> {
  const local = await restore();
  if (!local) return;
  let failures = 0;
  while (navigator.onLine && current(local)) {
    try {
      const more = await navigator.locks.request('kantu.copy:' + local.deviceId, () => exchange(local.deviceId));
      if (!more) return;
      failures = 0;
    } catch (error) {
      if (++failures >= 5 || (error instanceof HttpError && error.status < 500 && error.status !== 429)) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** (failures - 1) * (0.75 + Math.random() / 2)));
    }
  }
}
