<script lang="ts">
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';

  type Scope = { businessId: string; branchId: string };
  type Business = Scope & { name: string };
  type Branch = { branchId: string; name: string };
  let businesses = $state<Business[]>([]);
  let branches = $state<Branch[]>([]);
  let businessId = $state('');
  let branchId = $state('');
  let name = $state('');
  let branchName = $state('');
  let newBranch = $state('');
  let busy = $state(true);
  let error = $state('');
  let user = $state<User>();
  const options = (businessId: string, branchId: string) => ({
    headers: { 'X-Business-Id': businessId, 'X-Branch-Id': branchId }
  });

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
    branchId = id;
    sessionStorage.setItem('scope:' + user!.userId, JSON.stringify({ businessId, branchId }));
  }

  async function selectBusiness(id: string, preferred?: string) {
    const business = businesses.find(item => item.businessId === id)!;
    const result = await http<{ items: Branch[] }>('/branches', undefined, options(id, business.branchId));
    businessId = id;
    branches = result.items;
    selectBranch(branches.find(item => item.branchId === preferred)?.branchId ?? business.branchId);
    newBranch = '';
  }

  onMount(() => {
    void run(async () => {
      const account = await http<User>('/me');
      businesses = (await http<{ items: Business[] }>('/businesses')).items;
      user = account;
      const saved: Scope = JSON.parse(sessionStorage.getItem('scope:' + account.userId) ?? '{}');
      const selected = businesses.find(item => item.businessId === saved.businessId) ?? businesses[0];
      if (selected) await selectBusiness(selected.businessId, saved.branchId);
    });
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
<main>
  <article aria-busy={busy}>
    <header><strong>Kantu</strong><a href="/cuenta">Mi cuenta</a></header>
    <h1>Mis negocios</h1>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if user}
      {#if businesses.length}
        <section>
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
      <form onsubmit={e => { e.preventDefault(); void run(createBusiness); }}>
        <h2>Nuevo negocio</h2>
        <label>Nombre del negocio<input disabled={busy} required maxlength="120" bind:value={name} /></label>
        <label>Primera sucursal<input disabled={busy} required maxlength="120" bind:value={branchName} /></label>
        <button disabled={busy}>Crear negocio</button>
      </form>
    {:else if busy}<p role="status">Cargando negocios…</p>{/if}
  </article>
</main>

<style>
  :global(body) { margin:0 }
  main { --ink:#07574b; --paper:#fffdf6; color:var(--ink); background:#fff7df;
    font:1rem/1.5 system-ui,sans-serif; min-height:100svh; display:flow-root }
  article { width:min(92vw,32rem); margin:2rem auto; }
  header { display:flex; align-items:center; justify-content:space-between; }
  strong,h1,h2 { font-family:'URW Bookman',Georgia,serif; letter-spacing:-.03em; }
  strong { font-size:1.6rem; }
  a { color:inherit; }
  h2 { margin:0; }
  section,form { display:grid; gap:1rem; }
  article > form,section { border-radius:1.5rem; padding:1.5rem; background:var(--paper);
    margin-bottom:1.5rem; box-shadow:0 12px 45px #07574b12; }
  label { display:grid; gap:.4rem; font-weight:600; min-width:0; }
  input,select,button { min-height:46px; width:100%; box-sizing:border-box; font:inherit;
    padding:.6rem; border-radius:.8rem; background:var(--paper); color:inherit; border:1px solid #72958a; }
  button { background:#07574b; color:#fff7df; cursor:pointer; font-weight:650; }
  button:hover { background:#078069; }
  :disabled { opacity:.7; cursor:wait; }
  :focus-visible { outline:3px solid #e79908; outline-offset:3px; }
  [role=alert] { border-left:4px solid #ce2147; padding:.6rem; }
  @media (prefers-color-scheme:dark) {
    main { --paper:#112f2b; --ink:#fff7df; background:#091f1b; color-scheme:dark; }
  }
</style>
