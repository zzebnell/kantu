<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Import from '#lib/Import.svelte';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { options, selection } from '#lib/scope.ts';

  type Item = {
    name: string; category: string; photoId?: string; productId: string; variantId: string;
    sku: string; barcode?: string; price: number; cost?: number; channels: string[];
  };
  type Results = { items: Item[]; next?: string; canEdit: boolean };
  let active = $state<Awaited<ReturnType<typeof selection>>>();
  let scope = $derived(active?.branch && options(active.business.businessId, active.branch.branchId));
  let items = $state<Item[]>([]);
  let next = $state<string>();
  let canEdit = $state(false);
  let busy = $state(false);
  let error = $state('');
  let message = $state('');
  let query = $state('');
  let filter = $state('');
  let editing = $state(false);
  let importing = $state(false);
  let importButton = $state<HTMLButtonElement>();
  let selected = $state<Item>();
  let name = $state('');
  let category = $state('');
  let files = $state<FileList>();
  let firstField = $state<HTMLInputElement>();
  const controller = new AbortController();
  const money = (n: number) => String(n).padStart(3, '0').replace(/(..)$/, ',$1');
  const cents = (s: string) => {
    const [whole, decimal = ''] = s.split(/[,.]/);
    return Number(whole + decimal.padEnd(2, '0'));
  };
  function draft(item?: Item) {
    return {
      variantId: item?.variantId, sku: item?.sku ?? '', barcode: item?.barcode ?? '',
      price: item ? money(item.price) : '', cost: item ? money(item.cost!) : '',
      pos: item?.channels.includes('pos') ?? true, web: item?.channels.includes('web') ?? false
    };
  }
  let variants = $state([draft()]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = message = '';
    try {
      await action();
    } catch (e) {
      if (e instanceof HttpError && [401, 403].includes(e.status)) {
        canEdit = editing = false;
        items = [];
        error = 'Revisa tu sesión y el acceso al negocio.';
      } else if (e instanceof HttpError && e.status === 409) {
        error = 'Ese SKU ya está registrado en este negocio.';
      } else if (e instanceof HttpError && e.status === 422) {
        error = 'Revisa los datos y el formato de la foto.';
      } else error = 'No se pudo completar la operación. Intenta nuevamente.';
    } finally { busy = false; }
  }

  async function search(cursor = '') {
    if (!scope) return;
    const params = new URLSearchParams({ q: filter, cursor });
    const data = await http<Results>('/variants?' + params, undefined, { ...scope, signal: controller.signal });
    items = cursor && data.canEdit === canEdit ? [...items, ...data.items] : data.items;
    next = data.next;
    canEdit = data.canEdit;
  }

  onMount(() => {
    run(async () => {
      const user = await http<User>('/me', undefined, { signal: controller.signal });
      active = await selection(user.userId, controller.signal);
      await search();
    });
    return () => controller.abort();
  });

  function thumbnail(node: HTMLImageElement, id: string) {
    const abort = new AbortController();
    let url = '';
    fetch('/api/v1/media/' + id, { ...scope, signal: abort.signal })
      .then(response => response.ok ? response.blob() : undefined)
      .then(blob => {
        if (blob && !abort.signal.aborted) node.src = url = URL.createObjectURL(blob);
      }).catch(() => {});
    return () => { abort.abort(); URL.revokeObjectURL(url); };
  }

  async function start(item?: Item) {
    error = message = '';
    selected = item;
    editing = true;
    name = item?.name ?? '';
    category = item?.category ?? '';
    variants = [draft(item)];
    files = undefined;
    await tick();
    firstField?.focus();
  }

  async function closeImport() {
    importing = false;
    await tick();
    importButton?.focus();
  }

  async function imported(count: number) {
    importing = false;
    query = filter = '';
    items = [];
    await run(async () => {
      message = count === 1 ? 'Se importó 1 producto.' : `Se importaron ${count} productos.`;
      await search();
    });
    importButton?.focus();
  }

  async function save(archive = false) {
    if (!scope) return;
    const data = archive ? { archived: true } : {
      name, category,
      variants: variants.map(v => ({
        variantId: v.variantId, sku: v.sku, barcode: v.barcode.trim() || undefined,
        price: cents(v.price), cost: cents(v.cost),
        channels: [...(v.pos ? ['pos'] : []), ...(v.web ? ['web'] : [])]
      }))
    };
    let photoId: string | undefined;
    if (!archive && files?.length) {
      const form = new FormData();
      form.append('file', files[0]);
      photoId = (await http<{ photoId: string }>('/media', form, scope)).photoId;
    }
    const payload = { ...data, photoId };
    if (selected) await http('/products/' + selected.productId, payload, { ...scope, method: 'PATCH' });
    else await http('/products', payload, scope);
    editing = false;
    message = archive ? 'Producto archivado.' : 'Producto guardado.';
    query = filter = '';
    items = [];
    await search();
  }
</script>

<svelte:head><title>Productos · Kantu</title></svelte:head>
<main>
  <header>
    <div>
      {#if active?.branch}<p>{active.business.name} · {active.branch.name}</p>{/if}
      <h1>{editing ? selected ? 'Editar producto' : 'Nuevo producto' : 'Productos'}</h1>
    </div>
    {#if canEdit && !editing && !importing}
      <div class="row">
        <button class="secondary" bind:this={importButton} disabled={busy} onclick={() => { importing = true; error = message = ''; }}>Importar CSV</button>
        <button disabled={busy} onclick={() => start()}>Nuevo producto</button>
      </div>
    {/if}
  </header>
  {#if error}<p role="alert">{error} <a href="/cuenta">Mi cuenta</a></p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if importing && scope && canEdit}
    <Import {scope} onClose={closeImport} onImported={imported} />
  {:else if editing}
    <form class="panel" onsubmit={e => { e.preventDefault(); run(() => save()); }}>
      <div class="pair">
        <label>Nombre<input disabled={busy} bind:this={firstField} required maxlength="120" bind:value={name} /></label>
        <label>Categoría<input disabled={busy} required maxlength="120" bind:value={category} /></label>
      </div>
      <label>Foto opcional · PNG o JPEG hasta 2 MiB
        <input disabled={busy} type="file" accept="image/png,image/jpeg" bind:files />
      </label>
      {#each variants as v, i}
        <fieldset disabled={busy}>
          <legend>{selected ? 'Variante ' + selected.sku : 'Variante ' + (i + 1)}</legend>
          <div class="pair">
            <label>SKU<input required maxlength="120" bind:value={v.sku} /></label>
            <label>Código de barras<input maxlength="120" bind:value={v.barcode} /></label>
            <label>Precio (Bs)<input required inputmode="decimal" pattern={"[0-9]+([.,][0-9]{1,2})?"} bind:value={v.price} /></label>
            <label>Costo (Bs)<input required inputmode="decimal" pattern={"[0-9]+([.,][0-9]{1,2})?"} bind:value={v.cost} /></label>
          </div>
          <div class="row">
            <label><input type="checkbox" bind:checked={v.pos} />Caja</label>
            <label><input type="checkbox" bind:checked={v.web} />Tienda web</label>
            {#if i}<button type="button" class="secondary" onclick={() => variants.splice(i, 1)}>Quitar</button>{/if}
          </div>
        </fieldset>
      {/each}
      {#if !selected}<button disabled={busy} type="button" class="secondary" onclick={() => variants.push(draft())}>Añadir variante</button>{/if}
      <div class="row">
        <button disabled={busy}>Guardar</button>
        <button disabled={busy} type="button" class="secondary" onclick={() => editing = false}>Cancelar</button>
        {#if selected}
          <button type="button" class="archive" disabled={busy} onclick={() => {
            if (confirm('¿Archivar el producto y todas sus variantes?')) run(() => save(true));
          }}>Archivar producto</button>
        {/if}
      </div>
    </form>
  {:else if scope}
    <section class="panel" aria-label="Catálogo">
      <form class="row" onsubmit={e => { e.preventDefault(); run(() => { filter = query; return search(); }); }}>
        <input type="search" aria-label="Buscar productos" placeholder="Nombre, categoría, SKU o código" bind:value={query} />
        <button disabled={busy}>Buscar</button>
      </form>
      {#each items as item (item.variantId)}
        <article>
          {#if item.photoId}
            {#key item.photoId}<img alt="" {@attach node => thumbnail(node, item.photoId!)} />{/key}
          {:else}
            <span aria-hidden="true">{item.name.slice(0, 1)}</span>
          {/if}
          <div>
            <h2>{item.name}</h2>
            <p>{item.category} · {item.sku}</p>
            <small>{item.channels.map(c => c === 'pos' ? 'Caja' : 'Tienda web').join(' · ') || 'Sin canales'}</small>
          </div>
          <strong>Bs {money(item.price)}</strong>
          {#if canEdit}<button class="secondary" disabled={busy} onclick={() => start(item)}>Editar</button>{/if}
        </article>
      {:else}
        {#if !busy && !error}<p>{filter ? 'No encontramos coincidencias.' : 'Aún no hay productos en este negocio.'}</p>{/if}
      {/each}
      {#if next}<button disabled={busy} class="secondary" onclick={() => run(() => search(next))}>Ver más</button>{/if}
    </section>
  {:else if !busy && !error}<a href="/negocios">Selecciona un negocio para ver sus productos.</a>{/if}
  {#if busy}<p>Procesando…</p>{/if}
</main>

<style>
  header, .row, .row label { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; }
  header { justify-content: space-between; }
  .panel, [role], section > p { margin-top: 1.25rem; }
  .row input[type=search] { flex: 1; }
  fieldset { min-width: 0; border: 1px solid var(--line); border-radius: 1rem; padding: 1rem; margin: 0; }
  legend { color: var(--accent); font-weight: 700; }
  .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
  .row label { gap: .45rem; min-height: 44px; }
  input[type=checkbox] { width: 1.2rem; min-height: 1.2rem; accent-color: var(--action); }
  .archive { background: var(--paper); color: var(--accent); }
  article { display: grid; align-items: center; grid-template-columns: auto 1fr auto auto; gap: 1rem; border-top: 1px solid var(--line); padding-top: 1rem; margin-top: 1rem; }
  img, span { width: 3rem; height: 3rem; border-radius: 1rem; object-fit: cover; }
  span { display: grid; place-items: center; background: var(--tint); font: bold 1.5rem var(--display); }
  @media (max-width: 38rem) {
    article { grid-template-columns: auto minmax(0,1fr) auto; gap: .6rem; }
    strong { grid-column: 2; }
    article button { grid-column: 3; grid-row: 1 / 3; }
    .pair { grid-template-columns: minmax(0,1fr); }
    .row { gap: .5rem; }
  }
</style>
