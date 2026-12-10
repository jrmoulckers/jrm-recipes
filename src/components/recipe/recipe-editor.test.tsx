import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { RecipeEditor, type RecipeEditorValue } from './recipe-editor';
import type { ReactElement } from 'react';
import { IntlWrapper } from '~/test/intl';
import { ConfirmProvider } from '~/components/ui/confirm-dialog';

function render(ui: ReactElement) {
  return rtlRender(
    <IntlWrapper>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </IntlWrapper>,
  );
}

vi.mock('~/server/recipes/actions', () => ({
  createRecipeAction: vi.fn(),
  importRecipeFromUrlAction: vi.fn(),
  updateRecipeAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Radix Popover (the visibility settings popdown) relies on pointer-capture +
// scrollIntoView, absent in jsdom.
beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

afterEach(cleanup);

const EDITOR_TEST_TIMEOUT_MS = 15_000;

// iOS Safari zooms the viewport when a focused control renders below 16px, and
// never zooms back out. Every native <select> in the editor must therefore
// match the Input/Textarea primitives: text-base (16px) on mobile, compact
// text-sm only from md up. The trigger also has to stay a 44px touch target.
function expectNoIosZoom(select: Element) {
  expect(select).toHaveClass('text-base', 'md:text-sm', 'h-11');
  expect(select).not.toHaveClass('text-sm');
}

describe('RecipeEditor view toggle', () => {
  it(
    'uses the shared segmented-control states when switching views',
    async () => {
      const user = userEvent.setup();
      render(<RecipeEditor mode="create" />);

      const edit = screen.getByRole('button', { name: 'Edit' });
      const preview = screen.getByRole('button', { name: 'Preview' });

      expect(edit).toHaveAttribute('data-state', 'on');
      expect(preview).toHaveAttribute('data-state', 'off');

      await user.click(preview);

      expect(edit).toHaveAttribute('data-state', 'off');
      expect(preview).toHaveAttribute('data-state', 'on');
    },
    EDITOR_TEST_TIMEOUT_MS,
  );
});

describe('RecipeEditor floating duration summary (#1191)', () => {
  function summary() {
    const container = screen.getByText('New recipe', {
      exact: true,
      selector: 'span',
    }).parentElement;
    if (!container) throw new Error('The floating recipe summary is missing.');
    return within(container);
  }

  it.each(['Prep (min)', 'Cook (min)', 'Rest / Inactive Time'])(
    'uses payload numeric interpretation for %s without accepting invalid prefixes',
    (label) => {
      render(<RecipeEditor mode="create" />);
      const input = screen.getByLabelText(label, { exact: true });

      for (const [value, expected] of [
        ['1e2', '1 hr 40 min'],
        ['100', '1 hr 40 min'],
        ['15', '15 min'],
        [' 15 ', '15 min'],
        ['', null],
        ['0', null],
        ['   ', null],
        ['12oops', null],
        ['1e', null],
        ['Infinity', null],
      ] as const) {
        fireEvent.change(input, { target: { value } });
        if (expected === null) {
          expect(summary().queryByText(/\b(?:hr|min)\b/)).not.toBeInTheDocument();
        } else {
          expect(summary().getByText(expected, { exact: true })).toBeVisible();
        }
      }
    },
    EDITOR_TEST_TIMEOUT_MS,
  );

  it(
    'totals prep, cook and rest with the same numeric interpretation',
    () => {
      render(<RecipeEditor mode="create" />);
      fireEvent.change(screen.getByLabelText('Prep (min)', { exact: true }), {
        target: { value: '1e2' },
      });
      fireEvent.change(screen.getByLabelText('Cook (min)', { exact: true }), {
        target: { value: '20' },
      });
      fireEvent.change(screen.getByLabelText('Rest / Inactive Time', { exact: true }), {
        target: { value: '5' },
      });
      expect(summary().getByText('2 hr 5 min', { exact: true })).toBeVisible();

      fireEvent.change(screen.getByLabelText('Prep (min)', { exact: true }), {
        target: { value: '100' },
      });
      expect(summary().getByText('2 hr 5 min', { exact: true })).toBeVisible();
      fireEvent.change(screen.getByLabelText('Cook (min)', { exact: true }), {
        target: { value: '2e1' },
      });
      expect(summary().getByText('2 hr 5 min', { exact: true })).toBeVisible();
      fireEvent.change(screen.getByLabelText('Cook (min)', { exact: true }), {
        target: { value: '20oops' },
      });
      expect(summary().getByText('1 hr 45 min', { exact: true })).toBeVisible();
    },
    EDITOR_TEST_TIMEOUT_MS,
  );
});

describe('RecipeEditor unit suggestions', () => {
  it(
    'loads food-specific units after the editor becomes interactive',
    async () => {
      const user = userEvent.setup();
      render(<RecipeEditor mode="create" />);

      await user.type(screen.getByLabelText('Ingredient'), 'chicken breast');

      const unitInput = screen.getByPlaceholderText('e.g. cups');
      await waitFor(() => {
        const listId = unitInput.getAttribute('list');
        const firstOption = listId
          ? (document.getElementById(listId) as HTMLDataListElement | null)?.options[0]
          : undefined;
        expect(firstOption).toHaveValue('lb');
      });
    },
    EDITOR_TEST_TIMEOUT_MS,
  );
});

// Visibility + Status now live behind a "Visibility settings" popdown, so the
// guard tests open it to reach those selects (they portal to document.body).
async function openVisibilityPopdown(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /visibility settings/i }));
  await screen.findByLabelText('Who can see this?');
}

describe('RecipeEditor native selects (iOS zoom guard)', () => {
  it(
    'renders the default selects at >=16px on mobile and compact on desktop',
    async () => {
      const user = userEvent.setup();
      render(<RecipeEditor mode="create" />);
      await openVisibilityPopdown(user);

      // Difficulty (main form) plus the per-row ingredient Group and step Section
      // selects, plus Visibility and Status revealed by the popdown (#425). The
      // iOS zoom guard below must hold for every one of them.
      const selects = Array.from(document.querySelectorAll('select'));
      expect(selects.length).toBeGreaterThanOrEqual(4);
      for (const select of selects) expectNoIosZoom(select);
    },
    EDITOR_TEST_TIMEOUT_MS,
  );

  it(
    'keeps the same sizing on the conditional group select',
    async () => {
      const groupInitial: RecipeEditorValue = {
        title: '',
        description: '',
        coverImageUrl: '',
        coverImageAlt: '',
        servings: '4',
        servingsNoun: 'servings',
        prepMinutes: '',
        cookMinutes: '',
        calories: '',
        proteinGrams: '',
        carbsGrams: '',
        fatGrams: '',
        saturatedFatGrams: '',
        sodiumMg: '',
        sugarGrams: '',
        fiberGrams: '',
        difficulty: '',
        cuisine: '',
        sourceName: '',
        sourceUrl: '',
        notes: '',
        visibility: 'group',
        status: 'published',
        groupId: 'g1',
        tags: '',
        dietaryFlags: [],
        ingredients: [],
        steps: [],
      };

      const user = userEvent.setup();
      render(
        <RecipeEditor
          mode="create"
          initial={groupInitial}
          groups={[{ id: 'g1', name: 'Family' }]}
        />,
      );
      await openVisibilityPopdown(user);

      // Group visibility reveals the conditional Group select inside the popdown
      // alongside Visibility and Status. Difficulty stays in the main form. Every
      // one of them is guarded.
      const selects = Array.from(document.querySelectorAll('select'));
      expect(selects.length).toBeGreaterThanOrEqual(4);
      for (const select of selects) expectNoIosZoom(select);
    },
    EDITOR_TEST_TIMEOUT_MS,
  );
});
