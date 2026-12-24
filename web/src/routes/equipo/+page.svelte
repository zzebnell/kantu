<script lang="ts">
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { selection, options } from '#lib/scope.ts';

  type Member = User & { role: string; branchIds: string[] };
  let active = $state<Awaited<ReturnType<typeof selection>>>();
  let members = $state<Member[]>([]);
  let memberId = $state('');
  let email = $state('');
  let token = $state('');
  let role = $state('cashier');
  let ids = $state<string[]>([]);
  let busy = $state(true);
  let error = $state('');
  let message = $state('');
  let user = $state<User>();
  let scope = $derived(active?.branch && options(active.business.businessId, active.branch.branchId));

  function choose(id: string) {
    const member = members.find(m => m.userId === id);
    memberId = id;
    role = member?.role ?? 'cashier';
    ids = member ? [...member.branchIds] : active?.branch ? [active.branch.branchId] : [];
    email = '';
    error = message = '';
  }

  async function load() {
    members = [];
    user = await http<User>('/me');
    active = await selection(user.userId);
    if (scope) {
      try {
        members = (await http<{ items: Member[] }>('/members', undefined, scope)).items;
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 403)) throw e;
      }
    }
    choose('');
  }

  async function run(action: () => Promise<void>) {
    busy = true;
    error = message = '';
    try {
      await action();
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        user = undefined;
        error = 'Inicia sesión con tu correo verificado.';
      } else if (e instanceof HttpError && e.code === 'last_owner') {
        error = 'Asigna otro propietario antes de cambiar este rol.';
      } else if (e instanceof HttpError && e.status === 409) {
        error = 'Hay un conflicto. Revisa si la cuenta ya pertenece al equipo o si la invitación sigue vigente.';
      } else {
        error = 'No se pudo completar la operación. Revisa los datos y vuelve a intentarlo.';
      }
    } finally {
      busy = false;
    }
  }

  async function accept() {
    await http('/invites/accept', { token: token.trim() });
    token = '';
    await load();
    message = 'Invitación aceptada. Puedes elegir el negocio en Mis negocios.';
  }

  async function save() {
    const branchIds = role === 'owner' ? active!.branches.map(b => b.branchId) : ids;
    if (!branchIds.length && !memberId) {
      error = 'Selecciona al menos una sucursal.';
      return;
    }
    if (!branchIds.length && !confirm('¿Quitar todo el acceso de esta persona al negocio?')) return;
    if (memberId) {
      await http('/members/' + memberId, { role, branchIds }, { ...scope, method: 'PATCH' });
      await load();
      message = 'Permisos guardados.';
    } else {
      await http('/invites', { email, role, branchIds }, scope);
      choose('');
      message = 'Invitación enviada. El código vence en 30 minutos.';
    }
  }

  onMount(() => { void run(load); });
</script>

<svelte:head><title>Equipo · Kantu</title></svelte:head>
<main>
  <article aria-busy={busy}>
    <header><strong>Kantu</strong><a href="/negocios">Mis negocios</a><a href="/cuenta">Mi cuenta</a></header>
    <h1>Equipo</h1>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if message}<p role="status">{message}</p>{/if}
    {#if user}
      {#if active?.branch}
        <p>{active.business.name} · {active.branch.name}</p>
      {/if}
      {#if members.length}
        <form onsubmit={e => { e.preventDefault(); void run(save); }}>
          <h2>Accesos</h2>
          <label>Integrante
            <select disabled={busy} value={memberId} onchange={e => choose(e.currentTarget.value)}>
              <option value="">Nueva invitación</option>
              {#each members as m}<option value={m.userId}>{m.email}</option>{/each}
            </select>
          </label>
          {#if !memberId}
            <label>Correo de la persona invitada<input type="email" required disabled={busy} bind:value={email} /></label>
          {/if}
          <label>Rol
            <select disabled={busy} bind:value={role}>
              <option value="cashier">Cajero</option>
              <option value="admin">Administrador</option>
              <option value="owner">Propietario</option>
            </select>
          </label>
          {#if role === 'owner'}
            <p>El propietario gestiona el equipo y tiene acceso a todas las sucursales.</p>
          {:else}
            <fieldset disabled={busy}>
              <legend>Sucursales permitidas</legend>
              {#if memberId}<small>Desmarca todas para quitar el acceso al negocio.</small>{/if}
              {#each active?.branches ?? [] as branch}
                <label><input type="checkbox" value={branch.branchId} bind:group={ids} />{branch.name}</label>
              {/each}
            </fieldset>
          {/if}
          <button disabled={busy}>{memberId ? 'Guardar permisos' : 'Enviar invitación'}</button>
        </form>
      {:else if active?.branch && !busy}
        <p>Solo los propietarios pueden gestionar los accesos.</p>
      {/if}
      <form onsubmit={e => { e.preventDefault(); void run(accept); }}>
        <h2>Unirme a un negocio</h2>
        <label>Código recibido en {user.email}<input required disabled={busy} bind:value={token} /></label>
        <button disabled={busy}>Aceptar invitación</button>
      </form>
    {:else if busy}<p role="status">Cargando equipo…</p>{/if}
  </article>
</main>
<style>
  fieldset { min-width:0; border:1px solid #72958a; border-radius:.8rem }
  fieldset label { display:flex; align-items:center; min-height:44px }
  input[type=checkbox] { width:1.3rem; min-height:1.3rem; accent-color:#07574b }
  article { overflow-wrap:anywhere }
  :global(body) { margin:0 }
  main { --ink:#07574b; --paper:#fffdf6; color:var(--ink); background:#fff7df;
    font:1rem/1.5 system-ui,sans-serif; min-height:100svh; display:flow-root }
  article { width:min(92vw,32rem); margin:2rem auto; }
  header { display:flex; align-items:center; justify-content:space-between; }
  strong,h1,h2 { font-family:'URW Bookman',Georgia,serif; letter-spacing:-.03em; }
  strong { font-size:1.6rem; }
  a { color:inherit; }
  h2 { margin:0; }
  form { display:grid; gap:1rem; }
  article > form { border-radius:1.5rem; padding:1.5rem; background:var(--paper);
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
