import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecipeEditor } from './recipe-editor';
import { ConfirmProvider } from '~/components/ui/confirm-dialog';
import { SUPPORTED_LOCALES, type Locale } from '~/config/i18n';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import { createRecipeAction, updateRecipeAction } from '~/server/recipes/actions';
import { IntlWrapper } from '~/test/intl';
import { toast } from 'sonner';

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

vi.mock('~/components/recipe/recipe-preview', () => ({
  RecipePreview: ({ recipe }: { recipe: { servings?: number } }) => (
    <output data-testid="servings-preview">{recipe.servings ?? 'omitted'}</output>
  ),
}));

const messages = { en, es, de, ar };
const invalidDrafts = ['0', '-1', ' 1.5 ', '1001', 'nope', '4people', 'NaN', 'Infinity', '1e309'];
const validDrafts = [
  { raw: '', value: undefined },
  { raw: '  ', value: undefined },
  { raw: '1', value: 1 },
  { raw: '1000', value: 1000 },
  { raw: ' 4 ', value: 4 },
  { raw: '+4', value: 4 },
  { raw: '4.0', value: 4 },
  { raw: '4e0', value: 4 },
  { raw: '0x10', value: 16 },
];

function renderEditor(mode: 'create' | 'edit' = 'create', locale: Locale = 'en') {
  return render(
    <IntlWrapper locale={locale} messages={messages[locale]}>
      <ConfirmProvider>
        <RecipeEditor
          mode={mode}
          recipeId={mode === 'edit' ? 'recipe-1224' : undefined}
          groups={[{ id: 'group-1224', name: 'Family' }]}
        />
      </ConfirmProvider>
    </IntlWrapper>,
  );
}

function changeServings(raw: string, locale: Locale = 'en') {
  const field = screen.getByLabelText(messages[locale].recipeEditor.fields.servings);
  fireEvent.change(field, { target: { value: raw } });
  return field;
}

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(createRecipeAction).mockResolvedValue({ ok: false, error: 'Test save stopped' });
  vi.mocked(updateRecipeAction).mockResolvedValue({ ok: false, error: 'Test save stopped' });
});

afterEach(cleanup);

describe('RecipeEditor servings validation (#1224)', () => {
  it.each(invalidDrafts)(
    'blocks Preview for %j and retains the exact draft',
    async (raw) => {
      const user = userEvent.setup();
      renderEditor();
      const field = changeServings(raw);

      await user.click(screen.getByRole('button', { name: 'Preview' }));

      expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('data-state', 'on');
      expect(screen.queryByTestId('servings-preview')).not.toBeInTheDocument();
      expect(field).toHaveValue(raw);
      await waitFor(() => expect(field).toHaveFocus());
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAttribute('aria-describedby', 'recipe-field-servings-error');
      expect(document.getElementById('recipe-field-servings-error')).toHaveTextContent(
        en.recipeEditor.validation.servings,
      );
      expect(createRecipeAction).not.toHaveBeenCalled();
      expect(updateRecipeAction).not.toHaveBeenCalled();
    },
    15_000,
  );

  describe.each(['create', 'edit'] as const)('%s submission', (mode) => {
    it.each(invalidDrafts)(
      'blocks the action for %j until corrected',
      async (raw) => {
        const user = userEvent.setup();
        renderEditor(mode);
        fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Pie' } });
        const field = changeServings(raw);
        const save = screen.getAllByRole('button', {
          name: mode === 'edit' ? 'Save changes' : 'Save recipe',
        })[0]!;

        await act(async () => {
          await user.click(save);
        });

        expect(createRecipeAction).not.toHaveBeenCalled();
        expect(updateRecipeAction).not.toHaveBeenCalled();
        await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
        expect(field).toHaveValue(raw);
        await waitFor(() => expect(field).toHaveFocus());

        changeServings('4');
        expect(field).not.toHaveAttribute('aria-invalid');
        expect(document.getElementById('recipe-field-servings-error')).toBeNull();
        await act(async () => {
          await user.click(save);
        });

        if (mode === 'edit') {
          await waitFor(() =>
            expect(updateRecipeAction).toHaveBeenCalledWith(
              'recipe-1224',
              expect.objectContaining({ servings: 4 }),
            ),
          );
          expect(createRecipeAction).not.toHaveBeenCalled();
        } else {
          await waitFor(() =>
            expect(createRecipeAction).toHaveBeenCalledWith(
              expect.objectContaining({ servings: 4 }),
            ),
          );
          expect(updateRecipeAction).not.toHaveBeenCalled();
        }
      },
      15_000,
    );

    it.each(validDrafts)(
      'passes optional or valid draft $raw as $value without changing the draft',
      async ({ raw, value }) => {
        const user = userEvent.setup();
        renderEditor(mode);
        fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Pie' } });
        const action = mode === 'edit' ? updateRecipeAction : createRecipeAction;
        const save = screen.getAllByRole('button', {
          name: mode === 'edit' ? 'Save changes' : 'Save recipe',
        })[0]!;
        const field = changeServings(raw);
        await act(async () => {
          await user.click(save);
        });
        await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
        if (mode === 'edit') {
          expect(updateRecipeAction).toHaveBeenLastCalledWith(
            'recipe-1224',
            expect.objectContaining({ servings: value }),
          );
        } else {
          expect(createRecipeAction).toHaveBeenLastCalledWith(
            expect.objectContaining({ servings: value }),
          );
        }
        expect(field).toHaveValue(raw);
        expect(field).not.toHaveAttribute('aria-invalid');
      },
      15_000,
    );
  });

  it('previews valid optional values without requiring a title or saving', async () => {
    const user = userEvent.setup();
    renderEditor();

    for (const { raw, value } of validDrafts) {
      changeServings(raw);
      await user.click(screen.getByRole('button', { name: 'Preview' }));
      expect(await screen.findByTestId('servings-preview')).toHaveTextContent(
        String(value ?? 'omitted'),
      );
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(screen.getByLabelText('Servings', { exact: true })).toHaveValue(raw);
    }
    expect(createRecipeAction).not.toHaveBeenCalled();
    expect(updateRecipeAction).not.toHaveBeenCalled();
  }, 15_000);

  it('clears a rejected draft by making the optional field blank', async () => {
    const user = userEvent.setup();
    renderEditor();
    const field = changeServings('0');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(field).toHaveAttribute('aria-invalid', 'true');

    changeServings('');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(document.getElementById('recipe-field-servings-error')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByTestId('servings-preview')).toHaveTextContent('omitted');
    expect(createRecipeAction).not.toHaveBeenCalled();
    expect(updateRecipeAction).not.toHaveBeenCalled();
  }, 15_000);

  it.each(SUPPORTED_LOCALES)(
    'localizes associated feedback and correction in %s',
    async (locale) => {
      const user = userEvent.setup();
      const copy = messages[locale].recipeEditor;
      renderEditor('create', locale);
      const field = changeServings('1.5', locale);

      await user.click(screen.getByRole('button', { name: copy.preview }));

      const summary = screen.getByRole('alert');
      const link = within(summary).getByRole('link', { name: copy.fields.servings });
      expect(link).toHaveAttribute('href', '#recipe-field-servings');
      expect(document.getElementById('recipe-field-servings-error')).toHaveTextContent(
        copy.validation.servings,
      );
      await waitFor(() => expect(field).toHaveFocus());
      await user.click(link);
      expect(field).toHaveFocus();

      changeServings('4', locale);
      expect(field).not.toHaveAttribute('aria-invalid');
      expect(field).not.toHaveAttribute('aria-describedby');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: copy.preview }));
      expect(await screen.findByTestId('servings-preview')).toHaveTextContent('4');
    },
    15_000,
  );

  it('keeps title and missing-group submission precedence before invalid servings', async () => {
    const user = userEvent.setup();
    renderEditor();
    const field = changeServings('1.5');
    const save = screen.getAllByRole('button', { name: 'Save recipe' })[0]!;

    await user.click(save);
    await waitFor(() =>
      expect(toast.error).toHaveBeenLastCalledWith(en.recipeEditor.validation.titleToast),
    );
    expect(field).not.toHaveAttribute('aria-invalid');
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Pie' } });
    await user.click(screen.getByRole('button', { name: /visibility settings/i }));
    await user.selectOptions(await screen.findByLabelText('Who can see this?'), 'group');
    await user.keyboard('{Escape}');
    await user.click(save);

    await waitFor(() =>
      expect(toast.error).toHaveBeenLastCalledWith(en.recipeEditor.validation.groupToast),
    );
    expect(field).toHaveValue('1.5');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(createRecipeAction).not.toHaveBeenCalled();
    expect(updateRecipeAction).not.toHaveBeenCalled();
  }, 15_000);

  it('retains the first-invalid quantity focus before servings and accepts mixed-fraction correction', async () => {
    const user = userEvent.setup();
    renderEditor();
    const field = changeServings('1.5');
    const quantity = screen.getByRole('textbox', { name: 'Quantity' });
    fireEvent.change(quantity, { target: { value: 'nope' } });

    await user.click(screen.getByRole('button', { name: 'Preview' }));

    await waitFor(() => expect(quantity).toHaveFocus());
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(quantity).toHaveValue('nope');
    expect(toast.error).toHaveBeenLastCalledWith(en.recipeEditor.validation.quantity);
    fireEvent.change(quantity, { target: { value: '1 1/2' } });
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(quantity).toHaveValue('1 1/2');
    changeServings('4');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByTestId('servings-preview')).toHaveTextContent('4');
    expect(createRecipeAction).not.toHaveBeenCalled();
    expect(updateRecipeAction).not.toHaveBeenCalled();
  }, 15_000);
});
