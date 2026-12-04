import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

type Fixture = { personId: string; professorId: string; planId: string; exerciseId: string; exerciseName: string; dni: string; email: string };
function fixture(variant?: 'history' | 'grouped' | 'online' | 'legacy' | 'video'): Fixture {
  return JSON.parse(execFileSync('pnpm', ['--filter', '@athleta/api', 'exec', 'tsx', 'scripts/training-record-e2e-fixture.ts', ...(variant ? [variant] : [])], { cwd: '../..', encoding: 'utf8' }).trim()) as Fixture;
}
function cleanup(f: Fixture) {
  execFileSync('pnpm', ['--filter', '@athleta/api', 'exec', 'tsx', 'scripts/training-record-e2e-fixture.ts', 'cleanup', f.personId, f.professorId, f.planId, f.exerciseId, f.dni], { cwd: '../..', stdio: 'pipe' });
}
async function login(page: Page, f: Fixture) {
  await page.goto('/portal/login'); await page.getByLabel('DNI', { exact: true }).fill(f.dni); await page.getByLabel('PIN', { exact: true }).fill('1111'); await page.getByRole('button', { name: 'Ingresar', exact: true }).click(); await expect(page).toHaveURL('/portal');
  await page.goto('/portal/sala/rutina');
}
async function capture(page: Page, state: string) {
  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    // Responsive shell and fonts settle before measuring the document.
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/athleta-monthly-${state}-${width}.png`, fullPage: true });
  }
}

test('plays a routine Short in a responsive modal and keeps the unsaved weekly weights', async ({ page }) => {
  test.setTimeout(90_000);
  const f = fixture('video');
  try {
    const playerUrl = 'https://www.youtube-nocookie.com/embed/Ab_cD-12345';
    const videoRequests: string[] = [];
    const saves: string[] = [];
    const confirmations: string[] = [];
    await page.route('https://www.youtube-nocookie.com/**', route => {
      videoRequests.push(route.request().url());
      return route.fulfill({
        contentType: 'text/html',
        body: '<body style="margin:0;min-height:100vh;background:#171717;color:white;display:grid;place-items:center"><button type="button" onclick="this.textContent = \'Pausar\'">Reproducir</button></body>',
      });
    });
    page.on('request', req => { if (req.method() === 'PUT' && req.url().endsWith('/weights')) saves.push(req.url()); });
    page.on('dialog', async dialog => { confirmations.push(dialog.message()); await dialog.dismiss(); });
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, f);

    const trigger = page.getByRole('button', { name: `Ver video de ${f.exerciseName}`, exact: true }).first();
    const cards = page.locator('button[aria-expanded][aria-controls]');
    const player = page.locator(`iframe[src="${playerUrl}"]`);
    const dialog = page.getByRole('dialog', { name: f.exerciseName });
    const closeIcon = dialog.getByRole('button', { name: 'Cerrar reproductor' });
    const closeButton = dialog.getByRole('button', { name: 'Cerrar video', exact: true });
    await expect(cards.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeVisible();
    await expect(player).toHaveCount(0);
    expect(videoRequests).toEqual([]);
    await cards.first().click();
    await page.getByRole('textbox').nth(0).fill('50');
    await page.getByRole('textbox').nth(1).fill('55');
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    const scrollPosition = await page.evaluate(() => window.scrollY);
    await trigger.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(closeIcon).toBeFocused();
    await expect(page.locator('iframe')).toHaveCount(1);
    const play = page.frameLocator(`iframe[src="${playerUrl}"]`).getByRole('button', { name: 'Reproducir' });
    await play.click();
    await expect(page.frameLocator(`iframe[src="${playerUrl}"]`).getByRole('button', { name: 'Pausar' })).toBeVisible();
    expect(videoRequests).toEqual([playerUrl]);
    expect(saves).toEqual([]);
    const beforeClose = await page.evaluate(() => window.scrollY);
    expect(beforeClose).toBe(scrollPosition);
    await closeIcon.focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(player).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollPosition);

    for (const [width, height] of [[320, 568], [390, 844], [430, 932], [768, 1024], [1440, 900], [568, 320]] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await trigger.click();
      await expect(closeIcon).toBeInViewport({ ratio: 1 });
      await expect(closeButton).toBeInViewport({ ratio: 1 });
      await expect(player).toBeInViewport({ ratio: 1 });
      const bounds = (await player.boundingBox())!;
      expect(bounds.width / bounds.height).toBeCloseTo(9 / 16, 2);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      if (width > height && height <= 520) expect(bounds.height).toBeGreaterThan(height * 0.7);
      expect(await dialog.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
      // The bottom navigation is behind the modal even where the dialog panel itself ends.
      expect(await dialog.evaluate(element => element.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 4)))).toBe(true);
      await page.screenshot({ path: `/tmp/athleta-exercise-video-${width}x${height}.png` });
      await closeButton.click();
      await expect(player).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    await expect(cards.first()).toHaveAttribute('aria-expanded', 'true');
    await expect(cards.last()).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('textbox').nth(0)).toHaveValue('50');
    await expect(page.getByRole('textbox').nth(1)).toHaveValue('55');
    expect(confirmations).toEqual([]);
    expect(saves).toEqual([]);
    await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click();
    await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();
    expect(saves).toHaveLength(1);
    await page.reload();
    await cards.first().click();
    await expect(page.getByRole('textbox').nth(0)).toHaveValue('50');
    await expect(page.getByRole('textbox').nth(1)).toHaveValue('55');
  } finally { cleanup(f); }
});

test('routine weights persist after sign-in and across months, with separate historical corrections and Management reads', async ({ page, browser }) => {
  test.setTimeout(180000); const f = fixture('legacy');
  try {
    await page.setViewportSize({ width: 390, height: 844 }); await login(page, f);
    const cards = page.locator('button[aria-expanded][aria-controls]');
    await expect(cards).toHaveCount(2); await expect(cards.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('region', { name: 'Períodos de rutina' })).toHaveCount(0);
    await capture(page, 'one-routine-closed');
    await cards.first().click(); await expect(page.getByRole('textbox')).toHaveCount(4);
    await capture(page, 'four-empty');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('textbox').nth(1).fill('42,5'); await page.getByRole('textbox').nth(3).fill('0');
    await cards.last().click(); await page.getByRole('textbox').nth(4).fill('60');
    page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('button', { name: 'Mes anterior', exact: true }).click(); await expect(page.getByRole('textbox').nth(1)).toHaveValue('42,5');
    const requests: string[] = []; page.on('request', req => { if (req.method() === 'PUT' && req.url().endsWith('/weights')) requests.push(req.url()); });
    const save = page.getByRole('button', { name: 'Guardar pesos', exact: true }); await expect(save).toHaveCount(1);
    await expect(save).toBeInViewport();
    const days = page.getByRole('navigation', { name: 'Días de la rutina' }); await expect(days).toBeInViewport();
    expect((await save.boundingBox())!.y + (await save.boundingBox())!.height).toBeLessThanOrEqual((await days.boundingBox())!.y);
    await page.screenshot({ path: '/tmp/athleta-monthly-mobile-save-390.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 460 });
    await page.getByRole('textbox').nth(1).focus();
    await expect(page.getByRole('textbox').nth(1)).toBeInViewport();
    expect((await page.getByRole('textbox').nth(1).boundingBox())!.y + (await page.getByRole('textbox').nth(1).boundingBox())!.height).toBeLessThanOrEqual((await save.boundingBox())!.y);
    await page.screenshot({ path: '/tmp/athleta-monthly-keyboard-viewport-390.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await save.click(); await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible(); expect(requests).toHaveLength(1);
    await expect(cards.first()).toHaveAttribute('aria-expanded', 'true'); await expect(page.getByRole('textbox').nth(1)).toHaveValue('42,5');
    await capture(page, 'saved-weights');
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page).toHaveURL('/portal/login');
    await login(page, f);
    await cards.first().click(); await expect(page.getByRole('textbox').nth(1)).toHaveValue('42,5');
    await page.getByRole('textbox').nth(1).fill('47,5'); await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click(); await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();
    await page.getByRole('button', { name: 'Mes siguiente', exact: true }).click(); await cards.first().click(); await expect(page.getByRole('textbox').nth(1)).toHaveValue('47,5');
    await page.getByRole('button', { name: 'Mes anterior', exact: true }).click(); await cards.first().click(); await expect(page.getByRole('textbox').nth(1)).toHaveValue('47,5');
    await page.getByRole('button', { name: 'Mes anterior', exact: true }).click(); await expect(page.getByText('Carga de historial anterior')).toBeVisible(); await cards.first().click();
    await expect(page.getByRole('textbox').nth(1)).toHaveValue('47,5');
    await page.getByRole('link', { name: 'Mis entrenamientos', exact: true }).click(); await page.getByRole('button', { name: /Ver detalle del/ }).first().click(); await page.getByRole('link', { name: 'Editar registro' }).click();
    await expect(page.getByRole('heading', { name: 'Editar registro', exact: true })).toBeVisible(); await expect(page.locator('p.font-medium').filter({ hasText: /Semana \d — Fuerza/ })).toBeVisible(); await expect(page.getByLabel(/Peso utilizado/).first()).toHaveValue('27,5');
    await page.getByLabel(/Peso utilizado/).first().fill('28,5'); await page.getByRole('button', { name: 'Guardar corrección' }).click(); await expect(page.getByText('Entrenamiento guardado correctamente.')).toBeVisible();
    const staff = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const teacher = await staff.newPage();
    try {
      await teacher.goto('/login'); await teacher.getByLabel('Email').fill(f.email); await teacher.getByLabel('Contraseña', { exact: true }).fill('Synthetic-test-password1!'); await teacher.getByRole('button', { name: 'Ingresar', exact: true }).click(); await expect(teacher).toHaveURL('/');
      await teacher.goto(`/sala/people/${f.personId}?tab=routine`); await expect(teacher.getByText('Rutina 1', { exact: true })).toBeVisible();
      await teacher.getByRole('button', { name: 'Ver pesos' }).click(); await expect(teacher.getByText('47,5 kg', { exact: true })).toBeVisible(); await expect(teacher.getByText('60 kg', { exact: true })).toBeVisible();
      await expect(teacher.getByRole('textbox')).toHaveCount(0); await expect(teacher.getByRole('link', { name: 'Editar registro' })).toHaveCount(0);
      await capture(teacher, 'management-weights');
      // Assign a same-day replacement, then reuse the historical version for a future date.
      await teacher.getByRole('button', { name: 'Asignar nueva rutina', exact: true }).click(); await teacher.getByRole('button', { name: 'Guardar cambios', exact: true }).click(); await expect(teacher.getByText('Rutina asignada correctamente.')).toBeVisible();
      await teacher.getByText('Rutinas históricas (1)', { exact: true }).click();
      await teacher.getByRole('button', { name: 'Usar nuevamente', exact: true }).click();
      await teacher.getByLabel('Fecha de inicio').fill('2099-12-01'); await teacher.getByRole('alertdialog').getByRole('button', { name: 'Usar nuevamente', exact: true }).click(); await expect(teacher.getByText('Rutina programada desde el 01/12/2099.')).toBeVisible();
      await expect(teacher.getByText('Vigente', { exact: true })).toBeVisible(); await expect(teacher.getByText('Comienza el 01/12/2099')).toBeVisible();
      await capture(teacher, 'management-current-history-scheduled');
      // Same-day replaced routine is absent from the Portal day bar; saved weights stay in history.
      await page.goto('/portal/sala/rutina'); await expect(page.getByRole('heading', { name: 'Rutina 2 · Período vigente' })).toBeVisible(); await expect(page.getByRole('region', { name: 'Períodos de rutina' })).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Días de la rutina' }).getByRole('button')).toHaveCount(2);
      await page.getByRole('link', { name: 'Mis entrenamientos', exact: true }).click();
      await page.getByRole('button', { name: 'Pesos por rutina', exact: true }).click();
      await page.getByLabel('Rutina', { exact: true }).selectOption({ label: 'Rutina 1' });
      await expect(page.getByText('47,5 kg', { exact: true })).toBeVisible();
    } finally { await staff.close(); }
  } finally { cleanup(f); }
});

test('two December routines show their own slots and the selector follows the operational date', async ({ page }) => {
  test.setTimeout(180000); const f = fixture('history');
  try {
    const setOperationalDate = (today: string) => page.route('**/api/portal/sala/training-context*', async route => {
      const response = await route.fetch();
      const json = await response.json(); json.data.today = today;
      await route.fulfill({ response, json });
    });
    await setOperationalDate('2026-12-02');
    await login(page, f);
    const periods = page.getByRole('region', { name: 'Períodos de rutina' });
    await expect(periods.getByRole('button')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Versión 2', exact: true })).toBeVisible();
    const card = page.locator('button[aria-expanded][aria-controls]').first();
    await card.click(); await expect(page.getByRole('textbox')).toHaveCount(4);
    await expect(page.getByRole('textbox').nth(3)).toHaveValue('35');
    await capture(page, 'two-periods-latest');
    await periods.getByRole('button', { name: /Rutina 3$/ }).click();
    const days = page.getByRole('navigation', { name: 'Días de la rutina' });
    await expect(days.getByRole('button')).toHaveCount(1);
    await expect(days).not.toContainText('Versión 2');
    await card.click(); await expect(page.getByRole('textbox')).toHaveCount(4);
    await expect(page.getByRole('textbox').nth(3)).toHaveValue('25');
    await capture(page, 'two-periods-historical-manual');
    await periods.getByRole('button', { name: /Rutina 2$/ }).click();
    await card.click(); await expect(page.getByRole('textbox').nth(3)).toHaveValue('35');
    await page.unroute('**/api/portal/sala/training-context*');
    for (const [today, heading] of [['2026-11-03', 'Fuerza'], ['2026-12-16', 'Versión 3']]) {
      await setOperationalDate(today!);
      await page.reload(); await expect(page.getByRole('heading', { name: heading!, exact: true })).toBeVisible();
      await capture(page, `automatic-${today}`);
      await page.unroute('**/api/portal/sala/training-context*');
    }
  } finally { cleanup(f); }
});

test('edits a grouped current routine with a future routine and preserves routine weights', async ({ page, browser }) => {
  test.setTimeout(180000);
  const f = fixture('grouped');
  const staff = await browser.newContext();
  try {
    await login(page, f);
    const cards = page.locator('button[aria-expanded][aria-controls]');
    await cards.first().click();
    await page.getByRole('textbox').first().fill('40');
    await cards.last().click();
    await page.getByRole('textbox').nth(4).fill('60');
    await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click();
    await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();
    const teacher = await staff.newPage();
    await teacher.goto('/login');
    await teacher.getByLabel('Email').fill(f.email);
    await teacher.getByLabel('Contraseña', { exact: true }).fill('Synthetic-test-password1!');
    await teacher.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(teacher).toHaveURL('/');
    await teacher.goto('/sala/people/' + f.personId + '?tab=routine');
    await teacher.getByRole('button', { name: 'Asignar nueva rutina', exact: true }).click();
    await teacher.getByLabel('Fecha de inicio').fill('2099-12-01');
    await teacher.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
    await expect(teacher.getByText('Rutina programada desde el 01/12/2099.')).toBeVisible();
    await teacher.getByRole('button', { name: 'Editar rutina', exact: true }).click();
    const editor = teacher.getByRole('region', { name: 'Editar rutina', exact: true });
    await expect(editor.getByLabel('Fecha de inicio')).toHaveCount(0);
    await editor.getByRole('button', { name: /^Quitar / }).nth(1).click();
    await editor.getByLabel('Nombre del día 1').fill('Tren inferior');
    const firstBlock = editor.getByRole('region', { name: 'Bloque A' });
    await firstBlock.getByLabel('Valor').fill('12');
    await firstBlock.getByRole('button', { name: 'Aumentar series del bloque A' }).click();
    await editor.getByRole('button', { name: '+ Agregar bloque', exact: true }).click();
    const newBlock = editor.getByRole('region', { name: 'Bloque B' });
    await newBlock.getByRole('button', { name: 'Buscar ejercicios para el bloque B' }).click();
    await newBlock.getByRole('button', { name: /^Agregar Press sintético/ }).click();
    await newBlock.getByLabel('Valor').fill('8');
    await capture(teacher, 'active-exercises-editor');
    await editor.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
    await expect(teacher.getByText('Ejercicios actualizados correctamente. Los pesos registrados se conservaron.')).toBeVisible();
    await expect(teacher.getByText('Comienza el 01/12/2099')).toBeVisible();
    await teacher.getByRole('button', { name: 'Editar rutina', exact: true }).click();
    await expect(teacher.getByRole('region', { name: 'Editar rutina' }).getByRole('region', { name: 'Bloque B' }).getByLabel('Valor')).toHaveValue('8');
    await teacher.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await teacher.evaluate(() => { window.print = () => {}; });
    await teacher.getByRole('button', { name: 'Imprimir / PDF', exact: true }).first().click();
    const printed = teacher.locator('#athleta-routine-print-root');
    await expect(printed).toContainText('Tren inferior');
    await expect(printed).toContainText('Bloque B — 4 series');
    await teacher.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Rutina 1 · Período vigente' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bloque B — 4 series' })).toBeVisible();
    await expect(cards.first()).toContainText('12 rep.');
    await cards.first().click();
    await expect(page.getByRole('textbox').first()).toHaveValue('40');
    await cards.last().click();
    await expect(page.getByRole('textbox').nth(4)).toHaveValue('');
    await page.getByRole('textbox').nth(4).fill('25');
    await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click();
    await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();
    await teacher.getByRole('button', { name: 'Ver pesos', exact: true }).first().click();
    await expect(teacher.getByText('Ejercicios retirados')).toBeVisible();
    await expect(teacher.getByText('60 kg', { exact: true })).toBeVisible();
    await capture(teacher, 'retired-exercise-history');
  } finally { await staff.close(); cleanup(f); }
});

test('a professor enrolls a private online student and the student saves Portal weights', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const f = fixture('online');
  const staff = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const teacher = await staff.newPage();
    await teacher.goto('/login');
    await teacher.getByLabel('Email').fill(f.email);
    await teacher.getByLabel('Contraseña', { exact: true }).fill('Synthetic-test-password1!');
    await teacher.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(teacher).toHaveURL('/');
    await teacher.goto('/students');
    await teacher.getByRole('button', { name: 'Nuevo alumno' }).click();
    await teacher.getByRole('button', { name: 'Online', exact: true }).click();
    const form = teacher.getByRole('dialog', { name: 'Nuevo alumno online' });
    await expect(form.getByLabel('Plan')).toHaveCount(0);
    await expect(form.getByLabel('Profesor responsable')).toHaveCount(0);
    await form.getByLabel('Nombre', { exact: true }).fill('Alumno Particular');
    await form.getByLabel('Apellido').fill('TrainingRecordE2E');
    await form.getByLabel('DNI', { exact: true }).fill(f.dni);
    await form.getByLabel('Teléfono', { exact: true }).fill('3515550000');
    await form.getByLabel('Fecha de nacimiento').fill('1990-01-01');
    const enrollment = teacher.waitForResponse(response => response.url().endsWith('/sala/online-students') && response.request().method() === 'POST');
    await form.getByRole('button', { name: 'Guardar alumno online' }).click();
    const enrolled = await enrollment;
    expect(enrolled.status()).toBe(201);
    f.personId = (await enrolled.json()).data.personId as string;
    const pin = await teacher.getByLabel('PIN temporal', { exact: true }).innerText();
    await teacher.getByRole('button', { name: 'Entendido' }).click();
    await teacher.getByLabel('Modalidad').selectOption('online');
    await teacher.getByRole('button', { name: 'Mis alumnos' }).click();
    const row = teacher.getByRole('row').filter({ hasText: f.dni });
    await expect(row.getByText('Online', { exact: true })).toBeVisible();
    await expect(row.getByRole('link', { name: 'Ver ficha' })).toHaveAttribute('href', `/sala/people/${f.personId}?modality=online&from=students`);
    await expect(row.getByRole('link', { name: /renovación|pagos/i })).toHaveCount(0);
    await capture(teacher, 'private-online-students');
    await row.getByRole('link', { name: 'Ver ficha' }).click();
    const tabs = teacher.getByRole('navigation', { name: 'Secciones del alumno en Sala' });
    await expect(tabs.getByRole('link', { name: 'Turnos' })).toHaveCount(0);
    await expect(tabs.getByRole('link', { name: 'Pagos' })).toHaveCount(0);
    await tabs.getByRole('link', { name: 'Rutina' }).click();
    await teacher.getByRole('button', { name: 'Crear desde cero' }).click();
    await teacher.getByLabel('Nombre del día 1').fill('Fuerza');
    await teacher.getByRole('button', { name: 'Buscar ejercicios para el bloque A' }).click();
    await teacher.getByLabel('Buscar ejercicio').fill(f.exerciseName);
    await teacher.getByRole('button', { name: `Agregar ${f.exerciseName}`, exact: true }).click();
    await teacher.getByLabel('Valor', { exact: true }).fill('10');
    await teacher.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
    await expect(teacher.getByText('Rutina asignada correctamente.')).toBeVisible();
    await tabs.getByRole('link', { name: 'Declaración de salud' }).click();
    await teacher.getByRole('button', { name: 'Registrar declaración presentada en papel' }).click();
    await teacher.getByRole('checkbox', { name: /firmada en papel/ }).check();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await teacher.getByLabel('Fecha de firma').fill(today);
    await teacher.getByRole('button', { name: 'Confirmar registro' }).click();
    await expect(teacher.getByText('Vigente', { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/portal/login');
    await page.getByLabel('DNI', { exact: true }).fill(f.dni);
    await page.getByLabel('PIN', { exact: true }).fill(pin);
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await page.getByLabel('PIN actual', { exact: true }).fill(pin);
    await page.getByLabel('Nuevo PIN', { exact: true }).fill(pin === '4321' ? '1234' : '4321');
    await page.getByRole('button', { name: 'Guardar PIN' }).click();
    await expect(page.getByText('Modalidad Online')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Mis turnos fijos' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Vigencia de Sala' })).toHaveCount(0);
    await page.screenshot({ path: '/tmp/athleta-online-portal-390.png', fullPage: true });
    await page.getByRole('link', { name: 'Registrar entrenamiento' }).click();
    const exercise = page.locator('button[aria-expanded][aria-controls]').first();
    await exercise.click();
    await page.getByLabel(/Semana 1/).first().fill('42');
    await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click();
    await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();
    await page.reload();
    await exercise.click();
    await expect(page.getByLabel(/Semana 1/).first()).toHaveValue('42');

    await page.goto('/portal/sala/reservas');
    await expect(page.getByText('La modalidad Online no utiliza turnos presenciales.')).toBeVisible();
    await page.goto('/portal/sala/reservar');
    await expect(page.getByText('La modalidad Online no utiliza turnos presenciales.')).toBeVisible();
    await expect(page.getByText('Cuota sin vigencia')).toHaveCount(0);

    await tabs.getByRole('link', { name: 'Rutina' }).click();
    await teacher.getByRole('button', { name: 'Ver pesos' }).click();
    await expect(teacher.getByText('42 kg', { exact: true })).toBeVisible();
  } finally {
    await staff.close();
    cleanup(f);
  }
});

test('keeps Portal weights when applying a shared warm-up and correcting the student modality', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const f = fixture();
  const staff = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const teacher = await staff.newPage();
  try {
    await login(page, f);
    const exerciseCards = page.locator('button[aria-expanded][aria-controls]');
    await exerciseCards.first().click();
    await page.getByRole('textbox').first().fill('38');
    await page.getByRole('button', { name: 'Guardar pesos', exact: true }).click();
    await expect(page.getByText('Pesos guardados correctamente.')).toBeVisible();

    await teacher.goto('/login');
    await teacher.getByLabel('Email').fill(f.email);
    await teacher.getByLabel('Contraseña', { exact: true }).fill('Synthetic-test-password1!');
    await teacher.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(teacher).toHaveURL('/');
    await teacher.goto('/students');
    await teacher.getByRole('textbox', { name: 'Buscar por nombre o DNI' }).fill(f.dni);
    await teacher.getByRole('combobox', { name: 'Modalidad' }).selectOption('in-person');
    await teacher.getByRole('link', { name: 'Ver ficha' }).click();
    await teacher.getByRole('link', { name: 'Rutina', exact: true }).click();
    await teacher.getByRole('button', { name: 'Editar rutina', exact: true }).click();
    for (let day = 3; day <= 5; day++) await teacher.getByRole('button', { name: '+ Agregar día' }).click();
    const warmup = teacher.locator('details').filter({ has: teacher.getByText('Entrada en calor para todos los días', { exact: true }) });
    await warmup.locator('summary').click();
    await warmup.getByRole('searchbox', { name: 'Buscar ejercicio' }).fill(f.exerciseName);
    await warmup.getByRole('button', { name: `Agregar ${f.exerciseName}`, exact: true }).click();
    await warmup.getByLabel('Series', { exact: true }).fill('2');
    await warmup.getByRole('button', { name: 'Aplicar a todos los días' }).click();
    await warmup.getByRole('button', { name: 'Aplicar a todos los días' }).click();
    await expect(warmup.getByRole('status')).toHaveText('Entrada en calor aplicada a 5 días.');
    await capture(teacher, 'warmup-editor');
    await teacher.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
    await expect(teacher.getByText('Ejercicios actualizados correctamente. Los pesos registrados se conservaron.')).toBeVisible();

    await teacher.getByRole('button', { name: 'Editar modalidad' }).click();
    const modality = teacher.getByRole('dialog', { name: 'Editar modalidad' });
    await modality.getByLabel('Nueva modalidad').selectOption('ONLINE');
    await capture(teacher, 'modality-dialog');
    await modality.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect(teacher.getByText(/Modalidad Online · Profesor responsable/)).toBeVisible();
    await expect(teacher.getByRole('link', { name: 'Rutina', exact: true })).toHaveAttribute('aria-current', 'page');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Entrada en calor' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Días de la rutina' }).getByRole('button')).toHaveCount(5);
    await expect(exerciseCards).toHaveCount(3);
    await exerciseCards.nth(1).click();
    await expect(page.getByRole('textbox').first()).toHaveValue('38');

    await teacher.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Alumnos' }).click();
    await expect(teacher.getByRole('combobox', { name: 'Modalidad' })).toHaveValue('in-person');
    await expect(teacher.getByRole('textbox', { name: 'Buscar por nombre o DNI' })).toHaveValue(f.dni);
    await expect(teacher.getByText('Sin resultados')).toBeVisible();
    await teacher.getByRole('combobox', { name: 'Modalidad' }).selectOption('online');
    await expect(teacher.getByRole('link', { name: 'Ver ficha' })).toHaveCount(1);
    await teacher.getByRole('link', { name: 'Ver ficha' }).click();
    await teacher.getByRole('button', { name: 'Editar modalidad' }).click();
    await modality.getByLabel('Nueva modalidad').selectOption('IN_PERSON');
    await modality.getByLabel('Plan presencial').selectOption(f.planId);
    await modality.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect(teacher.getByText('Participación activa', { exact: true })).toBeVisible();
    await page.reload();
    await exerciseCards.nth(1).click();
    await expect(page.getByRole('textbox').first()).toHaveValue('38');
  } finally {
    await staff.close();
    cleanup(f);
  }
});
