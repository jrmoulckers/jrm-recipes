import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecipeEditor } from './recipe-editor';
import { ConfirmProvider } from '~/components/ui/confirm-dialog';
import { IntlWrapper } from '~/test/intl';
import { createRecipeAction, updateRecipeAction } from '~/server/recipes/actions';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';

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

const create = vi.mocked(createRecipeAction);
const update = vi.mocked(updateRecipeAction);
const invalidDrafts = ['1..2', '-1', '-0.001', 'Infinity', '1e309', '1441'];

function renderEditor(mode: 'create' | 'edit' = 'create') {
  return render(
    <IntlWrapper>
      <ConfirmProvider>
        <RecipeEditor
          mode={mode}
          recipeId="recipe-1229"
          initialTitle="Timer draft"
          groups={[{ id: 'group-1229', name: 'Timer test group' }]}
        />
      </ConfirmProvider>
    </IntlWrapper>,
  );
}

function stepSection() {
  const section = document.getElementById('editor-steps');
  if (!section) throw new Error('The editor must render its steps section');
  return within(section);
}

async function openTimer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(stepSection().getByRole('button', { name: 'More options' }));
  return screen.getAllByLabelText<HTMLInputElement>('Timer in minutes').at(-1)!;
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
  create.mockResolvedValue({ ok: false, error: 'Test save remains in the editor' });
  update.mockResolvedValue({ ok: false, error: 'Test save remains in the editor' });
});

afterEach(cleanup);

describe('RecipeEditor step timer boundary (#1229)', () => {
  it(
    'blocks malformed, negative and out-of-range Preview; correction retains raw input and renders 90 seconds',
    async () => {
      const user = userEvent.setup();
      renderEditor();
      fireEvent.change(screen.getByLabelText('Instruction'), {
        target: { value: 'Rest the batter without losing this instruction.' },
      });
      const timer = await openTimer(user);
      const preview = screen.getByRole('button', { name: 'Preview' });
      const edit = screen.getByRole('button', { name: 'Edit' });

      for (const raw of invalidDrafts) {
        fireEvent.change(timer, { target: { value: raw } });
        await user.click(preview);

        expect(preview).toHaveAttribute('aria-pressed', 'false');
        expect(edit).toHaveAttribute('aria-pressed', 'true');
        expect(timer).toHaveValue(raw);
        expect(timer).toHaveAttribute('aria-invalid', 'true');
        const descriptionId = timer.getAttribute('aria-describedby');
        expect(descriptionId).toBe(`${timer.id}-error`);
        expect(document.getElementById(descriptionId!)).toHaveTextContent(/nonnegative/);
        const summary = screen.getByRole('alert');
        await waitFor(() => expect(summary).toHaveFocus());
        const link = within(summary).getByRole('link', { name: 'Step 1 timer' });
        expect(link).toHaveAttribute('href', `#${timer.id}`);
        await user.click(link);
        await waitFor(() => expect(timer).toHaveFocus());
      }

      fireEvent.change(timer, { target: { value: '1.5' } });
      expect(timer).not.toHaveAttribute('aria-invalid');
      expect(timer).not.toHaveAttribute('aria-describedby');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.click(preview);
      expect(await screen.findByText('1 min 30 s', { exact: true })).toBeInTheDocument();
      expect(
        screen.getByText('Rest the batter without losing this instruction.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/NaN s|-1 min/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(screen.getByLabelText('Timer in minutes')).toHaveValue('1.5');
      for (const raw of ['0', '']) {
        fireEvent.change(screen.getByLabelText('Timer in minutes'), { target: { value: raw } });
        await user.click(preview);
        expect(preview).toHaveAttribute('aria-pressed', 'true');
        if (raw === '0') {
          expect(await screen.findByText('0 s', { exact: true })).toBeInTheDocument();
        } else {
          await screen.findByText('Rest the batter without losing this instruction.');
          expect(screen.queryByText('0 s', { exact: true })).not.toBeInTheDocument();
        }
        await user.click(screen.getByRole('button', { name: 'Edit' }));
        expect(screen.getByLabelText('Timer in minutes')).toHaveValue(raw);
      }
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
    15_000,
  );

  describe.each(['create', 'edit'] as const)('%s action', (mode) => {
    it.each(invalidDrafts)(
      'blocks raw %j before the action and settles with retained feedback',
      async (raw) => {
        const user = userEvent.setup();
        renderEditor(mode);
        const instruction = screen.getByLabelText('Instruction');
        fireEvent.change(instruction, { target: { value: 'Keep this step and its timer.' } });
        const timer = await openTimer(user);
        const save = screen.getAllByRole('button', {
          name: mode === 'edit' ? 'Save changes' : 'Save recipe',
        })[0]!;
        fireEvent.change(timer, { target: { value: raw } });
        await act(async () => {
          await user.click(save);
        });
        await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
        expect(save).not.toBeDisabled();
        expect(timer).toHaveAttribute('aria-invalid', 'true');
        expect(timer).toHaveValue(raw);
        expect(instruction).toHaveValue('Keep this step and its timer.');
        expect(create).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
      },
      15_000,
    );

    it.each([
      ['1.5', 90],
      ['0.025', 2],
      ['0', 0],
      ['', undefined],
      ['   ', undefined],
      ['1440', 86400],
    ] as const)(
      'submits raw %j as %j seconds and awaits the completed save response',
      async (raw, seconds) => {
        const user = userEvent.setup();
        renderEditor(mode);
        fireEvent.change(screen.getByLabelText('Instruction'), {
          target: { value: 'Keep this step and its timer.' },
        });
        const timer = await openTimer(user);
        const save = screen.getAllByRole('button', {
          name: mode === 'edit' ? 'Save changes' : 'Save recipe',
        })[0]!;
        fireEvent.change(timer, { target: { value: raw } });
        await act(async () => {
          await user.click(save);
        });
        await waitFor(() =>
          expect(toast.error).toHaveBeenLastCalledWith('Test save remains in the editor'),
        );
        expect(save).not.toBeDisabled();
        expect(timer).not.toHaveAttribute('aria-invalid');
        expect(timer).toHaveValue(raw);
        expect(mode === 'edit' ? update : create).toHaveBeenCalledTimes(1);
        const payload = {
          title: 'Timer draft',
          steps: [
            expect.objectContaining({
              instruction: 'Keep this step and its timer.',
              timerSeconds: seconds,
            }),
          ],
        };
        if (mode === 'edit') {
          expect(update).toHaveBeenLastCalledWith('recipe-1229', expect.objectContaining(payload));
          expect(create).not.toHaveBeenCalled();
        } else {
          expect(create).toHaveBeenLastCalledWith(expect.objectContaining(payload));
          expect(update).not.toHaveBeenCalled();
        }
      },
      15_000,
    );
  });

  it(
    'keeps quantity, title, group and servings precedence ahead of timer feedback',
    async () => {
      const user = userEvent.setup();
      renderEditor();
      const timer = await openTimer(user);
      fireEvent.change(timer, { target: { value: '-1' } });
      const quantity = screen.getByRole('textbox', { name: 'Quantity' });
      fireEvent.change(quantity, { target: { value: 'nope' } });
      const title = screen.getByLabelText(/^Title/);
      fireEvent.change(title, { target: { value: '' } });
      const save = screen.getAllByRole('button', { name: 'Save recipe' })[0]!;
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() => expect(quantity).toHaveFocus());
      expect(timer).not.toHaveAttribute('aria-invalid');
      fireEvent.change(quantity, { target: { value: '1 1/2' } });
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() => expect(title).toHaveAttribute('aria-invalid', 'true'));
      expect(timer).not.toHaveAttribute('aria-invalid');
      fireEvent.change(title, { target: { value: 'Timer draft' } });
      await user.click(screen.getByRole('button', { name: /visibility settings/i }));
      await user.selectOptions(await screen.findByLabelText('Who can see this?'), 'group');
      await user.keyboard('{Escape}');
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith(en.recipeEditor.validation.groupToast),
      );
      expect(timer).not.toHaveAttribute('aria-invalid');
      await user.click(screen.getByRole('button', { name: /visibility settings/i }));
      await user.selectOptions(await screen.findByLabelText('Who can see this?'), 'private');
      await user.keyboard('{Escape}');
      const servings = screen.getByLabelText(en.recipeEditor.fields.servings);
      fireEvent.change(servings, { target: { value: '1.5' } });
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() => expect(servings).toHaveFocus());
      expect(timer).not.toHaveAttribute('aria-invalid');
      fireEvent.change(servings, { target: { value: '4' } });
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() => expect(timer).toHaveAttribute('aria-invalid', 'true'));
      expect(timer).toHaveValue('-1');
      fireEvent.change(quantity, { target: { value: 'nope' } });
      await act(async () => {
        await user.click(save);
      });
      await waitFor(() => expect(quantity).toHaveFocus());
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
    15_000,
  );

  it(
    'keeps feedback on the offending row through addition, reordering and removal',
    async () => {
      const user = userEvent.setup();
      renderEditor();
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Stir gently.' } });
      const firstTimer = await openTimer(user);
      fireEvent.change(firstTimer, { target: { value: '1.5' } });
      await user.click(stepSection().getByRole('button', { name: 'Add step' }));
      fireEvent.change(screen.getAllByLabelText('Instruction')[1]!, {
        target: { value: 'Bake until golden.' },
      });
      const invalidTimer = await openTimer(user);
      fireEvent.change(invalidTimer, { target: { value: '1..2' } });
      const originalId = invalidTimer.id;
      await user.click(screen.getByRole('button', { name: 'Preview' }));
      expect(screen.getByRole('link', { name: 'Step 2 timer' })).toHaveAttribute(
        'href',
        `#${originalId}`,
      );
      expect(firstTimer).not.toHaveAttribute('aria-invalid');

      await user.click(stepSection().getAllByRole('button', { name: 'Move step up' })[1]!);
      expect(screen.getByRole('link', { name: 'Step 1 timer' })).toHaveAttribute(
        'href',
        `#${originalId}`,
      );
      expect(screen.getAllByLabelText('Instruction')[0]).toHaveValue('Bake until golden.');
      expect(screen.getAllByLabelText('Instruction')[1]).toHaveValue('Stir gently.');
      expect(invalidTimer).toHaveValue('1..2');
      expect(invalidTimer).toHaveAttribute('aria-describedby', `${originalId}-error`);

      await user.click(stepSection().getByRole('button', { name: 'Add step' }));
      fireEvent.change(screen.getAllByLabelText('Instruction')[2]!, {
        target: { value: 'Serve warm.' },
      });
      expect(screen.getByRole('link', { name: 'Step 1 timer' })).toHaveAttribute(
        'href',
        `#${originalId}`,
      );
      await user.click(stepSection().getAllByRole('button', { name: 'Remove step' })[1]!);
      expect(screen.getByRole('link', { name: 'Step 1 timer' })).toHaveAttribute(
        'href',
        `#${originalId}`,
      );
      await user.click(stepSection().getAllByRole('button', { name: 'Remove step' })[0]!);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(document.getElementById(originalId)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Instruction')).toHaveValue('Serve warm.');
      await user.click(screen.getByRole('button', { name: 'Preview' }));
      expect(await screen.findByText('Serve warm.', { exact: true })).toBeInTheDocument();
    },
    15_000,
  );

  it('does not silently discard an invalid timer on an instruction-less row', async () => {
    const user = userEvent.setup();
    renderEditor();
    const timer = await openTimer(user);
    fireEvent.change(timer, { target: { value: '1..2' } });
    const preview = screen.getByRole('button', { name: 'Preview' });
    await user.click(preview);
    expect(screen.getByRole('link', { name: 'Step 1 timer' })).toBeInTheDocument();
    expect(timer).toHaveValue('1..2');
    expect(preview).toHaveAttribute('aria-pressed', 'false');
  });

  it.each([
    ['en', en],
    ['es', es],
    ['de', de],
    ['ar', ar],
  ] as const)('associates localized %s feedback with the actual timer', async (locale, messages) => {
    const user = userEvent.setup();
    const text = messages.recipeEditor;
    render(
      <IntlWrapper locale={locale} messages={messages}>
        <ConfirmProvider>
          <RecipeEditor mode="create" initialTitle="Timer draft" />
        </ConfirmProvider>
      </IntlWrapper>,
    );
    await user.click(stepSection().getByRole('button', { name: text.moreOptions }));
    const timer = screen.getByLabelText<HTMLInputElement>(text.timerMinutes);
    fireEvent.change(timer, { target: { value: '1..2' } });
    await user.click(screen.getByRole('button', { name: text.preview }));
    const link = screen.getByRole('link', {
      name: text.timerForStep.replace('{position}', '1'),
    });
    expect(link).toHaveAttribute('href', `#${timer.id}`);
    expect(timer).toHaveAccessibleDescription(
      text.validation.stepTimer.replace('{maxMinutes}', '1440'),
    );
  });
});
