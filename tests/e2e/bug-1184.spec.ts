import { expect, test, type Page, type Route } from '@playwright/test';

import enMessages from '../../src/messages/en.json' with { type: 'json' };

const copy = enMessages.marketing.waitlist;
const email = 'qa@example.invalid';
const recovery = "We couldn't complete your request. Please try again.";
const resolvedError = 'QA controlled unavailable';

test.use({ serviceWorkers: 'block', locale: 'en-US' });

test.beforeEach(async ({ baseURL, context }) => {
  if (
    !baseURL ||
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname) ||
    process.env.E2E_IDENTITY_SELECTOR !== '1' ||
    process.env.NEXT_PUBLIC_APP_URL !== baseURL
  ) {
    throw new Error('#1184 requires the identity-enabled loopback E2E server.');
  }
  await context.addCookies([
    { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
    { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: baseURL },
  ]);
});

async function openWaitlist(page: Page) {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  const input = page.getByRole('textbox', { name: copy.emailLabel, exact: true });
  const form = page.locator('form').filter({ has: input });
  const submit = form.getByRole('button', { name: copy.submit, exact: true });
  await expect(input).toBeVisible();
  return { input, form, submit };
}

async function fulfillAction(
  route: Route,
  result: { ok: false; error: string } | { ok: true; duplicate: boolean },
) {
  await route.fulfill({
    status: 200,
    headers: {
      'content-type': 'text/x-component',
      'x-action-revalidated': '[[],0,0]',
    },
    body: `0:${JSON.stringify({ a: result, f: [], b: 'qa-control' })}\n`,
  });
}

for (const viewport of [
  { width: 1194, height: 1030 },
  { width: 390, height: 844 },
]) {
  test(`waitlist preserves pending, resolved failure, and success at ${viewport.width}px (#1184)`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize(viewport);
    const origin = new URL(baseURL!).origin;
    let requests = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await context.route(
      (url) => url.origin === origin && url.pathname === '/',
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || !request.headers()['next-action']) {
          await route.continue();
          return;
        }
        requests += 1;
        if (requests === 1) {
          await held;
          await fulfillAction(route, { ok: false, error: resolvedError });
        } else {
          await fulfillAction(route, { ok: true, duplicate: false });
        }
      },
    );
    try {
      const { input, form, submit } = await openWaitlist(page);
      await input.fill(email);
      await input.press('Enter');
      await expect.poll(() => requests).toBe(1);
      await expect(form.getByRole('button', { name: copy.joining, exact: true })).toBeDisabled();
      await expect(input).toBeDisabled();
      await page.keyboard.press('Enter');
      expect(requests).toBe(1);
      release();

      await expect(form.getByText(resolvedError, { exact: true })).toBeVisible();
      await expect(input).toHaveAccessibleDescription(resolvedError);
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await expect(input).toHaveValue(email);
      await expect(input).toBeEnabled();
      await expect(submit).toBeEnabled();
      await expect(page.getByText(copy.success, { exact: true })).toHaveCount(0);
      await input.fill('retry@example.invalid');
      await expect(form.getByText(resolvedError, { exact: true })).toHaveCount(0);
      await expect(input).not.toHaveAttribute('aria-describedby');
      await input.press('Enter');
      await expect(page.getByRole('status').filter({ hasText: copy.success })).toBeVisible();
      expect(requests).toBe(2);
    } finally {
      release();
      await context.unrouteAll({ behavior: 'wait' });
    }
  });

  for (const failure of ['HTTP 503', 'network rejection'] as const) {
    test(`waitlist recovers inline from ${failure} at ${viewport.width}px (#1184)`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize(viewport);
      const origin = new URL(baseURL!).origin;
      const errors: string[] = [];
      const onError = (error: Error) => errors.push(error.message);
      let requests = 0;
      await context.route(
        (url) => url.origin === origin && url.pathname === '/',
        async (route) => {
          const request = route.request();
          if (request.method() !== 'POST' || !request.headers()['next-action']) {
            await route.continue();
            return;
          }
          requests += 1;
          if (requests > 1) {
            await fulfillAction(route, { ok: true, duplicate: false });
          } else if (failure === 'HTTP 503') {
            await route.fulfill({ status: 503, body: 'Controlled unavailable response' });
          } else {
            await route.abort('failed');
          }
        },
      );
      try {
        const { input, form, submit } = await openWaitlist(page);
        await input.fill(email);
        // Observe action failures, not service-worker registration during page load.
        page.on('pageerror', onError);
        await submit.click();
        await expect.poll(() => requests).toBe(1);
        await expect(form.getByText(recovery, { exact: true })).toBeVisible();
        await expect(input).toHaveAccessibleDescription(recovery);
        await expect(input).toHaveAttribute('aria-invalid', 'true');
        await expect(input).toHaveValue(email);
        await expect(input).toBeEnabled();
        await expect(submit).toBeEnabled();
        await expect(page.getByText(copy.success, { exact: true })).toHaveCount(0);
        expect(errors).toEqual([]);
        await input.focus();
        await input.press('Enter');
        await expect(page.getByRole('status').filter({ hasText: copy.success })).toBeVisible();
        expect(requests).toBe(2);
        expect(errors).toEqual([]);
      } finally {
        page.off('pageerror', onError);
        await context.unrouteAll({ behavior: 'wait' });
      }
    });
  }
}
