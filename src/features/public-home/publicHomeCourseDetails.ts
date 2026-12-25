import {
  PublicHomeCourseDetailsSchema,
  publicHomeCourseDetailsPath,
} from '@ski-academy/shared-domain';
import { db, doc, getDoc } from '../../infrastructure/firebase';
import { queryCourseCatalogReadModels } from '../../lib/canonical/canonicalReadModelClient';
import { toCourseDetails, type PublicCourseDetails } from './publicHomeMapping';

const DETAILS_TIMEOUT_MS = 4_000;
const MAX_CATALOG_PAGES = 20;

async function readProjectedDetails(courseId: string): Promise<PublicCourseDetails> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      getDoc(doc(db, publicHomeCourseDetailsPath(courseId))),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), DETAILS_TIMEOUT_MS);
      }),
    ]);
    return toCourseDetails(PublicHomeCourseDetailsSchema.parse(snapshot.data()));
  } finally {
    clearTimeout(timer);
  }
}

/** Only the paged public catalogue carries the full course texts. */
async function readCallableDetails(courseId: string): Promise<PublicCourseDetails> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_CATALOG_PAGES; page += 1) {
    const result = await queryCourseCatalogReadModels({
      scope: 'public',
      page: cursor ? { cursor } : {},
    });
    const item = result.items.find((course) => course.courseId === courseId);
    if (item?.presentation) return toCourseDetails(item.presentation);
    if (!result.page?.next) break;
    cursor = result.page.next;
  }
  throw new Error('Course details are not available');
}

/** One read, then at most one callable fallback. */
export const readPublicCourseDetails = (courseId: string): Promise<PublicCourseDetails> =>
  readProjectedDetails(courseId).catch(() => readCallableDetails(courseId));
