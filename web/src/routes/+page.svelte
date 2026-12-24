<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { http, HttpError, type User } from '#lib/http.ts';
  import { selection } from '#lib/scope.ts';

  let active = $state<Awaited<ReturnType<typeof selection>>>();
  let failed = $state(false);
  const today = new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz', day: 'numeric', month: 'long', year: 'numeric'
  });

  onMount(() => {
    const controller = new AbortController();
    async function openPanel() {
      try {
        const account = await http<User>('/me', undefined, { signal: controller.signal });
        active = await selection(account.userId, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof HttpError && error.status === 401) {
          await goto('/cuenta', { replace: true });
        } else {
          failed = true;
        }
      }
    }
    void openPanel();
    return () => controller.abort();
  });
</script>

<svelte:head><title>Panel · Kantu</title></svelte:head>
<main>
  {#if failed}
    <section class="panel fields">
      <h1>No se pudo abrir el panel</h1>
      <p role="alert">Revisa tu conexión o selecciona otra sucursal en Mis negocios.</p>
      <a href="/" data-sveltekit-reload>Volver a intentar</a>
    </section>
  {:else if !active}
    <p role="status">Cargando panel…</p>
  {:else if !active.branch}
    <section class="panel fields welcome">
      <h1>Tu primer negocio</h1>
      <p>Crea un negocio con su primera sucursal o usa el código de invitación de tu equipo.</p>
      <a class="button" href="/negocios">Crear negocio</a>
      <a class="button secondary" href="/equipo">Aceptar invitación</a>
    </section>
  {:else}
    <header>
      <h1>Resumen de ventas</h1>
      <p>
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24">
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4m10-4v4M3 10h18" />
        </svg>
        {today.format()}
      </p>
    </header>
    <div class="columns">
      <section class="panel empty">
        <svg class="shop" aria-hidden="true" viewBox="0 0 380 180">
          <circle fill="#ffbd39" cx="254" cy="57" r="40" />
          <path fill="#e5b48b" d="m20 144 82-89 22 13 30-41 65 64 23-17 24 13 30-30 62 87Z" />
          <path fill="#cd846a" d="m154 27-8 65 28 3 39-10zm142 30-8 44 43 2Z" />
          <path fill="#fff2d5" d="m131 58 23-31 33 33-25-10-2 9-7-6-8 10-3-8Zm-48 18 19-21 22 13-18-4-8 9-2-5Z" />
          <path fill="#7cb99e" d="M17 150q22-70 130-42l52 13q128-64 162 29Z" />
          <path fill="#428b77" d="M31 150q64-52 162-11 106-26 147 11Z" />
          <path fill="#07574B" d="M5 151q184-11 370 0-190 12-370 0Z" />
          <path fill="#fff1c9" d="M119 61h142v90H119z" />
          <path fill="#f8c580" d="M119 61h142v42H119zM119 144h142v7H119z" />
          <path fill="#07574B" d="M131 103h66v33h-66zM207 103h41v48h-41z" />
          <path fill="#72c7ae" d="M135 107h28v25h-28zm32 0h26v25h-26zm44 0h33v22h-33z" />
          <path stroke="#c0edcd" stroke-width="3" d="m142 118 6-6m-4 14 13-13m18 9 7-7m35 6 8-8" />
          <circle cx="216" cy="137" r="2.5" fill="#ffc45d" />
          {#each [0, 1, 2, 3, 4, 5, 6] as stripe}
            <path fill={stripe % 2 ? '#fff5d8' : '#ce2147'}
              d={`M${120 + 20 * stripe} 54h20l${4 * stripe - 10} 30a12 12 0 0 1-24 0Z`} />
          {/each}
          <rect x="119" y="48" width="142" height="8" rx="4" fill="#07574B" />
          <path fill="#078069" d="M100 133q-30-3-26-29 18 1 26 29m0 1q-16-25 1-44 13 18-1 44m1 0q1-18 14-20 0 16-14 20m176 16q-16-24 3-31 22 5 16 31m-1 0q-6-51 17-49 19 4 1 49Z" />
          <path fill="#ed9923" d="M86 131h26l-4 20H90z" />
          <path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M47 58q7-1 10 5 2-7 9-8m-2-16q4 0 7 4 3-6 8-5m230 1q5-1 9 4 3-6 10-6" />
        </svg>
        <h2>Aún no hay ventas</h2>
        <p>Aquí verás los cobros y las últimas ventas del día en esta sucursal.</p>
      </section>
      <section class="panel location">
        <h2>Sucursal activa</h2>
        <dl>
          <dt>Negocio</dt>
          <dd>{active.business.name}</dd>
          <dt>Sucursal</dt>
          <dd>{active.branch.name}</dd>
        </dl>
        <a href="/negocios" class="button">Cambiar sucursal</a>
      </section>
    </div>
  {/if}
</main>

<style>
  header, header p { display: flex; align-items: center; gap: .55rem; }
  header { justify-content: space-between; flex-wrap: wrap; }
  header p { font-size: .95rem; }
  .welcome { max-width: 32rem; margin: auto; }
  .empty, .location { display: flex; flex-direction: column; }
  .empty { text-align: center; align-items: center; justify-content: center; gap: .55rem; }
  .empty p { max-width: 22rem; }
  .shop { width: min(100%, 22rem); }
  dl { margin: 1.5rem 0; flex: 1; }
  dt { font-size: .9rem; color: var(--muted); }
  dd { margin: .15rem 0 0; font-weight: 650; font-size: 1.2rem; }
  dd + dt { margin-top: 1rem; border-top: 1px solid var(--line); padding-top: 1rem; }
</style>
