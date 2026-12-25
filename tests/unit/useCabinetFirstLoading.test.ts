import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CABINET_LOADING_LIMIT_MS,
  useCabinetFirstLoading,
} from '../../src/features/student-cabinet/useCabinetFirstLoading';

const visit = (pending: boolean) =>
  renderHook((props: { pending: boolean }) => useCabinetFirstLoading(props.pending), {
    initialProps: { pending },
  });

describe('useCabinetFirstLoading', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ends with the last answer and does not come back for a refresh', () => {
    const { result, rerender } = visit(true);
    expect(result.current).toBe(true);
    rerender({ pending: false });
    expect(result.current).toBe(false);
    rerender({ pending: true });
    expect(result.current).toBe(false);
  });

  it('ends after the limit without any answer', () => {
    const { result } = visit(true);
    act(() => vi.advanceTimersByTime(CABINET_LOADING_LIMIT_MS - 1));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(false);
  });

  it('is skipped when the data is already here', () => {
    expect(visit(false).result.current).toBe(false);
  });
});
