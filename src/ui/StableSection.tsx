import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';

/** A section that answers too slowly must not keep the next ones out of reach. */
const MAX_HIDDEN_MS = 4_000;
/** While the code of a section loads, the next ones wait for theirs too: there is nothing to show yet. */
export const CODE_HIDDEN_MS = 15_000;

/** From the top of the element to the bottom of the unscrolled screen. */
const heightToFold = (element: HTMLElement): number =>
  Math.max(
    0,
    Math.round(window.innerHeight - element.getBoundingClientRect().top - window.scrollY)
  );

const HoldContext = createContext<((hiddenMs: number) => () => void) | null>(null);
const storageKey = (id: string) => `carve:section-height:${id}`;

/** The height belongs to one page width: another width wraps the texts differently. */
function readHeight(id: string, width: number): number | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null') as {
      width?: number;
      height?: number;
    } | null;
    return saved?.width === width && Number.isFinite(saved.height) ? saved.height : undefined;
  } catch {
    return undefined;
  }
}

function writeHeight(id: string, width: number, height: number): void {
  try {
    localStorage.setItem(storageKey(id), JSON.stringify({ width, height }));
  } catch {
    // Without storage the section only loses its reserved height on the next visit.
  }
}

/** Keeps the height of the surrounding `StableSection` while its content is on the way. */
export function useHoldSectionHeight(pending: boolean, hiddenMs = MAX_HIDDEN_MS): void {
  const hold = useContext(HoldContext);
  useLayoutEffect(() => (pending && hold ? hold(hiddenMs) : undefined), [hold, pending, hiddenMs]);
}

/** The same for a container that renders the section itself. */
export const HoldHeight: React.FC<{ pending: boolean }> = ({ pending }) => {
  useHoldSectionHeight(pending);
  return null;
};

/**
 * A page section that does not push the next ones around while it loads: it keeps the height it had
 * the last time. On the very first visit that height is unknown, so the sections after it (see
 * `.stable-section` in index.css) appear together with its content instead of being moved by it.
 * When it takes too long they appear anyway, below the fold: a late answer does not move what is read.
 * With `firstHeight` nothing is hidden: the first visit reserves that height instead.
 */
export const StableSection: React.FC<{
  id: string;
  firstHeight?: number;
  children: React.ReactNode;
}> = ({ id, firstHeight, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const holds = useRef(0);
  const hiddenMs = useRef(MAX_HIDDEN_MS);
  const hiddenLimit = useRef<ReturnType<typeof setTimeout>>();
  const settled = useRef<{ width: number; height: number }>();
  const reservedWidth = useRef<number>();
  const late = useRef(false);

  const reserve = useCallback(() => {
    const element = ref.current;
    if (!element || holds.current === 0) return;
    const width = element.offsetWidth;
    reservedWidth.current = width;
    const height =
      settled.current?.width === width
        ? settled.current.height
        : (readHeight(id, width) ?? firstHeight);
    if (height !== undefined) {
      clearTimeout(hiddenLimit.current);
      delete element.dataset.heightUnknown;
      element.style.minHeight = `${height}px`;
      return;
    }
    if (late.current) {
      element.style.minHeight = `${heightToFold(element)}px`;
      return;
    }
    element.dataset.heightUnknown = '';
    clearTimeout(hiddenLimit.current);
    hiddenLimit.current = setTimeout(() => {
      late.current = true;
      element.style.minHeight = `${heightToFold(element)}px`;
      delete element.dataset.heightUnknown;
    }, hiddenMs.current);
  }, [id, firstHeight]);

  const hold = useCallback(
    (limitMs: number) => {
      holds.current += 1;
      if (holds.current === 1) {
        hiddenMs.current = limitMs;
        reserve();
      }
      return () => {
        holds.current -= 1;
        // The next owner of the height may take over in the same commit.
        queueMicrotask(() => {
          const element = ref.current;
          if (holds.current > 0 || !element) return;
          clearTimeout(hiddenLimit.current);
          element.style.minHeight = '';
          delete element.dataset.heightUnknown;
        });
      };
    },
    [reserve]
  );

  // On the first render the children ask for the height before the element is available.
  useLayoutEffect(reserve, [reserve]);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (holds.current > 0) {
        // A section can be put on the page, or the page resized, after it asked for its height.
        if (element.offsetWidth !== reservedWidth.current) reserve();
        return;
      }
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      settled.current = size;
      clearTimeout(timer);
      timer = setTimeout(() => writeHeight(id, size.width, size.height), 300);
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [id, reserve]);

  return (
    <HoldContext.Provider value={hold}>
      <div ref={ref} className="stable-section">
        {children}
      </div>
    </HoldContext.Provider>
  );
};
