<script lang="ts">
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
    <header>
      <svg aria-hidden="true" viewBox="-32 -32 64 64" width="48">
        {#each [0,60,120,180,240,300] as angle}
          <path transform={'rotate(' + angle + ')'} fill="#ce2147" d="M0 -7 L-9 -17 Q-10 -25 0 -31 Q10 -25 9 -17Z"/>
        {/each}
        <circle r="5" fill="#e79908"/>
      </svg>
      Kantu
    </header>
    <form onsubmit={submit}>
      <h1>{steps[step][0]}</h1>
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if step === 'logout'}
        <p>{email}</p>
        <a href="/negocios">Mis negocios</a>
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
      <button disabled={busy}>{steps[step][1]}</button>
      {#if step === 'login'}
        <button type="button" disabled={busy} onclick={() => go('recover')}>Olvidé mi contraseña</button>
        <button type="button" disabled={busy} onclick={() => go('register')}>Crear cuenta</button>
      {:else if step !== 'logout'}
        <button type="button" disabled={busy} onclick={() => go('login')}>Volver al inicio de sesión</button>
      {/if}
    </form>
  </section>
</main>

<style>
  :global(body) { margin: 0; }
  main {
    --paper: #fffdf6; --ink: #07574b; --edge: #72958a; --danger: #b4183c;
    display: grid; place-items: center; min-height: 100svh; color: var(--ink);
    font: 1rem/1.45 system-ui, sans-serif;
    background: radial-gradient(ellipse at top left, #e7990824, transparent 60%),
      radial-gradient(ellipse at bottom right, #07806930, transparent 55%), #fff7df;
  }
  section { width: min(26rem, 92vw); margin: 2rem 0; }
  header, h1 { font-family: 'URW Bookman', Georgia, serif; letter-spacing: -.04em; }
  header { display: flex; align-items: center; justify-content: center; gap: .5rem; font-weight: bold; font-size: 2.6rem; margin-bottom: 1.35rem; }
  form { display: grid; gap: 1rem; padding: clamp(1.25rem, 5vw, 2.4rem); background: var(--paper);
    box-shadow: 0 16px 60px #07574b16, 0 0 0 6px #ffffff45; border-radius: 1.6rem; }
  h1 { font-size: 1.9rem; margin: 0 0 .25rem; line-height: 1.15; }
  a { color:inherit; font-weight:600; }
  label { font-size: .92rem; font-weight: 600; }
  input, button { color: inherit; font: inherit; border-radius: .8rem; min-height: 46px; }
  input { display:block; width:100%; box-sizing:border-box; padding: .6rem; margin-top: .4rem;
    background: transparent; border: 1px solid var(--edge); font-size: 1rem; font-weight: normal; }
  button { cursor: pointer; border: none; background:#07574b; color: #fff7df; font-weight: 650; }
  button[type=button] { background: transparent; color: inherit; }
  button + button:last-child { border: 1px solid var(--edge); }
  button:hover { background: #078069; color: white; }
  button:disabled { opacity:.7; cursor:wait; }
  :focus-visible { outline: 3px solid #e79908; outline-offset: 3px; }
  p { margin:0; overflow-wrap:anywhere; }
  [role=alert] { color:var(--danger); }
  @media (prefers-color-scheme: dark) {
    main { --paper:#112f2b; --ink:#fff7df; --danger:#ff9dae; background:#091f1b; color-scheme:dark; }
  }
</style>
