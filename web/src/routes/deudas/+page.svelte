<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { cents, money } from '#lib/Cart.svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { deviceKey, options, selection } from '#lib/scope.ts';

  type Debt = {
    saleId: string; customerName: string | null; createdAt: string;
    due: number; credit: number; pending: number;
  };
  type Register = { shift: { shiftId: string } | null };
  const methods = { cash: 'Efectivo', qr: 'QR', transfer: 'Transferencia', card: 'Tarjeta' };
  type Method = keyof typeof methods;
  type Payment = {
    saleId: string;
    command: {
      operationId: string; deviceId: string; shiftId: string;
      payload: { amount: number; method: Method };
    };
  };
  const date = new Intl.DateTimeFormat('es-BO', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/La_Paz'
  });
  let locationName = $state('');
  let scope = options('', '');
  let accountId = '';
  let deviceId = '';
  let storageKey = '';
  let shiftId = $state('');
  let debts = $state<Debt[]>();
  let selected = $state('');
  let amount = $state('');
  let method = $state<Method>('cash');
  let verified = $state(false);
  let input = $state<HTMLInputElement>();
  let payment = $state<Payment>();
  let busy = $state(false);
  let online = $state(true);
  let error = $state('');
  let message = $state('');
  let value = $derived(cents(amount));
  let locked = $derived(!online || busy || !!payment);

  async function refresh() {
    debts = undefined;
    selected = shiftId = '';
    const [list, register] = await Promise.all([
      http<{ items: Debt[] }>('/debts', undefined, scope),
      deviceId ? http<Register>('/shifts/active/' + deviceId, undefined, scope) : null
    ]);
    shiftId = register?.shift?.shiftId ?? '';
    debts = list.items;
  }

  function saved(): Payment | undefined {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : undefined;
  }

  async function load() {
    busy = true;
    error = message = '';
    debts = undefined;
    try {
      const { userId } = await http<User>('/me');
      const { business, branch } = await selection(userId);
      if (!branch) {
        error = 'Selecciona una sucursal para consultar las deudas.';
        return;
      }
      accountId = userId;
      locationName = business.name + ' · ' + branch.name;
      scope = options(business.businessId, branch.branchId);
      const key = deviceKey(userId, business.businessId, branch.branchId);
      deviceId = localStorage.getItem(key) ?? '';
      storageKey = key + ':abono:' + deviceId;
      payment = saved();
      if (!payment) await refresh();
    } catch {
      error = 'No se pudieron consultar las deudas. Revisa tu sesión y la conexión.';
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    online = navigator.onLine;
    void load();
  });

  async function select(debt: Debt) {
    if (selected === debt.saleId) {
      selected = '';
      return;
    }
    selected = debt.saleId;
    method = 'cash';
    amount = message = error = '';
    verified = false;
    await tick();
    input?.focus();
  }

  function valid(debt: Debt) {
    return !locked && !!shiftId && Number.isSafeInteger(value) && value > 0 && value <= debt.due &&
      (method === 'cash' || verified);
  }

  async function submit(event: SubmitEvent, debt: Debt) {
    event.preventDefault();
    if (!valid(debt)) return;
    busy = true;
    // Keep a single unresolved command across tabs and reloads. Sending always requires a user action.
    try {
      const created = await navigator.locks.request(storageKey, () => {
        payment = saved();
        if (payment) return false;
        const next = { saleId: debt.saleId, command: {
          operationId: crypto.randomUUID(), deviceId, shiftId, payload: { amount: value, method }
        } };
        localStorage.setItem(storageKey, JSON.stringify(next));
        payment = next;
        return true;
      });
      if (created) await send();
    } catch {
      error = 'Revisa el almacenamiento de este equipo antes de registrar un abono.';
    } finally {
      busy = false;
    }
  }

  async function send() {
    if (!payment || !online) return;
    busy = true;
    error = message = '';
    const { saleId, command } = payment;
    try {
      // A new login rotates the CSRF token. Never replay under another account.
      const session = await http<User>('/me');
      if (session.userId !== accountId) throw new HttpError(403, 'wrong_account');
      await http('/debts/' + saleId + '/payments', command, scope);
      message = 'Abono registrado por ' + money(command.payload.amount) + '.';
    } catch (e) {
      if (!(e instanceof HttpError) || ![404, 409, 422].includes(e.status)) {
        error = e instanceof HttpError && [401, 403].includes(e.status)
          ? 'Recupera el acceso con la misma cuenta y reintenta.'
          : 'No pudimos confirmar el abono. Revisa la conexión y reintenta.';
        busy = false;
        return;
      }
      error = e.code === 'insufficient_due' ? 'El saldo cambió. Revisa el importe antes de abonar.'
        : 'Abono rechazado. Revisa el saldo, el importe y el turno de esta caja.';
    }
    try {
      await navigator.locks.request(storageKey, () => {
        if (saved()?.command.operationId === command.operationId) localStorage.removeItem(storageKey);
        payment = saved();
      });
      if (!payment) await refresh();
    } catch {
      error = 'No se pudo actualizar el saldo. Revisa la conexión.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window ononline={() => online = true} onoffline={() => online = false} />
<svelte:head><title>Deudas · Kantu</title></svelte:head>

<main class="settings">
  <header class="row">
    <h1>Deudas</h1>
    <a class="button secondary" href="/caja">Volver a caja</a>
  </header>
  <p><a href="/negocios">{locationName || 'Mis negocios'}</a> · {online ? 'En línea' : 'Sin conexión'}</p>
  {#if !online}<p role="status">Conéctate para consultar saldos y registrar abonos.</p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}

  {#if payment}
    <section class="panel fields">
      <h2>{busy ? 'Registrando abono…' : 'Abono sin confirmar'}</h2>
      <strong>{money(payment.command.payload.amount)} · {methods[payment.command.payload.method]}</strong>
      <p>Venta {payment.saleId}</p>
      {#if !busy}
        <p>Reintenta este mismo abono antes de cobrar de nuevo.</p>
        <div class="row">
          <a href="/cuenta" target="_blank" rel="noopener">Recuperar sesión</a>
          <button disabled={!online} onclick={send}>Reintentar</button>
        </div>
      {/if}
    </section>
  {:else}
    <section class="panel">
      <div class="row">
        <h2>Por cobrar</h2>
        <button class="secondary" disabled={locked} onclick={load}>Actualizar</button>
      </div>
      {#if !debts}
        {#if busy}<p>Consultando saldos…</p>{/if}
      {:else if !debts.length}
        <p>No hay deudas pendientes en esta sucursal.</p>
      {:else}
        {#if !shiftId}<p><a href="/caja">Abre un turno</a> en este equipo para registrar abonos.</p>{/if}
        {#each debts as debt (debt.saleId)}
          <article>
            <div class="row">
              <div>
                <h3>{debt.customerName ?? 'Sin identificar'}</h3>
                <small>{date.format(new Date(debt.createdAt))} · Venta {debt.saleId.slice(0, 8)}</small>
              </div>
              <strong>{money(debt.due)}</strong>
            </div>
            <div class="row">
              <div>
                {#if debt.pending}<p>Pendiente de verificar · {money(debt.pending)}</p>{/if}
                {#if debt.credit}<p>Fiado · {money(debt.credit)}</p>{/if}
              </div>
              {#if shiftId}
                <button class={{ secondary: selected === debt.saleId }} disabled={locked}
                  aria-expanded={selected === debt.saleId} onclick={() => select(debt)}>
                  {selected === debt.saleId ? 'Cancelar' : 'Abonar'}
                </button>
              {/if}
            </div>
            {#if selected === debt.saleId}
              <form onsubmit={event => submit(event, debt)}>
                {#if debt.pending && debt.credit}
                  <p>El abono cubre primero el pago pendiente y luego el fiado.</p>
                {/if}
                <div class="inputs">
                  <label>Importe del abono (Bs)
                    <input bind:this={input} bind:value={amount} oninput={() => verified = false}
                      placeholder="0,00" inputmode="decimal" required disabled={locked} />
                  </label>
                  <label>Medio de pago
                    <select bind:value={method} onchange={() => verified = false} disabled={locked}>
                      {#each Object.entries(methods) as [key, name]}<option value={key}>{name}</option>{/each}
                    </select>
                  </label>
                </div>
                {#if method !== 'cash'}
                  <label class="check"><input type="checkbox" bind:checked={verified} disabled={locked} />
                    Verifiqué el pago recibido
                  </label>
                {/if}
                <div class="row">
                  {#if amount && !(Number.isSafeInteger(value) && value > 0 && value <= debt.due)}
                    <p role="alert">Usa hasta dos decimales, entre Bs 0,01 y {money(debt.due)}.</p>
                  {:else}
                    <p>Saldo después del abono <b>{money(debt.due - (value || 0))}</b></p>
                  {/if}
                  <button disabled={!valid(debt)}>Registrar abono</button>
                </div>
              </form>
            {/if}
          </article>
        {/each}
      {/if}
    </section>
  {/if}
</main>

<style>
  main { max-width: 52rem; }
  .row, .check { display: flex; align-items: center; gap: .65rem; }
  .row { justify-content: space-between; flex-wrap: wrap; }
  header, section > .row { margin-bottom: .8rem; }
  section { margin-top: 1.3rem; border-top: .35rem solid var(--gold); }
  article { border-top: 1px solid var(--line); padding: 1.2rem 0; }
  article:last-child { padding-bottom: 0; }
  article > .row + .row { margin-top: .85rem; }
  h3 { margin: 0; font-size: 1.15rem; }
  strong { font-size: 1.5rem; }
  form { margin-top: 1rem; border-top: 1px dashed var(--field); padding-top: 1rem; }
  .inputs { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem; }
  .check input { width: 1.3rem; accent-color: var(--action); }
</style>
