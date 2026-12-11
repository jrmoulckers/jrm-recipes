import { expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __bug1186Speech?: {
      spoken: SpeechSynthesisUtterance[];
      restore: () => { descriptor: boolean; reference: boolean; removed: boolean };
    };
  }
}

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
        else Reflect.deleteProperty(window, 'speechSynthesis');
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

export async function withSilentSpeech(page: Page, body: () => Promise<void>) {
  try {
    await installSilentSpeech(page);
    await body();
  } catch (primary) {
    let cleanupFailure: { error: unknown } | undefined;
    try {
      await restoreSpeech(page);
    } catch (secondary) {
      cleanupFailure = { error: secondary };
    }
    if (cleanupFailure) {
      const secondary = cleanupFailure.error;
      throw new AggregateError(
        [primary, secondary],
        `${String(primary)}\n\nSecondary cleanup failure: ${String(secondary)}`,
        { cause: primary },
      );
    }
    throw primary;
  }
  await restoreSpeech(page);
}
