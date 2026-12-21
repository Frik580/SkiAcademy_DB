/* eslint-disable @typescript-eslint/no-explicit-any */
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { GoogleAuthProvider, TotpMultiFactorGenerator, type User } from 'firebase/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth, reauthenticateAdministrator } from '../../src/features/auth';
import { AdminTotpEnrollment } from '../../src/features/admin/components/settings/AdminTotpEnrollment';
import { readUserProfile as realReadUserProfile } from '../../src/infrastructure/firebase/firestoreSchemas';
import {
  ksushaProductionShapedUserDocument,
  PROD_SHAPED_KSUSHA_ACCOUNT_ID,
  PROD_SHAPED_KSUSHA_EMAIL,
} from '../helpers/userProfileFixtures';

const mockCreateUserWithEmailAndPassword = vi.fn();
const mockSignInWithEmailAndPassword = vi.fn();
const mockSendPasswordResetEmail = vi.fn();
const mockSendEmailVerification = vi.fn();
const mockSignInWithPopup = vi.fn();
const mockReauthenticateWithPopup = vi.fn();
const mockReauthenticateWithCredential = vi.fn();
const mockMfaResolver = vi.fn();
const mockMultiFactor = vi.fn();
const mockFirebaseAuth = vi.hoisted(() => ({
  currentUser: null as { uid: string; emailVerified: boolean } | null,
}));
const mockSetDoc = vi.fn();
const mockGetDoc = vi.fn();
const mockMigratePreExistingProfile = vi.fn();
const mockAddNotification = vi.fn();
const mockToUserProfile = vi.fn((data: any) => data);
const mockReadUserProfile = vi.fn();
const mockLanguage = vi.hoisted(() => ({ current: 'en' as 'en' | 'ru' }));

vi.mock('../../src/infrastructure/firebase', async (importOriginal) => {
  const { GoogleAuthProvider } = await import('firebase/auth');
  const { omitLegacyAccountProgressFields } =
    await import('../../src/infrastructure/firebase/omitLegacyAccountProgressFields');

  return {
    ...(await importOriginal<typeof import('../../src/infrastructure/firebase')>()),
    auth: mockFirebaseAuth,
    db: {},
    googleProvider: new GoogleAuthProvider(),
    signInWithPopup: (...args: any[]) => mockSignInWithPopup(...args),
    doc: () => ({}),
    setDoc: (...args: any[]) => mockSetDoc(...args),
    getDoc: () => mockGetDoc(),
    handleFirestoreError: () => {},
    OperationType: { GET: 'get', WRITE: 'write' },
    migratePreExistingProfile: (...args: any[]) => mockMigratePreExistingProfile(...args),
    toUserProfile: (...args: any[]) => mockToUserProfile(...args),
    readUserProfile: (...args: any[]) => mockReadUserProfile(...args),
    omitLegacyAccountProgressFields,
  };
});

vi.mock('firebase/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/auth')>()),
  signInWithEmailAndPassword: (...args: any[]) => mockSignInWithEmailAndPassword(...args),
  createUserWithEmailAndPassword: (...args: any[]) => mockCreateUserWithEmailAndPassword(...args),
  signInWithPopup: (...args: any[]) => mockSignInWithPopup(...args),
  sendPasswordResetEmail: (...args: any[]) => mockSendPasswordResetEmail(...args),
  sendEmailVerification: (...args: any[]) => mockSendEmailVerification(...args),
  reauthenticateWithPopup: (...args: any[]) => mockReauthenticateWithPopup(...args),
  reauthenticateWithCredential: (...args: any[]) => mockReauthenticateWithCredential(...args),
  getMultiFactorResolver: (...args: any[]) => mockMfaResolver(...args),
  multiFactor: (...args: any[]) => mockMultiFactor(...args),
}));

vi.mock('../../src/features/notifications', () => ({
  useNotifications: () => ({ addNotification: mockAddNotification }),
}));

vi.mock('../../src/app/providers/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: mockLanguage.current }),
}));

describe('Auth', () => {
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFirebaseAuth.currentUser = null;
    mockLanguage.current = 'en';
    mockMigratePreExistingProfile.mockResolvedValue(null);
    mockGetDoc.mockResolvedValue({ exists: () => false });
    mockToUserProfile.mockImplementation((data: any, id?: string) => {
      const result = realReadUserProfile(data, id);
      return result.success ? result.data : null;
    });
    mockReadUserProfile.mockImplementation((data: any, id?: string) =>
      realReadUserProfile(data, id)
    );
  });

  it.each(['en', 'ru'] as const)('creates and then reuses a profile after Google sign-in (%s)', async (language) => {
    mockLanguage.current = language;
    const user = {
      uid: 'google-sign-in',
      email: 'google@example.com',
      displayName: 'Google Student',
      emailVerified: true,
    };
    mockSignInWithPopup.mockResolvedValue({ user });
    const view = render(<Auth onSuccess={onSuccess} />);
    await userEvent.click(screen.getByRole('button', { name: 'googleSignIn' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({
      uid: user.uid,
      email: user.email,
    })));
    expect(mockSetDoc).toHaveBeenCalledOnce();
    expect(mockAddNotification).toHaveBeenCalledWith('success', 'authWelcomeAcademy', 'authGoogleLinkedSuccess');
    const profile = onSuccess.mock.calls[0][0];
    view.unmount();

    mockGetDoc.mockResolvedValue({ id: user.uid, exists: () => true, data: () => profile });
    render(<Auth onSuccess={onSuccess} />);
    await userEvent.click(screen.getByRole('button', { name: 'googleSignIn' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2));
    expect(mockSetDoc).toHaveBeenCalledOnce();
    expect(mockAddNotification).toHaveBeenLastCalledWith('success', 'authLoggedIn', 'authWelcomeBackName Google Student!');
  });

  it('renders the sign-in form by default', () => {
    render(<Auth onSuccess={onSuccess} />);
    expect(screen.getByRole('button', { name: /signInBtn/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /noAccount/i })).toBeInTheDocument();
  });

  it('reauthenticates the current user with GoogleAuthProvider and propagates a UID mismatch', async () => {
    const user = { uid: 'admin-google', emailVerified: true };
    mockFirebaseAuth.currentUser = user;
    const mismatch = new FirebaseError('auth/user-mismatch', 'Wrong Google account');
    mockReauthenticateWithPopup.mockRejectedValueOnce(mismatch);

    await expect(reauthenticateAdministrator(user as User, 'google.com', '')).rejects.toBe(mismatch);
    expect(mockReauthenticateWithPopup).toHaveBeenCalledExactlyOnceWith(
      user,
      expect.any(GoogleAuthProvider)
    );
    expect(mockReauthenticateWithCredential).not.toHaveBeenCalled();

    mockFirebaseAuth.currentUser = { ...user, uid: 'other-admin' };
    await expect(reauthenticateAdministrator(user as User, 'google.com', '')).rejects.toThrow(
      'Authentication changed.'
    );
    expect(mockReauthenticateWithPopup).toHaveBeenCalledTimes(1);
  });

  it('waits for TOTP before loading the Account and accepts a new code after a rejected code', async () => {
    mockSignInWithEmailAndPassword.mockRejectedValueOnce(
      new FirebaseError('auth/multi-factor-auth-required', 'Pending credential')
    );
    const resolveSignIn = vi
      .fn()
      .mockRejectedValueOnce(new FirebaseError('auth/invalid-verification-code', 'Rejected'))
      .mockResolvedValueOnce({ user: { uid: 'mfa-admin', emailVerified: true } });
    mockMfaResolver.mockReturnValue({
      hints: [{ factorId: 'totp', uid: 'enrollment' }],
      resolveSignIn,
    });
    mockGetDoc.mockResolvedValueOnce({ exists: () => true, data: () => ({}) });
    mockReadUserProfile.mockReturnValueOnce({
      success: true,
      data: { uid: 'mfa-admin', displayName: 'Admin', role: 'admin' },
    });
    render(<Auth onSuccess={onSuccess} />);
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'admin@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    const code = await screen.findByLabelText('authTotpCode');
    expect(mockGetDoc).not.toHaveBeenCalled();
    await userEvent.type(code, '111111');
    await userEvent.click(screen.getByRole('button', { name: 'confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('authTotpInvalid');
    expect(mockGetDoc).not.toHaveBeenCalled();

    await userEvent.type(code, '222222');
    await userEvent.click(screen.getByRole('button', { name: 'confirm' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'mfa-admin', role: 'admin' })
    ));
    expect(resolveSignIn).toHaveBeenCalledTimes(2);
  });

  it('enrolls an authenticator through the SDK and clears the setup key on success', async () => {
    mockFirebaseAuth.currentUser = { uid: 'mfa-admin', emailVerified: true };
    const getSession = vi.fn().mockResolvedValue({ type: 'enroll' });
    const enroll = vi.fn().mockResolvedValue(undefined);
    mockMultiFactor.mockReturnValue({ getSession, enroll });
    const generateSecret = vi
      .spyOn(TotpMultiFactorGenerator, 'generateSecret')
      .mockResolvedValue({ secretKey: 'TESTKEY' } as Awaited<ReturnType<typeof TotpMultiFactorGenerator.generateSecret>>);
    try {
      render(<AdminTotpEnrollment
        uid="mfa-admin"
        labels={{
          setup: 'Set up', instructions: 'Enter this key', code: 'Code', confirm: 'Confirm setup',
          cancel: 'Cancel', failed: 'Setup failed', enrolled: 'Setup complete',
        }}
      />);
      await userEvent.click(screen.getByRole('button', { name: 'Set up' }));
      expect(await screen.findByText('TESTKEY')).toBeInTheDocument();
      await userEvent.type(screen.getByLabelText('Code'), '123456');
      await userEvent.click(screen.getByRole('button', { name: 'Confirm setup' }));
      expect(await screen.findByText('Setup complete')).toBeInTheDocument();
      expect(screen.queryByText('TESTKEY')).not.toBeInTheDocument();
      expect(enroll).toHaveBeenCalledTimes(1);
    } finally {
      generateSecret.mockRestore();
    }
  });

  it('switches to the sign-up form when the toggle button is clicked', async () => {
    render(<Auth onSuccess={onSuccess} />);

    const switchButton = screen.getByRole('button', { name: /noAccount/i });
    await userEvent.click(switchButton);

    expect(screen.getByRole('button', { name: /signUpBtn/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('fullName')).toBeInTheDocument();
  });

  it('shows an error when signing up with an empty display name', async () => {
    render(<Auth onSuccess={onSuccess} />);

    await userEvent.click(screen.getByRole('button', { name: /noAccount/i }));
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'user@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');

    const form = screen.getByRole('button', { name: /signUpBtn/i }).closest('form');
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(screen.getByText('authDisplayNameRequired')).toBeInTheDocument();
    });
    expect(mockCreateUserWithEmailAndPassword).not.toHaveBeenCalled();
  });

  it('creates a new user profile on successful sign-up', async () => {
    mockCreateUserWithEmailAndPassword.mockResolvedValue({
      user: { emailVerified: true, uid: 'new-user', email: 'user@example.com' },
    });

    render(<Auth onSuccess={onSuccess} />);

    await userEvent.click(screen.getByRole('button', { name: /noAccount/i }));
    await userEvent.type(screen.getByPlaceholderText('fullName'), 'Alex Carter');
    await userEvent.type(screen.getByPlaceholderText('phoneOptional'), '+15550001111');
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'user@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');

    await userEvent.click(screen.getByRole('button', { name: /signUpBtn/i }));

    await waitFor(() => {
      expect(mockCreateUserWithEmailAndPassword).toHaveBeenCalledWith(
        expect.any(Object),
        'user@example.com',
        'password123'
      );
    });
    await waitFor(() => {
      expect(mockSetDoc).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          uid: 'new-user',
          email: 'user@example.com',
          displayName: 'Alex Carter',
          phoneNumber: '+15550001111',
          role: 'user',
        })
      );
    });
    const writtenProfile = mockSetDoc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(writtenProfile).not.toHaveProperty('level');
    expect(writtenProfile).not.toHaveProperty('skillScores');
    expect(writtenProfile).not.toHaveProperty('skillComments');
    expect(writtenProfile).not.toHaveProperty('balanceUSD');
    expect(writtenProfile).not.toHaveProperty('walletBalances');
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ uid: 'new-user', displayName: 'Alex Carter' })
      );
    });
  });

  it.each([true, false])(
    'retains the signup draft and only claims or creates a profile after verification (guest match: %s)',
    async (hasGuestProfile) => {
      const user = {
        uid: 'verified-signup',
        email: 'guest@example.com',
        emailVerified: false,
        reload: vi.fn(async () => {}),
        getIdToken: vi.fn().mockResolvedValue('refreshed-token'),
      };
      mockCreateUserWithEmailAndPassword.mockResolvedValue({ user });
      mockSendEmailVerification
        .mockRejectedValueOnce(new Error('delivery failed'))
        .mockResolvedValue(undefined);
      render(<Auth onSuccess={onSuccess} />);
      await userEvent.click(screen.getByRole('button', { name: /noAccount/i }));
      await userEvent.type(screen.getByPlaceholderText('fullName'), 'Alex Carter');
      await userEvent.type(screen.getByPlaceholderText('emailAddress'), user.email);
      await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
      await userEvent.click(screen.getByRole('button', { name: /signUpBtn/i }));
      expect(await screen.findByText('authVerificationSendFailed')).toBeInTheDocument();
      const verifyButton = screen.getByRole('button', { name: 'authVerificationCheck' });
      const resendButton = screen.getByRole('button', { name: 'authVerificationResend' });
      expect(verifyButton.parentElement).toBe(resendButton.parentElement);
      expect(verifyButton.parentElement).toHaveClass('grid', 'grid-cols-1', 'gap-3');
      expect(verifyButton).toHaveClass('w-full', 'min-h-11');
      expect(resendButton).toHaveClass('w-full', 'min-h-11');
      expect(mockSetDoc).not.toHaveBeenCalled();
      expect(mockMigratePreExistingProfile).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'authVerificationResend' }));
      expect(mockSendEmailVerification).toHaveBeenCalledTimes(2);
      expect(await screen.findByText('authVerificationRequested')).toBeInTheDocument();
      expect(mockSendEmailVerification).toHaveBeenCalledWith(user, {
        url: expect.stringMatching(/\/email-verified\?lang=en$/),
        handleCodeInApp: false,
      });
      await userEvent.click(screen.getByRole('button', { name: 'authVerificationCheck' }));
      expect(await screen.findByText('authVerificationPending')).toBeInTheDocument();
      expect(mockSetDoc).not.toHaveBeenCalled();
      user.emailVerified = true;
      const claimed = {
        uid: user.uid,
        email: user.email,
        displayName: 'Alex Carter',
        role: 'user',
      };
      mockMigratePreExistingProfile.mockResolvedValue(hasGuestProfile ? claimed : null);
      await userEvent.click(screen.getByRole('button', { name: 'authVerificationCheck' }));
      await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining(claimed)));
      expect(user.getIdToken).toHaveBeenCalledWith(true);
      expect(mockMigratePreExistingProfile).toHaveBeenCalledWith(
        user.uid,
        user.email,
        'Alex Carter'
      );
      if (hasGuestProfile) {
        expect(mockSetDoc).not.toHaveBeenCalled();
      } else {
        expect(mockSetDoc).toHaveBeenCalledWith(
          expect.any(Object),
          expect.objectContaining(claimed)
        );
        expect(user.getIdToken.mock.invocationCallOrder[0]).toBeLessThan(
          mockSetDoc.mock.invocationCallOrder[0]
        );
      }
      expect(mockCreateUserWithEmailAndPassword).toHaveBeenCalledTimes(1);
    }
  );

  it('shows the pending resend and reports Firebase throttling without claiming delivery', async () => {
    const user = { uid: 'pending-signup', email: 'test@example.com', emailVerified: false };
    mockCreateUserWithEmailAndPassword.mockResolvedValue({ user });
    let rejectResend!: (error: FirebaseError) => void;
    const resend = new Promise<void>((_resolve, reject) => {
      rejectResend = reject;
    });
    mockSendEmailVerification.mockResolvedValueOnce(undefined).mockReturnValueOnce(resend);
    render(<Auth onSuccess={onSuccess} />);

    await userEvent.click(screen.getByRole('button', { name: /noAccount/i }));
    await userEvent.type(screen.getByPlaceholderText('fullName'), 'Alex Carter');
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), user.email);
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signUpBtn/i }));
    expect(await screen.findByText('authVerificationRequested')).toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'authVerificationResend' });
    await userEvent.click(button);
    expect(screen.getByText('authVerificationSending')).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(screen.queryByText('authVerificationRequested')).not.toBeInTheDocument();

    rejectResend(new FirebaseError('auth/too-many-requests', 'Throttled'));
    expect(await screen.findByText('authVerificationRateLimited')).toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('uses Russian for Firebase verification emails and the return URL', async () => {
    mockLanguage.current = 'ru';
    const user = {
      uid: 'new-ru-user',
      email: 'new-ru@example.com',
      emailVerified: false,
      reload: vi.fn(async () => {}),
      getIdToken: vi.fn(async () => 'token'),
    };
    mockCreateUserWithEmailAndPassword.mockResolvedValue({ user });
    mockSendEmailVerification.mockResolvedValue(undefined);

    render(<Auth onSuccess={onSuccess} />);
    await userEvent.click(screen.getByRole('button', { name: /noAccount/i }));
    await userEvent.type(screen.getByPlaceholderText('fullName'), 'Иван Иванов');
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), user.email);
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signUpBtn/i }));

    await waitFor(() =>
      expect(mockSendEmailVerification).toHaveBeenCalledWith(user, {
        url: expect.stringMatching(/\/email-verified\?lang=ru$/),
        handleCodeInApp: false,
      })
    );
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('sends password-reset emails in the chosen language', async () => {
    mockLanguage.current = 'ru';
    mockSendPasswordResetEmail.mockResolvedValue(undefined);
    render(<Auth onSuccess={onSuccess} />);
    await userEvent.click(screen.getByRole('button', { name: 'authForgotPassword' }));
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'reset@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'authSendRecoveryLink' }));
    await waitFor(() =>
      expect(mockSendPasswordResetEmail).toHaveBeenCalledWith(
        expect.objectContaining({ languageCode: 'ru' }),
        'reset@example.com'
      )
    );
  });

  it('signs in an existing user and calls onSuccess with their profile', async () => {
    mockSignInWithEmailAndPassword.mockResolvedValue({
      user: { emailVerified: true, uid: 'existing-user', email: 'user@example.com' },
    });
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      id: 'existing-user',
      data: () => ({
        uid: 'existing-user',
        email: 'user@example.com',
        displayName: 'Existing User',
        role: 'user',
        balanceUSD: 50,
      }),
    });

    render(<Auth onSuccess={onSuccess} />);

    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'user@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    await waitFor(() => {
      expect(mockSignInWithEmailAndPassword).toHaveBeenCalledWith(
        expect.any(Object),
        'user@example.com',
        'password123'
      );
    });
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ uid: 'existing-user', displayName: 'Existing User' })
      );
    });
    expect(mockMigratePreExistingProfile).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('uses legacy migration only when the authenticated UID has no profile', async () => {
    mockSignInWithEmailAndPassword.mockResolvedValue({
      user: { emailVerified: true, uid: 'claimed-user', email: 'claimed@example.com' },
    });
    mockMigratePreExistingProfile.mockResolvedValue({
      uid: 'claimed-user',
      email: 'claimed@example.com',
      displayName: 'Claimed User',
      role: 'user',
      avatarUrl: '',
    });

    render(<Auth onSuccess={onSuccess} />);
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'claimed@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    await waitFor(() => {
      expect(mockMigratePreExistingProfile).toHaveBeenCalledWith(
        'claimed-user',
        'claimed@example.com',
        undefined
      );
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ uid: 'claimed-user', displayName: 'Claimed User' })
      );
    });
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('does not treat an invalid existing profile as missing or overwrite it', async () => {
    mockSignInWithEmailAndPassword.mockResolvedValue({
      user: { emailVerified: true, uid: 'invalid-user', email: 'invalid@example.com' },
    });
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      id: 'invalid-user',
      data: () => ({ role: 'unexpected' }),
    });

    render(<Auth onSuccess={onSuccess} />);
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'invalid@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Existing user profile is invalid: users\/invalid-user: .*role:/)
      ).toBeInTheDocument();
    });
    expect(mockMigratePreExistingProfile).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('does not report authentication success when required profile creation is denied', async () => {
    mockSignInWithEmailAndPassword.mockResolvedValue({
      user: { emailVerified: true, uid: 'missing-user', email: 'missing@example.com' },
    });
    mockSetDoc.mockRejectedValue(
      Object.assign(new Error('Missing or insufficient permissions.'), {
        code: 'permission-denied',
      })
    );

    render(<Auth onSuccess={onSuccess} />);
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), 'missing@example.com');
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    await waitFor(() => {
      expect(screen.getByText(/Missing or insufficient permissions/)).toBeInTheDocument();
    });
    expect(mockSetDoc).toHaveBeenCalledOnce();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('signs in a production-shaped ksusha profile without writing users/{uid}', async () => {
    mockSignInWithEmailAndPassword.mockResolvedValue({
      user: {
        emailVerified: true,
        uid: PROD_SHAPED_KSUSHA_ACCOUNT_ID,
        email: PROD_SHAPED_KSUSHA_EMAIL,
      },
    });
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      id: PROD_SHAPED_KSUSHA_ACCOUNT_ID,
      data: () => ({ ...ksushaProductionShapedUserDocument }),
    });

    render(<Auth onSuccess={onSuccess} />);
    await userEvent.type(screen.getByPlaceholderText('emailAddress'), PROD_SHAPED_KSUSHA_EMAIL);
    await userEvent.type(screen.getByPlaceholderText('password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: /signInBtn/i }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: PROD_SHAPED_KSUSHA_ACCOUNT_ID,
          email: PROD_SHAPED_KSUSHA_EMAIL,
          displayName: 'Ксюша Иванова',
          role: 'user',
          avatarUrl: '',
        })
      );
    });
    expect(mockMigratePreExistingProfile).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
  });
});
