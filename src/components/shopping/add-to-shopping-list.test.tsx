import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HouseholdProvider } from '~/components/household/household-provider';
import type { ShoppingRecipeInput } from '~/lib/shopping-list';
import type { ActionResult } from '~/server/shopping/actions';
import { IntlWrapper } from '~/test/intl';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import { AddToShoppingList, type ShoppingRecipe } from './add-to-shopping-list';

const mocks = vi.hoisted(() => ({
  addRecipe: vi.fn<(recipe: ShoppingRecipeInput) => void>(),
  action: vi.fn<(input: unknown) => Promise<ActionResult>>(),
  push: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock('sonner', () => ({
  toast: { success: mocks.success, error: mocks.error },
}));

vi.mock('~/server/shopping/actions', () => ({
  addRecipeToShoppingListAction: mocks.action,
}));

vi.mock('~/lib/shopping-store', () => ({
  useShoppingStore: (select: (state: { addRecipe: typeof mocks.addRecipe }) => unknown) =>
    select({ addRecipe: mocks.addRecipe }),
}));

const recipe: ShoppingRecipe = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Sunday pasta',
  servings: 4,
  servingsNoun: null,
  ingredients: [
    {
      item: 'spaghetti',
      foodId: null,
      quantity: 400,
      quantityMax: 500,
      unit: 'g',
      optional: false,
    },
    {
      item: 'salt',
      foodId: null,
      quantity: 1,
      quantityMax: null,
      unit: 'tsp',
      optional: true,
    },
  ],
};

const catalogs = [
  { locale: 'en', messages: en },
  { locale: 'de', messages: de },
  { locale: 'es', messages: es },
  { locale: 'ar', messages: ar },
] as const;

async function openDialog(
  dbEnabled: boolean,
  catalog: (typeof catalogs)[number] = catalogs[0],
  householdSize: number | null = null,
  shoppingRecipe = recipe,
) {
  const user = userEvent.setup();
  render(
    <IntlWrapper locale={catalog.locale} messages={catalog.messages}>
      <HouseholdProvider initialSize={householdSize}>
        <AddToShoppingList recipe={shoppingRecipe} dbEnabled={dbEnabled} />
      </HouseholdProvider>
    </IntlWrapper>,
  );
  const copy = catalog.messages.shopping.add;
  const trigger = screen.getByRole('button', { name: copy.trigger });
  await user.click(trigger);
  const dialog = screen.getByRole('dialog', { name: copy.title });
  const input = within(dialog).getByRole('textbox', { name: copy.servings.label });
  const confirm = within(dialog).getByRole('button', { name: copy.confirm });
  return { user, copy, trigger, dialog, input, confirm };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.action.mockResolvedValue({ ok: true });
});

afterEach(cleanup);

describe.each([
  { mode: 'local store', dbEnabled: false },
  { mode: 'server action', dbEnabled: true },
])('shopping servings: $mode (#1222)', ({ dbEnabled }) => {
  it.each(['1..2', '0', '-1', 'Infinity', '-Infinity', 'NaN', '1e309', '0.1', '0.49'])(
    'rejects invalid raw draft %s before either add boundary',
    async (raw) => {
      const { user, dialog, input, confirm } = await openDialog(dbEnabled);
      await user.clear(input);
      await user.type(input, raw);
      await user.click(confirm);

      expect(mocks.addRecipe).not.toHaveBeenCalled();
      expect(mocks.action).not.toHaveBeenCalled();
      expect(mocks.success).not.toHaveBeenCalled();
      expect(dialog).toBeVisible();
      expect(input).toHaveValue(raw);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(en.shopping.add.servings.invalid);
      expect(within(dialog).getByRole('alert')).toHaveTextContent(en.shopping.add.servings.invalid);
      expect(input).toHaveFocus();
    },
  );

  it.each([
    { raw: '', desired: undefined },
    { raw: '   ', desired: undefined },
    { raw: '4', desired: 4 },
    { raw: ' 6 ', desired: 6 },
    { raw: '2.4', desired: 2 },
    { raw: '2.5', desired: 3 },
    { raw: '0.5', desired: 1 },
    { raw: '1e1', desired: 10 },
  ])('preserves blank/default and numeric rounding for "$raw"', async ({ raw, desired }) => {
    const { user, input, confirm } = await openDialog(dbEnabled);
    await user.clear(input);
    if (raw) await user.type(input, raw);
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');
    await user.click(confirm);

    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    if (dbEnabled) {
      expect(mocks.action).toHaveBeenCalledExactlyOnceWith({
        recipeId: recipe.id,
        desiredServings: desired,
        includeStaples: false,
      });
      expect(mocks.addRecipe).not.toHaveBeenCalled();
    } else {
      expect(mocks.addRecipe).toHaveBeenCalledExactlyOnceWith({
        recipeId: recipe.id,
        servings: recipe.servings,
        desiredServings: desired,
        ingredients: [recipe.ingredients[0]],
      });
      expect(mocks.action).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it.each(catalogs)(
    'localizes feedback and recovers after correction in $locale',
    async (catalog) => {
      const { user, copy, dialog, input, confirm } = await openDialog(dbEnabled, catalog);
      await user.clear(input);
      await user.type(input, '1..2');
      expect(input).toHaveValue('1..2');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(copy.servings.invalid);
      expect(within(dialog).getByRole('alert')).toHaveTextContent(copy.servings.invalid);
      await user.click(confirm);
      expect(mocks.addRecipe).not.toHaveBeenCalled();
      expect(mocks.action).not.toHaveBeenCalled();
      expect(input).toHaveFocus();

      await user.clear(input);
      await user.type(input, '6');
      expect(input).toHaveAttribute('aria-invalid', 'false');
      expect(input).not.toHaveAttribute('aria-describedby');
      expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
      await user.click(confirm);
      const boundary = dbEnabled ? mocks.action : mocks.addRecipe;
      await waitFor(() =>
        expect(boundary).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ desiredServings: 6 }),
        ),
      );
    },
  );

  it('keeps household initialization and the pantry option', async () => {
    const { user, copy, dialog, input, confirm } = await openDialog(dbEnabled, catalogs[0], 6);
    expect(input).toHaveValue('6');
    expect(within(dialog).getByText('Scaled to your family of 6.')).toBeVisible();
    await user.click(within(dialog).getByRole('switch', { name: copy.staples.aria }));
    await user.click(confirm);

    if (dbEnabled) {
      await waitFor(() =>
        expect(mocks.action).toHaveBeenCalledExactlyOnceWith({
          recipeId: recipe.id,
          desiredServings: 6,
          includeStaples: true,
        }),
      );
    } else {
      expect(mocks.addRecipe).toHaveBeenCalledExactlyOnceWith({
        recipeId: recipe.id,
        servings: recipe.servings,
        desiredServings: 6,
        ingredients: recipe.ingredients,
      });
    }
  });

  it('keeps an intentionally blank draft omitted even with a household default', async () => {
    const { user, input, confirm } = await openDialog(dbEnabled, catalogs[0], 6);
    await user.clear(input);
    await user.click(confirm);
    const boundary = dbEnabled ? mocks.action : mocks.addRecipe;
    await waitFor(() =>
      expect(boundary).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ desiredServings: undefined }),
      ),
    );
  });

  it('keeps no-serving-size recipes at the omitted default', async () => {
    const { user, copy, dialog, input, confirm } = await openDialog(dbEnabled, catalogs[0], null, {
      ...recipe,
      servings: null,
    });
    expect(input).toHaveValue('');
    expect(within(dialog).getByText(copy.servings.noSize)).toBeVisible();
    await user.click(confirm);
    const boundary = dbEnabled ? mocks.action : mocks.addRecipe;
    await waitFor(() =>
      expect(boundary).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ desiredServings: undefined }),
      ),
    );
  });

  it('allows cancelling an invalid draft and restores focus without adding', async () => {
    const { user, copy, trigger, dialog, input } = await openDialog(dbEnabled);
    await user.clear(input);
    await user.type(input, '1..2');
    await user.click(within(dialog).getByRole('button', { name: copy.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mocks.addRecipe).not.toHaveBeenCalled();
    expect(mocks.action).not.toHaveBeenCalled();
  });
});

it('preserves the server error path without claiming success or dismissing the draft', async () => {
  mocks.action.mockResolvedValue({ ok: false, error: 'UNAUTHENTICATED' });
  const { user, dialog, input, confirm } = await openDialog(true);
  await user.clear(input);
  await user.type(input, '4');
  await user.click(confirm);
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(en.errors.UNAUTHENTICATED));
  expect(dialog).toBeVisible();
  expect(input).toHaveValue('4');
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.addRecipe).not.toHaveBeenCalled();
});
