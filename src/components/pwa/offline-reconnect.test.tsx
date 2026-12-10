import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OfflineReconnect, RECONNECT_DELAY_MS } from './offline-reconnect';
import { IntlWrapper } from '~/test/intl';

describe('OfflineReconnect lifecycle (#1219)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('mounts offline, schedules once on reconnect, cancels on disconnect and unmount', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const setTimer = vi.spyOn(window, 'setTimeout');
    const clearTimer = vi.spyOn(window, 'clearTimeout');
    const reconnectCalls = () =>
      setTimer.mock.calls.filter(([, delay]) => delay === RECONNECT_DELAY_MS);
    const { unmount } = render(
      <IntlWrapper>
        <OfflineReconnect />
      </IntlWrapper>,
    );

    expect(screen.getByRole('status')).toHaveTextContent('No connection');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(reconnectCalls()).toHaveLength(0);

    act(() => window.dispatchEvent(new Event('online')));
    expect(reconnectCalls()).toHaveLength(1);
    const firstTimerIndex = setTimer.mock.calls.findIndex(
      ([, delay]) => delay === RECONNECT_DELAY_MS,
    );
    const firstTimer = setTimer.mock.results[firstTimerIndex]!.value;
    expect(screen.getByRole('button', { name: 'Reconnecting…' })).toBeDisabled();
    act(() => window.dispatchEvent(new Event('online')));
    expect(reconnectCalls()).toHaveLength(1);

    act(() => window.dispatchEvent(new Event('offline')));
    expect(clearTimer).toHaveBeenCalledWith(firstTimer);
    expect(screen.getByRole('status')).toHaveTextContent('No connection');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();

    act(() => window.dispatchEvent(new Event('online')));
    expect(reconnectCalls()).toHaveLength(2);
    const secondTimerIndex = setTimer.mock.calls.findLastIndex(
      ([, delay]) => delay === RECONNECT_DELAY_MS,
    );
    const secondTimer = setTimer.mock.results[secondTimerIndex]!.value;
    unmount();
    expect(clearTimer).toHaveBeenCalledWith(secondTimer);
    act(() => vi.advanceTimersByTime(RECONNECT_DELAY_MS));
    act(() => window.dispatchEvent(new Event('online')));
    expect(reconnectCalls()).toHaveLength(2);
  });
});
