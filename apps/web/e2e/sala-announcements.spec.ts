import { expect, test, type Page } from '@playwright/test';

const path = '/sala/announcements';
const apiPath = '/api/sala/announcements';

// All accounts are supplied by the isolated demo seed.
async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill('AthletaTest!2026');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page).toHaveURL('/');
}

async function newPublication(page: Page, title: string, description: string) {
  await page.getByRole('button', { name: 'Nueva publicación' }).click();
  await page.getByLabel('Título *').fill(title);
  await page.getByLabel('Descripción *').fill(description);
  await page.getByLabel('Fecha de vencimiento *').fill('2099-12-19');
}

test('manages Sala communications from the professor and administrative workspaces', async ({ page, browser }, testInfo) => {
  await login(page, 'bart.simpson@example.test');
  await page.getByRole('link', { name: 'Eventos y anuncios' }).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole('link', { name: 'Eventos y anuncios' })).toHaveAttribute('aria-current', 'page');

  await newPublication(page, 'Horarios de fin de año', 'El gimnasio cerrará a las 19 h.\nLa agenda habitual se retoma al día siguiente.');
  await expect(page.getByRole('checkbox')).not.toBeChecked();
  await page.getByRole('button', { name: 'Publicar' }).click();
  await expect(page.getByRole('heading', { name: 'Horarios de fin de año' })).toBeVisible();

  await newPublication(page, 'Encuentro de entrenamiento', 'Compartimos la última jornada del año en Sala.');
  await page.getByLabel('Fecha del evento (opcional)').fill('2099-12-18');
  await page.getByLabel('Hora del evento (opcional)').fill('10:00');
  await page.getByRole('checkbox', { name: 'Solicitar confirmación de participación' }).check();
  await page.getByRole('button', { name: 'Publicar' }).click();
  await expect(page.getByText('Evento: 18/12/2099 · 10:00 hs')).toBeVisible();

  for (const [title, description] of [
    ['Horarios de fin de año', 'El gimnasio cerrará a las 18 h.'],
    ['Encuentro de entrenamiento', 'El encuentro empieza en el salón principal.'],
  ] as const) {
    const article = page.getByRole('article').filter({ hasText: title });
    await article.getByRole('button', { name: 'Editar' }).click();
    await page.getByLabel('Descripción *').fill(description);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(article.getByText(description)).toBeVisible();
  }

  await page.getByRole('button', { name: 'Ocultar menú lateral' }).click();
  const compactLink = page.getByRole('link', { name: 'Eventos y anuncios' });
  await expect(compactLink).toHaveAttribute('aria-current', 'page');
  await compactLink.focus();
  await expect(page.getByRole('tooltip').filter({ hasText: 'Eventos y anuncios' })).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar menú lateral' }).click();
  await page.mouse.move(0, 0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`publicaciones-${width}.png`), fullPage: true });
  }

  await page.getByRole('button', { name: 'Abrir menú' }).click();
  const mobile = page.getByRole('navigation', { name: 'Navegación móvil' });
  await expect(mobile.getByRole('link', { name: 'Eventos y anuncios' })).toHaveAttribute('aria-current', 'page');
  await mobile.getByRole('link', { name: 'Eventos y anuncios' }).click();

  await page.getByRole('article').filter({ hasText: 'Horarios de fin de año' }).getByRole('button', { name: 'Retirar' }).click();
  await expect(page.getByText('¿Querés retirar esta publicación? Dejará de estar disponible para los alumnos.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar retiro' }).click();
  await expect(page.getByText('Publicación retirada correctamente.')).toBeVisible();
  await page.getByRole('button', { name: 'Historial' }).click();
  await expect(page.getByRole('article').getByText('Retirada')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Editar' })).toHaveCount(0);

  const administrative = await browser.newPage({ baseURL: new URL(page.url()).origin });
  await login(administrative, 'lois.griffin@example.test');
  await administrative.getByRole('link', { name: 'Eventos y anuncios' }).click();
  await expect(administrative.getByRole('heading', { name: 'Encuentro de entrenamiento' })).toBeVisible();
  await administrative.getByRole('button', { name: 'Historial' }).click();
  await expect(administrative.getByRole('heading', { name: 'Horarios de fin de año' })).toBeVisible();
  await administrative.close();
});

test('denies direct navigation and API reads to a kinesiologist without the agenda permission', async ({ page }) => {
  await login(page, 'brian.griffin@example.test');
  await page.goto(path);
  await expect(page.getByText('No tenés permiso para gestionar eventos y anuncios.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Eventos y anuncios' })).toHaveCount(0);
  expect((await page.request.get(apiPath)).status()).toBe(403);
});
