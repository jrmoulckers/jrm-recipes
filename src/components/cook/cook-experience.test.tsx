import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as React from 'react';

import { IntlWrapper } from '~/test/intl';
import { ThemeProvider } from '~/components/theme/theme-provider';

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
import type { CookRecipe } from './types';
import { IngredientsPanel } from '~/components/recipe/ingredients-panel';
import { UnitPrefsProvider } from '~/components/recipe/unit-prefs-context';
import { cookStorageKey, parseCookState, serializeCookState } from '~/lib/cook-state';
import userEvent from '@testing-library/user-event';

afterEach(cleanup);

// ThemeProvider effects lean on matchMedia, which jsdom does not implement.
// Some blocks below call vi.unstubAllGlobals() (to drop a stubbed speechSynthesis),
// which would also clear this. So (re)apply it before every test, not just once.
function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

// Isolate the per-session "get ready" gate memory (#444) between tests.
beforeEach(() => {
  stubMatchMedia();
  try {
    sessionStorage.clear();
  } catch {
    /* no-op */
  }
});

beforeAll(() => {
  stubMatchMedia();
});

// Cook mode reads the active locale (useCookSession → useLocale) to pick a
// default measurement system, so every render needs the intl provider.
function render(ui: React.ReactElement) {
  return rtlRender(<IntlWrapper>{ui}</IntlWrapper>);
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
    steps: [
      {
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
      },
    ],
    ...overrides,
  };
}

describe('Cook custom timer numeric drafts (issue #1183)', () => {
  beforeEach(() => localStorage.clear());

  function timerForm() {
    render(<CookExperience recipe={makeRecipe()} />);
    const panel = screen.getByRole('region', { name: 'Timers' });
    return {
      panel,
      minutes: within(panel).getByLabelText('Minutes'),
      seconds: within(panel).getByLabelText<HTMLInputElement>('Seconds'),
      label: within(panel).getByLabelText('Timer label'),
      add: within(panel).getByRole('button', { name: 'Add' }),
    };
  }

  it.each([
    ['1e2', '0', '1:40:00'],
    ['2e1', '0', '20:00'],
    ['1', '2e1', '1:20'],
    ['100', '0', '1:40:00'],
    ['', '59', '0:59'],
    ['2', '', '2:00'],
  ])('submits complete numeric drafts %s:%s as %s', (minutes, seconds, expected) => {
    const form = timerForm();
    fireEvent.change(form.label, { target: { value: 'Numeric regression' } });
    fireEvent.input(form.minutes, { target: { value: minutes } });
    fireEvent.input(form.seconds, { target: { value: seconds } });
    expect(form.add).toBeEnabled();
    fireEvent.click(form.add);
    expect(within(form.panel).getByRole('listitem')).toHaveTextContent(expected);
    expect(form.label).toHaveValue('');
    expect(form.minutes).toHaveValue(null);
    expect(form.seconds).toHaveValue(null);
  });

  it.each([
    ['-1', '20'],
    ['1.5', '0'],
    ['1', '60'],
    ['1', '2.5'],
    ['1', '-1'],
    ['1e308', '0'],
    ['1e306', '0'],
    ['', ''],
  ])('rejects invalid or empty totals %s:%s without erasing the draft', (minutes, seconds) => {
    const form = timerForm();
    fireEvent.change(form.label, { target: { value: 'Keep draft' } });
    fireEvent.input(form.minutes, { target: { value: minutes } });
    fireEvent.input(form.seconds, { target: { value: seconds } });
    expect(form.add).toBeDisabled();
    fireEvent.submit(form.add.closest('form')!);
    expect(within(form.panel).queryByRole('listitem')).toBeNull();
    expect(form.label).toHaveValue('Keep draft');
    expect(form.minutes).toHaveValue(minutes === '' ? null : Number(minutes));
    expect(form.seconds).toHaveValue(seconds === '' ? null : Number(seconds));
    fireEvent.input(form.minutes, { target: { value: '2e1' } });
    fireEvent.input(form.seconds, { target: { value: '0' } });
    expect(form.add).toBeEnabled();
    fireEvent.click(form.add);
    expect(within(form.panel).getByRole('listitem')).toHaveTextContent('20:00');
  });

  it('distinguishes native badInput from a genuinely blank seconds draft', () => {
    const form = timerForm();
    fireEvent.input(form.minutes, { target: { value: '2' } });
    expect(form.add).toBeEnabled();
    const validity = vi.spyOn(form.seconds, 'validity', 'get').mockReturnValue({
      ...form.seconds.validity,
      badInput: true,
      valid: false,
    });
    fireEvent.input(form.seconds, { target: { value: '' } });
    expect(form.add).toBeDisabled();
    fireEvent.submit(form.add.closest('form')!);
    expect(within(form.panel).queryByRole('listitem')).toBeNull();
    validity.mockRestore();
    fireEvent.input(form.seconds, { target: { value: '0' } });
    expect(form.add).toBeEnabled();
    fireEvent.click(form.add);
    expect(within(form.panel).getByRole('listitem')).toHaveTextContent('2:00');
  });
});

describe('Recipe detail to Cook selection handoff (#1173)', () => {
  beforeEach(() => localStorage.clear());

  const recipe = makeRecipe({
    cook: 'test-cook',
    servingsNoun: 'servings',
    steps: [makeRecipe().steps[0]!, { ...makeRecipe().steps[0]!, id: 'step-2', position: 2 }],
    ingredients: [
      {
        id: 'spaghetti',
        position: 1,
        section: null,
        quantity: 400,
        quantityMax: null,
        unit: 'g',
        item: 'spaghetti',
        note: null,
        optional: false,
      },
    ],
  });

  function renderDetail() {
    return render(
      <IngredientsPanel
        ingredients={recipe.ingredients}
        baseServings={4}
        servingsNoun="servings"
        recipeContext={{ recipeId: recipe.id, updatedAt: '2026-11-04T00:00:00Z', canEdit: false }}
      />,
    );
  }

  it('carries six metric servings into a resumed Cook session and back without resetting progress', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      cookStorageKey(recipe.id),
      serializeCookState({
        stepIndex: 1,
        servings: 4,
        system: 'us',
        checked: ['spaghetti'],
        timers: {
          'step-1': { duration: 60, remaining: 30, status: 'paused', endsAt: null },
        },
        customTimers: [],
      }),
    );
    const detail = renderDetail();
    await user.click(screen.getByRole('button', { name: 'Metric' }));
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    expect(screen.getByRole('button', { name: /600 g\s*spaghetti/ })).toBeInTheDocument();
    detail.unmount();

    const cook = render(<CookExperience recipe={recipe} />);
    expect(screen.getByRole('button', { name: 'Metric' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /600 g\s*spaghetti/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('link', { name: /exit cook mode/i })).toHaveAttribute(
      'href',
      '/recipes/test-cook/sunday-sauce',
    );
    expect(parseCookState(localStorage.getItem(cookStorageKey(recipe.id)))).toMatchObject({
      stepIndex: 1,
      timers: { 'step-1': { remaining: 30, status: 'paused' } },
    });
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    cook.unmount();

    renderDetail();
    expect(screen.getByRole('button', { name: 'Metric' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /700 g\s*spaghetti/ })).toBeInTheDocument();
  });

  it.each([true, false])('honors saved autoConvert=%s for a fresh Cook session', (autoConvert) => {
    render(
      <UnitPrefsProvider prefs={{ autoConvert, defaultSystem: 'metric' }}>
        <CookExperience recipe={recipe} />
      </UnitPrefsProvider>,
    );
    expect(
      screen.getByRole('button', { name: autoConvert ? 'Metric' : 'Original' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not replace saved units when only servings were explicitly changed', async () => {
    const user = userEvent.setup();
    const detail = renderDetail();
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    detail.unmount();

    render(
      <UnitPrefsProvider prefs={{ autoConvert: true, defaultSystem: 'metric' }}>
        <CookExperience recipe={recipe} />
      </UnitPrefsProvider>,
    );
    expect(screen.getByRole('button', { name: 'Metric' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /500 g\s*spaghetti/ })).toBeInTheDocument();
  });

  it('restores selections only for the current detail recipe', async () => {
    const user = userEvent.setup();
    const detail = renderDetail();
    await user.click(screen.getByRole('button', { name: 'Metric' }));
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    detail.rerender(
      <IntlWrapper>
        <IngredientsPanel
          ingredients={recipe.ingredients}
          baseServings={4}
          servingsNoun="servings"
          recipeContext={{
            recipeId: 'another-recipe',
            updatedAt: '2026-11-04T00:00:00Z',
            canEdit: false,
          }}
        />
      </IntlWrapper>,
    );
    expect(screen.getByRole('button', { name: 'Original' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /400 g\s*spaghetti/ })).toBeInTheDocument();
  });
});

describe('Cook Mode step-video captions (issue #989)', () => {
  it('renders the stored WebVTT track as the default captions', () => {
    const { container } = render(
      <CookExperience
        recipe={makeRecipe({
          steps: [
            {
              ...makeRecipe().steps[0]!,
              videoUrl: 'https://cdn.example.com/step.mp4',
              captionUrl: 'https://cdn.example.com/step.en.vtt',
              captionLanguage: 'en-US',
            },
          ],
        })}
      />,
    );

    const track = container.querySelector('video track[kind="captions"]');
    expect(track).toHaveAttribute('src', 'https://cdn.example.com/step.en.vtt');
    expect(track).toHaveAttribute('srclang', 'en-US');
    expect(track).toHaveAttribute('default');
  });

  it('does not embed a legacy video until captions are added', () => {
    render(
      <CookExperience
        recipe={makeRecipe({
          steps: [
            {
              ...makeRecipe().steps[0]!,
              videoUrl: 'https://cdn.example.com/legacy.mp4',
            },
          ],
        })}
      />,
    );

    expect(document.querySelector('video')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(/unavailable until.*captions/i);
  });
});

describe('Cook Mode chrome safe-area insets (issue #283)', () => {
  it('pads the sticky footer so Previous/Next/Done clear the home indicator and side notch', () => {
    const { container } = render(<CookExperience recipe={makeRecipe()} />);
    const footer = container.querySelector('footer');

    expect(footer).not.toBeNull();
    // Bottom padding is at least the home-indicator inset, floored at the
    // original 0.75rem so non-notched devices/desktop are unchanged (inset -> 0).
    expect(footer?.className).toContain('pb-[max(0.75rem,env(safe-area-inset-bottom))]');
    expect(footer?.className).toContain('pt-3');
    // Landscape side notch: the primary controls never sit under a side inset.
    expect(footer?.className).toContain('pl-[max(0.75rem,env(safe-area-inset-left))]');
    expect(footer?.className).toContain('pr-[max(0.75rem,env(safe-area-inset-right))]');
    expect(footer?.className).toContain('sm:pl-[max(1.25rem,env(safe-area-inset-left))]');
    expect(footer?.className).toContain('sm:pr-[max(1.25rem,env(safe-area-inset-right))]');
  });

  it('pads the sticky header for the status bar and side notch', () => {
    const { container } = render(<CookExperience recipe={makeRecipe()} />);
    const header = container.querySelector('header');
    const row = header?.querySelector('div');

    expect(header).not.toBeNull();
    expect(header?.className).toContain('pt-safe-t');
    expect(row?.className).toContain('pl-[max(0.75rem,env(safe-area-inset-left))]');
    expect(row?.className).toContain('pr-[max(0.75rem,env(safe-area-inset-right))]');
    expect(row?.className).toContain('sm:pl-[max(1.25rem,env(safe-area-inset-left))]');
    expect(row?.className).toContain('sm:pr-[max(1.25rem,env(safe-area-inset-right))]');
  });

  it('gives EmptyCookExperience the same top and side insets', () => {
    const { container } = render(<CookExperience recipe={makeRecipe({ steps: [] })} />);
    const header = container.querySelector('header');
    const row = header?.querySelector('div');

    expect(header).not.toBeNull();
    expect(header?.className).toContain('pt-safe-t');
    expect(row?.className).toContain('pl-[max(1rem,env(safe-area-inset-left))]');
    expect(row?.className).toContain('pr-[max(1rem,env(safe-area-inset-right))]');
  });
});

describe('Cook Mode large-target flag (issue #439)', () => {
  function renderWithTheme(ui: React.ReactElement, theme: 'kitchen' | 'kids') {
    // Skip the Kids-mode "get ready" gate (#444) so these assert step-1 chrome.
    if (theme === 'kids') {
      sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
    }
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme={theme}>{ui}</ThemeProvider>
      </IntlWrapper>,
    );
  }

  it('upsizes Previous/Next to kid-sized targets in Kids mode', () => {
    renderWithTheme(<CookExperience recipe={makeRecipe()} />, 'kids');
    const previous = screen.getByRole('button', { name: 'Previous' });
    // makeRecipe has a single step, so the primary action reads "Finish cooking".
    const done = screen.getByRole('button', { name: 'Finish cooking' });

    // The kid target is taller than the default footer button on every width.
    expect(previous.className).toContain('sm:h-20');
    expect(previous.className).toContain('text-xl');
    expect(done.className).toContain('sm:h-20');
  });

  it('keeps the default control sizing outside Kids mode (no regression)', () => {
    renderWithTheme(<CookExperience recipe={makeRecipe()} />, 'kitchen');
    const previous = screen.getByRole('button', { name: 'Previous' });

    expect(previous.className).toContain('h-16');
    expect(previous.className).not.toContain('sm:h-20');
  });
});

describe('Cook Mode kid-safety callout (issue #423)', () => {
  function renderWithTheme(ui: React.ReactElement, theme: 'kitchen' | 'kids') {
    // Skip the Kids-mode "get ready" gate (#444) so these assert step-1 chrome.
    if (theme === 'kids') {
      sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
    }
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme={theme}>{ui}</ThemeProvider>
      </IntlWrapper>,
    );
  }

  const hotRecipe = () =>
    makeRecipe({
      steps: [
        {
          id: 'step-1',
          position: 1,
          section: null,
          instruction: 'Fry the onions in the hot pan.',
          imageUrl: null,
          imageAlt: null,
          videoUrl: null,
          captionUrl: null,
          captionLanguage: null,
          timerSeconds: null,
          techniques: ['Sauté'],
        },
      ],
    });

  it('warns to ask a grown-up on a hot step in Kids mode', () => {
    renderWithTheme(<CookExperience recipe={hotRecipe()} />, 'kids');
    expect(screen.getByRole('note', { name: /this step is hot/i })).toBeInTheDocument();
  });

  it('does not show the callout outside Kids mode', () => {
    renderWithTheme(<CookExperience recipe={hotRecipe()} />, 'kitchen');
    expect(screen.queryByRole('note', { name: /hot|sharp/i })).toBeNull();
  });

  it('shows no callout on a plain step in Kids mode (no false alarms)', () => {
    renderWithTheme(<CookExperience recipe={makeRecipe()} />, 'kids');
    expect(screen.queryByRole('note', { name: /hot|sharp/i })).toBeNull();
  });
});

describe('Cook Mode get-ready gate (issue #444)', () => {
  function renderKids(recipe: CookRecipe) {
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kids">
          <CookExperience recipe={recipe} />
        </ThemeProvider>
      </IntlWrapper>,
    );
  }

  it("shows the 'Let's get ready!' checklist before step 1 in Kids mode", () => {
    renderKids(makeRecipe());
    expect(screen.getByRole('heading', { name: /let's get ready/i })).toBeInTheDocument();
    // The step-1 chrome isn't rendered until the child proceeds.
    expect(screen.queryByRole('button', { name: 'Finish cooking' })).toBeNull();
  });

  it('shows the grown-up-help item only when the recipe has risky steps', () => {
    const { unmount } = renderKids(makeRecipe()); // "Brown the sausage.". Safe
    expect(screen.queryByText(/cook with a grown-up/i)).toBeNull();
    unmount();

    renderKids(
      makeRecipe({
        steps: [
          {
            id: 'step-1',
            position: 1,
            section: null,
            instruction: 'Fry the onions.',
            imageUrl: null,
            imageAlt: null,
            videoUrl: null,
            captionUrl: null,
            captionLanguage: null,
            timerSeconds: null,
            techniques: null,
          },
        ],
      }),
    );
    expect(screen.getByText(/cook with a grown-up/i)).toBeInTheDocument();
  });

  it('proceeds into step 1 when the child taps the ready button', () => {
    renderKids(makeRecipe());
    fireEvent.click(screen.getByRole('button', { name: /let's cook/i }));

    expect(screen.getByRole('button', { name: 'Finish cooking' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /let's get ready/i })).toBeNull();
  });

  it('goes straight to step 1 in grown-up modes (no gate)', () => {
    rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kitchen">
          <CookExperience recipe={makeRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    expect(screen.queryByRole('heading', { name: /let's get ready/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish cooking' })).toBeInTheDocument();
  });

  it("remembers the choice for the session so it doesn't nag again", () => {
    const recipe = makeRecipe();
    const first = renderKids(recipe);
    fireEvent.click(screen.getByRole('button', { name: /let's cook/i }));
    first.unmount();

    // Re-entering the same recipe's cook session skips the gate.
    renderKids(recipe);
    expect(screen.queryByRole('heading', { name: /let's get ready/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish cooking' })).toBeInTheDocument();
  });
});

describe("Cook Mode 'Read it to me' narration (issue #411)", () => {
  class FakeUtterance {
    text: string;
    rate = 1;
    pitch = 1;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }
  let speakSpy: ReturnType<typeof vi.fn>;
  let cancelSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    speakSpy = vi.fn();
    cancelSpy = vi.fn();
    // This block's afterEach calls unstubAllGlobals, which also clears the
    // shared matchMedia stub, so re-apply it here for every test in the block.
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    vi.stubGlobal('speechSynthesis', { speak: speakSpy, cancel: cancelSpy });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderKids(recipe: CookRecipe) {
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kids">
          <CookExperience recipe={recipe} />
        </ThemeProvider>
      </IntlWrapper>,
    );
  }

  it('reads the current step aloud and toggles to a stop control', () => {
    renderKids(makeRecipe());
    const button = screen.getByRole('button', { name: /read it to me/i });
    fireEvent.click(button);

    expect(speakSpy).toHaveBeenCalledTimes(1);
    const utterance = speakSpy.mock.calls[0]![0] as FakeUtterance;
    expect(utterance.text).toBe('Brown the sausage.');

    const stopButton = screen.getByRole('button', { name: /stop reading/i });
    expect(stopButton).toHaveAttribute('aria-pressed', 'true');
    expect(stopButton).toHaveAttribute('data-variant', 'default');
    fireEvent.click(stopButton);
    expect(cancelSpy).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /read it to me/i })).toBeInTheDocument();
  });

  it('hides the button when speech synthesis is unavailable', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    renderKids(makeRecipe());
    expect(screen.queryByRole('button', { name: /read it to me/i })).toBeNull();
  });
});

describe('Cook Mode Kids countdown ring (issue #442)', () => {
  function timerRecipe(): CookRecipe {
    return makeRecipe({
      steps: [
        {
          id: 'step-1',
          position: 1,
          section: null,
          instruction: 'Wait for the jelly to set.',
          imageUrl: null,
          imageAlt: null,
          videoUrl: null,
          captionUrl: null,
          captionLanguage: null,
          timerSeconds: 300,
          techniques: null,
        },
      ],
    });
  }

  it('renders the depleting ring and keeps the digital readout in Kids mode', () => {
    sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
    const { container } = rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kids">
          <CookExperience recipe={timerRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    expect(container.querySelector('[data-testid="kids-timer-ring"]')).not.toBeNull();
    // Digital countdown is still present (nothing lost).
    expect(screen.getAllByText('5:00').length).toBeGreaterThan(0);
  });

  it('does not render the ring in grown-up modes', () => {
    const { container } = rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kitchen">
          <CookExperience recipe={timerRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    expect(container.querySelector('[data-testid="kids-timer-ring"]')).toBeNull();
    expect(screen.getAllByText('5:00').length).toBeGreaterThan(0);
  });
});

describe('Cook Mode Kids step trail (issue #441)', () => {
  function threeStepRecipe(): CookRecipe {
    const step = (id: string, position: number, instruction: string) => ({
      id,
      position,
      section: null,
      instruction,
      imageUrl: null,
      imageAlt: null,
      videoUrl: null,
      captionUrl: null,
      captionLanguage: null,
      timerSeconds: null,
      techniques: null,
    });
    return makeRecipe({
      steps: [
        step('step-1', 1, 'Mix the batter.'),
        step('step-2', 2, 'Pour into the pan.'),
        step('step-3', 3, 'Let it cool.'),
      ],
    });
  }

  it('shows a tappable step trail that navigates in Kids mode', () => {
    sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
    rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kids">
          <CookExperience recipe={threeStepRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    // One accessible marker per step. The bar is replaced by the trail.
    expect(screen.getByRole('button', { name: 'Go to step 1 of 3' })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Go to step 3 of 3' }));
    expect(screen.getByRole('heading', { name: 'Let it cool.' })).toBeInTheDocument();
  });

  it('keeps the plain progress bar in grown-up modes', () => {
    rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kitchen">
          <CookExperience recipe={threeStepRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to step 1 of 3' })).toBeNull();
  });
});

describe('Cook Mode completion moment (issue #437)', () => {
  /* jsdom doesn't implement the object-URL helpers, so we save/restore them by
     hand rather than vi.spyOn (which needs an existing function). They're only
     reassigned, never invoked detached. */
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-photo');
    URL.revokeObjectURL = vi.fn();
    sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
  });

  afterEach(() => {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  });

  function renderKids() {
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kids">
          <CookExperience recipe={makeRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
  }

  it('shows a celebratory moment instead of navigating on finish', () => {
    renderKids();
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /you did it/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /take a photo/i })).toBeInTheDocument();
  });

  it('previews a captured photo as a keepsake', () => {
    const { container } = renderKids();
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['x'], 'cupcake.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    const img = screen.getByRole('img', { name: /my finished/i });
    expect(img).toHaveAttribute('src', 'blob:mock-photo');
    expect(screen.getByText(/look what i made/i)).toBeInTheDocument();
  });

  it('does not crash when object URLs are unavailable', () => {
    // @ts-expect-error simulate a browser without object-URL support
    URL.createObjectURL = undefined;
    const { container } = renderKids();
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['x'], 'cupcake.png', { type: 'image/png' });
    expect(() => fireEvent.change(input, { target: { files: [file] } })).not.toThrow();
    expect(screen.queryByRole('img', { name: /my finished/i })).toBeNull();
  });

  it('still shows the moment (less loud) in grown-up modes', () => {
    rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme="kitchen">
          <CookExperience recipe={makeRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    expect(screen.getByRole('heading', { name: /nicely done/i })).toBeInTheDocument();
  });
});

describe('Cook Mode collectible badges (issue #413)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    sessionStorage.setItem('heirloom-precook-ready:recipe-1', '1');
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  function renderKids(theme: 'kids' | 'kitchen' = 'kids') {
    return rtlRender(
      <IntlWrapper>
        <ThemeProvider initialTheme={theme}>
          <CookExperience recipe={makeRecipe()} />
        </ThemeProvider>
      </IntlWrapper>,
    );
  }

  it('awards and reveals a badge when a kid finishes cooking', () => {
    renderKids();
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    expect(screen.getByText(/new badges? earned/i)).toBeInTheDocument();
    // Shelf is still collapsed, so the sticker shows exactly once (the reveal).
    expect(screen.getAllByText('I made Sunday Sauce')).toHaveLength(1);
  });

  it('keeps earned badges on a revisitable shelf', () => {
    renderKids();
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    const shelfToggle = screen.getByRole('button', { name: /my badges/i });
    fireEvent.click(shelfToggle);
    expect(shelfToggle).toHaveAttribute('aria-expanded', 'true');
    // Now the sticker appears twice: the reveal and the shelf.
    expect(screen.getAllByText('I made Sunday Sauce')).toHaveLength(2);
  });

  it('does not award or show badges in grown-up mode', () => {
    renderKids('kitchen');
    fireEvent.click(screen.getByRole('button', { name: 'Finish cooking' }));
    expect(screen.queryByText(/new badges? earned/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /my badges/i })).toBeNull();
    expect(window.localStorage.getItem('heirloom-kids-badges')).toBeNull();
  });
});
