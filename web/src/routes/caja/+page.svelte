<script lang="ts">
  import Cart, { cents, money } from '#lib/Cart.svelte';
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { deviceKey, options, selection } from '#lib/scope.ts';
  import { current, pauseCopy, prepare, previousCount, restore, updateCopy, type Local } from '#lib/local.ts';

  import { sync } from '#lib/sync.ts';
  import { enqueue, pending as commands, uuid7, type Command, type Sale } from '#lib/outbox.ts';

  type Register = { shift: { shiftId: string; opening: number; expected: number } | null; canExpense: boolean };
  type Request = {
    path: '/sales' | '/shifts' | '/expenses' | '/shifts/close';
    data: object;
    retry?: 'unknown' | 'session';
  };
  let locationName = $state('');
  let scope = $state<ReturnType<typeof options>>(options('', ''));
  let deviceId = $state('');
  let accountId = '';
  let register = $state<Register>();
  let pending = $state<Request>();
  let busy = $state(false);
  let online = $state(true);
  let local = $state.raw<Local>();
  let waiting = $state(0);
  let count = $derived((local?.pendingCount ?? waiting) + (pending ? 1 : 0));
  let workingLocal = $derived(!online || !!local?.pendingCount);
  let locked = $derived((workingLocal && !local) || busy || !!pending || !!local?.lost || !!local?.review);
  let receipts = $state<string[]>([]);
  let channel: BroadcastChannel | undefined;
  let saleId = $state('');
  let opening = $state('');
  let amount = $state('');
  let reason = $state('');
  let counted = $state('');
  let explanation = $state('');
  let error = $state('');
  let message = $state('');

  let query = $state('');
  const connect = 'Conéctate para iniciar sesión y preparar esta caja.';
  let stock = $derived(new Map(local?.stock.map(item => [item.variantId, item.mode === 'strict' ? item.remaining : item.onHand])));
  let term = $derived(query.trim().toLowerCase());
  let products = $derived.by(() => {
    if (!term || !local) return [];
    const exact: Local['variants'] = [];
    const partial: Local['variants'] = [];
    for (const item of local.variants) {
      const sku = item.sku.toLowerCase();
      const barcode = item.barcode?.toLowerCase();
      if (sku === term || barcode === term) exact.push(item);
      else if (partial.length < 20 && (sku.includes(term) || barcode?.includes(term)
        || item.name.toLowerCase().includes(term))) partial.push(item);
    }
    return [...exact, ...partial].slice(0, 20);
  });
  let customers = $derived(term && local ? local.customers.filter(item =>
    item.name.toLowerCase().includes(term) || item.phone?.includes(term)).slice(0, 20) : []);

  let updating = $state(false);
  let copyError = $state('');
  let queued = false;

  async function refreshCopy() {
    if (updating) {
      queued = true;
      return;
    }
    updating = true;
    do {
      queued = false;
      if (!local) break;
      try {
        await updateCopy(local);
        copyError = '';
      } catch {
        copyError = 'La copia local puede estar desactualizada. Vuelve a actualizarla con conexión.';
      }
    } while (queued);
    updating = false;
  }

  let syncing = $state(false);
  let syncError = $state(false);

  async function reconcile() {
    if (syncing || !online || !local || local.review || pending) return;
    syncing = true;
    syncError = false;
    try {
      await sync();
      if (local && current(local) && !pending) await reloadLocal();
    } catch {
      syncError = true;
    } finally {
      syncing = false;
      validate();
    }
  }

  async function pause() {
    if (!local) return;
    busy = true;
    try {
      await pauseCopy(local);
      local = undefined;
      message = 'Copia pausada.';
    } catch {
      local = await restore();
      copyError = 'Sincroniza los pendientes y vuelve a preparar la caja para reintentar la pausa.';
    } finally { busy = false; }
  }

  async function download() {
    busy = true;
    copyError = '';
    try {
      await prepare(deviceId);
      local = await restore();
      if (!local) throw new Error();
      waiting = 0;
      if (local.pendingCount) { await useLocal(local); void reconcile(); }
    } catch {
      copyError = 'No se pudo preparar la caja. Abre un turno en línea y revisa el almacenamiento del equipo.';
    } finally {
      busy = false;
    }
  }

  function validate() {
    if (local && !current(local)) {
      local = undefined;
      receipts = [];
      locationName = query = message = saleId = '';
      register = undefined;
      error = connect;
    }
  }

  async function useLocal(saved: Local) {
    if (!current(saved) || (deviceId && saved.deviceId !== deviceId)) return;
    if (register?.shift?.shiftId !== saved.shift?.shiftId) saleId = '';
    if (local?.pendingCount && !saved.pendingCount) {
      saleId = '';
      message = 'Operaciones sincronizadas. Turnos conciliados.';
    }
    local = saved;
    deviceId = saved.deviceId;
    accountId = saved.userId;
    locationName = saved.locationName;
    scope = options(saved.businessId, saved.branchId);
    register = { shift: saved.shift, canExpense: online && !saved.pendingCount && saved.permissions.canExpense };
    if (saved.pendingCount) {
      const sales = (await commands()).filter(c => c.kind === 'sale');
      if (current(saved)) receipts = sales.map(c => c.operationId);
    }
  }

  async function reloadLocal() {
    const saved = await restore();
    if (!saved || saved.deviceId !== deviceId) throw new Error();
    await useLocal(saved);
  }

  async function save(command: Command) {
    busy = true;
    error = message = '';
    let committed = false;
    try {
      await enqueue(command);
      committed = true;
      channel?.postMessage(deviceId);
      await reloadLocal();
      if (!local || !current(local)) return;
      if (command.kind === 'sale') {
        saleId = command.operationId;
        message = 'Venta guardada en este equipo.';
      } else {
        saleId = opening = counted = explanation = '';
        message = command.kind === 'open' ? 'Turno abierto.' : 'Cierre provisional guardado.';
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'quota') {
        error = 'Cupo insuficiente en esta caja. Reduce la cantidad o solicita un cupo.';
      } else if (committed) {
        register = undefined;
        error = 'Operación guardada. Recarga para consultar el resultado.';
      } else error = 'No se pudo guardar. Revisa el almacenamiento, el turno y los permisos de esta caja.';
    } finally {
      busy = false;
      validate();
      void reconcile();
    }
  }

  async function offline() {
    online = false;
    validate();
    const saved = await restore().catch(() => undefined);
    if (online) return;
    local = !register || saved?.deviceId === deviceId ? saved : undefined;
    if (local && !pending) await useLocal(local);
    else if (!register) error = connect;
  }

  function sell(payload: Sale) {
    if (locked || !register?.shift) return;
    if (workingLocal) return void save({ kind: 'sale', payload, sequence: 0,
      operationId: uuid7(), deviceId, shiftId: register.shift.shiftId });
    pending = { path: '/sales', data: {
      operationId: crypto.randomUUID(), deviceId, shiftId: register.shift.shiftId, payload
    } };
    void send();
  }

  async function refresh() {
    register = await http<Register>('/shifts/active/' + deviceId, undefined, scope);
  }

  async function load() {
    error = '';
    try {
      const { userId } = await http<User>('/me');
      const prepared = await restore().catch(() => undefined);
      if (prepared?.pendingCount && prepared.userId === userId) {
        await useLocal(prepared);
        void reconcile();
        return;
      }
      accountId = userId;
      const { business, branch } = await selection(userId);
      if (!branch) {
        error = 'Selecciona una sucursal para abrir la caja.';
        return;
      }
      locationName = business.name + ' · ' + branch.name;
      scope = options(business.businessId, branch.branchId);
      const key = deviceKey(userId, business.businessId, branch.branchId);
      deviceId = await navigator.locks.request(key, () => {
        const existing = localStorage.getItem(key);
        if (existing) return existing;
        const id = crypto.randomUUID();
        localStorage.setItem(key, id);
        return id;
      });
      const saved = await restore().catch(() => undefined);
      local = saved?.deviceId === deviceId ? saved : undefined;
      waiting = local ? 0 : await previousCount({
        userId, deviceId, businessId: business.businessId, branchId: branch.branchId
      });
      if (waiting) register = undefined;
      else if (local?.pendingCount) await useLocal(local);
      else await refresh();
      void reconcile();
    } catch (e) {
      if (e instanceof TypeError) return offline();
      error = 'No se pudo consultar la caja. Revisa tu sesión y la conexión.';
    }
  }

  onMount(() => {
    online = navigator.onLine;
    if (online) void load();
    else void offline();
    const timer = setInterval(validate, 1000);
    channel = new BroadcastChannel('kantu.outbox');
    channel.onmessage = e => {
      if (deviceId === e.data && !pending) void reloadLocal().catch(validate);
    };
    return () => { clearInterval(timer); channel?.close(); };
  });

  function submit(event: SubmitEvent, path: Request['path'], value: string) {
    event.preventDefault();
    if (locked) return;
    const n = cents(value);
    if (!Number.isSafeInteger(n) || (path === '/expenses' && !n)) {
      error = 'Revisa el importe. Usa hasta dos decimales y un egreso mayor que cero.';
      return;
    }
    if (workingLocal) {
      const base = { deviceId, sequence: 0, operationId: uuid7() };
      if (path === '/shifts') void save({ ...base, kind: 'open', shiftId: uuid7(), payload: { opening: n } });
      else if (path === '/shifts/close' && register?.shift) {
        void save({ ...base, kind: 'close', shiftId: register.shift.shiftId, payload: { counted: n, reason: explanation } });
      }
      return;
    }
    const data = path === '/shifts'
      ? { deviceId, shiftId: crypto.randomUUID(), opening: n }
      : { deviceId, shiftId: register?.shift?.shiftId, operationId: crypto.randomUUID(),
          payload: path === '/expenses' ? { amount: n, reason } : { counted: n, reason: explanation } };
    pending = { path, data };
    void send();
  }

  async function send() {
    if (!pending || busy) return;
    busy = true;
    error = message = '';
    const { path, data } = pending;
    try {
      if (pending.retry === 'session') {
        // A sign-in in another tab rotates the CSRF token. Resume only on the original account.
        const user = await http<User>('/me');
        if (user.userId !== accountId) throw new HttpError(403, 'wrong_account');
      }
      const result = await http<{ expected: number; difference: number; saleId: string; total: number }>(path, data, scope);
      pending = undefined;
      if (local) void refreshCopy();
      if (path === '/sales') {
        saleId = result.saleId;
        message = 'Venta registrada por ' + money(result.total) + '.';
      } else {
        if (path === '/shifts/close') saleId = '';
        message = path === '/shifts' ? 'Turno abierto.' : path === '/expenses' ? 'Egreso registrado.'
          : 'Turno cerrado. Efectivo esperado ' + money(result.expected) + ' · Diferencia ' + money(result.difference);
        opening = amount = reason = counted = explanation = '';
      }
    } catch (e) {
      if (pending?.retry && e instanceof HttpError && [401, 403].includes(e.status)) {
        pending.retry = 'session';
        error = 'Operación sin confirmar. Recupera el acceso con la misma cuenta en otra pestaña y reintenta aquí.';
      } else if (e instanceof HttpError && [400, 401, 403, 404, 409, 422].includes(e.status)) {
        pending = undefined;
        error = e.code === 'insufficient_stock' ? 'Saldo insuficiente. Verifica las unidades reservadas.'
          : e.code === 'catalog_changed' ? 'Cambió el catálogo. Quita el producto y vuelve a buscarlo.'
          : path === '/sales' && e.status === 422 ? 'Revisa las cantidades, el total y los pagos.'
          : e.status === 422 ? 'Revisa el importe y el motivo. Explica cualquier diferencia.'
          : 'La operación fue rechazada. Verifica el turno y tus permisos.';
      } else {
        if (pending) pending.retry ??= 'unknown';
        error = 'Sin confirmación. Reintenta la misma operación para verificar el resultado.';
      }
    }
    try {
      if (!pending) await refresh();
    } catch {
      register = undefined;
      error ||= 'No se pudo actualizar la caja.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window ononline={() => { online = true; if (local?.pendingCount) void reconcile(); else if (!pending) void load(); }}
  onoffline={offline} onfocus={validate} onstorage={validate} />
<svelte:head><title>Caja · Kantu</title></svelte:head>

<main class="settings">
  <header>
    <h1>Caja</h1>
    {#if !workingLocal && !pending && !waiting}<a class="button secondary" href="/deudas">Deudas</a>{/if}
    {#if !workingLocal && !pending && register?.canExpense}<a class="button secondary" href={saleId ? "/ventas?id=" + saleId : "/ventas"}>Devoluciones</a>{/if}
  </header>
  <div class="connection">
    <div>
      {#if online}<a href="/negocios">{locationName || 'Mis negocios'}</a>{:else}{locationName}{/if}
      <p aria-live="polite">{online ? 'En línea' : 'Sin conexión'} · {count} {count === 1 ? 'pendiente' : 'pendientes'}</p>
    </div>
    {#if !workingLocal && (register || waiting)}
      {#if local}
        <span aria-live="polite">Caja preparada</span>
        <button class="secondary" disabled={locked || syncing || updating} onclick={pause}>Pausar copia</button>
      {/if}
      <button class="secondary" disabled={locked || updating} onclick={download}>
        {local ? 'Actualizar copia' : 'Preparar sin conexión'}
      </button>
    {/if}
  </div>
  {#if register}<small>Equipo · {deviceId}</small>{/if}
  {#if local?.review}
    <p role="alert">Operación en revisión del propietario. Se conservaron los pendientes en este equipo.</p>
  {:else if local?.lost}
    <p role="alert">Equipo bloqueado por pérdida. Consulta al propietario.</p>
  {:else if syncError && online}
    <p role="alert">No se pudo sincronizar. Se conservan los datos locales.</p>
    <button disabled={syncing} onclick={reconcile}>Reintentar sincronización</button>
  {/if}
  {#if copyError}<p role="alert">{copyError}</p>{/if}
  {#if workingLocal && local}
    <section class="panel fields">
      <h2>Consulta local</h2>
      <p>Los abonos y la verificación de pagos requieren conexión.</p>
      {#if local.pendingCount}
        <p>Operaciones guardadas en este equipo. Sincronización pendiente.</p>
        {#if register?.shift && receipts.length && !saleId}
          <label>Comprobantes locales
            <select disabled={locked} bind:value={saleId}>
              <option value="">Selecciona una venta</option>
              {#each receipts as id}<option value={id}>{id}</option>{/each}
            </select>
          </label>
        {/if}
      {/if}
      <label>Buscar producto o cliente
        <input type="search" bind:value={query} placeholder="Nombre, SKU, código o teléfono" />
      </label>
      {#if term}
        <div aria-live="polite">
          {#each products as item}
            <article><b>{item.name} · {money(item.price)}</b>
              <p>{item.sku} · Disponible {stock.get(item.variantId)}</p></article>
          {/each}
          {#each customers as item}
            <article><b>{item.name}</b><p>Cliente {item.phone ?? ''}</p></article>
          {/each}
          {#if !products.length && !customers.length}<p>Sin coincidencias</p>{/if}
        </div>
      {/if}
    </section>
  {/if}
  <p role="status">{message}</p>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if pending && !busy}
    {#if pending.retry === 'session'}
      <a class="button secondary" href="/cuenta" target="_blank" rel="noopener">Recuperar sesión</a>
    {/if}
    <button disabled={!online} onclick={send}>Reintentar</button>
  {/if}
  {#if waiting}
    <p>Hay operaciones pendientes. Vuelve a preparar esta caja para continuar.</p>
  {:else if !online && !register}
    {#if !local && !error}<p>Consultando copia…</p>{/if}
  {:else if register}
    {#if register.shift}
      <section class="panel balance">
        <div><h2>Turno abierto</h2><p>Fondo inicial {money(register.shift.opening)}</p></div>
        <div>Efectivo esperado <strong>{money(register.shift.expected)}</strong></div>
      </section>
      {#key register.shift.shiftId}
        <Cart local={workingLocal ? local : undefined} {scope} {locationName} admin={register.canExpense} {locked} {sell} bind:saleId />
      {/key}
      <div class="columns">
        {#if !workingLocal && register.canExpense}
          <form class="panel" onsubmit={e => submit(e, '/expenses', amount)}>
            <h2>Egreso</h2>
            <label>Importe (Bs)<input inputmode="decimal" required bind:value={amount} disabled={locked} /></label>
            <label>Motivo del egreso<input required maxlength="240" bind:value={reason} disabled={locked} /></label>
            <button disabled={locked}>Registrar egreso</button>
          </form>
        {/if}
        <form class="panel" onsubmit={e => submit(e, '/shifts/close', counted)}>
          <h2>Arqueo</h2>
          <label>Efectivo contado (Bs)<input inputmode="decimal" required bind:value={counted} disabled={locked} /></label>
          <label>Motivo de la diferencia<input maxlength="240" required={cents(counted) !== register.shift.expected}
            bind:value={explanation} disabled={locked} /></label>
          <button class="secondary" disabled={locked}>Cerrar turno</button>
        </form>
      </div>
    {:else}
      <div class="columns">
        <form class="panel" onsubmit={e => submit(e, '/shifts', opening)}>
          <h2>Apertura de turno</h2>
          <label>Fondo inicial (Bs)<input inputmode="decimal" required bind:value={opening} disabled={locked} /></label>
          <button disabled={locked}>Abrir turno</button>
        </form>
      </div>
    {/if}
  {:else if error}
    <button disabled={!online} onclick={load}>Actualizar caja</button>
  {:else}
    <p>Consultando turno…</p>
  {/if}
</main>

<style>
  .connection { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; margin-bottom: 1rem; }
  .connection > div { margin-right: auto; }
  .connection span { font-weight: 600; }
  article { border-top: 1px solid var(--line); padding: .75rem 0; }
  header { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; justify-content: space-between; margin-bottom: .8rem; }
  .balance {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    align-items: center;
    justify-content: space-between;
    border-inline-start: .45rem solid var(--gold);
    margin-top: 1.25rem;
  }
  strong { display: block; font-size: clamp(1.5rem, 4vw, 2rem); line-height: 1.25; }
  main > button { margin-top: 1rem; }
  @media print {
    :global(nav), main > :global(:not(.receipt)) { display: none !important; }
    main { margin: 0; width: 100%; }
    :global(body) { background: white; }
  }
</style>
