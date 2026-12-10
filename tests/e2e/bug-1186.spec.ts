import { expect, test, type Page } from '@playwright/test';

import { gotoSeededRecipe } from './recipe-paths';

declare global {
  interface Window {
    __bug1186Speech?: {
      spoken: SpeechSynthesisUtterance[];
      restore: () => { descriptor: boolean; reference: boolean; removed: boolean };
    };
  }
}

async function emitSpeechEvent(page: Page, index: number, error?: SpeechSynthesisErrorCode) {
  await page.evaluate(
    ({ index, error }) => {
      const utterance = window.__bug1186Speech?.spoken[index];
      if (!utterance) throw new Error(`No captured native utterance at ${index}`);
      const event = error
        ? new SpeechSynthesisErrorEvent('error', { utterance, error })
        : new SpeechSynthesisEvent('end', { utterance });
      utterance.dispatchEvent(event);
    },
    { index, error },
  );
}

test.describe.configure({ retries: 0 });

async function installSilentSpeech(page: Page) {
  await page.addInitScript(() => {
    if (typeof SpeechSynthesisUtterance !== 'function') {
      throw new Error('This regression requires real native utterance EventTargets');
    }
    const descriptor = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    const original = window.speechSynthesis;
    const spoken: SpeechSynthesisUtterance[] = [];
    let active: SpeechSynthesisUtterance | null = null;
    const synthesis = {
      paused: false,
      speak: (utterance: SpeechSynthesisUtterance) => {
        if (synthesis.paused) throw new Error('Retry left native synthesis paused');
        active = utterance;
        spoken.push(utterance);
      },
      cancel: () => {
        const canceled = active;
        active = null;
        if (canceled) {
          canceled.dispatchEvent(
            new SpeechSynthesisErrorEvent('error', {
              utterance: canceled,
              error: 'interrupted',
            }),
          );
        }
      },
      pause: () => {
        synthesis.paused = true;
      },
      resume: () => {
        synthesis.paused = false;
      },
    };
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: synthesis,
    });
    window.__bug1186Speech = {
      spoken,
      restore: () => {
        if (descriptor) Object.defineProperty(window, 'speechSynthesis', descriptor);
        else delete (window as Partial<Window>).speechSynthesis;
        delete window.__bug1186Speech;
        const restored = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
        return {
          descriptor:
            descriptor === undefined
              ? restored === undefined
              : restored !== undefined &&
                (['configurable', 'enumerable', 'writable', 'value', 'get', 'set'] as const).every(
                  (key) => Object.is(descriptor[key], restored[key]),
                ),
          reference: window.speechSynthesis === original,
          removed: !Object.hasOwn(window, '__bug1186Speech'),
        };
      },
    };
  });
}

async function restoreSpeech(page: Page) {
  const restored = await page.evaluate(() => {
    if (!window.__bug1186Speech) throw new Error('Silent speech mock disappeared before cleanup');
    return window.__bug1186Speech.restore();
  });
  expect(restored).toEqual({ descriptor: true, reference: true, removed: true });
}

test('native read-aloud failures clear playback and allow keyboard retry (#1186)', async ({
  page,
}) => {
  await installSilentSpeech(page);
  try {
    const path = await gotoSeededRecipe(page);
    expect(path, 'The narration regression requires the seeded recipe').not.toBeNull();
    const group = page.getByRole('group', { name: 'Read this recipe aloud' });
    const steps = page.locator('[id^="recipe-step-"]');
    const total = await steps.count();
    expect(total).toBeGreaterThan(1);
    const highlighted = page.locator('[data-reading-step]');
    const spokenCount = () =>
      page.evaluate(() => {
        if (!window.__bug1186Speech) throw new Error('Silent speech mock is not installed');
        return window.__bug1186Speech.spoken.length;
      });
    const assertIdle = async () => {
      await expect(group.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);
      await expect(group.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
      await expect(group.getByRole('button', { name: 'Stop reading' })).toHaveCount(0);
      await expect(group.getByText(/Step \d+ of \d+/)).toHaveCount(0);
      await expect(highlighted).toHaveCount(0);
    };

    await group.getByRole('button', { name: 'Read this to me' }).click();
    await expect(highlighted).toHaveAttribute('id', 'recipe-step-0');
    expect(await spokenCount()).toBe(1);
    await emitSpeechEvent(page, 0);
    await expect(highlighted).toHaveAttribute('id', 'recipe-step-1');
    expect(await spokenCount()).toBe(2);
    await emitSpeechEvent(page, 1, 'not-allowed');
    await assertIdle();
    await expect(group.getByRole('alert')).toHaveText(
      "Read-aloud stopped because your device couldn't play the audio. Try reading again.",
    );
    const retry = group.getByRole('button', { name: 'Try reading again' });
    await expect(retry).toHaveAccessibleDescription(
      "Read-aloud stopped because your device couldn't play the audio. Try reading again.",
    );
    await retry.focus();
    await retry.press('Enter');
    await expect(group.getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
    await expect(group.getByRole('alert')).toHaveCount(0);
    await expect(highlighted).toHaveAttribute('id', 'recipe-step-0');
    await emitSpeechEvent(page, 1);
    await emitSpeechEvent(page, 1, 'synthesis-failed');
    expect(await spokenCount()).toBe(3);
    await expect(highlighted).toHaveAttribute('id', 'recipe-step-0');
    await group.getByRole('button', { name: 'Pause', exact: true }).click();
    await group.getByRole('button', { name: 'Resume', exact: true }).click();
    expect(await spokenCount()).toBe(3);
    await group.getByRole('button', { name: 'Stop reading' }).click();
    await emitSpeechEvent(page, 2, 'interrupted');
    await emitSpeechEvent(page, 2);
    await assertIdle();
    await expect(group.getByRole('alert')).toHaveCount(0);

    await group.getByRole('button', { name: 'Read this to me' }).click();
    await group.getByRole('button', { name: 'Pause', exact: true }).click();
    await emitSpeechEvent(page, 3, 'synthesis-failed');
    await assertIdle();
    await expect(retry).toBeVisible();
    await retry.press('Enter');
    await expect(highlighted).toHaveAttribute('id', 'recipe-step-0');
    for (let step = 0; step < total; step += 1) {
      await expect(group.getByText(`Step ${step + 1} of ${total}`, { exact: true })).toBeVisible();
      await emitSpeechEvent(page, 4 + step);
    }
    await assertIdle();
    await emitSpeechEvent(page, 4 + total - 1, 'synthesis-failed');
    await expect(group.getByRole('alert')).toHaveCount(0);
    await expect(group.getByRole('button', { name: 'Read this to me' })).toBeVisible();
    expect(await spokenCount()).toBe(4 + total);
  } finally {
    await restoreSpeech(page);
  }
});

test('a paused native speech failure clears false resumability (#1186)', async ({ page }) => {
  await installSilentSpeech(page);
  try {
    expect(await gotoSeededRecipe(page)).not.toBeNull();
    const group = page.getByRole('group', { name: 'Read this recipe aloud' });
    await group.getByRole('button', { name: 'Read this to me' }).click();
    await emitSpeechEvent(page, 0);
    await expect(page.locator('[data-reading-step]')).toHaveAttribute('id', 'recipe-step-1');
    await group.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    await emitSpeechEvent(page, 1, 'synthesis-failed');
    await expect(group.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
    await expect(group.getByText(/Step \d+ of \d+/)).toHaveCount(0);
    await expect(page.locator('[data-reading-step]')).toHaveCount(0);
    await expect(group.getByRole('alert')).toHaveText(
      "Read-aloud stopped because your device couldn't play the audio. Try reading again.",
    );
    const retry = group.getByRole('button', { name: 'Try reading again' });
    await retry.focus();
    await retry.press('Enter');
    await expect(group.getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
    await expect(page.locator('[data-reading-step]')).toHaveAttribute('id', 'recipe-step-0');
    await group.getByRole('button', { name: 'Stop reading' }).click();
    await expect(group.getByRole('alert')).toHaveCount(0);
  } finally {
    await restoreSpeech(page);
  }
});
