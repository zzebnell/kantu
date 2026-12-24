<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { options, selection } from '#lib/scope.ts';

  type Kind = 'customer' | 'supplier';
  type Contact = { contactId: string; name: string; phone: string | null };
  type Directory = { items: Contact[]; canEdit: boolean };

  const controller = new AbortController();
  let active = $state<Awaited<ReturnType<typeof selection>>>();
  let scope = $derived(active?.branch && options(active.business.businessId, active.branch.branchId));
  let directory = $state<Directory>();
  let kind = $state<Kind>('customer');
  let label = $derived(kind === 'customer' ? 'cliente' : 'proveedor');
  let selected = $state<Contact>();
  let editing = $state(false);
  let name = $state('');
  let phone = $state('');
  let firstField = $state<HTMLInputElement>();
  let busy = $state(false);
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
        directory = undefined;
        editing = false;
        error = 'Revisa tu sesión y el acceso al negocio.';
      } else if (e instanceof HttpError && e.status === 422) {
        error = 'Revisa el nombre y el teléfono.';
      } else {
        error = 'No se pudo completar la operación. Intenta nuevamente.';
      }
    } finally { busy = false; }
  }

  async function load(next: Kind) {
    if (!scope) return;
    directory = await http<Directory>('/contacts?kind=' + next, undefined,
      { ...scope, signal: controller.signal });
    kind = next;
  }

  onMount(() => {
    const { signal } = controller;
    run(async () => {
      const user = await http<User>('/me', undefined, { signal });
      active = await selection(user.userId, signal);
      await load('customer');
    });
    return () => controller.abort();
  });

  async function edit(item?: Contact) {
    selected = item;
    name = item?.name ?? '';
    phone = item?.phone ?? '';
    editing = true;
    error = message = '';
    await tick();
    firstField?.focus();
  }

  function save(item?: Contact, archive = false) {
    if (archive && !confirm('¿Archivar a ' + item?.name + '? Se conservará el historial.')) return;
    run(async () => {
      if (!scope) return;
      if (item) {
        await http('/contacts/' + item.contactId, archive ? { archived: true } : { name, phone },
          { ...scope, method: 'PATCH' });
      } else {
        await http('/contacts', { kind, name, phone }, scope);
      }
      editing = false;
      directory = undefined;
      message = archive ? 'Contacto archivado.' : 'Contacto guardado.';
      await load(kind);
    });
  }
</script>

<svelte:head><title>Contactos · Kantu</title></svelte:head>

<main class="settings">
  <h1>Contactos</h1>
  {#if active?.branch}
    <p>{active.business.name} · {active.branch.name}</p>
  {:else if active}
    <p><a href="/negocios">Selecciona un negocio</a> para gestionar contactos.</p>
  {/if}
  {#if error}<p role="alert">{error} <a href="/negocios">Mis negocios</a></p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if editing}
    <form class="panel" onsubmit={event => { event.preventDefault(); save(selected); }}>
      <h2>{selected ? 'Editar' : 'Nuevo'} {label}</h2>
      <label>Nombre<input bind:this={firstField} bind:value={name} disabled={busy} maxlength="120" required /></label>
      <label>Teléfono opcional<input type="tel" bind:value={phone} disabled={busy} maxlength="40" /></label>
      <div class="actions">
        <button disabled={busy || !name.trim()}>Guardar</button>
        <button disabled={busy} class="secondary" type="button" onclick={() => { editing = false; error = ''; }}>Cancelar</button>
      </div>
    </form>
  {:else if directory}
    <section class="panel">
      <header>
        {#if directory.canEdit}
          <div class="actions">
            <button disabled={busy} class={{ secondary: kind !== 'customer' }} aria-pressed={kind === 'customer'}
              onclick={() => run(() => load('customer'))}>Clientes</button>
            <button disabled={busy} class={{ secondary: kind !== 'supplier' }} aria-pressed={kind === 'supplier'}
              onclick={() => run(() => load('supplier'))}>Proveedores</button>
          </div>
        {:else}
          <h2>Clientes</h2>
        {/if}
        <button disabled={busy} onclick={() => edit()}>Nuevo {label}</button>
      </header>
      {#each directory.items as item (item.contactId)}
        <article>
          <div><strong>{item.name}</strong><p>{item.phone ?? 'Sin teléfono'}</p></div>
          {#if directory.canEdit}
            <div class="actions">
              <button disabled={busy} class="secondary" onclick={() => edit(item)}>Editar</button>
              <button disabled={busy} class="secondary" onclick={() => save(item, true)}>Archivar</button>
            </div>
          {/if}
        </article>
      {:else}
        <p>{kind === 'customer' ? 'Aún no hay clientes.' : 'Aún no hay proveedores.'}</p>
      {/each}
    </section>
  {:else if busy}
    <p role="status">Cargando contactos…</p>
  {/if}
</main>

<style>
  .panel { margin-top: 1.5rem; }
  form { max-width: 30rem; }
  .actions, article, header { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
  header, article { justify-content: space-between; }
  header { padding-bottom: 1.25rem; }
  article { padding: 1rem 0; border-top: 1px solid var(--line); }
  article:last-child { padding-bottom: 0; }
  article p { color: var(--muted); }
</style>
