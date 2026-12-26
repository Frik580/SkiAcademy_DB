import { app, auth } from './firebaseApp';
import { firebaseEmulatorConfig } from './firebaseEmulatorConfig';
import { readMediaUploadLimit } from '../../lib/mediaUploadError';

/** Paths whose uploads go through the `protectedImages` Function. */
export function serverImageUpload(path: string) {
  return /^(participant-avatars|courses|instructors|kaspi-qr)\//.test(path);
}
export function publicImageUrl(path: string): string {
  const origin = firebaseEmulatorConfig.useEmulators
    ? `http://${firebaseEmulatorConfig.host}:${firebaseEmulatorConfig.ports.storage}`
    : 'https://firebasestorage.googleapis.com';
  return `${origin}/v0/b/${encodeURIComponent(app.options.storageBucket ?? '')}/o/${encodeURIComponent(path)}?alt=media`;
}
export async function uploadServerImage(blob: Blob, path: string): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const region = import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1';
  const base = firebaseEmulatorConfig.useEmulators
    ? `http://${firebaseEmulatorConfig.host}:${firebaseEmulatorConfig.ports.functions}/${app.options.projectId}/${region}/protectedImages`
    : `https://${region}-${app.options.projectId}.cloudfunctions.net/protectedImages`;
  const response = await fetch(`${base}?${new URLSearchParams({ path })}`, {
    method: 'POST',
    body: blob,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
      'Content-Type': blob.type,
    },
  });
  if (response.status === 429) throw await readMediaUploadLimit(response);
  if (!response.ok) throw new Error(`Image access denied (${response.status}).`);
  const uploaded = (await response.json()) as { path: string };
  return publicImageUrl(uploaded.path) + `&v=${Date.now()}`;
}
