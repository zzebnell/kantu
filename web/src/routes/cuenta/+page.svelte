<script lang="ts">
  import Brand from '#lib/Brand.svelte';
  import { onMount } from 'svelte';
  import { http, HttpError, type User } from '#lib/http.ts';

  const steps = {
    login: ['Iniciar sesión', 'Entrar'],
    register: ['Crear cuenta', 'Registrarme'],
    verify: ['Verifica tu correo', 'Verificar'],
    recover: ['Recuperar cuenta', 'Enviar código'],
    reset: ['Nueva contraseña', 'Guardar contraseña'],
    logout: ['Tu cuenta', 'Cerrar sesión']
  };
  type Step = keyof typeof steps;
  let step = $state<Step>('login');
  let email = $state('');
  let password = $state('');
  let token = $state('');
  let notice = $state('');
  let busy = $state(true);
  let error = $state('');

  function go(next: Step, message = '') {
    step = next;
    notice = message;
    password = token = error = '';
  }

  async function session() {
    const user = await http<User>('/me');
    email = user.email;
    go('logout');
  }

  onMount(() => {
    session().catch((e) => {
      if (e.status !== 401) error = 'No se pudo consultar tu sesión. Revisa la conexión.';
    }).finally(() => busy = false);
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = notice = '';
    try {
      const bodies = {
        register: {email, password}, login: {email, password},
        verify: {token}, recover: {email}, reset: {token, password}, logout: {}
      };
      await http('/auth/' + step, bodies[step]);
      switch (step) {
        case 'register': go('verify', 'Pega el código que enviamos a ' + email + '. Vence en 30 minutos.'); break;
        case 'verify': go('login', 'Correo verificado. Ya puedes entrar.'); break;
        case 'login': await session(); break;
        case 'logout': email = ''; go('login'); break;
        case 'recover': go('reset', 'Si tu cuenta está verificada, recibirás un código válido por 30 minutos.'); break;
        case 'reset': go('login', 'Contraseña actualizada. Vuelve a entrar.'); break;
      }
    } catch (e) {
      if (step === 'logout' && e instanceof HttpError && e.status === 401) return go('login');
      const errors: Record<string, string> = {
        registered: 'Ese correo ya está registrado.',
        invalid_token: 'El código no es válido o ya venció.',
        unauthorized: 'Revisa el correo y la contraseña y confirma que verificaste tu cuenta.',
        invalid_input: 'Revisa los datos que ingresaste.',
        rate_limit: 'Demasiados intentos. Vuelve a probar en 10 minutos.'
      };
      error = (e instanceof HttpError && errors[e.code]) || 'No se pudo completar la solicitud. Vuelve a intentarlo.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{steps[step][0]} · Kantu</title></svelte:head>
<main>
  <section>
    <header><Brand /></header>
    <form class="panel" onsubmit={submit}>
      <h1>{steps[step][0]}</h1>
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if step === 'logout'}
        <p>{email}</p>
        <a class="button" href="/">Abrir panel</a>
        <a class="button secondary" href="/negocios">Mis negocios</a>
      {:else if step === 'verify' || step === 'reset'}
        <label>Código<input bind:value={token} required autocomplete="one-time-code" autocapitalize="none" /></label>
      {:else}
        <label>Correo electrónico<input bind:value={email} type="email" required autocomplete="email" /></label>
      {/if}
      {#if step === 'login' || step === 'register' || step === 'reset'}
        <label>Contraseña<input bind:value={password} type="password" required minlength="12"
          autocomplete={step === 'login' ? 'current-password' : 'new-password'} /></label>
        {#if step !== 'login'}<small>Usa al menos 12 caracteres.</small>{/if}
      {/if}
      {#if error}<p role="alert">{error}</p>{/if}
      <button class={{ logout: step === 'logout' }} disabled={busy}>{steps[step][1]}</button>
      {#if step === 'login'}
        <button class="secondary" type="button" disabled={busy} onclick={() => go('recover')}>Olvidé mi contraseña</button>
        <button class="secondary" type="button" disabled={busy} onclick={() => go('register')}>Crear cuenta</button>
      {:else if step !== 'logout'}
        <button class="secondary" type="button" disabled={busy} onclick={() => go('login')}>Volver al inicio de sesión</button>
      {/if}
    </form>
  </section>
</main>

<style>
  main { display: grid; place-items: center; min-height: 100svh; margin-block: 0; padding: 4.5rem 0; }
  section { width: min(100%, 26rem); min-width: 0; }
  header { text-align: center; margin-bottom: 1.4rem; }
  h1 { font-size: 1.85rem; }
  button.logout, button.secondary:not(:last-child) { color: var(--ink); background: transparent; }
  button.logout:hover, button.secondary:not(:last-child):hover { text-decoration: underline; }
</style>
