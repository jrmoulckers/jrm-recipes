import { act, cleanup, render as rtlRender, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReadAloudButton } from './read-aloud-button';
import { useReadAloud } from '~/lib/use-read-aloud';
import type { ReactElement } from 'react';
import { IntlWrapper } from '~/test/intl';
import ar from '~/messages/ar.json';
import de from '~/messages/de.json';
import en from '~/messages/en.json';
import es from '~/messages/es.json';

vi.mock('~/lib/use-read-aloud', () => ({
  useReadAloud: vi.fn(),
}));

const mockedUseReadAloud = vi.mocked(useReadAloud);

const controls = {
  supported: true,
  status: 'idle' as const,
  index: -1,
  error: null,
  play: vi.fn(),
  pause: vi.fn(),
  stop: vi.fn(),
  replay: vi.fn(),
  next: vi.fn(),
  previous: vi.fn(),
};

function render(ui: ReactElement) {
  return rtlRender(<IntlWrapper>{ui}</IntlWrapper>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('ReadAloudButton recovery (#1186)', () => {
  it.each([
    ['en', en],
    ['es', es],
    ['de', de],
    ['ar', ar],
  ] as const)('localizes the error and described retry in %s', (locale, messages) => {
    mockedUseReadAloud.mockReturnValue({ ...controls, error: 'synthesis-failed' });
    rtlRender(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <ReadAloudButton steps={['Whisk.']} anchorPrefix="recipe-step-" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(messages.recipe.readAloud.error);
    expect(
      screen.getByRole('button', { name: messages.recipe.readAloud.retry }),
    ).toHaveAccessibleDescription(messages.recipe.readAloud.error);
  });

  it('announces failure without playback controls and retries with the keyboard', async () => {
    mockedUseReadAloud.mockReturnValue({ ...controls, error: 'not-allowed' });
    const user = userEvent.setup();
    render(<ReadAloudButton steps={['Whisk the ingredients.']} anchorPrefix="recipe-step-" />);

    const retry = screen.getByRole('button', { name: 'Try reading again' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Read-aloud stopped because your device couldn't play the audio. Try reading again.",
    );
    expect(retry).toHaveAccessibleDescription(screen.getByRole('alert').textContent!);
    expect(screen.queryByRole('button', { name: /pause|stop reading/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Step \d+ of/)).not.toBeInTheDocument();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(controls.play).toHaveBeenCalledTimes(1);
  });

  it('wires native failure through the real hook, clears highlights, and completes a retry', async () => {
    const actual = await vi.importActual<{ useReadAloud: typeof useReadAloud }>(
      '~/lib/use-read-aloud',
    );
    mockedUseReadAloud.mockImplementation(actual.useReadAloud);
    class Utterance {
      onend: (() => void) | null = null;
      onerror: ((event: Pick<SpeechSynthesisErrorEvent, 'error'>) => void) | null = null;
      constructor(public text: string) {}
    }
    const spoken: Utterance[] = [];
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn((utterance: Utterance) => spoken.push(utterance)),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    });
    const user = userEvent.setup();
    render(
      <>
        <ReadAloudButton steps={['Whisk.', 'Bake.']} anchorPrefix="recipe-step-" />
        <ol>
          <li id="recipe-step-0">Whisk.</li>
          <li id="recipe-step-1">Bake.</li>
        </ol>
      </>,
    );
    const firstStep = document.getElementById('recipe-step-0')!;
    const secondStep = document.getElementById('recipe-step-1')!;
    firstStep.scrollIntoView = vi.fn();
    secondStep.scrollIntoView = vi.fn();
    await user.click(screen.getByRole('button', { name: 'Read this to me' }));
    expect(firstStep).toHaveAttribute('data-reading-step');
    act(() => spoken[0]!.onend?.());
    expect(secondStep).toHaveAttribute('data-reading-step');
    act(() => spoken[1]!.onerror?.({ error: 'synthesis-failed' }));
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(screen.queryByText('Step 2 of 2')).not.toBeInTheDocument();
    expect(document.querySelector('[data-reading-step]')).toBeNull();
    expect(screen.getByRole('alert')).toBeVisible();
    const retry = screen.getByRole('button', { name: 'Try reading again' });
    retry.focus();
    await user.keyboard('{Enter}');
    expect(retry).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(firstStep).toHaveAttribute('data-reading-step');
    expect(spoken).toHaveLength(3);
    act(() => spoken[1]!.onend?.());
    expect(spoken).toHaveLength(3);
    act(() => spoken[2]!.onend?.());
    act(() => spoken[3]!.onend?.());
    expect(screen.getByRole('button', { name: 'Read this to me' })).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.querySelector('[data-reading-step]')).toBeNull();
  });
});

describe('ReadAloudButton theme states (#598)', () => {
  it('uses the neutral secondary-action treatment before reading starts', () => {
    mockedUseReadAloud.mockReturnValue(controls);

    render(<ReadAloudButton steps={['Whisk the ingredients.']} anchorPrefix="recipe-step-" />);

    expect(screen.getByRole('button', { name: /read this to me/i })).toHaveAttribute(
      'data-variant',
      'outline',
    );
  });

  it('uses the primary brand treatment while reading is active', () => {
    mockedUseReadAloud.mockReturnValue({
      ...controls,
      status: 'playing',
    });

    render(<ReadAloudButton steps={['Whisk the ingredients.']} anchorPrefix="recipe-step-" />);

    expect(screen.getByRole('button', { name: /pause/i })).toHaveAttribute(
      'data-variant',
      'default',
    );
  });
});
