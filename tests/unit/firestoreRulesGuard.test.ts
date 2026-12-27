import { describe, expect, it } from 'vitest';
import { readRepoFile } from '../helpers/readRepoFile';

const rulesSource = readRepoFile('firestore.rules');

/** Firestore security rules do not support JavaScript string helpers. */
const UNSUPPORTED_RULES_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\.substring\s*\(/, reason: 'Use .matches() instead of .substring()' },
  { pattern: /\.slice\s*\(/, reason: 'String.slice is not available in Firestore rules' },
  { pattern: /\.substr\s*\(/, reason: 'String.substr is not available in Firestore rules' },
  { pattern: /\.replace\s*\(/, reason: 'String.replace is not available in Firestore rules' },
];

describe('firestore.rules guardrails', () => {
  it('does not use unsupported string APIs that fail at runtime in production', () => {
    for (const { pattern, reason } of UNSUPPORTED_RULES_PATTERNS) {
      expect(rulesSource, reason).not.toMatch(pattern);
    }
  });

  it('has one LIVE scope and never consults the retired Test Session registry (CA-ARCH-01 A6)', () => {
    for (const source of [rulesSource, readRepoFile('storage.rules')]) {
      const code = source.replace(/^\s*\/\/.*$/gm, '');
      expect(code).not.toMatch(/test_actor|test_session|TestActor|test-sessions|test-actors/);
      expect(code).not.toMatch(/dataScope[^\n]*'test'/);
    }
    // The default deny is what closes restored TEST paths.
    expect(rulesSource).toMatch(/match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
    expect(rulesSource).toMatch(
      /function canonicalActiveAccount\(profile\) \{[\s\S]*?isLiveResource\(profile\);\s*\}/
    );
  });

  it('defines course enrollment reactivation validation', () => {
    expect(rulesSource).not.toContain('function validCourseEnrollmentReactivation');
  });

  it('skips availability slot sync for group course bookings', () => {
    expect(rulesSource).toMatch(
      /function availabilityIsSynchronized[\s\S]*booking\.instructorId\.matches\('\^course_\.\*'\)/
    );
  });

  it('denies leftover profile money fields and client-fabricated ledger history', () => {
    expect(rulesSource).toContain('function authoritativeMoneyFieldsUnchanged');
    expect(rulesSource).toContain("settingId != 'starter_credit'");
    expect(rulesSource).not.toContain('function validBalanceDecreaseOnly');
    expect(rulesSource).not.toMatch(
      /request\.resource\.data\.balanceUSD < resource\.data\.balanceUSD;/
    );
  });

  it('locks booking creates and lifecycle writes to Callables', () => {
    expect(rulesSource).toContain('function bookingStatusUnchanged');
    expect(rulesSource).toContain('function bookingScheduleUnchanged');
    expect(rulesSource).toMatch(/allow create: if false;/);
    expect(rulesSource).not.toContain('function clientAllowedCreateStatus');
    expect(rulesSource).toMatch(/allow update: if \([\s\S]*bookingStatusUnchanged\(\)/);
    expect(rulesSource).not.toMatch(
      /\(resource\.data\.userId\.matches\('\^client_\.\*'\) \|\| resource\.data\.userId\.matches\('\^guest_\.\*'\)\)/
    );
  });

  it('authorizes canonical booking chat via active participant owner guards', () => {
    expect(rulesSource).toContain('function isCanonicalBooking');
    expect(rulesSource).toContain('function canAccessCanonicalBookingChat');
    expect(rulesSource).toContain('function managesParticipant');
    expect(rulesSource).toMatch(
      /match \/participant_management_active_owner\/\{participantId\}[\s\S]*allow read, write: if false;/
    );
  });

  it('allows users to delete their own cancelled course bookings', () => {
    expect(rulesSource).toContain('function isCancelledCourseBooking');
    expect(rulesSource).toMatch(/allow delete: if \([\s\S]*isCancelledCourseBooking/);
    expect(rulesSource).not.toContain('allow delete: if isAdmin() || (');
  });

  it('locks function_idempotency documents to the Admin SDK', () => {
    expect(rulesSource).toMatch(/match \/function_idempotency\/\{id\}/);
    expect(rulesSource).toMatch(
      /match \/function_idempotency\/\{id\}[\s\S]*allow read, write: if false;/
    );
  });

  it('locks admin issue inbox revision writes to the Admin SDK', () => {
    expect(rulesSource).toMatch(/match \/admin_runtime\/\{documentId\}/);
    expect(rulesSource).toMatch(
      /match \/admin_runtime\/\{documentId\}[\s\S]*allow write: if false;/
    );
    expect(rulesSource).toContain("documentId == 'admin_planner'");
    expect(rulesSource).toContain("documentId == 'admin_courses'");
    expect(rulesSource).toContain("documentId == 'admin_finance'");
    expect(rulesSource).toContain("documentId == 'admin_people'");
    expect(rulesSource).toContain("documentId == 'admin_booking_change_requests'");
  });

  it('contains direct Admin monetary and destructive writes', () => {
    expect(rulesSource).toContain('function authoritativeMoneyFieldsUnchanged');
    expect(rulesSource).toContain("settingId != 'starter_credit'");
    expect(rulesSource).toMatch(/match \/users\/\{userId\}[\s\S]*allow delete: if false;/);
    expect(rulesSource).toMatch(
      /match \/settings\/\{settingId\}[\s\S]*settingId != 'guest_wallet'/
    );
    expect(rulesSource).toMatch(
      /match \/wallet_ledger\/\{entryId\}[\s\S]*allow create, update, delete: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/course_chat_access\/\{accountId\}[\s\S]*allow create, update, delete: if false;/
    );
  });

  it('locks T32.8A Account/Instructor identity authority to canonical commands', () => {
    expect(rulesSource).toContain('function canonicalAccountAuthorityFieldsUnchanged');
    expect(rulesSource).toContain('function accountLifecycleAllowsSelfService');
    expect(rulesSource).toContain('function validSelfServiceAccountCreate');
    expect(rulesSource).toMatch(
      /allow create: if isOwner\(userId\) && validSelfServiceAccountCreate\(userId\)/
    );
    expect(rulesSource).toMatch(
      /allow update: if canonicalAccountAuthorityFieldsUnchanged\(\) &&[\s\S]*accountLifecycleAllowsSelfService\(\)/
    );
    expect(rulesSource).not.toMatch(
      /isSystemOwner\(\) &&[\s\S]*affectedKeys\(\)\.hasAny\(\[\s*'systemRole'/
    );

    const instructorsBlock = rulesSource.match(
      /match \/instructors\/\{instructorId\} \{[\s\S]*?\n {4}\}/
    )?.[0];
    expect(instructorsBlock).toContain('allow create: if false;');
    expect(instructorsBlock).toContain('allow update: if false;');
    expect(instructorsBlock).toContain('allow delete: if false;');
    expect(instructorsBlock).not.toContain('allow create: if isAdmin()');
    expect(instructorsBlock).not.toContain('allow delete: if isAdmin()');
    expect(instructorsBlock).not.toContain("'rating', 'reviewsCount'");
    expect(rulesSource).toMatch(/match \/reviews\/\{reviewId\}[\s\S]*allow read, write: if false;/);
    expect(rulesSource).toMatch(
      /match \/instructor_reviews\/\{reviewId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/instructor_rating_summaries\/\{instructorId\}[\s\S]*allow read, write: if false;/
    );

    expect(rulesSource).toMatch(
      /match \/participants\/\{participantId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/participant_management\/\{managementId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/participant_blocks\/\{blockId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/instructor_relationships\/\{relationshipId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /function selfServiceAccountCreateHasNoCanonicalAuthority[\s\S]*!\('level' in request\.resource\.data\)[\s\S]*!\('skillScores' in request\.resource\.data\)[\s\S]*!\('skillComments' in request\.resource\.data\)/
    );
    expect(rulesSource).toMatch(
      /function canonicalAccountAuthorityFieldsUnchanged[\s\S]*'level'[\s\S]*'skillScores'[\s\S]*'skillComments'/
    );
    expect(rulesSource).toMatch(
      /match \/participant_progress\/\{participantId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesSource).toMatch(
      /match \/participant_achievements\/\{participantId\}[\s\S]*allow read, write: if false;/
    );
  });

  it('protects canonical courses using stable metadata on both write images', () => {
    const classifier = rulesSource.match(
      /function canonicalCourseProtectedFromLegacyAdminWrites\(course\) \{([^}]+)\}/
    )?.[1];
    expect(classifier).toContain("course.keys().hasAll(['courseId', 'revision', 'audit'])");
    expect(classifier).toContain('hasCanonicalProvisioningMarker(course)');
    expect(classifier).not.toContain('hasOnly');

    const courses = rulesSource
      .match(/match \/courses\/\{courseId\} \{([^}]+)\}/)?.[1]
      .replace(/\s+/g, ' ');
    const protectedCourse = 'canonicalCourseProtectedFromLegacyAdminWrites';
    expect(courses).toContain(`allow create: if !${protectedCourse}(request.resource.data)`);
    expect(courses).toContain(
      `allow update: if !${protectedCourse}(resource.data) && !${protectedCourse}(request.resource.data)`
    );
    expect(courses).toContain(
      `allow delete: if resource != null && !${protectedCourse}(resource.data)`
    );
  });
});
