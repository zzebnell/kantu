<script lang="ts">
  import Transfer from '#lib/Transfer.svelte';
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { options, selection } from '#lib/scope.ts';

  type Variant = { variantId: string; name: string; sku: string };
  type Results = { items: Variant[]; next?: string; canEdit: boolean };
  type Supplier = { contactId: string; name: string; phone?: string };
  type Balance = { onHand: string; available: string };
  type Policies = {
    policies: { variantId: string | null; mode: 'strict' | 'optimistic' }[];
    devices: { deviceId: string; active: boolean }[];
    items: { deviceId: string; variantId: string; quotaId: string; remaining: string }[];
    alerts: { saleId: string; balance: string }[];
    lost: { deviceId: string; reason: string; at: string }[];
  };
  let policies = $state<Policies>();
  let deviceId = $state('');
  let units = $state('');
  let loss = $state('');
  let global = $derived(policies?.policies.find(p => !p.variantId)?.mode ?? 'optimistic');
  let effective = $derived(policies?.policies.find(p => p.variantId === variantId)?.mode ?? global);

  function manage(path: string, data: object = {}) {
    run(async () => {
      if (!scope) return;
      await http(path, data, { ...scope, method: path === '/policy' ? 'PUT' : 'POST' });
      deviceId = loss = units = '';
      await selectVariant(variantId);
      message = 'Inventario actualizado.';
    });
  }

  const origins = {
    purchase: 'Compra', adjustment: 'Ajuste', transfer: 'Traspaso',
    sale: 'Venta', return: 'Devolución', void: 'Anulación'
  };
  type Movement = {
    origin: keyof typeof origins; returnId?: string;
    movementId: string; transferId?: string; saleId?: string; createdAt: string; qty: string; reason?: string;
    supplier?: string; cost: number | null; userId: string;
  };
  const controller = new AbortController();
  const { signal } = controller;
  const date = new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz', dateStyle: 'medium', timeStyle: 'short'
  });
  let active = $state<Awaited<ReturnType<typeof selection>>>();
  let scope = $derived(active?.branch && { ...options(active.business.businessId, active.branch.branchId), signal });
  let results = $state<Results>();
  let suppliers = $state<Supplier[]>([]);
  let supplierId = $state('');
  let variantId = $state('');
  let query = $state('');
  let balance = $state<Balance>();
  let movements = $state<Movement[]>([]);
  let mode = $state('Compra');
  let adjustment = $derived(mode === 'Ajuste');
  let toBranchId = $state('');
  let operationId = $state('');
  let qty = $state('');
  let cost = $state('');
  let reason = $state('');
  let busy = $state(false);
  let locked = $derived(busy || !!operationId);
  let error = $state('');
  let message = $state('');

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = message = '';
    try {
      await action();
    } catch (e) {
      if (e instanceof HttpError && [401, 403].includes(e.status)) {
        results = balance = undefined;
        suppliers = movements = [];
        active = undefined;
        error = 'Revisa tu sesión y el acceso a la sucursal.';
      } else if (e instanceof HttpError && e.status === 409) {
        error = e.code === 'insufficient_stock' ? 'Saldo insuficiente. Revisa la política y los cupos reservados.'
          : 'Sincroniza y pausa las copias en Caja. Libera los cupos antes de cambiar la política.';
      } else if (e instanceof HttpError && e.status === 422) {
        error = 'Revisa la cantidad, el costo o el motivo. La cantidad debe ser distinta de cero.';
      } else {
        error = 'No se pudo completar la consulta. Verifica el historial antes de repetir una operación.';
      }
    } finally { busy = false; }
  }

  async function selectVariant(id: string) {
    variantId = id;
    qty = cost = reason = '';
    balance = undefined;
    movements = [];
    policies = undefined;
    if (!id || !scope) return;
    const path = '/stock/' + id;
    balance = await http<Balance>(path, undefined, scope);
    if (results?.canEdit) {
      try {
        policies = await http<Policies>('/quotas', undefined, scope);
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 403)) throw e;
      }
      movements = (await http<{ items: Movement[] }>(path + '/movements', undefined, scope)).items;
    }
  }

  async function search(cursor = '') {
    if (!scope) return;
    const params = new URLSearchParams({ q: query.trim(), cursor });
    const page = await http<Results>('/variants?' + params, undefined, scope);
    if (cursor && results && page.canEdit === results.canEdit) {
      results = { ...page, items: [...results.items, ...page.items] };
      return;
    }
    results = page;
    balance = undefined;
    suppliers = [];
    if (results.canEdit) {
      suppliers = (await http<{ items: Supplier[] }>('/contacts?kind=supplier', undefined, scope)).items;
    }
    await selectVariant(results.items[0]?.variantId ?? '');
  }

  onMount(() => {
    run(async () => {
      const user = await http<User>('/me', undefined, { signal });
      active = await selection(user.userId, signal);
      await search();
    });
    return () => controller.abort();
  });

  function save() {
    run(async () => {
      if (!scope) return;
      const line = { variantId, qty: qty.replace(',', '.') };
      if (mode === 'Traspaso') {
        operationId ||= crypto.randomUUID();
        try {
          await http('/transfers', { ...line, toBranchId, operationId }, scope);
        } catch (e) {
          if (!(e instanceof HttpError) || e.status >= 500 || e.status === 408) {
            error = 'No se pudo confirmar el resultado. Reintenta aquí para evitar duplicados.';
            return;
          }
          operationId = '';
          if (e.code === 'insufficient_stock') {
            error = 'La cantidad supera el saldo disponible.';
            return;
          }
          throw e;
        }
        operationId = '';
        message = 'Traspaso registrado.';
      } else if (adjustment) {
        await http('/adjustments', { ...line, reason }, scope);
        message = 'Ajuste registrado.';
      } else {
        const [whole, decimal = ''] = cost.split(/[,.]/);
        const cents = Number(whole + decimal.padEnd(2, '0'));
        await http('/purchases', { supplierId, lines: [{ ...line, cost: cents }] }, scope);
        message = 'Compra registrada.';
      }
      await selectVariant(variantId);
    });
  }
</script>

<svelte:head><title>Inventario · Kantu</title></svelte:head>

<main class="settings">
  <h1>Inventario</h1>
  {#if active?.branch}
    <p>{active.business.name} · {active.branch.name}</p>
    <section class="panel fields">
      <form class="search" onsubmit={event => { event.preventDefault(); run(search); }}>
        <label>Producto, SKU o código de barras<input type="search" bind:value={query} disabled={locked} oninput={() => { if (results) results.next = undefined; }} /></label>
        <button disabled={locked}>Buscar</button>
      </form>
      {#if results?.items.length}
        <label>Variante
          <select value={variantId} disabled={locked} onchange={event => {
            const id = event.currentTarget.value;
            run(() => selectVariant(id));
          }}>
            {#each results.items as item}
              <option value={item.variantId}>{item.name} · {item.sku}</option>
            {/each}
          </select>
        </label>
        {#if results.next}
          <button class="secondary" disabled={locked} onclick={() => run(() => search(results?.next))}>Cargar más variantes</button>
        {/if}
      {:else if results}
        <p>Sin coincidencias. <a href="/productos">Ver productos</a></p>
      {/if}
      {#if balance}
        <div class="stats" aria-live="polite">
          <div>En existencia<strong>{balance.onHand.replace('.', ',')}</strong></div>
          <div>Disponible<strong>{balance.available.replace('.', ',')}</strong></div>
        </div>
      {/if}
    </section>
  {:else if active}
    <p><a href="/negocios">Selecciona un negocio</a> para revisar existencias.</p>
  {/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if error}<p role="alert">{error} <a href="/negocios">Mis negocios</a></p>{/if}
  {#if balance && results?.canEdit}
    {#if policies}
      {#each policies.alerts.slice(0, 5) as alert}
        <p>Faltante al vender · Saldo {alert.balance.replace('.', ',')} · <a href={'/ventas?id=' + alert.saleId}>Revisar venta</a></p>
      {/each}
      <details class="panel">
        <summary>Política y cupos sin conexión</summary>
        <fieldset disabled={locked}>
          <legend>El modo estricto reserva unidades por equipo. El optimista permite faltantes.</legend>
          {#each [false, true] as single}
            <p>{single ? 'Variante seleccionada' : 'Todo el negocio'}</p>
            <div class="actions">
              {#each ['optimistic','strict'] as value}
                <button class="secondary" aria-pressed={(single ? effective : global) === value}
                  onclick={() => manage('/policy', { mode: value, variantId: single ? variantId : undefined })}>
                  {value === 'strict' ? 'Estricto' : 'Optimista'}
                  {(single ? effective : global) === value ? '✓' : ''}
                </button>
              {/each}
            </div>
          {/each}
          <p>Antes de cambiar la política, sincroniza y pausa todas las copias en Caja y libera los cupos.</p>
          {#each policies.items.filter(q => q.variantId === variantId) as item}
            <article>
              <p>{item.deviceId} · Saldo reservado {item.remaining.replace('.', ',')}</p>
              <button class="secondary" onclick={() => manage('/quotas/' + item.quotaId + '/release')}>Liberar cupo</button>
            </article>
          {/each}
          <label>Equipo de caja
            <select bind:value={deviceId}>
              <option value="">Selecciona un equipo</option>
              {#each policies.devices as device}
                <option value={device.deviceId}>{device.deviceId} · {device.active ? 'Por conciliar' : 'Sin copia activa'}</option>
              {/each}
            </select>
          </label>
          {#if deviceId}
            {#if effective === 'strict'}
              <label>Unidades para reservar<input inputmode="decimal" bind:value={units} /></label>
              <button disabled={!units} onclick={() => manage('/quotas', { variantId, deviceId, qty: units.replace(',', '.') })}>Asignar cupo</button>
            {/if}
            <details>
              <summary>Equipo perdido</summary>
              <p>Esta acción es permanente. Libera todos los cupos del equipo y envía a revisión sus operaciones tardías.</p>
              <label>Explica la pérdida<input maxlength="500" bind:value={loss} /></label>
              <button disabled={!loss.trim()} onclick={() => {
                if (confirm('¿Bloquear el equipo ' + deviceId + ' y recuperar todos sus cupos?'))
                  manage('/copies/' + deviceId + '/recover', { reason: loss });
              }}>Bloquear y recuperar cupos</button>
            </details>
          {/if}
          {#each policies.lost as item}
            <article>Equipo perdido · {item.deviceId} · {date.format(new Date(item.at))} · {item.reason}</article>
          {/each}
        </fieldset>
      </details>
    {/if}
    <div class="columns">
      <form class="panel" onsubmit={event => { event.preventDefault(); save(); }}>
        <h2>Nuevo movimiento</h2>
        <div class="actions">
          {#each ['Compra', 'Ajuste', 'Traspaso'] as label}
            <button type="button" class={{ secondary: mode !== label }} disabled={locked}
              aria-pressed={mode === label} onclick={() => {
                mode = label;
                qty = cost = reason = message = error = '';
              }}>{label}</button>
          {/each}
        </div>
        {#if mode === 'Traspaso' && active?.branch}
          <Transfer branches={active.branches.filter(item => item.branchId !== active?.branch?.branchId)}
            bind:toBranchId bind:qty {busy} retry={!!operationId} />
        {:else if adjustment || suppliers.length}
          {#if !adjustment}
            <label>Proveedor
              <select bind:value={supplierId} required disabled={locked}>
                <option value="">Selecciona un proveedor</option>
                {#each suppliers as supplier}
                  <option value={supplier.contactId}>{supplier.name} · {supplier.phone || supplier.contactId.slice(0,8)}</option>
                {/each}
              </select>
            </label>
            <label>Costo unitario (Bs)<input required disabled={locked} inputmode="decimal"
              pattern={"[0-9]+([.,][0-9]{1,2})?"} bind:value={cost} /></label>
          {/if}
          <label>Cantidad
            <input required disabled={locked} inputmode={adjustment ? 'text' : 'decimal'}
              pattern={(adjustment ? '-?' : '') + '[0-9]{1,15}([.,][0-9]{1,3})?'} bind:value={qty}
              aria-describedby="hint" />
          </label>
          <small id="hint">Hasta 3 decimales.{adjustment ? ' Usa el signo − para descontar.' : ''}</small>
          {#if adjustment}
            <label>Motivo<input required disabled={locked} maxlength="500" bind:value={reason} /></label>
          {/if}
          <button disabled={locked}>Registrar {adjustment ? 'ajuste' : 'compra'}</button>
        {:else}
          <p><a href="/contactos">Agrega un proveedor</a> para registrar compras.</p>
        {/if}
      </form>
      <section class="panel">
        <h2>Historial reciente</h2>
        {#each movements as item (item.movementId)}
          <article>
            <header><b>{origins[item.origin]}</b>
              <b>{item.qty.startsWith('-') ? '' : '+'}{item.qty.replace('.', ',')}</b>
            </header>
            <p>{item.saleId ?? item.transferId ?? item.reason ?? item.supplier}</p>
            {#if item.returnId}
              <p>{item.reason}</p>
              <small>Operación · {item.returnId}</small>
            {/if}
            {#if item.cost !== null}
              <p>Bs {String(item.cost).padStart(3, '0').replace(/(..)$/, ',$1')} por unidad</p>
            {/if}
            <time datetime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>
            <small>Usuario · {item.userId}</small>
          </article>
        {:else}
          {#if !busy && !error}<p>Aún no hay movimientos.</p>{/if}
        {/each}
      </section>
    </div>
  {/if}
</main>

<style>
  fieldset { min-width: 0; border: 0; padding: .75rem 0; display: grid; gap: .75rem; grid-template-columns: minmax(0,1fr); }
  summary { cursor: pointer; padding: .6rem 0; font-weight: 700; }
  select { max-width: 100%; }
  .fields { margin-top: 1.5rem; }
  .search { grid-template-columns: minmax(0,1fr) auto; align-items: end; }
  .stats, .actions, header { display: flex; flex-wrap: wrap; gap: .65rem; }
  .stats > div { flex: 1; background: var(--tint); border-radius: 1rem; padding: 1rem; }
  strong { display: block; font: 700 1.8rem var(--display); }
  header { justify-content: space-between; }
  article { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--line); }
  small, time { display: block; margin-top: .4rem; font-size: .85rem; }
  article, .stats { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
</style>
