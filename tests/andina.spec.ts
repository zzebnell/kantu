import { expect, test, verifiedAccount } from './fixture';

test('andina', async ({ page }) => {
  const { headers } = await verifiedAccount(page.request);
  const created = await page.request.post('/api/v1/businesses', {
    headers, data: { name: 'Miga Dulce', branchName: 'Sopocachi' }
  });
  expect(created.status()).toBe(201);
  await page.emulateMedia({ colorScheme: 'light' });

  for (const width of [375, 1280]) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.getByText('Miga Dulce')).toBeVisible();
    await expect(page.getByText('Sopocachi')).toBeVisible();
    await expect(page.getByText(/aún no hay ventas/i)).toBeVisible();
    const themeButton = page.getByRole('button', { name: 'Modo oscuro' });
    for (let tab = 0; tab < 10; tab++) {
      await page.keyboard.press('Tab');
      if (await themeButton.evaluate(button => button === document.activeElement)) break;
    }
    await expect(themeButton).toBeFocused();
    await expect(themeButton).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Enter');
    await expect(themeButton).toHaveAttribute('aria-pressed', 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(page.getByText('Sopocachi')).toBeVisible();
    const [theme, overflow, animated] = await page.evaluate(() => [
      getComputedStyle(document.documentElement).colorScheme,
      document.documentElement.scrollWidth - innerWidth,
      document.getAnimations().length > 0
    ]);
    expect([theme, overflow, animated]).toEqual(['dark', 0, false]);
    await themeButton.press('Space');
    await expect(themeButton).toHaveAttribute('aria-pressed', 'false');
  }

  await page.getByRole('navigation').getByRole('link', { name: 'Mis negocios' }).click();
  await page.getByLabel('Nueva sucursal').fill('Miraflores');
  await page.getByRole('button', { name: 'Crear sucursal' }).click();
  await expect(page.getByLabel('Sucursal activa').locator('option:checked')).toHaveText('Miraflores');
  await page.getByRole('link', { name: 'Panel', exact: true }).click();
  await expect(page.getByText('Miraflores')).toBeVisible();
  await expect(page.getByText('Sopocachi')).toHaveCount(0);

  // La respuesta del panel anterior no debe revertir una elección más reciente.
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  await page.route('/api/v1/branches', async route => {
    const response = await route.fetch();
    pending.resolve();
    await release.promise;
    await route.fulfill({ response });
    delivered.resolve();
  }, { times: 1 });
  await page.reload();
  await pending.promise;
  try {
    await page.getByRole('link', { name: 'Mis negocios' }).click();
    await page.getByLabel('Sucursal activa').selectOption({ label: 'Sopocachi' });
  } finally {
    release.resolve();
  }
  await delivered.promise;
  await page.getByRole('link', { name: 'Panel', exact: true }).click();
  await expect(page.getByText('Sopocachi')).toBeVisible();

  await page.getByRole('link', { name: 'Mi cuenta' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/cuenta$/);
  await expect(page.getByText('Sopocachi')).toHaveCount(0);
});
