import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError, onRequest } from 'firebase-functions/v2/https';
import { getOrInitApp } from '../adminApp';
import { getAdminFirestore } from '../adminFirestore';
import { stagingHttpCanaryRuntime } from '../stagingHttpCanaryRuntime';
import { admitRequest } from './requestAdmission';
import { mediaDigest, withLiveMediaUpload } from './liveMediaUploadQuota';
import { authorizeProtectedImageUpload } from './protectedImageAccess';
import { assertImageContentMatchesType, isAllowedProtectedImageType } from './mediaTypePolicy';

const MAX_BYTES = 5 * 1024 * 1024;
export const handleProtectedImages: Parameters<typeof onRequest>[0] = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  try {
    // Images are read through their public Storage URL.
    if (req.method !== 'POST') {
      res.status(405).end();
      return;
    }
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') ?? '');
    if (!bearer) throw new HttpsError('unauthenticated', 'Authentication required.');
    const app = getOrInitApp();
    const identity = await getAuth(app)
      .verifyIdToken(bearer[1], true)
      .catch(() => {
        throw new HttpsError('unauthenticated', 'Invalid authentication.');
      });
    const db = getAdminFirestore();
    await admitRequest(db, `protected_image_${identity.uid}`, 120);
    const authorize = () =>
      authorizeProtectedImageUpload(
        db,
        identity.uid,
        req.query.path,
        req.query.testSessionId,
        identity
      );
    const path = await authorize();
    const file = getStorage(app).bucket().file(path);
    const type = req.get('Content-Type')?.split(';')[0];
    if (
      !type ||
      !isAllowedProtectedImageType(type) ||
      !req.rawBody.length ||
      req.rawBody.length >= MAX_BYTES
    ) {
      throw new HttpsError('invalid-argument', 'Invalid image.');
    }
    const save = async (charge: (uploads: number, bytes: number) => Promise<void>) => {
      const digest = mediaDigest(req.rawBody);
      const immutable = path.startsWith('kaspi-qr/');
      let generation = 0;
      try {
        const [old] = await file.getMetadata();
        generation = Number(old.generation);
        if (
          old.metadata?.digest === digest &&
          old.metadata?.uploaderUid === identity.uid &&
          old.contentType === type
        )
          return;
        if (immutable) throw new HttpsError('already-exists', 'QR upload already exists.');
      } catch (error) {
        if ((error as { code?: unknown }).code !== 404) throw error;
      }
      await charge(1, req.rawBody.length);
      await assertImageContentMatchesType(req.rawBody, type);
      // Decoding takes time: the authority is checked again before publishing.
      await authorize();
      try {
        await file.save(req.rawBody, {
          resumable: false,
          preconditionOpts: { ifGenerationMatch: generation },
          metadata: {
            contentType: type,
            cacheControl: 'private, no-store',
            metadata: { uploaderUid: identity.uid, digest },
          },
        });
      } catch (error) {
        if (immutable && (error as { code?: unknown }).code === 412) {
          throw new HttpsError('already-exists', 'QR upload already exists.');
        }
        throw error;
      }
    };
    const category = path.startsWith('participant-avatars/') ? 'avatar' : 'catalog';
    await withLiveMediaUpload(db, identity.uid, category, save);
    res.status(201).json({ path });
  } catch (error) {
    const code = error instanceof HttpsError ? error.code : '';
    const status =
      code === 'permission-denied'
        ? 403
        : code === 'unauthenticated'
          ? 401
          : code === 'already-exists'
            ? 409
            : code === 'invalid-argument' || code === 'failed-precondition'
              ? 400
              : code === 'resource-exhausted'
                ? 429
                : (error as { code?: unknown }).code === 404
                  ? 404
                  : 500;
    res.status(status).json({
      error: status === 500 ? 'Image request failed.' : code || 'not-found',
      ...(status === 429 && error instanceof HttpsError ? { quota: error.details } : {}),
    });
  }
};
export const protectedImages = onRequest(
  {
    ...stagingHttpCanaryRuntime,
    region: 'us-central1',
    cors: true,
    timeoutSeconds: 60,
    maxInstances: 10,
  },
  handleProtectedImages
);
