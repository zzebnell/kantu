<script module lang="ts">
  export function cents(input: string) {
    if (!/^\d+([.,]\d{1,2})?$/.test(input)) return NaN;
    const [whole, fraction = ''] = input.split(/[.,]/);
    return Number(whole + fraction.padEnd(2, '0'));
  }

  export function money(value: number) {
    const digits = String(Math.abs(value)).padStart(3, '0');
    return 'Bs ' + (value < 0 ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
  }

</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { http } from '#lib/http.ts';
  import type { options } from '#lib/scope.ts';

  import { lineTotal, receiptFor, type Receipt, type Sale } from '#lib/outbox.ts';
  import type { Local } from '#lib/local.ts';

  type Variant = {
    variantId: string; name: string; sku: string; barcode?: string | null; price: number; channels?: string[];
  };
  type Page = { items: Variant[]; next?: string };
  type Line = Variant & { qty: string; stock?: string };
  const methods = { cash: 'Efectivo', qr: 'QR', card: 'Tarjeta', transfer: 'Transferencia' };
  type Method = keyof typeof methods;
  let { scope, local, locationName, admin, locked, sell, saleId = $bindable() }: {
    scope: ReturnType<typeof options>; locationName: string; admin: boolean; locked: boolean;
    local?: Local; sell: (payload: Sale) => void; saleId: string;
  } = $props();

  let search = $state<HTMLInputElement>();
  let query = $state('');
  let matches = $state<Variant[]>([]);
  let lines = $state<Line[]>([]);
  let amounts = $state({ cash: '', qr: '', card: '', transfer: '' });
  const checks = { qr: 'Verifiqué el pago QR', card: 'Verifiqué el pago con tarjeta', transfer: 'Verifiqué la transferencia' };
  let verified = $state({ cash: true, qr: false, card: false, transfer: false });
  let customers = $state<{ contactId: string; name: string; phone?: string }[]>([]);
  let customerId = $state('');
  let authorizeCredit = $state(false);
  let photoId = $state('');
  let files = $state<FileList>();
  let busy = $state(false);
  let error = $state('');
  let receipt = $state<Receipt>();
  let disabled = $derived(locked || busy);
  let qrPath = $derived('/branches/' + scope.headers['X-Branch-Id'] + '/qr');

  let total = $derived(lines.reduce((sum, line) => sum + lineTotal(line), 0));
  const keys = Object.keys(methods) as Method[];
  let payments = $derived(keys.filter(key => amounts[key]).map(method => ({
    method, amount: cents(amounts[method]), verified: local ? method === 'cash' : verified[method]
  })));
  let remainder = $derived(total - payments.reduce((sum, p) => sum + p.amount, 0));
  let canCredit = $derived((local ? local.permissions.canCredit : admin) && !!customerId && Number.isSafeInteger(remainder) && remainder > 0);
  let valid = $derived(lines.length > 0 && Number.isSafeInteger(total) &&
    (remainder === 0 || (canCredit && authorizeCredit)) &&
    payments.every(p => Number.isSafeInteger(p.amount) && p.amount > 0));

  function edit() {
    authorizeCredit = false;
    verified.qr = verified.card = verified.transfer = false;
    error = '';
  }

  async function add(item: Variant) {
    edit();
    const existing = lines.find(line => line.variantId === item.variantId);
    if (existing) {
      const [whole, fraction] = existing.qty.split(/[.,]/);
      if (!Number.isSafeInteger(lineTotal(existing)) || whole === '999999999999999') {
        error = 'Revisa la cantidad antes de agregar otra unidad.';
        return;
      }
      existing.qty = String(Number(whole) + 1) + (fraction ? ',' + fraction : '');
    } else {
      lines.push({ ...item, qty: '1' });
      const line = lines[lines.length - 1];
      if (local) {
        const balance = local.stock.find(s => s.variantId === item.variantId);
        line.stock = balance?.mode === 'strict' ? balance.remaining : balance?.onHand;
      }
      else void http<{ available: string }>('/stock/' + item.variantId, undefined, scope)
        .then(result => line.stock = result.available).catch(() => {});
    }
    matches = [];
    query = '';
    await tick();
    search?.focus();
  }

  async function find() {
    if (disabled) return;
    busy = true;
    error = '';
    matches = [];
    try {
      const q = query.trim();
      const found: Variant[] = [];
      let cursor = '';
      if (local) {
        const term = q.toLowerCase();
        for (const item of local.variants) {
          if ([item.barcode, item.sku, item.name].some(v => v?.toLowerCase().includes(term))) found.push(item);
        }
      } else do {
        const page = await http<Page>('/variants?' + new URLSearchParams({ q, cursor }), undefined, scope);
        found.push(...page.items.filter(item => item.channels?.includes('pos')));
        cursor = page.next ?? '';
      } while (cursor);
      const exact = found.filter(item => item.barcode === q || item.sku === q);
      if (q && exact.length === 1) await add(exact[0]);
      else if (found.length) matches = exact.length ? exact : local ? found.slice(0, 20) : found;
      else error = 'No hay coincidencias para caja. Revisa el código o el nombre.';
    } catch {
      error = 'No se pudo buscar. Revisa la conexión.';
    } finally {
      busy = false;
      await tick();
      if (!matches.length) search?.focus();
    }
  }

  async function configure() {
    if (local || !files?.length || disabled) return;
    busy = true;
    edit();
    try {
      const form = new FormData();
      form.append('file', files[0]);
      const photo = await http<{ photoId: string }>('/media', form, scope);
      await http(qrPath, photo, { ...scope, method: 'PUT' });
      photoId = photo.photoId;
      files = undefined;
    } catch {
      error = 'No se pudo guardar el QR. Usa una imagen PNG o JPG de hasta 2 MiB.';
    } finally { busy = false; }
  }

  function qrImage(node: HTMLImageElement, id: string) {
    const controller = new AbortController();
    let url = '';
    fetch('/api/v1/media/' + id, { ...scope, signal: controller.signal })
      .then(response => response.ok ? response.blob() : undefined)
      .then(blob => {
        if (controller.signal.aborted) return;
        if (blob) node.src = url = URL.createObjectURL(blob);
        else error = 'No se pudo mostrar el QR.';
      }).catch(() => { if (!controller.signal.aborted) error = 'No se pudo mostrar el QR.'; });
    return () => { controller.abort(); URL.revokeObjectURL(url); };
  }

  $effect(() => {
    if (local) {
      photoId = '';
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const options = { ...scope, signal };
    void http<{ items: typeof customers }>('/contacts?kind=customer', undefined, options)
      .then(data => {
        if (signal.aborted) return;
        customers = data.items;
        if (customerId && !customers.some(c => c.contactId === customerId)) {
          customerId = '';
          authorizeCredit = false;
        }
      }).catch(() => { if (!signal.aborted) error = 'No se pudieron consultar los clientes.'; });
    void http<{ photoId: string }>(qrPath, undefined, options)
      .then(data => { if (!signal.aborted) photoId ||= data.photoId; })
      .catch(() => { if (!signal.aborted) error = 'No se pudo consultar el QR.'; });
    return () => controller.abort();
  });

  function confirm() {
    if (!valid || disabled) return;
    sell({
      lines: lines.map(({ variantId, qty, price }) => ({ variantId, qty: qty.replace(',', '.'), price })),
      customerId: customerId || undefined, payments: $state.snapshot(payments)
    });
  }

  let generation = 0;
  async function readReceipt(id: string, print = false) {
    const request = ++generation;
    const current = () => request === generation && saleId === id;
    error = '';
    try {
      const data = local ? await receiptFor(local, id) : await http<Receipt>('/sales/' + id, undefined, scope);
      if (!current()) return;
      receipt = data;
      await tick();
      if (print && current()) window.print();
    } catch {
      if (current()) error = 'La venta está registrada. Vuelve a consultar el comprobante.';
    }
  }
  $effect(() => {
    if (saleId) void readReceipt(saleId);
    return () => { generation++; };
  });

  async function reset() {
    saleId = customerId = '';
    receipt = undefined;
    lines = [];
    matches = [];
    amounts = { cash: '', qr: '', card: '', transfer: '' };
    query = '';
    edit();
    await tick();
    search?.focus();
  }
</script>

{#if saleId}
  <article class="receipt panel">
    <h2>Comprobante interno</h2>
    <strong>{locationName}</strong>
    <p>Venta {saleId}</p>
    {#if local}<p>Pendiente de sincronización</p>{/if}
    {#if receipt?.saleId === saleId}
      <p>{new Date(receipt.createdAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</p>
      {#each receipt.lines as line}
        <div class="row rule">
          <span>{line.name} · {line.sku}<br />{line.qty.replace('.', ',')} × {money(line.price)}</span>
          <b>{money(line.total)}</b>
        </div>
      {/each}
      <div class="row rule"><h2>Total</h2><strong>{money(receipt.total)}</strong></div>
      {#each receipt.payments as p}
        <div class="row"><span>{methods[p.method]} · {p.verified ? 'Confirmado' : 'Pendiente'}</span>{money(p.amount)}</div>
      {/each}
      <div class="row"><b>Por cobrar</b><b>{money(receipt.due)}</b></div>
    {/if}
    <footer class="row rule">
      <button disabled={locked} onclick={reset}>Nueva venta</button>
      <button class="secondary" onclick={() => readReceipt(saleId, true)}>Reimprimir</button>
    </footer>
  </article>
{:else}
  <div class="columns">
    <section class="panel fields">
      <h2>Nueva venta</h2>
      <form onsubmit={e => { e.preventDefault(); void find(); }}>
        <label for="scan">Buscar o escanear</label>
        <div class="lookup">
          <input id="scan" bind:this={search} bind:value={query} autocomplete="off" disabled={disabled}
            placeholder="Nombre, SKU o código" oninput={() => matches = []} />
          <button disabled={disabled} aria-label="Buscar producto">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></svg>
          </button>
        </div>
      </form>
      {#if matches.length}
        <div class="results">
          {#each matches as item}
            <button class="row secondary" disabled={disabled} onclick={() => add(item)}>
              <span>{item.name} · {item.sku}</span><b>{money(item.price)}</b>
            </button>
          {/each}
        </div>
      {:else if !lines.length}
        <p>Escanea y pulsa Enter para agregar una unidad. Busca sin escribir para ver el catálogo.</p>
      {/if}
      {#each lines as line, i (line.variantId)}
        <div class="rule">
          <div class="row"><b>{line.name} · {line.sku}</b>
            <b>{Number.isSafeInteger(lineTotal(line)) ? money(lineTotal(line)) : 'Revisa la cantidad'}</b>
          </div>
          <small>{money(line.price)} por unidad · Disponible {line.stock?.replace('.', ',') ?? '—'}</small>
          <div class="row quantity">
            <label>Cantidad<input aria-label={'Cantidad de ' + line.name + ' ' + line.sku}
              inputmode="decimal" disabled={disabled} oninput={edit} bind:value={line.qty} /></label>
            <button class="secondary" disabled={disabled} aria-label={'Quitar ' + line.sku}
              onclick={() => { lines.splice(i, 1); edit(); }}>Quitar</button>
          </div>
        </div>
      {/each}
    </section>

    <section class="panel fields">
      <div class="row"><h2>Total</h2><strong>{Number.isSafeInteger(total) ? money(total) : '—'}</strong></div>
      {#if lines.length}
        <label>Cliente
          <select disabled={disabled} bind:value={customerId} onchange={edit}>
            <option value="">Sin identificar</option>
            {#each local?.customers ?? customers as customer}
              <option value={customer.contactId}>{customer.name}{customer.phone ? ' · ' + customer.phone : ''}</option>
            {/each}
          </select>
        </label>
        <div class="tenders">
          {#each keys as key}
            <label>{methods[key]} (Bs)
              <input inputmode="decimal" placeholder="0,00" disabled={disabled} bind:value={amounts[key]} oninput={edit} />
            </label>
          {/each}
        </div>
        {#if amounts.qr}
          {#if photoId && !local}
            {#key photoId}<img alt="QR de la sucursal" {@attach node => qrImage(node, photoId)} />{/key}
          {:else}
            <p>No hay un QR disponible para esta sucursal.</p>
          {/if}
        {/if}
        {#each keys as key}
          {#if !local && key !== 'cash' && amounts[key]}
            <label class="check"><input type="checkbox" disabled={disabled} bind:checked={verified[key]} />{checks[key]}</label>
          {/if}
        {/each}
        {#if payments.some(p => !p.verified)}<p>Los pagos sin verificar quedarán pendientes.</p>{/if}
        {#if !Number.isSafeInteger(total)}
          <p>Usa cantidades positivas con hasta tres decimales y revisa el total.</p>
        {:else if !Number.isSafeInteger(remainder) || payments.some(p => !p.amount)}
          <p>Usa importes positivos con hasta dos decimales.</p>
        {:else if canCredit}
          <label class="check">
            <input type="checkbox" disabled={disabled} bind:checked={authorizeCredit} />
            Autorizar fiado de {money(remainder)}
          </label>
        {:else if remainder}
          <p>{remainder > 0 ? 'Falta asignar' : 'Exceso'} {money(Math.abs(remainder))}</p>
          {#if (local ? local.permissions.canCredit : admin) && remainder > 0}<p>Selecciona un cliente para autorizar fiado.</p>{/if}
        {/if}
        <button disabled={disabled || !valid} onclick={confirm}>Confirmar venta</button>
      {:else}
        <p>Agrega productos para registrar el cobro.</p>
      {/if}
      {#if admin && !local}
        <details>
          <summary>Configurar QR de la sucursal</summary>
          <form onsubmit={e => { e.preventDefault(); void configure(); }}>
            <label>Imagen QR<input type="file" required accept="image/jpeg,image/png" disabled={disabled} bind:files /></label>
            <button class="secondary" disabled={disabled}>Guardar QR</button>
          </form>
        </details>
      {/if}
    </section>
  </div>
{/if}
{#if error}<p role="alert">{error}</p>{/if}

<style>
  .row, .lookup, .check { display: flex; align-items: center; gap: .65rem; }
  .row { justify-content: space-between; flex-wrap: wrap; }
  .row b { min-width: 0; }
  .rule { border-top: 1px dashed var(--field); padding-top: 1rem; }
  .lookup input { flex: 1; }
  .lookup button { display: grid; place-items: center; }
  form { gap: .4rem; }
  .results { display: grid; gap: .45rem; max-height: 16rem; overflow-y: auto; padding: .4rem; }
  .results button { text-align: left; }
  .quantity { align-items: end; margin-top: .75rem; }
  .quantity input { max-width: 8rem; }
  .tenders { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .8rem; }
  .check input { width: 1.25rem; accent-color: var(--action); }
  strong { font-size: 1.55rem; }
  img { width: min(100%, 16rem); justify-self: center; }
  details form { margin-top: .75rem; }
  summary { cursor: pointer; font-weight: 600; padding-block: .6rem; }
  .receipt { max-width: 32rem; margin: 1.25rem auto; display: grid; gap: .6rem; }
  .receipt p { font-size: .9rem; }
  @media print {
    footer.row { display: none; }
    .receipt { margin: 0; padding: 0; border: 0; box-shadow: none; background: white; }
    .receipt, .receipt p { color: black; }
  }
</style>
