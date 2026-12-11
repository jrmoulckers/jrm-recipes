import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 363, height: 1029 }, deviceScaleFactor: 1.25 });

test('step timer drafts block Preview until corrected without saving (#1229)', async ({ page }) => {
  const baseURL = test.info().project.use.baseURL;
  expect(baseURL, 'Run this regression against the configured loopback server').toBeTruthy();
  const base = new URL(baseURL!);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(base.hostname);

  await page.goto('/recipes/new?flow=full');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const steps = page.locator('#editor-steps');
  const instruction = steps.getByRole('textbox', { name: 'Instruction', exact: true });
  await instruction.fill('Rest the batter, then bake until golden.');
  await steps.getByRole('button', { name: 'More options', exact: true }).click();
  const timer = steps.getByLabel('Timer in minutes', { exact: true });
  const preview = page.getByRole('button', { name: 'Preview', exact: true });
  const edit = page.getByRole('button', { name: 'Edit', exact: true });

  for (const [index, raw] of ['1..2', '-1', 'Infinity', '1441'].entries()) {
    await test.step(`${index + 1}. Reject raw timer ${raw} at the actual Preview control`, async () => {
      await timer.fill(raw);
      await preview.click();
      await expect(preview).toHaveAttribute('aria-pressed', 'false');
      await expect(edit).toHaveAttribute('aria-pressed', 'true');
      await expect(timer).toHaveValue(raw);
      await expect(timer).toHaveAttribute('aria-invalid', 'true');
      const summary = page.getByRole('alert', { name: /please fix/i });
      await expect(summary).toBeVisible();
      await expect(summary).toBeFocused();
      const id = await timer.getAttribute('id');
      expect(id).toBeTruthy();
      const link = summary.getByRole('link', { name: 'Step 1 timer' });
      await expect(link).toHaveAttribute('href', `#${id}`);
      await expect(timer).toHaveAttribute('aria-describedby', `${id}-error`);
      await link.click();
      await expect(timer).toBeFocused();
      await expect(instruction).toHaveValue('Rest the batter, then bake until golden.');
    });
  }

  await timer.fill('1.5');
  await expect(timer).not.toHaveAttribute('aria-invalid');
  await expect(timer).not.toHaveAttribute('aria-describedby');
  await expect(page.getByRole('alert', { name: /please fix/i })).toHaveCount(0);
  await preview.click();
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('1 min 30 s', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Rest the batter, then bake until golden.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/NaN s|-1 min/)).toHaveCount(0);
  await edit.click();
  await expect(timer).toHaveValue('1.5');
  await expect(instruction).toHaveValue('Rest the batter, then bake until golden.');
  await expect(page).toHaveURL(/\/recipes\/new\?flow=full$/);
});
