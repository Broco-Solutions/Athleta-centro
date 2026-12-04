import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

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
  await expect(page.getByText('18/12/2099 · 10:00 hs')).toBeVisible();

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

  for (const width of [1440, 768, 430, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`publicaciones-${width}.png`), fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole('button', { name: 'Abrir menú' }).click();
  const mobile = page.getByRole('navigation', { name: 'Navegación móvil' });
  await expect(mobile.getByRole('link', { name: 'Eventos y anuncios' })).toHaveAttribute('aria-current', 'page');
  await mobile.getByRole('link', { name: 'Eventos y anuncios' }).click();

  const notice = page.getByRole('article').filter({ hasText: 'Horarios de fin de año' });
  const actions = notice.getByRole('button', { name: 'Más acciones' });
  await actions.click();
  await page.keyboard.press('Tab');
  await expect(notice.getByRole('button', { name: 'Retirar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await expect(actions).toHaveAttribute('aria-expanded', 'false');
  await actions.click();
  await notice.getByRole('heading', { name: 'Horarios de fin de año' }).click();
  await expect(actions).toHaveAttribute('aria-expanded', 'false');
  await actions.click();
  await notice.getByRole('button', { name: 'Retirar' }).click();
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

test('rotates Portal publications, saves both answers and retains participation in history', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  execFileSync('pnpm', ['--filter', '@athleta/api', 'exec', 'tsx', 'scripts/e2e-fixture.ts', 'portal-announcements'], { cwd: '../..' });
  await login(page, 'bart.simpson@example.test');
  await page.goto(path);
  const existing = (await (await page.request.get(apiPath)).json()).data as Array<{ id: string; status: string }>;
  const internalSession = (await (await page.request.get('/api/auth/session')).json()).data;
  for (const item of existing.filter(item => item.status === 'ACTIVE')) {
    const retired = await page.request.delete(apiPath + '/' + item.id, { headers: { 'x-csrf-token': internalSession.csrfToken } });
    expect(retired.status()).toBe(200);
  }
  await page.reload();
  const announcements = [
    { title: 'Horarios especiales de Sala para el último fin de semana de diciembre', description: 'El gimnasio cierra a las 18 h.\n'.repeat(22).trim() },
    { title: 'Novedades de diciembre', description: 'Esta semana se amplían los horarios de entrenamiento.' },
    { title: 'Encuentro presencial de fin de año', description: 'Una jornada para compartir en Sala.' },
  ];
  for (const [index, entry] of announcements.entries()) {
    await newPublication(page, entry.title, entry.description);
    if (index === 1) await page.getByLabel('Fecha del evento (opcional)').fill('2099-12-17');
    if (index === 2) {
      await page.getByLabel('Fecha del evento (opcional)').fill('2099-12-18');
      await page.getByLabel('Hora del evento (opcional)').fill('22:00');
      await page.getByRole('checkbox', { name: 'Solicitar confirmación de participación' }).check();
    }
    await page.getByRole('button', { name: 'Publicar' }).click();
    await expect(page.getByRole('heading', { name: entry.title })).toBeVisible();
  }

  const context = await browser.newContext({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  const student = await context.newPage();
  async function loginPortal(target: Page, dni: string) {
    await target.goto('/portal/login');
    await target.getByLabel('DNI', { exact: true }).fill(dni);
    await target.getByLabel('PIN', { exact: true }).fill('1234');
    await target.getByRole('button', { name: 'Ingresar' }).click();
    await expect(target).toHaveURL('/portal');
  }
  let reads = 0;
  student.on('request', request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/portal/sala/announcements') reads++;
  });
  await student.bringToFront();
  await loginPortal(student, '40999301');
  await student.mouse.move(0, 0);
  await expect.poll(() => student.evaluate(() => document.hidden)).toBe(false);
  const carousel = student.getByRole('region', { name: 'Eventos y anuncios' });
  const event = carousel.getByRole('heading', { name: announcements[2]!.title });
  await expect(event).toBeVisible();
  await expect(carousel.getByRole('heading', { name: announcements[1]!.title })).toBeVisible({ timeout: 5000 });
  await expect(carousel.getByRole('heading', { name: announcements[0]!.title })).toBeVisible({ timeout: 5000 });
  expect(reads).toBe(1);
  await carousel.getByRole('button', { name: 'Pausar avance automático' }).click();
  await carousel.getByRole('button', { name: 'Ir a la publicación 3' }).click();
  const fullText = carousel.getByText(announcements[0]!.description, { exact: true });
  await expect(fullText).toBeVisible();

  for (const width of [320, 390, 430, 768, 1440]) {
    await student.setViewportSize({ width, height: 844 });
    await expect.poll(() => student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(student.getByRole('heading', { name: 'Mi rutina' })).toBeVisible();
    await expect.poll(() => fullText.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth
      && el.getBoundingClientRect().bottom <= el.parentElement!.parentElement!.getBoundingClientRect().bottom)).toBe(true);
    await carousel.screenshot({ path: testInfo.outputPath(`portal-anuncios-${width}.png`), animations: 'disabled' });
  }

  await student.setViewportSize({ width: 390, height: 844 });
  await fullText.scrollIntoViewIfNeeded();
  const rect = (await fullText.boundingBox())!;
  const y = Math.max(20, rect.y + 24);
  const touch = await context.newCDPSession(student);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 230, y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 130, y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(event).toBeVisible();
  const yes = carousel.getByRole('button', { name: 'Sí, voy a participar' });
  const no = carousel.getByRole('button', { name: 'No voy a participar' });
  expect((await yes.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await yes.click();
  await expect(yes).toHaveAttribute('aria-pressed', 'true');

  async function capturePortal(name: string, width: number) {
    await student.mouse.move(0, 0);
    const slide = carousel.getByRole('article');
    // Wait for both the slide animation and the ResizeObserver height transition.
    await expect.poll(() => slide.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const frame = el.parentElement!.getBoundingClientRect();
      return Math.abs(bounds.left - frame.left) < 1
        && Math.abs(bounds.top - frame.top) < 1
        && Math.abs(bounds.bottom - frame.bottom) < 1;
    })).toBe(true);
    await carousel.screenshot({ path: testInfo.outputPath(`portal-${name}-${width}.png`), animations: 'disabled' });
  }

  for (const width of [320, 390, 430, 768, 1440]) {
    await student.setViewportSize({ width, height: 844 });
    await expect.poll(() => student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await carousel.getByRole('button', { name: 'Ir a la publicación 1' }).click();
    await expect(yes).toHaveAttribute('aria-pressed', 'true');
    await capturePortal('evento', width);
    await carousel.getByRole('button', { name: 'Ir a la publicación 2' }).click();
    await expect(carousel.getByRole('heading', { name: announcements[1]!.title })).toBeVisible();
    await capturePortal('aviso', width);
  }
  await student.setViewportSize({ width: 390, height: 844 });
  await carousel.getByRole('button', { name: 'Ir a la publicación 1' }).click();

  await page.bringToFront();
  const eventCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: announcements[2]!.title }) });
  await eventCard.getByRole('button', { name: 'Ver participantes' }).click();
  await expect(eventCard.getByText('Alumno Presencial')).toBeVisible();
  await student.bringToFront();
  await no.click();
  await expect(no).toHaveAttribute('aria-pressed', 'true');
  await student.reload();
  await expect(no).toHaveAttribute('aria-pressed', 'true');

  const adminNotice = page.getByRole('article').filter({ has: page.getByRole('heading', { name: announcements[1]!.title }) });
  await page.bringToFront();
  await eventCard.getByRole('button', { name: 'Actualizar respuestas' }).click();
  await eventCard.getByRole('button', { name: 'No participan (1)' }).click();
  await expect(eventCard.getByText('Alumno Presencial')).toBeVisible();
  await expect(eventCard.getByText(/^1 de \d+ alumnos? respondió$/)).toBeVisible();
  for (const width of [320, 390, 430, 768, 1440]) {
    await page.setViewportSize({ width, height: 1200 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await eventCard.evaluate(card => card.scrollIntoView({ block: 'center' }));
    await eventCard.screenshot({ path: testInfo.outputPath(`admin-evento-${width}.png`) });
    await adminNotice.evaluate(card => card.scrollIntoView({ block: 'center' }));
    await adminNotice.screenshot({ path: testInfo.outputPath(`admin-aviso-${width}.png`) });
  }
  await eventCard.getByRole('button', { name: 'Más acciones' }).click();
  await eventCard.getByRole('button', { name: 'Retirar' }).click();
  await page.getByRole('button', { name: 'Confirmar retiro' }).click();
  await expect(page.getByText('Publicación retirada correctamente.')).toBeVisible();
  await page.getByRole('button', { name: 'Historial' }).click();
  await eventCard.getByRole('button', { name: 'Ver participantes' }).click();
  await eventCard.getByRole('button', { name: 'No participan (1)' }).click();
  await expect(eventCard.getByText('Alumno Presencial')).toBeVisible();
  await eventCard.screenshot({ path: testInfo.outputPath('seguimiento-historico.png') });

  await student.bringToFront();
  await student.reload();
  await expect(carousel.getByText(/^[12] de 2$/)).toBeVisible();
  expect((await (await student.request.get('/api/portal/sala/announcements')).json()).data.map((entry: { title: string }) => entry.title))
    .toEqual([announcements[1]!.title, announcements[0]!.title]);

  const onlineContext = await browser.newContext({ baseURL });
  const online = await onlineContext.newPage();
  await loginPortal(online, '40999302');
  await expect(online.getByText('Modalidad Online')).toBeVisible();
  await expect(online.getByRole('region', { name: 'Eventos y anuncios' })).toHaveCount(0);
  expect((await (await online.request.get('/api/portal/sala/announcements')).json()).data).toEqual([]);

  const pending = Array.from({ length: 125 }, (_, index) => ({
    personId: `synthetic-${index}`, firstName: 'Alumno', lastName: `ApellidoExtensoSinEspaciosParaValidarElContenido ${index + 1}`, respondedAt: null,
  }));
  await page.route('**/api/sala/announcements/*/responses', route => route.fulfill({ json: { data: {
    participantsCount: 0, nonParticipantsCount: 0, pendingCount: pending.length, total: pending.length,
    participants: [], nonParticipants: [], pending,
  } } }));
  await page.setViewportSize({ width: 320, height: 900 });
  await eventCard.getByRole('button', { name: 'Actualizar respuestas' }).click();
  await expect(eventCard.getByText('0 de 125 alumnos respondieron')).toBeVisible();
  await eventCard.getByRole('button', { name: 'Sin responder (125)' }).click();
  await expect(eventCard.getByRole('row')).toHaveCount(126);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(eventCard.getByRole('row').last()).toContainText('125');
  await onlineContext.close();
  await context.close();
});
