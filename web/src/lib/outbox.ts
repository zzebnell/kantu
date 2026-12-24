import { activeLocation, complete, current, database, read, type Local } from '#lib/local.ts';

type Line = { quotaId?: string; variantId: string; qty: string; price: number };
type Payment = { method: 'cash' | 'qr' | 'card' | 'transfer'; amount: number; verified: boolean };
export type Sale = { lines: Line[]; payments: Payment[]; customerId?: string };
export type Command = { operationId: string; deviceId: string; shiftId: string; sequence: number } & (
  | { kind: 'sale'; payload: Sale }
  | { kind: 'close'; payload: { counted: number; reason: string } }
  | { kind: 'open'; payload: { opening: number } }
);
export type Receipt = {
  saleId: string; createdAt: string; lines: (Line & { name: string; sku: string; total: number })[];
  payments: Payment[]; total: number; due: number;
};

export function uuid7() {
  const random = crypto.randomUUID();
  const time = Date.now().toString(16).padStart(12, '0');
  return time.slice(0, 8) + '-' + time.slice(8) + '-7' + random.slice(15);
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('invalid command');
}

export function units(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(3, '0'));
}

export function quantity(value: bigint) {
  const digits = String(value < 0n ? -value : value).padStart(4, '0');
  return (value < 0n ? '-' : '') + digits.slice(0, -3) + ('.' + digits.slice(-3)).replace(/\.?0+$/, '');
}

export function lineTotal({ qty, price }: Pick<Line, 'qty' | 'price'>) {
  if (!/^\d{1,15}([.,]\d{1,3})?$/.test(qty)) return NaN;
  const amount = units(qty.replace(',', '.'));
  return amount ? Number((amount * BigInt(price) + 500n) / 1000n) : NaN;
}

function money(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

async function project(tx: IDBTransaction, state: Local, cmd: Command) {
  if (cmd.kind === 'open') {
    const { opening } = cmd.payload;
    check(!state.shift && money(opening));
    state.shift = { shiftId: cmd.shiftId, opening, expected: opening };
    return;
  }
  check(state.shift && state.shift.shiftId === cmd.shiftId);
  if (cmd.kind === 'close') {
    const { counted, reason } = cmd.payload;
    check(money(counted) && Number.isSafeInteger(counted - state.shift.expected));
    check(reason.length <= 240 && (counted === state.shift.expected || reason.trim()));
    state.shift = null;
    return;
  }
  check(cmd.kind === 'sale');
  const { customerId, lines, payments } = cmd.payload;
  check(customerId === undefined || state.customers.some(c => c.contactId === customerId));
  check(lines.length && new Set(lines.map(line => line.variantId)).size === lines.length);
  const balances = new Map(state.stock.map(item => [item.variantId, item]));
  const items = await Promise.all(lines.map(async line => {
    const item = await read<Local['variants'][number]>(tx.objectStore('variants').get(line.variantId));
    const stock = balances.get(line.variantId);
    const total = lineTotal(line);
    check(stock && item?.price === line.price && money(total));
    if (stock.mode === 'strict') {
      if (!stock.quotaId || units(stock.remaining) < units(line.qty)) throw new Error('quota');
      stock.remaining = quantity(units(stock.remaining) - units(line.qty));
      line.quotaId = stock.quotaId;
    }
    stock.onHand = quantity(units(stock.onHand) - units(line.qty));
    return { ...line, name: item.name, sku: item.sku, total };
  }));
  const total = items.reduce((sum, item) => sum + item.total, 0);
  check(money(total));
  let due = total;
  let credit = total;
  for (const { method, verified, amount } of payments) {
    check(money(amount) && amount > 0 && amount <= credit);
    credit -= amount;
    if (method === 'cash') {
      check(verified === true);
      state.shift.expected += amount;
      due -= amount;
    } else {
      check(['qr', 'card', 'transfer'].includes(method) && verified === false);
    }
  }
  check(Number.isSafeInteger(state.shift.expected));
  check(!credit || (customerId && state.permissions.canCredit));
  const receipt: Receipt = {
    saleId: cmd.operationId, createdAt: new Date().toISOString(), lines: items, payments, total, due
  };
  tx.objectStore('receipts').put(receipt);
}

// IndexedDB serializes overlapping read/write transactions across tabs.
// Never trust a sequence or balance computed before acquiring this transaction.
export async function enqueue(command: Command): Promise<string> {
  const location = activeLocation();
  check(location && location.deviceId === command.deviceId);
  const db = await database(location);
  try {
    const tx = db.transaction(['snapshot', 'commands', 'receipts', 'variants'], 'readwrite', { durability: 'strict' });
    const done = complete(tx);
    try {
      const store = tx.objectStore('snapshot');
      const state = await read<Local>(store.get('current'));
      check(state && !state.lost && !state.review && current(state) && state.deviceId === command.deviceId);
      const sequence = (await read(store.get('sequence')) ?? 0) + 1;
      await project(tx, state, command);
      check(current(state));
      state.pendingCount = (state.pendingCount ?? 0) + 1;
      store.put(state, 'current');
      store.put(sequence, 'sequence');
      tx.objectStore('commands').add({ ...command, sequence });
      await done;
      return command.operationId;
    } catch (error) {
      try { tx.abort(); } catch { /* Already aborted by IndexedDB. */ }
      await done.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}

export async function pending(): Promise<Command[]> {
  const location = activeLocation();
  if (!location) return [];
  const db = await database(location);
  try {
    const tx = db.transaction(['snapshot', 'commands']);
    const state = await read<Local>(tx.objectStore('snapshot').get('current'));
    if (!state || !current(state)) return [];
    const commands = await read(tx.objectStore('commands').getAll());
    return current(state) ? commands : [];
  } finally {
    db.close();
  }
}

export async function receiptFor(local: Local, id: string) {
  const db = await database(local);
  try {
    const receipt = await read<Receipt>(db.transaction('receipts').objectStore('receipts').get(id));
    check(receipt && current(local));
    return receipt;
  } finally {
    db.close();
  }
}
