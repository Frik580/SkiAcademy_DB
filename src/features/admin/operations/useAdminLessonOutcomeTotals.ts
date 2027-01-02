import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LessonBookingOutcomeTotals } from '@ski-academy/shared-domain';
import { queryLessonBookingReadModels } from '../../../lib/canonical/canonicalReadModelClient';

const NOT_LOADED: LessonBookingOutcomeTotals = { completed: 0, noShow: 0 };

/**
 * Lifetime completed / no-show lessons, counted by the server in one request.
 * A failed refresh keeps the last known numbers.
 */
export function useAdminLessonOutcomeTotals() {
  const [totals, setTotals] = useState(NOT_LOADED);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const { outcomeTotals } = await queryLessonBookingReadModels({
        scope: 'admin_outcome_totals',
      });
      if (generation.current === current && outcomeTotals) setTotals(outcomeTotals);
    } catch {
      // The counters have no error state, as before: the last known numbers stay.
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [refresh]);

  return useMemo(() => ({ totals, refresh }), [totals, refresh]);
}
