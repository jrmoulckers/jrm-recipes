import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecipeEditor, type RecipeEditorValue } from './recipe-editor';
import { ConfirmProvider } from '~/components/ui/confirm-dialog';
import { createRecipeAction, updateRecipeAction } from '~/server/recipes/actions';
import { IntlWrapper } from '~/test/intl';
import en from '~/messages/en.json';
import de from '~/messages/de.json';
import es from '~/messages/es.json';
import ar from '~/messages/ar.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('~/server/recipes/actions', () => ({
  createRecipeAction: vi.fn(),
  updateRecipeAction: vi.fn(),
  importRecipeFromUrlAction: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

beforeAll(() => {
  const proto = Element.prototype;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(createRecipeAction).mockResolvedValue({
    ok: false,
    error: 'Fixture reached the server boundary',
    fieldErrors: { title: ['Fixture reached the server boundary'] },
  });
  vi.mocked(updateRecipeAction).mockResolvedValue({
    ok: false,
    error: 'Fixture reached the server boundary',
    fieldErrors: { title: ['Fixture reached the server boundary'] },
  });
});

afterEach(cleanup);

function initialValue(): RecipeEditorValue {
  return {
    title: 'Quantity correction fixture',
    description: '',
    coverImageUrl: '',
    coverImageAlt: '',
    servings: '4',
    servingsNoun: 'servings',
    prepMinutes: '',
    cookMinutes: '',
    restMinutes: '',
    makeAheadNote: '',
    equipment: '',
    calories: '',
    proteinGrams: '',
    carbsGrams: '',
    fatGrams: '',
    saturatedFatGrams: '',
    sodiumMg: '',
    sugarGrams: '',
    fiberGrams: '',
    difficulty: '',
    cuisines: '',
    mealTypes: '',
    sourceName: '',
    sourceUrl: '',
    notes: '',
    story: '',
    handedDownFrom: '',
    originYear: '',
    originPlace: '',
    visibility: 'private',
    status: 'published',
    groupId: '',
    tags: '',
    dietaryFlags: [],
    ingredients: [
      {
        section: '',
        item: 'Bug loop flour control',
        quantity: '1',
        quantityMax: '2',
        unit: '',
        note: '',
        prep: '',
        stepPosition: '',
        optional: false,
      },
    ],
    steps: [],
  };
}

function renderEditor(
  mode: 'create' | 'edit' = 'create',
  initial = initialValue(),
  locale: 'en' | 'de' | 'es' | 'ar' = 'en',
) {
  const messages = { en, de, es, ar }[locale];
  return render(
    <IntlWrapper locale={locale} messages={messages}>
      <ConfirmProvider>
        <RecipeEditor
          mode={mode}
          recipeId={mode === 'edit' ? 'recipe-1220' : undefined}
          initial={initial}
        />
      </ConfirmProvider>
    </IntlWrapper>,
  );
}

describe('RecipeEditor ingredient quantity correction (#1220)', () => {
  for (const field of ['Quantity', 'Max quantity']) {
    it(`retains malformed ${field} and associated feedback instead of entering Preview`, async () => {
      const user = userEvent.setup();
      renderEditor();
      const input = screen.getByRole('textbox', { name: field });
      fireEvent.change(input, { target: { value: '1..2' } });

      await user.click(screen.getByRole('button', { name: 'Preview' }));

      expect(input).toHaveValue('1..2');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(en.recipeEditor.validation.quantity);
      const errorId = input.getAttribute('aria-describedby');
      expect(errorId).toBeTruthy();
      expect(document.getElementById(errorId!)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('data-state', 'on');
      await waitFor(() => expect(input).toHaveFocus());

      fireEvent.change(input, { target: { value: '1 1/2' } });
      expect(input).not.toHaveAttribute('aria-invalid');
      expect(input).not.toHaveAttribute('aria-describedby');
      expect(document.getElementById(errorId!)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Preview' }));
      expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('data-state', 'on');
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(screen.getByRole('textbox', { name: field })).toHaveValue('1 1/2');
    }, 15_000);
  }

  for (const mode of ['create', 'edit'] as const) {
    for (const field of ['Quantity', 'Max quantity']) {
      it(`blocks the ${mode} save boundary for malformed ${field} and permits correction`, async () => {
        const user = userEvent.setup();
        renderEditor(mode);
        const input = screen.getByRole('textbox', { name: field });
        fireEvent.change(input, { target: { value: '1/0' } });
        const submit = screen.getByRole('button', {
          name: mode === 'edit' ? 'Save changes' : 'Save recipe',
        });

        await user.click(submit);
        await waitFor(() => expect(input).toHaveFocus());
        expect(input).toHaveValue('1/0');
        expect(input).toHaveAccessibleDescription(en.recipeEditor.validation.quantity);
        expect(createRecipeAction).not.toHaveBeenCalled();
        expect(updateRecipeAction).not.toHaveBeenCalled();

        fireEvent.change(input, { target: { value: '1 1/2' } });
        await user.click(submit);
        const action = mode === 'edit' ? updateRecipeAction : createRecipeAction;
        await waitFor(() => expect(action).toHaveBeenCalledOnce());
        const ingredient = {
          item: 'Bug loop flour control',
          quantity: field === 'Quantity' ? 1.5 : 1,
          quantityMax: field === 'Max quantity' ? 1.5 : 2,
        };
        const payload = expect.objectContaining({
          ingredients: [expect.objectContaining(ingredient)],
        });
        if (mode === 'edit')
          expect(updateRecipeAction).toHaveBeenCalledWith('recipe-1220', payload);
        else expect(createRecipeAction).toHaveBeenCalledWith(payload);
      }, 15_000);
    }
  }

  it.each([
    ['1 1/2', '2 1/2', 1.5, 2.5],
    ['1.25', '2.75', 1.25, 2.75],
    ['1,25', '2,75', 1.25, 2.75],
    ['½', '¾', 0.5, 0.75],
    ['0', '0', 0, 0],
    ['', '', undefined, undefined],
    ['   ', '  ', undefined, undefined],
  ] as const)(
    'preserves accepted lower %j and upper %j amounts at save',
    async (lower, upper, quantity, quantityMax) => {
      const user = userEvent.setup();
      const initial = initialValue();
      initial.ingredients[0]!.quantity = lower;
      initial.ingredients[0]!.quantityMax = upper;
      renderEditor('create', initial);

      await user.click(screen.getByRole('button', { name: 'Save recipe' }));

      await waitFor(() => expect(createRecipeAction).toHaveBeenCalledOnce());
      expect(createRecipeAction).toHaveBeenCalledWith(
        expect.objectContaining({
          ingredients: [expect.objectContaining({ quantity, quantityMax })],
        }),
      );
      expect(screen.getByRole('textbox', { name: 'Quantity' })).not.toHaveAttribute('aria-invalid');
    },
    15_000,
  );

  it('keeps an invalid raw amount attached to its row after moving the ingredient', async () => {
    const user = userEvent.setup();
    const initial = initialValue();
    initial.ingredients.push({
      ...initial.ingredients[0]!,
      item: 'Other ingredient',
      quantity: '0',
    });
    renderEditor('create', initial);
    const input = screen.getAllByRole('textbox', { name: 'Quantity' })[0]!;
    fireEvent.change(input, { target: { value: '1..2' } });
    const inputId = input.id;
    const errorId = input.getAttribute('aria-describedby');

    await user.click(
      screen.getAllByRole('button', {
        name: en.recipeEditor.moveDownNamed.replace('{object}', en.recipeEditor.ingredientObject),
      })[0]!,
    );
    await user.click(screen.getByRole('button', { name: 'Preview' }));

    const quantities = screen.getAllByRole('textbox', { name: 'Quantity' });
    expect(quantities[0]).toHaveValue('0');
    expect(quantities[0]).not.toHaveAttribute('aria-invalid');
    const movedInput = quantities[1]!;
    expect(screen.getAllByRole('textbox', { name: 'Ingredient' })[1]).toHaveValue(
      'Bug loop flour control',
    );
    expect(movedInput).toHaveAttribute('id', inputId);
    expect(movedInput).toHaveValue('1..2');
    expect(movedInput).toHaveAttribute('aria-invalid', 'true');
    expect(movedInput).toHaveAttribute('aria-describedby', errorId);
    expect(movedInput).toHaveAccessibleDescription(en.recipeEditor.validation.quantity);
    await waitFor(() => expect(movedInput).toHaveFocus());
  }, 15_000);

  it('does not silently discard malformed quantities on an unnamed draft row', async () => {
    const user = userEvent.setup();
    const initial = initialValue();
    initial.ingredients[0]!.item = '';
    initial.ingredients[0]!.quantity = '1..2';
    renderEditor('create', initial);

    await user.click(screen.getByRole('button', { name: 'Save recipe' }));

    const input = screen.getByRole('textbox', { name: 'Quantity' });
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('1..2');
    expect(input).toHaveAccessibleDescription(en.recipeEditor.validation.quantity);
    expect(createRecipeAction).not.toHaveBeenCalled();
  }, 15_000);

  it.each(['en', 'de', 'es', 'ar'] as const)(
    'associates visible %s correction copy with both amount fields',
    (locale) => {
      const initial = initialValue();
      initial.ingredients[0]!.quantity = '1..2';
      initial.ingredients[0]!.quantityMax = '2..3';
      renderEditor('create', initial, locale);
      const messages = { en, de, es, ar }[locale].recipeEditor;

      for (const label of [messages.quantity, messages.maxQuantity]) {
        const input = screen.getByRole('textbox', { name: label });
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input).toHaveAccessibleDescription(messages.validation.quantity);
        const errorId = input.getAttribute('aria-describedby');
        expect(errorId).toBeTruthy();
        expect(document.getElementById(errorId!)).toHaveTextContent(messages.validation.quantity);
        expect(document.getElementById(errorId!)).toBeVisible();
      }
    },
  );
});
