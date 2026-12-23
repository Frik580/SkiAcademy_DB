import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hadSession, rememberSession } from '../../src/features/auth/sessionHint';
import { useAfterFirstPaint } from '../../src/hooks/useAfterFirstPaint';
import { whenPageIsQuiet } from '../../src/lib/whenPageIsQuiet';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('session hint', () => {
  it('remembers a session and forgets it on sign-out', () => {
    expect(hadSession()).toBe(false);
    rememberSession(true);
    expect(hadSession()).toBe(true);
    rememberSession(false);
    expect(hadSession()).toBe(false);
  });

  it('is absent when browser storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(() => rememberSession(true)).not.toThrow();
    expect(hadSession()).toBe(false);
  });
});

describe('content below the first screen', () => {
  const Page = () => <main>{useAfterFirstPaint() ? 'complete' : 'first frame'}</main>;

  it('appears right after the first frame', () => {
    let frame: FrameRequestCallback = () => undefined;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    render(<Page />);
    expect(screen.getByText('first frame')).toBeTruthy();
    act(() => {
      frame(0);
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText('complete')).toBeTruthy();
  });

  it('appears in a background tab, which gets no frames', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    render(<Page />);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(screen.getByText('complete')).toBeTruthy();
  });
});

describe('work the first screen does not need', () => {
  const loading = () => vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');

  it('waits for the page and runs once', () => {
    loading();
    const run = vi.fn();
    whenPageIsQuiet(run);
    vi.advanceTimersByTime(5_000);
    expect(run).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever for a picture that never answers', () => {
    loading();
    const run = vi.fn();
    whenPageIsQuiet(run);
    vi.advanceTimersByTime(8_300);
    expect(run).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(5_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled before and after the page has loaded', () => {
    loading();
    const run = vi.fn();
    whenPageIsQuiet(run)();
    const cancel = whenPageIsQuiet(run);
    window.dispatchEvent(new Event('load'));
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(run).not.toHaveBeenCalled();
  });
});
