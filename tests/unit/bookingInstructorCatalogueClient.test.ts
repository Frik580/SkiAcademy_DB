import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QUERY_BOOKING_INSTRUCTOR_CATALOGUE_READ_MODELS_CALLABLE,
  __resetCanonicalReadInFlightRegistryForTests,
  queryBookingInstructorCatalogueReadModels,
} from '../../src/lib/canonical/canonicalReadModelClient';

const callFunctionMock = vi.fn();

vi.mock('../../src/lib/functions/functionsClient', () => ({
  callFunction: (...args: unknown[]) => callFunctionMock(...args),
}));

describe('booking instructor catalogue client', () => {
  beforeEach(() => {
    callFunctionMock.mockReset();
    __resetCanonicalReadInFlightRegistryForTests();
    callFunctionMock.mockResolvedValue({ scope: 'booking_catalogue', items: [] });
  });

  it('sends an empty request for the booking catalogue', async () => {
    await queryBookingInstructorCatalogueReadModels();
    expect(callFunctionMock).toHaveBeenCalledWith(
      QUERY_BOOKING_INSTRUCTOR_CATALOGUE_READ_MODELS_CALLABLE,
      {},
      expect.objectContaining({
        idempotencyKey: 'read:booking_instructor_catalogue:rs:live',
      })
    );
  });
});
