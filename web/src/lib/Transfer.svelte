<script lang="ts">
  import type { Branch } from '#lib/scope.ts';

  let { branches, toBranchId = $bindable(), qty = $bindable(), busy, retry }: {
    branches: Branch[]; toBranchId: string; qty: string; busy: boolean; retry: boolean;
  } = $props();
  let online = $state(true);
</script>

<svelte:window bind:online />
{#if branches.length}
  <label>Destino
    <select required disabled={busy || retry} bind:value={toBranchId}>
      <option value="">Selecciona una sucursal</option>
      {#each branches as branch}
        <option value={branch.branchId}>{branch.name}</option>
      {/each}
    </select>
  </label>
  <label>Cantidad
    <input required disabled={busy || retry} inputmode="decimal"
      pattern={'[0-9]{1,15}([.,][0-9]{1,3})?'} bind:value={qty} />
  </label>
  <small>Hasta 3 decimales. El traspaso requiere conexión.</small>
  {#if !online}<p role="alert">Sin conexión. Vuelve a conectarte para continuar.</p>{/if}
  <button disabled={busy || !online}>{retry ? 'Reintentar' : 'Registrar'} traspaso</button>
{:else}
  <p>Necesitas acceso a otra sucursal para hacer un traspaso.</p>
{/if}
