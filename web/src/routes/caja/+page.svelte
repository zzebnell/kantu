<script lang="ts">
  import Cart, { cents, money } from '#lib/Cart.svelte';
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { deviceKey, options, selection } from '#lib/scope.ts';

  type Register = { shift: { shiftId: string; opening: number; expected: number } | null; canExpense: boolean };
  type Request = {
    path: '/sales' | '/shifts' | '/expenses' | '/shifts/close';
    data: object;
    retry?: 'unknown' | 'session';
  };
  let locationName = $state('');
  let scope = $state<ReturnType<typeof options>>(options('', ''));
  let deviceId = '';
  let accountId = '';
  let register = $state<Register>();
  let pending = $state<Request>();
  let busy = $state(false);
  let online = $state(true);
  let locked = $derived(!online || busy || !!pending);
  let saleId = $state('');
  let opening = $state('');
  let amount = $state('');
  let reason = $state('');
  let counted = $state('');
  let explanation = $state('');
  let error = $state('');
  let message = $state('');

  function sell(payload: object) {
    if (locked || !register?.shift) return;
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
      await refresh();
    } catch {
      error = 'No se pudo consultar la caja. Revisa tu sesión y la conexión.';
    }
  }

  onMount(() => {
    online = navigator.onLine;
    void load();
  });

  function submit(event: SubmitEvent, path: Request['path'], value: string) {
    event.preventDefault();
    if (locked) return;
    const n = cents(value);
    if (!Number.isSafeInteger(n) || (path === '/expenses' && !n)) {
      error = 'Revisa el importe. Usa hasta dos decimales y un egreso mayor que cero.';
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
        error = e.code === 'catalog_changed' ? 'Cambió el catálogo. Quita el producto y vuelve a buscarlo.'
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
      error = 'No se pudo actualizar la caja.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window ononline={() => online = true} onoffline={() => online = false} />
<svelte:head><title>Caja · Kantu</title></svelte:head>

<main class="settings">
  <header>
    <h1>Caja</h1>
    {#if !pending}<a class="button secondary" href="/deudas">Deudas</a>{/if}
    {#if !pending && register?.canExpense}<a class="button secondary" href={saleId ? "/ventas?id=" + saleId : "/ventas"}>Devoluciones</a>{/if}
  </header>
  <p><a href="/negocios">{locationName || 'Mis negocios'}</a> · {online ? 'En línea' : 'Sin conexión'}</p>
  <p role="status">{message}</p>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if pending && !busy}
    {#if pending.retry === 'session'}
      <a class="button secondary" href="/cuenta" target="_blank" rel="noopener">Recuperar sesión</a>
    {/if}
    <button disabled={!online} onclick={send}>Reintentar</button>
  {/if}
  {#if register}
    {#if register.shift}
      <section class="panel balance">
        <div><h2>Turno abierto</h2><p>Fondo inicial {money(register.shift.opening)}</p></div>
        <div>Efectivo esperado<strong>{money(register.shift.expected)}</strong></div>
      </section>
      {#key register.shift.shiftId}
        <Cart {scope} {locationName} admin={register.canExpense} {locked} {sell} bind:saleId />
      {/key}
      <div class="columns">
        {#if register.canExpense}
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
