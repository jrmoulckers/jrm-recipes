import { expect, test } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

declare global {
  interface Window {
    nativeShareProbe: {
      calls: number;
      fileCount: number;
      copied: string[];
      activeGesture: boolean;
      settled: boolean;
      settle: (() => void) | null;
    };
  }
}

test.describe.configure({ retries: 0 });
test.use({ serviceWorkers: 'block', trace: 'on' });

test.beforeEach(async ({ context, baseURL }) => {
  const databaseUrl = process.env.DATABASE_URL;
  const loopback = ['localhost', '127.0.0.1', '[::1]'];
  if (
    !baseURL ||
    !loopback.includes(new URL(baseURL).hostname) ||
    !databaseUrl ||
    !loopback.includes(new URL(databaseUrl).hostname) ||
    process.env.E2E_DISPOSABLE_DATABASE !== '1' ||
    process.env.E2E_IDENTITY_SELECTOR !== '1' ||
    process.env.NEXT_PUBLIC_APP_URL !== baseURL
  ) {
    throw new Error('#1181 requires the disposable loopback DB and guest-enabled E2E server.');
  }
  await context.addCookies([
    { name: 'NEXT_LOCALE', value: 'en', url: baseURL },
    { name: 'heirloom_dev_identity', value: 'e2e_signed_out', url: baseURL },
  ]);
});

for (const files of [false, true]) {
  for (const deferred of [false, true]) {
    for (const outcome of ['NotAllowedError', 'AbortError', 'success']) {
      test(`#1181 native share ${outcome}, warmed files=${files}, after dismissal=${deferred}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width: 1194, height: 1030 });
        await page.addInitScript(
          ({ files, outcome, deferred }) => {
            window.nativeShareProbe = {
              calls: 0,
              fileCount: 0,
              copied: [],
              activeGesture: false,
              settled: false,
              settle: null,
            };
            Object.defineProperties(navigator, {
              canShare: { configurable: true, value: () => files },
              share: {
                configurable: true,
                value: (data: ShareData) => {
                  window.nativeShareProbe.calls += 1;
                  window.nativeShareProbe.fileCount = data.files?.length ?? 0;
                  window.nativeShareProbe.activeGesture = navigator.userActivation.isActive;
                  return new Promise<void>((resolve, reject) => {
                    const settle = () => {
                      window.nativeShareProbe.settled = true;
                      window.nativeShareProbe.settle = null;
                      if (outcome === 'success') resolve();
                      else reject(new DOMException('Controlled native-share result', outcome));
                    };
                    if (deferred) window.nativeShareProbe.settle = settle;
                    else settle();
                  });
                },
              },
              clipboard: {
                configurable: true,
                value: {
                  writeText: async (text: string) => {
                    window.nativeShareProbe.copied.push(text);
                  },
                },
              },
            });
          },
          { files, outcome, deferred },
        );
        const path = await gotoSeededRecipe(page);
        if (path === null) {
          throw new Error('The defect regression requires the existing seeded CI database');
        }
        const downloads: string[] = [];
        page.on('download', (download) => downloads.push(download.suggestedFilename()));

        const more = page.getByRole('button', { name: 'More recipe actions', exact: true });
        await expect(more).toBeEnabled();
        await more.click();
        const trigger = page.getByRole('button', { name: 'Share', exact: true });
        await trigger.click();
        await page
          .getByRole('menuitem', { name: files ? 'Share card…' : 'Share…', exact: true })
          .click();

        await expect.poll(() => page.evaluate(() => window.nativeShareProbe.calls)).toBe(1);
        await expect(page.getByRole('menu')).toHaveCount(0);
        if (deferred) {
          expect(await page.evaluate(() => window.nativeShareProbe.settled)).toBe(false);
          await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
          await expect(page.getByRole('dialog')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);
          await expect(trigger).toHaveCount(0);
          await page.evaluate(() => {
            if (!window.nativeShareProbe.settle) throw new Error('No pending native share');
            window.nativeShareProbe.settle();
          });
        }
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        const probe = await page.evaluate(() => window.nativeShareProbe);
        await testInfo.attach('settled-native-share', {
          body: JSON.stringify({ files, deferred, outcome, retry: testInfo.retry, probe }),
          contentType: 'application/json',
        });
        expect(probe).toEqual({
          calls: 1,
          fileCount: files ? 1 : 0,
          copied: [],
          activeGesture: true,
          settled: true,
          settle: null,
        });
        await expect(page.getByRole('menu')).toHaveCount(0);
        expect(downloads).toEqual([]);

        const errors = page.locator('[data-sonner-toast][data-type="error"]');
        if (outcome === 'NotAllowedError') {
          await expect(errors).toHaveCount(1);
          await expect(errors).toHaveText(
            /Couldn't share the recipe\. Open Share and choose Copy link to share it another way\./,
          );
          await expect(errors.locator('xpath=ancestor::section')).toHaveAttribute(
            'aria-live',
            'polite',
          );
          if (deferred) await more.click();
          await trigger.click();
          await page.getByRole('menuitem', { name: 'Copy link', exact: true }).click();
          await expect
            .poll(() => page.evaluate(() => window.nativeShareProbe.copied.length))
            .toBe(1);
          expect(await page.evaluate(() => window.nativeShareProbe.copied[0])).toContain(path);
          await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveText(
            /Recipe link copied/,
          );
          expect(await page.evaluate(() => window.nativeShareProbe.calls)).toBe(1);
        } else {
          await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
        }
        expect(downloads).toEqual([]);
      });
    }
  }
}
