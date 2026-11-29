import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { translations } from '../src/lib/i18n/translations';
import { AUTH_EMULATOR_HOST, E2E_PROJECT_ID, functionsCallableUrl } from './emulator-config';
import { ensureFirestore } from './firestore-admin';
import { expect, loadRuntimeConfig, signOutAccount } from './fixtures';
import { waitForFunctionsEmulatorReady } from './global-setup';

const requireRoot = createRequire(`${process.cwd()}/package.json`);
const { selfParticipantIdFromAccountId } = requireRoot(
  '@ski-academy/shared-domain'
) as typeof import('@ski-academy/shared-domain');
const requireFunctions = createRequire(`${process.cwd()}/functions/package.json`);
const { getAuth } = requireFunctions('firebase-admin/auth') as typeof import('firebase-admin/auth');
const authApi = `${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;

test.beforeAll(async ({ request }) => {
  // Registration awaits this callable before provisioning. Warm the emulator worker
  // with an invalid envelope that the SDK rejects before invoking the handler.
  const response = await request.post(functionsCallableUrl('claimGuestProfile'), { data: {} });
  expect(response.status()).toBe(400);
  expect((await response.json()).error.status).toBe('INVALID_ARGUMENT');
});

test.beforeEach(async ({ context }) => {
  await context.route(
    /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com)\//,
    (route) => route.abort()
  );
});

async function openAuthDialog(page: Page, copy: (typeof translations)['en' | 'ru']) {
  await expect(
    page.getByRole('main').getByRole('button', { name: copy.startYourJourney }).first()
  ).toBeVisible();
  const dialog = page.getByRole('dialog').filter({ has: page.getByPlaceholder(copy.emailAddress) });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.getByRole('button', { name: copy.signInBtn, exact: true }).first().click();
    }
    await expect(dialog).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  return dialog;
}

for (const language of ['en', 'ru'] as const) {
  test(`verified ${language} registration creates a self Participant without Starter Credit`, async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const db = ensureFirestore();
    const email = `starter-retired-${randomUUID()}@e2e.test`;
    const password = 'Local-starter-regression-123!';
    const copy = translations[language];
    let grantCalls = 0;
    page.on('request', (req) => {
      if (
        req.method() === 'POST' &&
        req.url() === functionsCallableUrl('executeCanonicalCommand') &&
        req.postDataJSON()?.data?.kind === 'grant_starter_credit'
      )
        grantCalls++;
    });
    await page.addInitScript(
      ({ language, errorLabel }) => {
        localStorage.setItem('alpine_glide_lang', language);
        new MutationObserver(() => {
          if (
            document.querySelector('[data-testid="navbar-balance"]')?.getAttribute('title') ===
            errorLabel
          ) {
            sessionStorage.setItem('e2e-wallet-read-error', errorLabel);
          }
        }).observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['title'],
        });
      },
      { language, errorLabel: copy.walletBalanceLoadError }
    );
    await waitForFunctionsEmulatorReady();
    await page.goto('/');
    const home = page.getByRole('main');
    await expect(home.getByRole('button', { name: copy.startYourJourney }).first()).toBeVisible();
    await expect(home).not.toContainText(
      /starter (?:balance|credit|bonus)|стартов(ый|ого) (баланс|кредит|бонус)/i
    );
    const dialog = await openAuthDialog(page, copy);
    await dialog.getByRole('button', { name: copy.noAccount, exact: true }).click();
    await expect(dialog.getByText(copy.signUpSub, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: copy.googleSignIn })).toBeVisible();
    await dialog.getByLabel(copy.fullName).fill('Starter Regression');
    await dialog.getByLabel(copy.emailAddress).fill(email);
    await dialog.getByLabel(copy.password, { exact: true }).fill(password);
    await dialog.locator('button[type="submit"]').click();
    const verify = dialog.getByRole('button', { name: copy.authVerificationCheck });
    await expect(verify).toBeEnabled();
    const account = await getAuth().getUserByEmail(email);
    const userRef = db.doc(`users/${account.uid}`);
    expect(account.emailVerified).toBe(false);
    expect((await userRef.get()).exists).toBe(false);

    const oob = await request.get(
      `${AUTH_EMULATOR_HOST}/emulator/v1/projects/${E2E_PROJECT_ID}/oobCodes`
    );
    expect(oob.ok()).toBe(true);
    const { oobCodes } = (await oob.json()) as {
      oobCodes: { email: string; oobCode: string; requestType: string }[];
    };
    const verificationCode = oobCodes.find(
      (code) => code.email === email && code.requestType === 'VERIFY_EMAIL'
    );
    expect(verificationCode).toBeDefined();
    const verified = await request.post(`${authApi}/accounts:update?key=demo-api-key`, {
      data: { oobCode: verificationCode!.oobCode },
    });
    expect(verified.ok()).toBe(true);
    await verify.click();
    await expect(page).toHaveURL(/\/cabinet(?:\/|$)/);
    const participantRef = db.doc(`participants/${selfParticipantIdFromAccountId(account.uid)}`);
    await expect
      .poll(async () => (await participantRef.get()).get('displayName'))
      .toBe('Starter Regression');
    const participantBefore = (await participantRef.get()).data();
    expect((await userRef.get()).get('lifecycle.status')).toBe('active');
    await expect(page.getByTestId('navbar-balance')).toHaveText('0 ₸');
    expect(grantCalls).toBe(0);

    const signIn = await request.post(`${authApi}/accounts:signInWithPassword?key=demo-api-key`, {
      data: { email, password, returnSecureToken: true },
    });
    expect(signIn.ok()).toBe(true);
    const { idToken } = await signIn.json();
    const command = async (kind: string, idempotencyKey: string) => {
      const response = await request.post(functionsCallableUrl('executeCanonicalCommand'), {
        headers: { Authorization: `Bearer ${idToken}` },
        data: {
          data: {
            kind,
            intent: {},
            idempotencyKey,
            correlationId: `correlation_${randomUUID()}`,
            exercisedCapability: 'account_owner',
          },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      expect((await response.json()).result).toMatchObject({ kind, status: 'success' });
    };
    await command('provision_self_participant', 'provision-self-participant-v2');
    await command('grant_starter_credit', 'grant-starter-credit-v1');
    await command('grant_starter_credit', 'grant-starter-credit-v1');
    expect((await participantRef.get()).data()).toEqual(participantBefore);
    expect((await userRef.collection('wallet').get()).empty).toBe(true);
    expect(
      (await db.collection('monetary_events').where('walletAccountId', '==', account.uid).get())
        .empty
    ).toBe(true);

    const balance = page.getByTestId('navbar-balance');
    await page.reload();
    await expect(page).toHaveURL(/\/cabinet(?:\/|$)/);
    await expect(balance).toHaveText('0 ₸');
    await expect(balance).not.toHaveAttribute('title', copy.loading);
    await expect(balance).not.toHaveAttribute('title', copy.walletBalanceLoadError);

    const signInFromHome = async (signInEmail: string, signInPassword: string) => {
      await page.goto('/');
      const login = await openAuthDialog(page, copy);
      await login.getByLabel(copy.emailAddress).fill(signInEmail);
      await login.getByLabel(copy.password, { exact: true }).fill(signInPassword);
      await login.locator('button[type="submit"]').click();
      await expect(page).toHaveURL(/\/cabinet(?:\/|$)/);
    };

    const runtime = loadRuntimeConfig();
    await signOutAccount(page, language);
    await expect(balance).toHaveCount(0);
    await signInFromHome(runtime.studentEmail, runtime.studentPassword);
    const fundedBalance = (await db.doc(`users/${runtime.studentUid}/wallet/state`).get()).get(
      'balance'
    ) as number;
    expect(fundedBalance).toBeGreaterThan(0);
    await expect(balance).toHaveText(`${fundedBalance.toLocaleString('ru-RU')} ₸`);
    await signOutAccount(page, language);
    await expect(balance).toHaveCount(0);
    await signInFromHome(email, password);
    await expect(balance).toHaveText('0 ₸');

    if (language === 'en') {
      const adminSignIn = await request.post(
        `${authApi}/accounts:signInWithPassword?key=demo-api-key`,
        {
          data: {
            email: runtime.adminEmail,
            password: runtime.adminPassword,
            returnSecureToken: true,
          },
        }
      );
      expect(adminSignIn.ok()).toBe(true);
      const adminToken = (await adminSignIn.json()).idToken;
      const walletRef = userRef.collection('wallet').doc('state');
      expect((await walletRef.get()).exists).toBe(false);
      const funding = await request.post(functionsCallableUrl('executeCanonicalCommand'), {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: {
          data: {
            kind: 'record_manual_wallet_funding',
            intent: {
              accountId: account.uid,
              amount: 750,
              reasonExplanation: 'E2E manual funding',
            },
            idempotencyKey: `wallet-funding-${randomUUID()}`,
            correlationId: `correlation_${randomUUID()}`,
          },
        },
      });
      expect(funding.ok(), await funding.text()).toBe(true);
      expect((await funding.json()).result).toMatchObject({
        kind: 'record_manual_wallet_funding',
        status: 'success',
      });
      expect((await walletRef.get()).get('balance')).toBe(750);
      await expect(balance).toHaveText('750 ₸');
    }

    expect(await page.evaluate(() => sessionStorage.getItem('e2e-wallet-read-error'))).toBeNull();
    expect(grantCalls).toBe(0);
  });
}

test('administrator system settings omit the retired Starter Credit editor', async ({ page }) => {
  const { adminEmail, adminPassword } = loadRuntimeConfig();
  await page.goto('/');
  const copy = translations.en;
  const dialog = await openAuthDialog(page, copy);
  await dialog.getByLabel(copy.emailAddress).fill(adminEmail);
  await dialog.getByLabel(copy.password, { exact: true }).fill(adminPassword);
  await dialog.locator('button[type="submit"]').click();
  await expect(page.getByRole('button', { name: copy.signOut, exact: true })).toBeVisible();
  await page.goto('/admin?tab=system');
  await expect(
    page.getByRole('heading', { name: translations.en.systemSettingsTitle })
  ).toBeVisible();
  await expect(page.locator('#notification_retention')).toBeVisible();
  await expect(page.locator('#starter_credit')).toHaveCount(0);
});
test('Google emulator sign-in creates and reuses a self Participant without Starter Credit', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const db = ensureFirestore();
  const email = `starter-google-${randomUUID()}@e2e.test`;
  const copy = translations.en;
  let grantCalls = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url() === functionsCallableUrl('executeCanonicalCommand') &&
      request.postDataJSON()?.data?.kind === 'grant_starter_credit'
    )
      grantCalls++;
  });
  await waitForFunctionsEmulatorReady();
  async function openEmulatedGoogle() {
    await page.goto('/');
    const dialog = await openAuthDialog(page, copy);
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 30_000 }),
      dialog.getByRole('button', { name: copy.googleSignIn }).click(),
    ]);
    await popup.waitForURL(`${AUTH_EMULATOR_HOST}/**`);
    return popup;
  }

  const firstPopup = await openEmulatedGoogle();
  await firstPopup.getByRole('button', { name: 'Add new account' }).click();
  await firstPopup.locator('#email-input').fill(email);
  await firstPopup.locator('#display-name-input').fill('Google Regression');
  await firstPopup.locator('#sign-in').click();
  await expect(page).toHaveURL(/\/cabinet(?:\/|$)/);
  const principal = await getAuth().getUserByEmail(email);
  expect(principal.providerData.map((provider) => provider.providerId)).toContain('google.com');
  const participantRef = db.doc(`participants/${selfParticipantIdFromAccountId(principal.uid)}`);
  await expect
    .poll(async () => (await participantRef.get()).get('displayName'))
    .toBe('Google Regression');
  const participantBefore = (await participantRef.get()).data();
  await signOutAccount(page);

  const secondPopup = await openEmulatedGoogle();
  await secondPopup.getByText(email, { exact: true }).click();
  await expect(page).toHaveURL(/\/cabinet(?:\/|$)/);
  await expect(page.getByTestId('navbar-balance')).toHaveText('0 ₸');
  expect((await getAuth().getUserByEmail(email)).uid).toBe(principal.uid);
  expect((await participantRef.get()).data()).toEqual(participantBefore);
  expect((await db.doc(`users/${principal.uid}`).collection('wallet').get()).empty).toBe(true);
  expect(
    (await db.collection('monetary_events').where('walletAccountId', '==', principal.uid).get())
      .empty
  ).toBe(true);
  expect(grantCalls).toBe(0);
});
