<script lang="ts">
  import { http, HttpError } from '#lib/http.ts';

  type Preview = { errors: { row: number; code: string }[]; validCount: number };
  let { scope, onClose, onImported }: {
    scope: RequestInit;
    onClose: () => void;
    onImported: (count: number) => Promise<void>;
  } = $props();

  const rowMessages: Record<string, string> = {
    invalid_row: 'Revisa las comillas y la cantidad de columnas.',
    invalid_price: 'El precio debe ser un importe en Bs con hasta dos decimales.',
    invalid_cost: 'El costo debe ser un importe en Bs con hasta dos decimales.',
    invalid_product: 'Revisa nombre, categoría, SKU y código de barras. Cada valor puede tener hasta 120 caracteres.',
    duplicate_sku: 'Este SKU se repite en el archivo.',
    existing_sku: 'Este SKU ya existe en el negocio.'
  };

  let file = $state<File>();
  let reviewed = $state<File>();
  let result = $state<Preview>();
  let busy = $state(false);
  let error = $state('');

  function choose(event: Event & { currentTarget: HTMLInputElement }) {
    if (busy) return;
    file = event.currentTarget.files?.[0];
    reviewed = result = undefined;
    error = '';
  }

  async function send(commit = false) {
    const current = file;
    if (busy || !current || (commit && (reviewed !== current || !result?.validCount || result.errors.length))) return;
    busy = true;
    error = '';
    reviewed = result = undefined;
    try {
      const form = new FormData();
      form.append('file', current);
      if (commit) {
        const { created } = await http<{ created: number }>('/imports/commit', form, scope);
        await onImported(created);
      } else {
        result = await http<Preview>('/imports/preview', form, scope);
        reviewed = current;
      }
    } catch (failure) {
      if (failure instanceof HttpError && [401, 403].includes(failure.status)) {
        error = 'Revisa tu sesión y el acceso al negocio.';
      } else if (failure instanceof HttpError && failure.code === 'csv_upload_timeout') {
        error = 'La carga tardó demasiado. Revisa tu conexión e intenta nuevamente.';
      } else if (failure instanceof HttpError && failure.code === 'invalid_csv_headers') {
        error = 'Revisa que la primera fila tenga las columnas indicadas, sin repetirlas.';
      } else if (failure instanceof HttpError && (failure.code === 'invalid_csv_rows' || failure.status === 409)) {
        error = 'Vuelve a revisar el archivo para ver los errores actuales.';
      } else if (failure instanceof HttpError && failure.status === 422) {
        error = 'Elige un CSV con al menos un producto, hasta 10.000 filas y 2 MiB.';
      } else {
        error = 'No se pudo completar la solicitud. Revisa el archivo antes de volver a confirmar.';
      }
    } finally {
      busy = false;
    }
  }
</script>

<section class="panel" aria-labelledby="import-title">
  <h2 id="import-title">Importar catálogo</h2>
  <p>Guarda el archivo como CSV UTF-8 separado por comas. Incluye <strong>Nombre, Categoría, SKU, Precio y Costo</strong> en la primera fila. Puedes añadir <strong>Código de barras</strong>.</p>
  <p>Cada fila crea un producto para Caja. Escribe los importes en Bs con hasta dos decimales y pon entre comillas los valores con coma.</p>
  <pre aria-label="Ejemplo de archivo CSV">Nombre,Categoría,SKU,Precio,Costo,Código de barras
"Piña, mediana",Frutas,PINA-M,"12,30",8.50,00123</pre>
  <label>Archivo CSV
    <input type="file" accept=".csv,text/csv" onchange={choose} disabled={busy} />
  </label>
  <div class="actions">
    <button type="button" onclick={() => send()} disabled={busy || !file}>Revisar archivo</button>
    <button type="button" onclick={() => send(true)} disabled={busy || !result?.validCount || !!result.errors.length}>Confirmar importación</button>
    <button type="button" class="secondary" onclick={onClose} disabled={busy}>Cerrar</button>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  <div role="status">
    {#if busy}
      <p>Procesando archivo…</p>
    {:else if result}
      <p>{result.validCount} {result.validCount === 1 ? 'fila válida' : 'filas válidas'}{result.errors.length ? '. Corrige las filas indicadas antes de importar.' : '.'}</p>
    {/if}
  </div>
  {#if result?.errors.length}
    <ul aria-label="Errores del archivo">
      {#each result.errors as issue}
        <li><strong>Fila {issue.row}.</strong> {rowMessages[issue.code] ?? 'Revisa los datos de esta fila.'}</li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  section { margin-top: 1.25rem; min-width: 0; }
  p { max-width: 66ch; }
  pre { overflow-x: auto; padding: .75rem; border: 1px solid var(--line); border-radius: .75rem; background: var(--paper); }
  input { width: 100%; min-width: 0; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
  .actions, [role] p, ul { margin-top: 1rem; }
  ul { padding-inline-start: 1.25rem; max-height: 16rem; overflow: auto; }
  li + li { margin-top: .4rem; }
</style>
