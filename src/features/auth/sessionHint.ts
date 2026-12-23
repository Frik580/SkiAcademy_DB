/**
 * Remembers that this browser had a signed-in session, so the account code can start loading before
 * Firebase Auth answers. A loading hint only: it never grants access and never selects data.
 */
const KEY = 'carve:had-session';

export function hadSession(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function rememberSession(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // Without storage the account code loads after Firebase Auth answers.
  }
}
