import { cleanup, render as rtlRender, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';

// Cook Mode calls useRouter() for the "Done" flow. Stub it so the immersive
// chrome renders in jsdom without the App Router runtime.
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  }),
}));

import { CookExperience } from './cook-experience';
import type { CookRecipe, CookStep } from './types';
import type { ReactElement } from 'react';
import { IntlWrapper } from '~/test/intl';
import { cookStorageKey, serializeCookState } from '~/lib/cook-state';
import enMessages from '~/messages/en.json';
import esMessages from '~/messages/es.json';
import deMessages from '~/messages/de.json';
import arMessages from '~/messages/ar.json';

function render(ui: ReactElement) {
  return rtlRender(<IntlWrapper>{ui}</IntlWrapper>);
}

afterEach(cleanup);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

function makeStep(overrides: Partial<CookStep> = {}): CookStep {
  return {
    id: 'step-1',
    position: 1,
    section: null,
    instruction: 'Brown the sausage.',
    imageUrl: null,
    imageAlt: null,
    videoUrl: null,
    captionUrl: null,
    captionLanguage: null,
    timerSeconds: null,
    techniques: null,
    ...overrides,
  };
}

function makeRecipe(overrides: Partial<CookRecipe> = {}): CookRecipe {
  return {
    id: 'recipe-1',
    slug: 'sunday-sauce',
    title: 'Sunday Sauce',
    description: null,
    coverImageUrl: null,
    coverImageAlt: null,
    servings: 4,
    servingsNoun: null,
    prepMinutes: null,
    cookMinutes: null,
    totalMinutes: null,
    notes: null,
    householdId: null,
    nutrition: {},
    ingredients: [],
    steps: [makeStep()],
    ...overrides,
  };
}

describe('Cook Mode accessible names (issue #119)', () => {
  it('names the step timer region with what it is timing and time remaining', () => {
    render(
      <CookExperience
        recipe={makeRecipe({
          steps: [makeStep({ timerSeconds: 600 })],
        })}
      />,
    );

    const timer = screen.getByRole('timer');
    // Not a bare "timer". The name says what it times and the remaining time.
    expect(timer).toHaveAccessibleName(/^Step timer, \d+:\d{2} remaining$/);
  });

  it('gives overview step buttons a descriptive name and marks the current step', async () => {
    const user = userEvent.setup();
    render(
      <CookExperience
        recipe={makeRecipe({
          steps: [
            makeStep({ id: 's1', instruction: 'Brown the sausage.' }),
            makeStep({
              id: 's2',
              position: 2,
              section: 'Sauce',
              instruction: 'Simmer the tomatoes.',
            }),
          ],
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /overview/i }));

    // Names carry the step number AND its section/instruction. Never "button, 1".
    const first = screen.getByRole('button', {
      name: 'Go to step 1: Brown the sausage.',
    });
    const second = screen.getByRole('button', {
      name: 'Go to step 2: Sauce',
    });

    // The current step is programmatically indicated.
    expect(first).toHaveAttribute('aria-current', 'step');
    expect(second).not.toHaveAttribute('aria-current');
  });
});

describe('Cook Mode step navigation focus + announcement (issue #127)', () => {
  const twoStep = makeRecipe({
    steps: [
      makeStep({ id: 's1', instruction: 'Brown the sausage.' }),
      makeStep({ id: 's2', position: 2, instruction: 'Simmer the tomatoes.' }),
    ],
  });

  describe('Cook Mode localized step announcements (#1194)', () => {
    const catalogs = [
      { locale: 'en', messages: enMessages },
      { locale: 'es', messages: esMessages },
      { locale: 'de', messages: deMessages },
      { locale: 'ar', messages: arMessages },
    ] as const;
    const recipe = makeRecipe({
      steps: [
        makeStep({ id: 's1', instruction: 'Brown the sausage.' }),
        makeStep({ id: 's2', position: 2, instruction: 'Simmer the tomatoes.' }),
        makeStep({ id: 's3', position: 3, instruction: 'Serve the sauce.' }),
      ],
    });

    it.each(catalogs)(
      '$locale announces pointer, keyboard, and overview navigation',
      async ({ locale, messages }) => {
        const user = userEvent.setup();
        const t = createTranslator({ locale, messages, namespace: 'cook' });
        rtlRender(
          <IntlWrapper locale={locale} messages={messages}>
            <CookExperience recipe={recipe} />
          </IntlWrapper>,
        );
        const status = screen.getByRole('status');
        expect(status).toHaveAttribute('aria-live', 'polite');
        expect(status).toBeEmptyDOMElement();
        expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();

        await user.click(screen.getByRole('button', { name: t('nav.next') }));
        expect(status.textContent).toBe(t('step.announcement', { current: 2, total: 3 }));
        expect(
          screen.getByRole('heading', { level: 1, name: 'Simmer the tomatoes.' }),
        ).toHaveFocus();

        await user.click(screen.getByRole('button', { name: t('nav.previous') }));
        expect(status.textContent).toBe(t('step.announcement', { current: 1, total: 3 }));
        expect(screen.getByRole('heading', { level: 1, name: 'Brown the sausage.' })).toHaveFocus();

        await user.keyboard('{ArrowRight}');
        expect(status.textContent).toBe(t('step.announcement', { current: 2, total: 3 }));
        expect(
          screen.getByRole('heading', { level: 1, name: 'Simmer the tomatoes.' }),
        ).toHaveFocus();
        await user.keyboard('{ArrowLeft}');
        expect(status.textContent).toBe(t('step.announcement', { current: 1, total: 3 }));

        await user.click(screen.getByRole('button', { name: t('overview.button') }));
        await user.click(
          within(screen.getByRole('dialog')).getByRole('button', {
            name: t('a11y.goToStep', { position: 3, title: 'Serve the sauce.' }),
          }),
        );
        expect(status.textContent).toBe(t('step.announcement', { current: 3, total: 3 }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(
          screen.getByRole('heading', { level: 1, name: 'Serve the sauce.' }),
        ).toBeInTheDocument();
      },
    );

    it.each(catalogs)(
      '$locale suppresses restored-step announcements until navigation',
      async ({ locale, messages }) => {
        localStorage.setItem(
          cookStorageKey(recipe.id),
          serializeCookState({
            stepIndex: 1,
            servings: 4,
            system: 'us',
            checked: [],
            timers: {},
            customTimers: [],
          }),
        );
        const user = userEvent.setup();
        const t = createTranslator({ locale, messages, namespace: 'cook' });
        rtlRender(
          <IntlWrapper locale={locale} messages={messages}>
            <CookExperience recipe={recipe} />
          </IntlWrapper>,
        );
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        expect(
          screen.getByRole('heading', { level: 1, name: 'Simmer the tomatoes.' }),
        ).not.toHaveFocus();

        await user.click(screen.getByRole('button', { name: t('nav.previous') }));
        expect(screen.getByRole('status').textContent).toBe(
          t('step.announcement', { current: 1, total: 3 }),
        );
        expect(screen.getByRole('heading', { level: 1, name: 'Brown the sausage.' })).toHaveFocus();
      },
    );

    it('uses the active catalog without stealing focus on locale changes or unrelated renders', async () => {
      const user = userEvent.setup();
      const { rerender } = rtlRender(
        <IntlWrapper>
          <CookExperience recipe={recipe} />
        </IntlWrapper>,
      );
      const inGerman = (
        <IntlWrapper locale="de" messages={deMessages}>
          <CookExperience recipe={recipe} />
        </IntlWrapper>
      );
      rerender(inGerman);
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();

      await user.click(screen.getByRole('button', { name: deMessages.cook.nav.next }));
      expect(screen.getByRole('status').textContent).toBe('Schritt 2 von 3');
      const previous = screen.getByRole('button', {
        name: deMessages.cook.nav.previous,
      });
      previous.focus();
      const mutations = vi.fn();
      const observer = new MutationObserver(mutations);
      observer.observe(screen.getByRole('status'), {
        childList: true,
        characterData: true,
        subtree: true,
      });
      rerender(
        <IntlWrapper locale="de" messages={deMessages}>
          <CookExperience recipe={{ ...recipe }} />
        </IntlWrapper>,
      );
      await Promise.resolve();
      observer.disconnect();
      expect(mutations).not.toHaveBeenCalled();
      expect(previous).toHaveFocus();

      rerender(
        <IntlWrapper locale="es" messages={esMessages}>
          <CookExperience recipe={recipe} />
        </IntlWrapper>,
      );
      const t = createTranslator({ locale: 'es', messages: esMessages, namespace: 'cook' });
      expect(screen.getByRole('status').textContent).toBe(
        t('step.announcement', { current: 2, total: 3 }),
      );
      expect(previous).toHaveFocus();
    });
  });

  it('does not yank focus or announce anything on initial load', () => {
    render(<CookExperience recipe={twoStep} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('heading', { level: 1, name: 'Brown the sausage.' })).not.toHaveFocus();
  });

  it('moves focus to the new step heading and announces the position', async () => {
    const user = userEvent.setup();
    render(<CookExperience recipe={twoStep} />);

    await user.click(screen.getByRole('button', { name: /next/i }));

    const heading = screen.getByRole('heading', {
      level: 1,
      name: 'Simmer the tomatoes.',
    });
    // Heading is focusable only programmatically and receives focus on nav.
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(heading).toHaveFocus();
    // A single, meaningful status message reinforces the new position.
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 2');
  });
});
