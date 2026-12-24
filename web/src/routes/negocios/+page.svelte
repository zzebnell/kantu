<script lang="ts">
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';

  import { selection, options, remember, type Scope, type Business, type Branch } from '#lib/scope.ts';
  let businesses = $state<Business[]>([]);
  let branches = $state<Branch[]>([]);
  let businessId = $state('');
  let branchId = $state('');
  let name = $state('');
  let branchName = $state('');
  let newBranch = $state('');
  const controller = new AbortController();
  let busy = $state(true);
  let error = $state('');
  let user = $state<User>();
  async function run(action: () => Promise<void>) {
    busy = true;
    error = '';
    try {
      await action();
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        user = undefined;
        error = 'Inicia sesión para ver tus negocios.';
      } else {
        error = e instanceof HttpError && e.status === 422
          ? 'Escribe un nombre válido de hasta 120 caracteres.'
          : 'No se pudo completar la operación. Recarga la página para consultar los cambios.';
      }
    } finally {
      busy = false;
    }
  }

  function selectBranch(id: string) {
    if (controller.signal.aborted) return;
    branchId = id;
    remember(user!.userId, { businessId, branchId });
  }

  async function selectBusiness(id: string, preferred?: string) {
    const business = businesses.find(item => item.businessId === id)!;
    const result = await http<{ items: Branch[] }>('/branches', undefined, {
      ...options(id, business.branchId), signal: controller.signal
    });
    businessId = id;
    branches = result.items;
    selectBranch(branches.find(item => item.branchId === preferred)?.branchId ?? business.branchId);
    newBranch = '';
  }

  onMount(() => {
    void run(async () => {
      const account = await http<User>('/me', undefined, { signal: controller.signal });
      const active = await selection(account.userId, controller.signal);
      user = account;
      businesses = active.businesses;
      branches = active.branches;
      businessId = active.business?.businessId ?? '';
      branchId = active.branch?.branchId ?? '';
    });
    return () => controller.abort();
  });

  async function createBusiness() {
    const submitted = { name: name.trim(), branchName: branchName.trim() };
    const scope = await http<Scope>('/businesses', submitted);
    businesses.push({ ...scope, name: submitted.name });
    name = branchName = '';
    await selectBusiness(scope.businessId);
  }

  async function createBranch() {
    const submitted = { name: newBranch.trim() };
    const created = await http<{ branchId: string }>('/branches', submitted, options(businessId, branchId));
    branches.push({ ...created, ...submitted });
    selectBranch(created.branchId);
    newBranch = '';
  }
</script>

<svelte:head><title>Mis negocios · Kantu</title></svelte:head>
<main class="settings">
  <article aria-busy={busy}>
    <h1>Mis negocios</h1>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if user}
      <div class="columns">
        {#if businesses.length}
          <section class="panel fields">
            <h2>Negocio y sucursal</h2>
            <label>Negocio activo
              <select value={businessId} disabled={busy} onchange={e => {
                const id = e.currentTarget.value;
                e.currentTarget.value = businessId;
                void run(() => selectBusiness(id));
              }}>
                {#each businesses as item}<option value={item.businessId}>{item.name}</option>{/each}
              </select>
            </label>
            {#if branches.length}
              <label>Sucursal activa
                <select value={branchId} disabled={busy} onchange={e => selectBranch(e.currentTarget.value)}>
                  {#each branches as item}<option value={item.branchId}>{item.name}</option>{/each}
                </select>
              </label>
              <form onsubmit={e => { e.preventDefault(); void run(createBranch); }}>
                <label>Nueva sucursal<input disabled={busy} required maxlength="120" bind:value={newBranch} /></label>
                <button disabled={busy}>Crear sucursal</button>
              </form>
            {/if}
          </section>
        {/if}
        <form class="panel" onsubmit={e => { e.preventDefault(); void run(createBusiness); }}>
          <h2>Nuevo negocio</h2>
          <label>Nombre del negocio<input disabled={busy} required maxlength="120" bind:value={name} /></label>
          <label>Primera sucursal<input disabled={busy} required maxlength="120" bind:value={branchName} /></label>
          <button disabled={busy}>Crear negocio</button>
        </form>
      </div>
    {:else if busy}<p role="status">Cargando negocios…</p>{/if}
  </article>
</main>
