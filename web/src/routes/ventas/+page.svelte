<script lang="ts">
  import { onMount } from 'svelte';
  import { money } from '#lib/Cart.svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { deviceKey, options, selection } from '#lib/scope.ts';

  type Sale = {
    saleId: string; total: number;
    lines: { variantId: string; name: string; sku: string; remainingQty: string; price: number }[];
  };
  type Pending = { saleId: string; command: { operationId: string; deviceId: string; shiftId: string; payload: object } };
  type Result = { returnId: string; refund: number; debtOffset: number; refunds: Record<string, number> };
  const methods: Record<string, string> = { card: 'Tarjeta', cash: 'Efectivo', qr: 'QR', transfer: 'Transferencia' };
  let scope = options('', '');
  let account = '';
  let key = '';
  let deviceId = '';
  let shiftId = $state('');
  let branchName = $state('');
  let code = $state('');
  let sale = $state<Sale>();
  let quantities = $state<Record<string, string>>({});
  let kind = $state('return');
  let refundMethod = $state('original');
  let reason = $state('');
  let busy = $state(true);
  let online = $state(true);
  let error = $state('');
  let pending = $state<Pending>();
  let result = $state<Result>();
  let locked = $derived(busy || !online);
  let lines = $derived(kind === 'void' ? [] : Object.entries(quantities)
    .filter(([, qty]) => qty.trim()).map(([variantId, qty]) => ({ variantId, qty: qty.trim().replace(',', '.') })));

  function saved(): Pending | undefined {
    const data = localStorage.getItem(key);
    return data ? JSON.parse(data) : undefined;
  }

  onMount(() => {
    online = navigator.onLine;
    void load();
  });

  async function load() {
    try {
      const { userId } = await http<User>('/me');
      account = userId;
      const { business, branch } = await selection(userId);
      if (!branch) throw new Error();
      branchName = business.name + ' · ' + branch.name;
      scope = options(business.businessId, branch.branchId);
      const device = deviceKey(account, business.businessId, branch.branchId);
      deviceId = localStorage.getItem(device) ?? '';
      if (!deviceId) return;
      key = device + ':devolucion:' + deviceId;
      pending = saved();
      const register = await http<{ canExpense: boolean; shift: { shiftId: string } | null }>(
        '/shifts/active/' + deviceId, undefined, scope);
      if (!register.canExpense) {
        error = 'Necesitas permiso de administración.';
        return;
      }
      shiftId = register.shift?.shiftId ?? '';
      code = new URLSearchParams(location.search).get('id') ?? '';
      if (code && shiftId && !pending) await search();
    } catch {
      error = 'No se pudo consultar la caja. Revisa tu conexión y recarga la página.';
    } finally {
      busy = false;
    }
  }

  async function search() {
    busy = true;
    sale = result = undefined;
    error = reason = '';
    quantities = {};
    kind = 'return';
    refundMethod = 'original';
    try {
      sale = await http<Sale>('/sales/' + encodeURIComponent(code.trim()), undefined, scope);
    } catch {
      error = 'No se pudo consultar la venta. Revisa el código y la sucursal.';
    } finally {
      busy = false;
    }
  }

  async function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (locked || !sale || !shiftId || pending) return;
    busy = true;
    const next = { saleId: sale.saleId, command: {
      operationId: crypto.randomUUID(), deviceId, shiftId, payload: { kind, lines, reason, refundMethod }
    } };
    try {
      const created = await navigator.locks.request(key, () => {
        pending = saved();
        if (pending) return false;
        localStorage.setItem(key, JSON.stringify(next));
        pending = next;
        return true;
      });
      if (created) await send();
    } catch {
      error = 'Revisa el almacenamiento del equipo antes de continuar.';
    } finally {
      busy = false;
    }
  }

  async function send() {
    if (!pending || !online) return;
    busy = true;
    error = '';
    result = undefined;
    const { saleId, command } = pending;
    try {
      // Only the tab that clears this operation may display the refund.
      await navigator.locks.request(key, async () => {
        const current = saved();
        if (current?.command.operationId !== command.operationId) {
          pending = current;
          sale = undefined;
          error = 'La operación ya se atendió en otra pestaña. Revisa el historial antes de entregar dinero.';
          return;
        }
        let confirmed: Result | undefined;
        try {
          if ((await http<User>('/me')).userId !== account) throw new HttpError(403, 'wrong_account');
          confirmed = await http<Result>('/sales/' + saleId + '/returns', command, scope);
        } catch (e) {
          if (!(e instanceof HttpError) || ![404, 409, 422].includes(e.status)) {
            error = 'No se pudo confirmar la operación. Revisa la conexión y tu sesión antes de reintentar.';
            return;
          }
          error = e.code === 'insufficient_payment' ? 'Ese medio no cubre el importe. Usa los medios originales.'
            : 'Operación rechazada. Revisa las cantidades disponibles, el motivo y el turno.';
        }
        localStorage.removeItem(key);
        pending = sale = undefined;
        result = confirmed;
      });
    } catch {
      error = 'Revisa el almacenamiento y recarga la página.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>Devoluciones · Kantu</title></svelte:head>
<svelte:window ononline={() => online = true} onoffline={() => online = false} />

<main class="settings fields">
  <header><h1>Devoluciones</h1><a class="button secondary" href="/caja">Volver a caja</a></header>
  <p>{branchName} · {online ? 'En línea' : 'Sin conexión'}</p>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if result}
    <section class="panel" role="status">
      <h2>Reembolso · {money(result.refund)}</h2>
      {#each Object.entries(result.refunds) as [method, amount]}
        <p>{methods[method]} · {money(amount)}</p>
      {/each}
      <p>Descuento de deuda · {money(result.debtOffset)}</p>
      <small>Operación {result.returnId}</small>
    </section>
  {/if}
  {#if pending}
    <section class="panel fields">
      <h2>{busy ? 'Registrando operación…' : 'Operación sin confirmar'}</h2>
      <p>Venta {pending.saleId}</p>
      {#if !busy}
        <a href="/cuenta" target="_blank" rel="noopener">Recuperar sesión</a>
        <button disabled={locked} onclick={send}>Reintentar</button>
      {/if}
    </section>
  {:else if shiftId}
    <form class="panel fields" onsubmit={event => { event.preventDefault(); void search(); }}>
      <label>Código de venta
        <input required bind:value={code} oninput={() => sale = undefined} disabled={locked} placeholder="Código del comprobante" />
      </label>
      <button disabled={locked || !code.trim()}>Buscar venta</button>
    </form>
    {#if sale}
      <form class="panel fields" onsubmit={confirm}>
        <h2>Venta original · {money(sale.total)}</h2>
        {#if sale.lines.some(line => line.remainingQty !== '0')}
          <label>Operación
            <select bind:value={kind} disabled={locked}>
              <option value="return">Devolver productos</option><option value="void">Anular todo lo restante</option>
            </select>
          </label>
          {#each sale.lines as line (line.variantId)}
            {#if line.remainingQty !== '0'}
              <div>
                <strong>{line.name} · {line.sku}</strong>
                <p>Disponible para devolver · {line.remainingQty} × {money(line.price)}</p>
                {#if kind === 'return'}
                  <label>Devolver {line.name}
                    <input inputmode="decimal" placeholder="Cantidad" disabled={locked} bind:value={quantities[line.variantId]} />
                  </label>
                {/if}
              </div>
            {/if}
          {/each}
          <label>Motivo<input required maxlength="240" bind:value={reason} disabled={locked} /></label>
          <label>Medio de reembolso
            <select bind:value={refundMethod} disabled={locked}>
              <option value="original">Medios originales</option>
              {#each Object.entries(methods) as [value, name]}<option {value}>{name}</option>{/each}
            </select>
          </label>
          <p>Se descuenta primero la deuda. El resto se registra como reembolso. Entrega el importe por los medios indicados al confirmar.</p>
          <button disabled={locked || !reason.trim() || (kind === 'return' && !lines.length)}>
            {kind === 'return' ? 'Confirmar devolución' : 'Confirmar anulación'}
          </button>
        {:else}
          <p>Ya se devolvieron todos los productos.</p>
        {/if}
      </form>
    {/if}
  {:else if !busy && !error}
    <p>Abre un turno en caja para registrar devoluciones.</p>
  {/if}
</main>

<style>
  main { max-width: 42rem; overflow-wrap: anywhere; }
  header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .6rem; }
  section, form { border-top: .35rem solid var(--gold); }
</style>
