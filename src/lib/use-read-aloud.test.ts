import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useReadAloud } from './use-read-aloud';

class FakeUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  onend: (() => void) | null = null;
  onerror: ((event: Pick<SpeechSynthesisErrorEvent, 'error'>) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const STEPS = ['Step 1. Cream the butter.', 'Step 2. Add eggs.', 'Step 3. Bake.'];

describe('useReadAloud (#387)', () => {
  let speakSpy: ReturnType<typeof vi.fn>;
  let cancelSpy: ReturnType<typeof vi.fn>;
  let pauseSpy: ReturnType<typeof vi.fn>;
  let resumeSpy: ReturnType<typeof vi.fn>;

  function lastUtterance(): FakeUtterance {
    return speakSpy.mock.calls[speakSpy.mock.calls.length - 1]![0] as FakeUtterance;
  }

  beforeEach(() => {
    speakSpy = vi.fn();
    cancelSpy = vi.fn();
    pauseSpy = vi.fn();
    resumeSpy = vi.fn();
    vi.stubGlobal('speechSynthesis', {
      speak: speakSpy,
      cancel: cancelSpy,
      pause: pauseSpy,
      resume: resumeSpy,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['playing', 'paused'] as const)(
    'settles a terminal speech failure while %s and permits a fresh start (#1186)',
    (status) => {
      const { result } = renderHook(() => useReadAloud(STEPS));
      act(() => result.current.play());
      act(() => lastUtterance().onend?.());
      expect(result.current.index).toBe(1);
      if (status === 'paused') act(() => result.current.pause());
      expect(result.current.status).toBe(status);
      const failed = lastUtterance();
      act(() => failed.onerror?.({ error: 'synthesis-failed' }));
      expect(result.current.status).toBe('idle');
      expect(result.current.index).toBe(-1);
      const spokenBeforeRetry = speakSpy.mock.calls.length;
      act(() => result.current.play());
      expect(result.current.index).toBe(0);
      expect(result.current.status).toBe('playing');
      expect(speakSpy).toHaveBeenCalledTimes(spokenBeforeRetry + 1);
    },
  );

  it('reports supported and starts idle', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    expect(result.current.supported).toBe(true);
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
  });

  it('play() reads the first step and marks it playing', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    expect(result.current.status).toBe('playing');
    expect(result.current.index).toBe(0);
    expect(lastUtterance().text).toBe(STEPS[0]);
  });

  it('auto-advances to the next step when one finishes', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => lastUtterance().onend?.());
    expect(result.current.index).toBe(1);
    expect(lastUtterance().text).toBe(STEPS[1]);
  });

  it('returns to idle after the final step finishes', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => lastUtterance().onend?.()); // -> step 1
    act(() => lastUtterance().onend?.()); // -> step 2
    act(() => lastUtterance().onend?.()); // -> done
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
  });

  it('stop() cancels and invalidates any pending auto-advance', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    const utterance = lastUtterance();
    act(() => result.current.stop());
    expect(cancelSpy).toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
    // A late onend from the cancelled utterance must not restart playback.
    const callsBefore = speakSpy.mock.calls.length;
    act(() => utterance.onend?.());
    expect(speakSpy.mock.calls.length).toBe(callsBefore);
    expect(result.current.index).toBe(-1);
  });

  it('pause() then play() uses native pause/resume without re-speaking', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    const speakCount = speakSpy.mock.calls.length;
    act(() => result.current.pause());
    expect(pauseSpy).toHaveBeenCalled();
    expect(result.current.status).toBe('paused');
    act(() => result.current.play());
    expect(resumeSpy).toHaveBeenCalled();
    expect(result.current.status).toBe('playing');
    expect(speakSpy.mock.calls.length).toBe(speakCount); // resumed, not restarted
  });

  it('next() and previous() jump between steps', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => result.current.next());
    expect(result.current.index).toBe(1);
    act(() => result.current.next());
    expect(result.current.index).toBe(2);
    act(() => result.current.next()); // clamped at the last step
    expect(result.current.index).toBe(2);
    act(() => result.current.previous());
    expect(result.current.index).toBe(1);
  });

  it('replay() re-reads the current step', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => lastUtterance().onend?.()); // -> step 1
    const count = speakSpy.mock.calls.length;
    act(() => result.current.replay());
    expect(speakSpy.mock.calls.length).toBe(count + 1);
    expect(lastUtterance().text).toBe(STEPS[1]);
    expect(result.current.index).toBe(1);
  });

  it('cancels speech on unmount', () => {
    const { result, unmount } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    cancelSpy.mockClear();
    unmount();
    expect(cancelSpy).toHaveBeenCalled();
  });

  it.each(['not-allowed', 'synthesis-failed'] as const)(
    'settles active %s errors and allows a fresh retry (#1186)',
    (error) => {
      const { result } = renderHook(() => useReadAloud(STEPS));
      act(() => result.current.play());
      act(() => lastUtterance().onend?.());
      const failed = lastUtterance();
      act(() => failed.onerror?.({ error }));
      expect(result.current.status).toBe('idle');
      expect(result.current.index).toBe(-1);
      expect(result.current.error).toBe(error);
      const count = speakSpy.mock.calls.length;
      act(() => failed.onend?.());
      expect(speakSpy).toHaveBeenCalledTimes(count);
      act(() => result.current.play());
      expect(result.current.error).toBeNull();
      expect(result.current.status).toBe('playing');
      expect(result.current.index).toBe(0);
      expect(lastUtterance()).not.toBe(failed);
      act(() => failed.onerror?.({ error }));
      expect(result.current.error).toBeNull();
      expect(result.current.status).toBe('playing');
    },
  );

  it.each(['canceled', 'interrupted'] as const)(
    'settles an active %s event without false failure feedback (#1186)',
    (error) => {
      const { result } = renderHook(() => useReadAloud(STEPS));
      act(() => result.current.play());
      const canceled = lastUtterance();
      act(() => canceled.onerror?.({ error }));
      expect(result.current.status).toBe('idle');
      expect(result.current.index).toBe(-1);
      expect(result.current.error).toBeNull();
      act(() => canceled.onend?.());
      expect(speakSpy).toHaveBeenCalledTimes(1);
      act(() => result.current.play());
      expect(result.current.status).toBe('playing');
    },
  );

  it.each(['stop', 'next', 'previous', 'replay'] as const)(
    'ignores synchronous cancellation and stale errors after %s (#1186)',
    (action) => {
      const { result } = renderHook(() => useReadAloud(STEPS));
      act(() => result.current.play());
      act(() => result.current.next());
      const old = lastUtterance();
      cancelSpy.mockImplementation(() => old.onerror?.({ error: 'interrupted' }));
      act(() => result.current[action]());
      const expectedStatus = action === 'stop' ? 'idle' : 'playing';
      const expectedIndex =
        action === 'stop' ? -1 : action === 'next' ? 2 : action === 'previous' ? 0 : 1;
      expect(result.current.status).toBe(expectedStatus);
      expect(result.current.index).toBe(expectedIndex);
      const count = speakSpy.mock.calls.length;
      act(() => old.onerror?.({ error: 'synthesis-failed' }));
      act(() => old.onend?.());
      expect(result.current.error).toBeNull();
      expect(result.current.status).toBe(expectedStatus);
      expect(result.current.index).toBe(expectedIndex);
      expect(speakSpy).toHaveBeenCalledTimes(count);
    },
  );

  it('settles failure while paused and clears feedback on stop (#1186)', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => result.current.pause());
    act(() => lastUtterance().onerror?.({ error: 'audio-hardware' }));
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
    expect(result.current.error).toBe('audio-hardware');
    act(() => result.current.stop());
    expect(result.current.error).toBeNull();
  });

  it('preserves the terminal failure when cleanup emits another error (#1186)', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    const failed = lastUtterance();
    cancelSpy.mockImplementation(() => {
      failed.onerror?.({ error: 'interrupted' });
      failed.onend?.();
    });
    act(() => failed.onerror?.({ error: 'not-allowed' }));
    expect(result.current.error).toBe('not-allowed');
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
    expect(speakSpy).toHaveBeenCalledTimes(1);
  });

  it('retries after a paused failure without leaving native synthesis paused (#1186)', () => {
    const { result } = renderHook(() => useReadAloud(STEPS));
    act(() => result.current.play());
    act(() => result.current.pause());
    const synthesis = {
      speak: speakSpy,
      cancel: cancelSpy,
      pause: pauseSpy,
      resume: resumeSpy,
      paused: true,
    };
    resumeSpy.mockImplementation(() => {
      synthesis.paused = false;
    });
    vi.stubGlobal('speechSynthesis', synthesis);
    act(() => lastUtterance().onerror?.({ error: 'audio-hardware' }));
    act(() => result.current.play());
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(synthesis.paused).toBe(false);
    expect(result.current.status).toBe('playing');
    expect(result.current.index).toBe(0);
    expect(result.current.error).toBeNull();
    expect(speakSpy).toHaveBeenCalledTimes(2);
  });

  it('ignores late terminal errors after completion and unmount (#1186)', () => {
    const { result, unmount } = renderHook(() => useReadAloud(['Only step.']));
    act(() => result.current.play());
    const completed = lastUtterance();
    act(() => completed.onend?.());
    act(() => completed.onerror?.({ error: 'synthesis-failed' }));
    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe('idle');
    act(() => result.current.play());
    const removed = lastUtterance();
    unmount();
    const count = speakSpy.mock.calls.length;
    act(() => removed.onerror?.({ error: 'synthesis-failed' }));
    act(() => removed.onend?.());
    expect(speakSpy).toHaveBeenCalledTimes(count);
  });

  it('is unsupported and inert when the API is missing', () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('speechSynthesis', undefined);
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    const { result } = renderHook(() => useReadAloud(STEPS));
    expect(result.current.supported).toBe(false);
    expect(() => act(() => result.current.play())).not.toThrow();
  });

  it('is unsupported when synthesis is unavailable but the utterance constructor exists', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const { result } = renderHook(() => useReadAloud(STEPS));
    expect(result.current.supported).toBe(false);
    for (const action of ['play', 'pause', 'stop', 'next', 'previous', 'replay'] as const) {
      expect(() => act(() => result.current[action]())).not.toThrow();
    }
    expect(result.current.status).toBe('idle');
    expect(result.current.index).toBe(-1);
    expect(result.current.error).toBeNull();
    expect(speakSpy).not.toHaveBeenCalled();
  });
});
