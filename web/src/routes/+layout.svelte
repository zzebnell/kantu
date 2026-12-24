<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import Brand from '#lib/Brand.svelte';
  import '#lib/andina.css';

  let { children } = $props();
  let dark = $state(false);
  let account = $derived(page.url.pathname === '/cuenta');
  const links = [['/', 'Panel'], ['/caja', 'Caja'], ['/negocios', 'Mis negocios'], ['/productos', 'Productos'], ['/inventario', 'Inventario'], ['/contactos', 'Contactos'], ['/equipo', 'Equipo']];

  onMount(() => {
    dark = document.documentElement.dataset.theme === 'dark';
  });

  function changeTheme() {
    dark = !dark;
    const theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('kantu.theme', theme);
    } catch {
      // Si el navegador bloquea el almacenamiento, el tema sigue activo en esta página.
    }
  }
</script>

{#snippet themeToggle()}
  <button class="toggle" type="button" aria-label="Modo oscuro" aria-pressed={dark}
    title={dark ? 'Usar modo claro' : 'Usar modo oscuro'} onclick={changeTheme}>
    <svg aria-hidden="true" class="icon" viewBox="0 0 24 24">
      {#if dark}
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      {:else}
        <path d="M20.8 14.1A9 9 0 0 1 9.9 3.2a7.5 7.5 0 0 0 10.9 10.9Z" />
      {/if}
    </svg>
  </button>
{/snippet}

{#if account}
  <div class="account-theme">{@render themeToggle()}</div>
{:else}
  <nav aria-label="Principal">
    <a class="home" href="/"><Brand compact /></a>
    <div class="links">
      {#each links as [href, name]}
        <a {href} aria-current={page.url.pathname === href ? 'page' : undefined}>{name}</a>
      {/each}
    </div>
    <div class="actions">
      {@render themeToggle()}
      <a class="profile" href="/cuenta" aria-label="Mi cuenta" title="Mi cuenta">
        <svg aria-hidden="true" class="icon" viewBox="0 0 24 24">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 7 0 0 1 16 0" />
        </svg>
      </a>
    </div>
  </nav>
{/if}
{@render children()}

<style>
  nav, .links, .actions, nav a, .toggle {
    display: flex;
    align-items: center;
    justify-content: center;
  }
  nav, .account-theme {
    background: color-mix(in srgb, var(--paper) 68%, transparent);
    backdrop-filter: blur(22px);
    border: 1px solid var(--line);
    box-shadow: 0 6px 25px #10152709, inset 0 1px #ffffff40;
    border-radius: 3rem;
  }
  .account-theme { position: absolute; top: 1rem; right: 1rem; }
  nav {
    justify-content: space-between;
    width: var(--frame);
    margin: clamp(.8rem, 3vw, 2rem) auto 0;
    padding: .65rem .85rem .65rem 1.45rem;
  }
  nav a { text-decoration: none; min-height: 44px; }
  .actions, .links { gap: .4rem; }
  .toggle, .profile {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    padding: 0;
  }
  .toggle { color: inherit; background: transparent; }
  .links a { padding: .5rem 1rem; border-radius: 2rem; font-size: .94rem; }
  .links a:hover, .toggle:hover { background: var(--tint); color: var(--ink); }
  .links a[aria-current], .profile { background: var(--ink); color: var(--paper); }
  .profile:hover { background: var(--action-hover); color: var(--on-action); }
  @media (max-width: 68rem) {
    nav { flex-wrap: wrap; border-radius: 1.65rem; padding: .5rem; gap: .45rem; }
    .home { margin-left: .55rem; }
    .links { order: 1; width: 100%; flex-wrap: wrap; justify-content: space-evenly; gap: 0; }
    .links a { padding-inline: .35rem; font-size: .84rem; }
  }
</style>
