import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODE_HIDDEN_MS,
  HoldHeight,
  StableSection,
  useHoldSectionHeight,
} from '../../src/ui/StableSection';

let height = 400;
let width = 1000;
let resized: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  height = 400;
  width = 1000;
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => width);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Section = ({ pending }: { pending: boolean }) => (
  <StableSection id="demo">
    <HoldHeight pending={pending} />
  </StableSection>
);
const element = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.stable-section')!;
const flush = () => act(async () => undefined);

async function visitOnce() {
  const view = render(<Section pending={false} />);
  resized();
  vi.advanceTimersByTime(300);
  view.unmount();
}

describe('stable section', () => {
  it('marks an unknown height on the first visit and releases it with the content', async () => {
    const { container, rerender } = render(<Section pending />);
    expect(element(container).dataset).toHaveProperty('heightUnknown');
    rerender(<Section pending={false} />);
    await flush();
    expect(element(container).dataset).not.toHaveProperty('heightUnknown');
  });

  it('shows the next sections after four seconds even without an answer', () => {
    const { container } = render(<Section pending />);
    vi.advanceTimersByTime(3_900);
    expect(element(container).dataset).toHaveProperty('heightUnknown');
    vi.advanceTimersByTime(100);
    expect(element(container).dataset).not.toHaveProperty('heightUnknown');
  });

  it('puts the next sections below the fold when the answer is late, then gives the room back', async () => {
    const { container, rerender } = render(<Section pending />);
    vi.spyOn(element(container), 'getBoundingClientRect').mockReturnValue({ top: 200 } as DOMRect);
    vi.advanceTimersByTime(4_000);
    expect(element(container).style.minHeight).toBe(`${window.innerHeight - 200}px`);
    rerender(<Section pending={false} />);
    await flush();
    expect(element(container).style.minHeight).toBe('');
  });

  it('waits longer for the code of a section and gives its data the usual four seconds', async () => {
    const Code = () => {
      useHoldSectionHeight(true, CODE_HIDDEN_MS);
      return null;
    };
    const page = (loaded: boolean) => (
      <StableSection id="demo">
        {loaded ? <HoldHeight key="data" pending /> : <Code key="code" />}
      </StableSection>
    );
    const { container, rerender } = render(page(false));
    vi.advanceTimersByTime(10_000);
    expect(element(container).dataset).toHaveProperty('heightUnknown');
    rerender(page(true));
    await flush();
    vi.advanceTimersByTime(3_900);
    expect(element(container).dataset).toHaveProperty('heightUnknown');
    vi.advanceTimersByTime(100);
    expect(element(container).dataset).not.toHaveProperty('heightUnknown');
  });

  it('keeps the next sections below the fold when data follow code that came too late', async () => {
    const page = (key: string) => (
      <StableSection id="demo">
        <HoldHeight key={key} pending />
      </StableSection>
    );
    const { container, rerender } = render(page('code'));
    vi.advanceTimersByTime(4_000);
    const reserved = element(container).style.minHeight;
    expect(reserved).not.toBe('');
    rerender(page('data'));
    await flush();
    expect(element(container).style.minHeight).toBe(reserved);
  });

  it('finds the remembered height when it is put on the page after it asked for it', async () => {
    await visitOnce();
    width = 0;
    const { container } = render(<Section pending />);
    expect(element(container).style.minHeight).toBe('');
    width = 1000;
    resized();
    expect(element(container).style.minHeight).toBe('400px');
    expect(element(container).dataset).not.toHaveProperty('heightUnknown');
  });

  it('reserves the remembered height from the first frame of the next visit', async () => {
    await visitOnce();
    const { container, rerender } = render(<Section pending />);
    expect(element(container).style.minHeight).toBe('400px');
    expect(element(container).dataset).not.toHaveProperty('heightUnknown');
    rerender(<Section pending={false} />);
    await flush();
    expect(element(container).style.minHeight).toBe('');
  });

  it('keeps the current height during a refresh, not the height of the loading state', () => {
    const { container, rerender } = render(<Section pending={false} />);
    resized();
    rerender(<Section pending />);
    height = 90;
    resized();
    expect(element(container).style.minHeight).toBe('400px');
  });

  it('does not use the height of another page width', async () => {
    await visitOnce();
    width = 390;
    const { container } = render(<Section pending />);
    expect(element(container).style.minHeight).toBe('');
    expect(element(container).dataset).toHaveProperty('heightUnknown');
  });

  it('works when browser storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { container } = render(<Section pending />);
    expect(element(container).dataset).toHaveProperty('heightUnknown');
  });
});
