import { afterEach, describe, expect, it, vi } from 'vitest';
import { batchedRefresh } from './batched';

describe('batchedRefresh', () => {
  afterEach(() => vi.useRealTimers());

  it('turns a burst of change events into one refresh', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const b = batchedRefresh(fn, 5000);
    for (let i = 0; i < 806; i++) b.trigger();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1);
    b.trigger();
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(2);
    b.dispose();
  });

  it('does nothing after dispose', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const b = batchedRefresh(fn, 5000);
    b.trigger();
    b.dispose();
    vi.advanceTimersByTime(10000);
    expect(fn).not.toHaveBeenCalled();
  });
});
