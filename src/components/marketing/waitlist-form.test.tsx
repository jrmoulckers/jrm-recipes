import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WaitlistForm } from './waitlist-form';
import { track } from '~/lib/analytics';
import { joinWaitlistAction, type WaitlistActionResult } from '~/server/waitlist/actions';
import { IntlWrapper } from '~/test/intl';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';

vi.mock('~/server/waitlist/actions', () => ({ joinWaitlistAction: vi.fn() }));
vi.mock('~/lib/analytics', () => ({ track: vi.fn() }));

const action = vi.mocked(joinWaitlistAction);
const recovery = en.marketing.waitlist.requestFailed;
const email = 'qa@example.invalid';

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function setup() {
  render(
    <IntlWrapper>
      <WaitlistForm />
    </IntlWrapper>,
  );
  return {
    user: userEvent.setup(),
    input: screen.getByRole('textbox', { name: 'Email address' }),
    submit: screen.getByRole('button', { name: 'Get early access' }),
  };
}

describe('WaitlistForm request recovery (#1184)', () => {
  it.each([
    { locale: 'en' as const, messages: en },
    { locale: 'de' as const, messages: de },
    { locale: 'es' as const, messages: es },
    { locale: 'ar' as const, messages: ar },
  ])('uses the $locale catalog for transport recovery', async ({ locale, messages }) => {
    action.mockRejectedValue(new Error('Private transport details'));
    render(
      <IntlWrapper locale={locale} messages={messages}>
        <WaitlistForm />
      </IntlWrapper>,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: email } });
    fireEvent.click(screen.getByRole('button'));
    await screen.findByText(messages.marketing.waitlist.requestFailed);
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription(
      messages.marketing.waitlist.requestFailed,
    );
    expect(track).not.toHaveBeenCalled();
  });

  it.each(['HTTP 503 request failed', 'Network request rejected'])(
    'associates safe inline recovery with the retained draft after %s and allows retry',
    async (failure) => {
      action.mockRejectedValueOnce(new Error(`${failure}: private transport details`));
      action.mockResolvedValueOnce({ ok: true, duplicate: false });
      const { user, input, submit } = setup();
      fireEvent.change(input, { target: { value: email } });
      await user.click(submit);

      const error = await screen.findByText(recovery);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', error.id);
      expect(input).toHaveValue(email);
      expect(input).toBeEnabled();
      expect(submit).toBeEnabled();
      expect(screen.queryByText(/private transport details/)).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(track).not.toHaveBeenCalled();

      await user.click(submit);
      await screen.findByRole('status');
      expect(action).toHaveBeenNthCalledWith(2, { email, source: 'landing' });
      expect(track).toHaveBeenCalledExactlyOnceWith('waitlist_joined', {
        source: 'landing',
        duplicate: false,
      });
    },
  );

  it('preserves resolved action errors and clears their association when editing', async () => {
    action.mockResolvedValue({ ok: false, error: 'Controlled validation error' });
    const { user, input, submit } = setup();
    fireEvent.change(input, { target: { value: email } });
    await user.click(submit);
    const error = await screen.findByText('Controlled validation error');
    expect(input).toHaveAttribute('aria-describedby', error.id);
    expect(input).toHaveValue(email);
    expect(track).not.toHaveBeenCalled();
    await user.type(input, 'x');
    expect(screen.queryByText('Controlled validation error')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');
  });

  it('keeps pending controls disabled and suppresses duplicates until the action settles', async () => {
    let resolve!: (result: WaitlistActionResult) => void;
    action.mockReturnValue(
      new Promise((complete) => {
        resolve = complete;
      }),
    );
    const { user, input, submit } = setup();
    fireEvent.change(input, { target: { value: email } });
    await user.click(submit);
    try {
      expect(screen.getByRole('button', { name: 'Joining…' })).toBeDisabled();
      expect(input).toBeDisabled();
      await user.click(submit);
      expect(action).toHaveBeenCalledTimes(1);
      expect(track).not.toHaveBeenCalled();
    } finally {
      resolve({ ok: false, error: 'Controlled retry response' });
    }
    await screen.findByText('Controlled retry response');
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('reports duplicate success with only privacy-safe analytics properties', async () => {
    action.mockResolvedValue({ ok: true, duplicate: true });
    const { user, input, submit } = setup();
    fireEvent.change(input, { target: { value: email } });
    await user.click(submit);
    await screen.findByRole('status');
    expect(track).toHaveBeenCalledExactlyOnceWith('waitlist_joined', {
      source: 'landing',
      duplicate: true,
    });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('clears transport recovery when the retained draft is edited', async () => {
    action.mockRejectedValue(new Error('Network rejection'));
    const { user, input, submit } = setup();
    fireEvent.change(input, { target: { value: email } });
    await user.click(submit);
    await screen.findByText(recovery);
    fireEvent.change(input, { target: { value: 'retry@example.invalid' } });
    expect(screen.queryByText(recovery)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(track).not.toHaveBeenCalled();
  });
});
