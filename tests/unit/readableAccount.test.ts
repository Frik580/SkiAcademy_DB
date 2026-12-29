import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetReadyAccount,
  readableAccountId,
  rememberReadyAccount,
} from '../../src/features/profile/readableAccount';
import type { UserProfile } from '../../src/types';

const accountId = 'account_a';
const pending = { canonicalReadyAccountId: null, profileLoading: true, userProfile: null };
const profile = { uid: accountId } as UserProfile;

describe('Account whose canonical data may be requested', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('is the confirmed Account, with or without the hint', () => {
    const confirmed = {
      canonicalReadyAccountId: accountId,
      profileLoading: false,
      userProfile: profile,
    };
    expect(readableAccountId(confirmed, accountId)).toBe(accountId);
    expect(readableAccountId(confirmed, 'account_b')).toBeUndefined();
    expect(readableAccountId(confirmed, undefined)).toBeUndefined();
  });

  it('is expected before the snapshot only for the Account last seen ready', () => {
    expect(readableAccountId(pending, accountId)).toBeUndefined();
    rememberReadyAccount(accountId);
    expect(readableAccountId(pending, accountId)).toBe(accountId);
    expect(readableAccountId(pending, 'account_b')).toBeUndefined();
    expect(readableAccountId(pending, undefined)).toBeUndefined();
    forgetReadyAccount();
    expect(readableAccountId(pending, accountId)).toBeUndefined();
  });

  it('is never expected once the snapshot has answered or failed', () => {
    rememberReadyAccount(accountId);
    expect(
      readableAccountId({ ...pending, profileLoading: false, userProfile: profile }, accountId)
    ).toBeUndefined();
    expect(readableAccountId({ ...pending, profileLoading: false }, accountId)).toBeUndefined();
  });

  it('waits for the snapshot when the browser has no storage', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => rememberReadyAccount(accountId)).not.toThrow();
    expect(readableAccountId(pending, accountId)).toBeUndefined();
    getItem.mockRestore();
  });
});
