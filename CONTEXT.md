# Carve Academy Domain Context

Carve Academy coordinates lessons, group courses, scheduling, attendance, participant development, and simulated payments for a ski and snowboard school. This document records the approved canonical domain model and separates it from known implementation gaps; it is not application-code documentation.

## How to read this document

- **Canonical rule** — approved business behavior that future implementation must preserve.
- **Current implementation gap** — verified repository behavior or missing representation that does not yet satisfy the canonical model.
- **Open design decision** — an implementation-shaping choice that still requires an ADR; it is not permission to change the business rule.

## Language

### People, ownership, and access

**Account Owner**:
An authenticated person who manages an account, its wallet, and one or more Participant profiles. An Account Owner may also be a Participant.
_Avoid_: Student when referring to login, wallet, or management authority.

**Parent/Guardian**:
The Account Owner capability used when managing a dependent Participant. Parent permissions and parent-created blocks apply in that managed-participant relationship rather than being inferred from payment alone.

**Participant**:
The person who attends training and owns progress, skills, level, achievements, Attendance, and no-show history. A Participant may be the Account Owner or a dependent without a login.
_Avoid_: User, account, child when the rule applies to every attendee.

**Participant mastery progression** (source implementation, 2026-10-14; not deployed):
`participant_progress.level` is the official Participant-scoped mastery level (Beginner 1,
Carve 2, Performance 3, Expert 4). Exercise scores and current-stage XP establish readiness;
only an authorized canonical confirmation or administrative qualification changes the level.
`Participant.skillLevel` remains initial self-assessment/classification, not mastery authority.
Administrative qualification preserves scores, comments and XP. Corrections never demote
an official level automatically; confirmed qualifications may require review. Level requests
share the progress aggregate's revision and allow one pending request per Participant.
Append-only `participant_progress_events` preserve evaluation and level-operation evidence.

**Booked By**:
The account or originating actor that initiated a Booking. It is distinct from the Participant and Payer.

**Payer Account**:
The optional account whose Wallet funds a Booking or Course Enrollment. Guest or manual external payments may have no `payerAccountId`, and later account linking does not rewrite historical payment provenance.
_Avoid_: Participant; the attendee and payer may differ.

**Booking Origin**:
The immutable source of a Booking: `account`, `guest`, `instructor`, or `admin`. Linking a Booking to an account never changes its origin.

**Instructor Relationship**:
Time-limited authority for an Instructor to access a Participant, created by confirmed training, explicit administration assignment, or Parent/Guardian permission. It lasts for 12 months after the latest qualifying interaction or permission unless revoked earlier, subject to minimum booking-scoped access for existing current or future Bookings.

**Participant Block**:
An independent prohibition created either by a Parent/Guardian against an Instructor for one managed Participant or by an Instructor against a Participant. Each block retains its own actor, reason, and timestamp; only its creator may remove it.

### Training and scheduling

**Booking**:
The lifecycle record for an individual or family/group lesson. It identifies who booked, who participates, who pays, the reserved service, its price snapshot, and its current lifecycle state.
The lesson's ski/snowboard `discipline` is stored on canonical Booking at creation and projected through `LessonBookingReadModel` for all cabinets. It is independent of current Participant discipline, Instructor specialty, and lesson difficulty. Historical Bookings without it remain unspecified: compact cards omit it and detail views may show a localized “Not specified”.
_Avoid_: Course Enrollment.

**Individual Lesson**:
A Booking for exactly one Participant.

**Family/Group Lesson**:
A Booking for multiple Participants, priced as the base lesson price plus one configured flat KZT surcharge for every Participant after the first, and carrying Attendance for each Participant.

**Course**:
A group training product with explicit Course Days, price, instructors, content, capacity, and a `startAt` equal to the start of its first Course Day.

**Course Day**:
One actual dated time interval in a multi-day Course. Scheduling conflicts use these intervals rather than one continuous first-day-to-last-day range.

**Course Enrollment**:
One Participant's lifecycle and seat claim on one Course. Every Participant has a separate enrollment, even when an Account Owner enrolls several Participants atomically.
_Avoid_: Synthetic instructor booking.

**Booking Proposal**:
A non-reserving invitation from an Instructor to create a specific Participant's Booking. Acceptance revalidates all resources and payment before atomically creating a confirmed Booking.

**Booking Change Request**:
An Instructor's request for administration to resolve unavailability without letting the Instructor cancel or reschedule the Booking directly.

**Active Resource Claim**:
A `pending`, `confirmed`, or `pending_cancellation` Booking or Course Enrollment that still reserves participant time, instructor time, or pre-start course capacity.

**Attendance**:
The independent record of whether a Participant was `present` or `absent` for an individual lesson, family/group lesson, or Course Day. Attendance—not timestamps or lifecycle guesses—is the source of truth for actual participation.

**Admin Issue**:
A blocking or operational record coupled to a canonical underlying condition, such as missing Attendance, incomplete payment at service start, or a rare fully funded Payment whose guest lifecycle is not durably aligned. An unresolved outcome-blocking Admin Issue prevents automatic completion. Guest confirmation is not a generic `guest_needs_approval` issue and has no generic “mark approved” action.

### Money, history, and visibility

**Payment State**:
The financial lifecycle `unpaid`, `partially_paid`, `paid`, `refunded`, or `partially_refunded`, supported by explicit `price`, `paidAmount`, `refundedAmount`, `retainedAmount`, `settledAmount`, `writtenOffAmount`, and `outstandingAmount` values. It is independent of Booking lifecycle. `paymentStatus` alone is never sufficient evidence that a service is funded.

The Payment aggregate owns current financial state and the numeric original and current agreed service price. Booking and Course Enrollment retain lifecycle and pricing basis but are not competing numeric price authorities. Service funding is the predicate `isPaymentFullyFundedForService`.

**Guest identity**:
The unmanaged Participant and guest origin of a pending or later-linked Booking or Course Enrollment. Guest email, phone, and display name may be diagnostic evidence but are not identity authority.

**Linked identity**:
The result of replacing a guest Participant reference with an eligible Participant actively managed by a selected Account. Linking is not payment and is not confirmation.

**Payment-funded confirmation**:
The canonical guest `pending → confirmed` transition. It occurs only after the required Payment is fully funded for service. Administrator discretion, Instructor acceptance, identity linking, partial payment, and frontend state are not confirmation authority.

**Wallet**:
The Account Owner's simulated stored-value balance used for lessons and Courses. Canonical product currency is KZT. Current spendable balance is the canonical Wallet; `balanceUSD` / `walletBalances.USD` are not monetary authority after T41. The Wallet must never become negative.

**Monetary Event**:
An immutable entry in the append-only `monetary_events` history that records canonical financial effects and provenance. Monetary Events explain Payment and Wallet projections but do not replace their current-state authority.

**Payment Provenance**:
The historical origin of money applied to a Booking or Course Enrollment. Account linking may change future refund destination but never rewrites how earlier payment was made. Guest Kaspi manual receipts retain their original bank refund destination after linking; mixed cancellation refunds allocate to the Kaspi portion first, then to Wallet (ADR-0007).

**Activity Log**:
An immutable audit record of an actor and an authoritative command or domain-significant action. It is written synchronously and atomically with the authoritative domain transaction, explains history, and is never the source of current lifecycle, financial, Attendance, or access state.

**Domain Outbox**:
A durable obligation for asynchronous external delivery. It may be pending, retried, delivered, or dead-lettered independently after commit and is neither Activity Log history nor current domain authority.

**Archived Booking**:
A terminal Booking hidden through `isDeleted` without changing lifecycle, money, capacity, or resource claims. Archival is not a lifecycle transition.

## Canonical relationships

- One Account Owner manages one or more Participant profiles and one Wallet.
- A Participant may exist without authentication and owns all learning and Attendance history.
- A Booking has one `bookedBy`, one optional `payerAccountId`, one immutable `bookingOrigin`, and either one Participant or a family/group participant composition.
- A Course Enrollment belongs to exactly one Participant and one Course and occupies at most one seat.
- A Booking Proposal targets exactly one Participant and can create exactly one Booking.
- Booking lifecycle, Payment State, Attendance, access relationships, and audit history are independent representations.

Minimum dependent Participant data is name, birth date or age, skill level, ski/snowboard discipline, and an optional Instructor comment. Phone and email are not required.

## Sources of truth

| Concern                                | Canonical source                                                             | Derived or enforcement representations                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Booking lifecycle                      | `Booking.status`                                                             | UI labels, timestamps, notifications, Activity Logs                                                    |
| Course Enrollment lifecycle            | `CourseEnrollment.status`                                                    | UI labels, timestamps, notifications, Activity Logs                                                    |
| Booking origin                         | Immutable `bookingOrigin`                                                    | Guest identifiers and linking state must not be used to infer it                                       |
| Ownership and participation            | `bookedBy`, Participant references, optional `payerAccountId`                | Display names and contact snapshots                                                                    |
| Guest contact                          | `/guest_contacts/{contactId}`; `subject` references one guest Booking or CourseEnrollment | Canonical phone/email; authorized admin read-model projection; not Account/User or Participant identity |
| Course participation                   | Explicit Course Enrollment with `courseId` and `participantId`               | Synthetic `instructorId: course_{courseId}` is retired leftover; T41 closed leftover `booking_course_` authorization |
| Current financial state and price      | Payment State and Payment numeric fields                                     | Booking/Enrollment pricing basis and read models do not replace Payment authority                      |
| Canonical financial history            | Append-only `monetary_events`                                                | Activity Logs may reference events but are not a financial ledger                                      |
| Current spendable Account balance      | Wallet (canonical KZT)                                           | Payment obligations and Monetary Event queries do not replace current Wallet state; `balanceUSD` / `walletBalances.USD` are not authority |
| Starter Credit                         | `settings/starter_credit.amountKzt`                              | Legacy `amountUsd` is not runtime fallback after T41                                                                                      |
| Chat homework assignment               | `homeworkForParticipantIds[]` on the message                     | `homeworkForUserIds` is not runtime authority after T41                                                                                   |
| Actual participation evidence          | Attendance records                                                           | `completed` and `no_show` are lifecycle outcomes derived through authorized transitions                |
| Current operational inconsistencies    | Unresolved Admin Issues                                                      | Activity Logs explain issue actions but do not replace current issue state                             |
| Participant progress                   | `/participant_progress/{participantId}` (canonical; T32.9A.9B.2)             | Legacy `/users` level/skill fields are not authority and are not migrated; empty start per Participant |
| Participant daily progress             | `participant_progress.dailyProgress` baseline plus current canonical scores | School day: `Asia/Almaty`; baseline written atomically by `update_participant_progress`. Missing/incomplete evidence means daily XP is unknown; account Activity Logs and account review achievements are excluded from this block |
| Course curriculum progress             | Derived `CourseProgressPresentation` per `CourseEnrollment.participantId`     | `elapsedDays / scheduledDays`; Attendance coverage/rate and lifecycle completion remain separate       |
| Instructor schedule                    | Active Booking and Course Day scheduling intent plus administrative blocks   | Server-owned resource claims and guards enforce conflicts; sanitized read models may be derived        |
| Participant schedule                   | Active lesson intervals and actual Course Day intervals for that Participant | Account Owner schedule is not a substitute                                                             |
| Scheduling enforcement                 | Server-owned resource claims and guards                                      | Owners retain lifecycle and schedule intent; sanitized availability is a read model                    |
| Course admission capacity              | Pre-start active seat occupancy and `totalSeats`                             | `availableSeats` is the transactional admission counter and freezes at `course.startAt`                |
| Instructor access | Active Instructor Relationships, valid Attendance-based access, and valid assigned Lesson Booking after `booking.occurrence.interval.startsAt` | Backend authorization verifies instructor assignment, Participant membership, Booking lifecycle/deletion state, and server-authoritative lesson start time; client IDs and browser time are not authority |
| Mutual blocking                        | Independent active Participant Block records                                 | UI suppression is not enforcement                                                                      |
| Immutable command/action audit history | Activity Logs                                                                | Written in the authoritative transaction; never determine current business state                       |
| Asynchronous delivery obligations      | Domain Outbox                                                                | Delivery may lag or retry independently; outbox state is not audit or domain state                     |

### Guest contact authority and access

`Participant` is attendee identity. Guest Lesson Bookings and guest CourseEnrollments use the same `GuestContact` contract for application contact data. `subject` is `{ kind: 'booking', bookingId }` or `{ kind: 'course_enrollment', enrollmentId }`, with document IDs `booking_${bookingId}` or `course_enrollment_${enrollmentId}` under `/guest_contacts/`. The record has required `phone` and optional `email`; guest `displayName` remains on the Participant. Phone and email are not Account/User or Participant identity authority.

GuestContact is persisted atomically with its guest application. Replaying the same idempotent creation does not create another application or contact, and contact persistence is not payment or confirmation authority. Direct client reads and writes are denied. Public and Instructor read models omit phone/email; authorized administrative read models may expose them. A legacy application may have no GuestContact, in which case the administrative projection omits the contact details.

### Instructor access to Participant progress

Instructor progress reading and assessment use separate authorization checks.

Accepted product rule (2026-11-06): an instructor with a currently valid
server-authorized basis to read a Participant's progress may read that
Participant's assessment and pedagogical comment history, including other
instructors' observations. This grants no access to private chats or attachments.
Server authorization, existing block semantics and Participant isolation remain
required; a cancelled lesson creates no new access basis. The protected
`queryParticipantProgressHistoryReadModels` callable exposes bounded, authorized
observation history from existing events; see [the API contract](docs/participant-progress-history.md).
The lesson-context dialog loads this Participant history only on explicit expansion,
with per-page authorization and context/session-isolated local state. The current
comment attribution projection does not expand server permissions.

A valid assigned canonical Booking (`confirmed` or `completed`, not deleted,
Participant present in both party and service party) grants read access immediately,
including before lesson start. Existing valid InstructorRelationship read access
remains available. Cancellation removes the Booking basis unless another valid
basis exists.

Assessment (scores, comments and Instructor level operations) additionally requires
server-authoritative time at or after the canonical Booking start. Historical
manual relationships alone cannot authorize assessment. Completed qualifying
lessons retain access without a fixed post-lesson expiry.

Blocks retain canonical semantics: they prevent new activity and relationship-only
access but do not cancel confirmed lessons or remove valid Booking-scoped access.

Client-supplied `participantId`, `instructorId`, `bookingId`, local UI state, and browser time are never authorization authority.

Lesson feedback remains a separate, stricter contract and continues to require the applicable Attendance evidence, including `Attendance = present` where required.

Broad Instructor access to `/users` is not part of this contract. Instructor-facing identity data must come through authorized canonical read models.

Instructor course assignment discovery read models must stay bounded per request and expose explicit continuation (`hasMore` / `nextCursor`) when more authorized assignments exist; hard scan ceilings must never imply completeness.

The UI must not infer canonical state from indirect signals. In particular, `endsAt < now` does not mean a Booking is completed; an authorized server transition must update lifecycle state.

Canonical scheduling enforcement uses the server-owned resource claims and guards defined by ADR-0001. The former `/availability_slots` and `/availability_hour_locks` collections are retired legacy implementation details; leftover runtime authority for those shapes is closed as of T41. Neither is canonical, a required future projection, nor a source of truth. Future derived scheduling read models may exist under a distinct canonical contract, but they must not be confused with those retired collections or used as enforcement authority.

## Booking origins and creation

### Account self-service

An Account Owner may create a confirmed Booking or Course Enrollment with `bookingOrigin = account` only when the selected resources are available, every Participant is conflict-free and unblocked, and the Wallet can atomically pay the full price. Self-service creation has no partial-payment path.

### Guest reservation

A guest request with `bookingOrigin = guest` is the only normal source of `pending`. It may be created up to `startAt` and temporarily reserves the resource until `min(createdAt + TTL, startAt)`: at most one hour for a lesson and 24 hours for a Course Enrollment.

Public guest creation has independent per-network-source admission limits: 3 active pending, unexpired Lesson Bookings and 2 active pending, unexpired Course Enrollments. The guard is server-only, stores an HMAC actor key rather than raw IP, and never uses phone/email as its abuse key. Idempotent replay consumes no additional quota; terminal or expired reservations do not count. The limits apply only to public guest creation, not Administrator or authenticated student flows, schedulers, reconciliation, payment, or confirmation. See [ADR-0007](docs/adr/0007-guest-identity-payment-and-confirmation.md).

The authoritative guest invariant, detailed in [ADR-0007](docs/adr/0007-guest-identity-payment-and-confirmation.md), is:

```text
guest application → pending → required canonical Payment fully funded for service → confirmed
```

Guest creation reserves instructor, time, and participant claims, fixes price, and creates an unpaid Payment. A Course Enrollment also consumes one seat and creates seat, day, and uniqueness guards at creation. Confirmation does not charge again, create another Payment, reacquire claims, change price, schedule, or instructor, or modify Attendance. CourseEnrollment confirmation does not consume another seat.

Confirmation is payment-driven. Identity linking, Administrator discretion, Instructor acceptance, partial payment, and frontend state are not confirmation authority. Unpaid Admin override, pay-on-site, cash-at-start, and deferred payment are out of scope.

Guest payment is currently arranged outside the site by an Administrator using GuestContact. The guest sees the canonical Payment price and reservation deadline, and may refresh a credential-scoped status view for pending, confirmed, or expired state. The Administrator records money received through canonical Finance; full funding then confirms the subject. No online guest payment provider, QR, or payment link is integrated, and `/payments` is not publicly readable.

The intended current guest flow is unpaid → pending, then fully funded → confirmed. Existing `payment_required_at_start` mechanisms remain defensive protection for legacy, inconsistent, or exceptional states, including Administrator-created confirmed underpayment. They are not the normal way to approve an unpaid guest request.

Guest reservation expiry semantics ([ADR-0007](docs/adr/0007-guest-identity-payment-and-confirmation.md)): `reservationExpiresAt` controls unpaid reservation hold and new funding acceptance, not delayed confirmation of an already fully funded pending subject; a fully funded pending subject may still confirm after the reservation deadline when service/course has not started; late funding after the deadline is rejected server-side; fully funded + pending + past deadline must not remain a permanent limbo — reconciliation must confirm when eligible. Canonical transaction guards apply: fully funded → confirmed; not fully funded + deadline reached → eligible for expiry.

### Guest Lesson Booking reservation hold

- `pending` with temporary instructor/time/participant claims.
- TTL: `min(createdAt + 1 hour, lesson serviceStartsAt)`.
- Production automatic expiry: `scheduledExpireGuestLessonReservations` (`every 5 minutes`, UTC) discovers bounded lesson candidates and invokes `expire_guest_reservation` for Bookings only. The command rechecks lifecycle, deadline, Payment funding, and claim ownership in the authoritative transaction.
- Unpaid pending past deadline → `cancelled` with `reservation_expired`.

### Guest CourseEnrollment reservation hold

- `pending` with temporary seat, day, and uniqueness claims (seat consumed at creation).
- TTL: `min(createdAt + 24 hours, course.startAt)` on `CourseEnrollment.lifecycle.reservationExpiresAt`.
- Canonical expiry command: `expire_guest_reservation` with CourseEnrollment intent (same command kind as lessons; separate handler path).
- Production automatic expiry: `scheduledExpireGuestCourseReservations` (`every 5 minutes`, UTC) is **ACTIVE**. **T32.9A.9A.F5** is **PASS / CLOSED** (production expiry smoke PASS 2026-09-16): a real unpaid pending guest enrollment past `reservationExpiresAt` was observed cancelled with `reservation_expired`, seat/claim release, and a no-op replay. The lesson scheduler does not process CourseEnrollments.

### CourseEnrollment creation paths (financial)

| Path                       | Insufficient funds / unpaid hold                                                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authenticated self-service | Command rejected → no enrollment → no seat reservation.                                                                                                         |
| Guest                      | May exist as `pending` + not fully funded + seat/claims + `reservationExpiresAt` until fully funded → `confirmed` or deadline → canonical expiry → `cancelled`. |
| Administrator-created      | May remain intentionally underfunded under admin rules; not guest reservation expiry.                                                                           |

Payment settlement versus expiry or cancellation is serialized by canonical transaction and revision semantics. A terminal cancelled subject must never be resurrected to `confirmed` by delayed settlement or reconciliation.

A guest may cancel only through a signed, booking-scoped, action-limited token that does not rely on Booking ID alone and becomes invalid after expiration, use, or status change. Guest cancellation produces `cancelled` with `guest_cancelled`. Fully unpaid pending cancellation refunds nothing because nothing was paid and releases the applicable reservation, claims, and, for Course Enrollment, the seat exactly once.

Admin-assisted identity linking uses `existing_managed` semantics: an Administrator selects a canonical Account and an eligible Participant actively managed by that Account, then replaces the guest Participant reference. Linking preserves `bookingOrigin = guest`, does not rewrite payment provenance or Payment amounts, and does not confirm. Already-linked records cannot be silently relinked. The original unmanaged guest Participant may become unreferenced and is not automatically cleaned up.

### Administrator creation

An Administrator may create a confirmed Booking or Course Enrollment with `bookingOrigin = admin` for an authenticated or unauthenticated person despite insufficient Wallet funds. The Wallet remains non-negative; underpayment is represented in Payment State, requires a reason, and is audited. Financial override never bypasses instructor or Participant conflicts, blocks, or full payment by service start.

### Instructor proposal acceptance

An Instructor never charges a Wallet or directly creates a confirmed client Booking. Acceptance of an open Booking Proposal rechecks availability, Participant conflicts, blocks, and full Wallet funding, then atomically charges and creates a confirmed Booking with `bookingOrigin = instructor`.

## Scheduling and resource invariants

- Conflicts are checked per Participant, not per Account Owner.
- A Participant cannot overlap active individual lessons, family/group lessons, or actual Course Day intervals.
- Every Participant in a family/group Booking must be conflict-free.
- Instructor conflicts and either party's active block can never be overridden, including by an Administrator.
- Active resource statuses are `pending`, `confirmed`, and `pending_cancellation`.
- Inactive or terminal statuses are `cancelled`, `completed`, `no_show`, and, for Courses, `withdrawn`.
- Booking mutation, old-resource release, new-resource acquisition, Participant checks, and price/payment changes belonging to one operation are atomic. The operation is also audited.

Firestore composite indexes for scheduling and other shared read models are additive by default. Do not replace or remove an existing index merely because a new query needs a superset index. Remove an index only after proving that no runtime query depends on its exact shape and updating its explicit index contract test.

## Individual Booking lifecycle

### State-transition matrix

| From                   | To                       | Actor                              | Required conditions and effects                                                                                                           |
| ---------------------- | ------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| —                      | `pending`                | Guest                              | Secure guest request; reserve resource until lesson TTL or `startAt`                                                                      |
| —                      | `confirmed`              | Account Owner                      | Full payment, all Participant and instructor checks pass                                                                                  |
| —                      | `confirmed`              | Administrator                      | Checks pass; underpayment allowed separately with reason and audit                                                                        |
| —                      | `confirmed`              | Account Owner accepting a proposal | Proposal checks and full charge succeed; origin remains `instructor`                                                                      |
| `pending`              | `confirmed`              | System or lifecycle command        | Payment-funded guest confirmation: pending + `isPaymentFullyFundedForService` + time/lifecycle guards; unpaid Admin override is forbidden |
| `pending`              | `cancelled`              | Guest, Administrator, System       | Token cancellation, admin decision, or TTL/start expiration with explicit reason                                                          |
| `confirmed`            | `cancelled`              | Account Owner                      | At least 24 hours before `startAt`; refund 100% of actually paid amount                                                                   |
| `confirmed`            | `cancelled`              | Administrator                      | Approved Booking Change Request or incomplete-payment resolution; required reason, audit, and refund no greater than `paidAmount`         |
| `confirmed`            | `pending_cancellation`   | Account Owner                      | Less than 24 hours but before `startAt`; never allowed after `startAt`                                                                    |
| `pending_cancellation` | `confirmed`              | Account Owner                      | Withdraw unprocessed request                                                                                                              |
| `pending_cancellation` | `confirmed`              | Administrator                      | Reject request before `endsAt`                                                                                                            |
| `pending_cancellation` | `cancelled`              | Administrator                      | Approve after choosing a 0–100% refund of actually paid amount                                                                            |
| `confirmed`            | `completed`              | Instructor                         | After `endsAt` and within 24 hours; sufficient Attendance proves presence                                                                 |
| `confirmed`            | `no_show`                | Instructor                         | After `endsAt` and within 24 hours; sufficient Attendance proves absence                                                                  |
| `confirmed`            | `completed` or `no_show` | Administrator                      | After `endsAt`; sufficient Attendance and an audited resolution, override, or correction                                                  |
| `confirmed`            | `completed` or `no_show` | System                             | At least 24 hours after `endsAt`, no payment issue, and sufficient Attendance determines the outcome                                      |
| `pending_cancellation` | `completed` or `no_show` | Administrator                      | After `endsAt`, cancellation rejected, and sufficient Attendance determines the outcome                                                   |
| `completed`            | `no_show`                | Administrator                      | Audited error correction only                                                                                                             |
| `no_show`              | `completed`              | Administrator                      | Audited error correction only                                                                                                             |

`pending_cancellation` never auto-completes and remains unresolved until administration acts. Missing Attendance leaves `confirmed` and creates an Admin Issue; automation never guesses.

### Rescheduling

An Account Owner has exactly one lifetime self-service reschedule for a confirmed lesson Booking, available at least 24 hours before `startAt`. The policy is Booking-level and independent of party size. Only date/time may change; instructor, duration, and price remain fixed, and the new slot must pass every conflict and block check for every Participant. Administrator reschedules neither consume nor restore this allowance.

Inside 24 hours, administration decides whether to reschedule without financial change or apply late-cancellation rules. Every reschedule atomically releases old locks, acquires new locks, updates the Booking, and writes audit history.

When only date/time changes, the existing price and payment remain unchanged: the workflow neither refunds nor charges the Booking again.

An Instructor uses a Booking Change Request rather than cancelling or rescheduling. Administration obtains client agreement before an instructor-initiated reschedule.

### Administrator modifications

Only administration may change instructor, duration, or manually override price. Changing instructor rechecks availability and blocks, charges a positive price difference or returns a negative difference to the Wallet, and may represent insufficient funds only as temporary underpayment. Changing duration rechecks adjacent availability and recalculates price. Every manual price change requires a reason and audit entry.

Existing price is a snapshot and does not follow later global tariff changes. Only an explicit Booking modification may recalculate it.

## Family/group lessons

Attendance is recorded per Participant. At least one present Participant produces `completed`; all absent produces `no_show`. The approved rules do not introduce a separate family/group automation schedule.

Canonical authenticated and Administrator-assisted lesson creation may select multiple actively managed Participants. Guest creation remains exactly one unmanaged guest Participant and one guest contact: multi-guest profiles, identity/linking/claim semantics, and multiple guest contacts are outside the current slice. This is only a guest-creation boundary; `Booking.participantIds[]`, the shared lifecycle, Payment, cancellation, expiry, and reconciliation do not assume a party size of one.

Initial guest lesson requests require a name, contact phone, explicit ski/snowboard discipline, and the lesson schedule. A newly provisioned unmanaged guest may have `age: { kind: 'unknown' }` and no `skillLevel`; managed Participant requirements remain unchanged. Optional lesson comments use `Booking.notes` (trimmed, maximum 1000 characters). Age and skill can be completed after creation through `complete_guest_participant_profile` with a booking subject. The server issues a separate credential with the `complete_guest_participant_profile` purpose only when that Booking creates the Participant, and verifies their shared creation command, guest attribution, active unmanaged state, Participant revision, and signed original expiry. Cancellation or account linking revokes this authority; rescheduling does not extend its original expiry at the issued lesson end. Course completion retains its existing enrollment credential contract.

The maximum size of a new authenticated/managed lesson party is `maxParticipantsPerLesson` in `/lesson_pricing_settings/lesson_booking`, alongside `additionalParticipantSurchargePerHourKzt`. It is a positive safe integer with no implicit default and no hardcoded business upper bound. The server reloads it in the creation transaction and is authoritative over cached picker UX. Reducing it affects new creation and later party additions only: an existing larger Booking remains valid, retains its Payment/pricing snapshot, and may be cancelled or rescheduled with the unchanged party under normal lifecycle rules. Technical transaction-plan budgets remain separate from this business setting.

Entire Booking cancellation follows the Individual Booking policy: at least 24 hours before `startAt` it becomes `cancelled` with a 100% refund of actually paid money; inside 24 hours it becomes `pending_cancellation`.

### Composition changes

Adding a second Participant converts an Individual Lesson to a Family/Group Lesson; returning to one Participant converts it back. Price uses the canonical formula `baseLessonPrice + additionalParticipantSurchargePerHourKzt × (participantCount - 1) × lessonDurationMinutes / 60` for every creation or authorized composition change, while instructor and time remain unchanged unless separately modified through an authorized workflow.

At least 24 hours before `startAt`, the Account Owner may add a conflict-free Participant with full incremental payment or remove one with a full Wallet refund of the calculated difference. Inside 24 hours only administration may change composition; removal permits a reasoned 0–100% refund, and addition may create temporary underpayment.

Each addition has its own per-hour surcharge payment obligation scaled by lesson duration. An unpaid addition at `startAt` is rolled back without blocking fully paid Participants, after which type and snapshotted pricing basis are recalculated.

## Course Enrollment lifecycle

Each Participant has a separate Course Enrollment. Enrolling several Participants in one operation is atomic: all seats, schedules, blocks, and funds pass or no enrollment is created. A `participantId + courseId` pair has at most one active enrollment; re-enrollment after `cancelled` or `withdrawn` creates a new record at current price before Course start. Admin Active Bookings presents at most one row per canonical CourseEnrollment (`enrollmentId`). The `admin_course_roster` and `admin_pending_guest` read-model scopes are unioned with roster precedence; they must not be concatenated.

The required CourseDay set freezes when the first canonical CourseEnrollment is created. Before
that point CourseDays may change under the normal administration rules; afterward
`create_course_day` cannot add another required day. All current CourseDays are required because
there is no optional/supplemental CourseDay capability. This freeze defines the stable denominator
for progress and completion without introducing an Enrollment schedule snapshot.

### State-transition matrix

| From                   | To                       | Actor                        | Required conditions and effects                                                                          |
| ---------------------- | ------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| —                      | `pending`                | Guest                        | Reserve one seat until course TTL or first `startAt`                                                     |
| —                      | `confirmed`              | Account Owner                | Seats, Course Day conflicts, blocks, and full payment pass                                               |
| —                      | `confirmed`              | Administrator                | Same nonfinancial checks; temporary underpayment allowed with reason and audit                           |
| `pending`              | `confirmed`              | System or lifecycle command  | Payment-funded guest confirmation; seat already reserved at creation; unpaid Admin override is forbidden |
| `pending`              | `cancelled`              | Guest, Administrator, System | Token cancellation, admin decision, or TTL/start expiration                                              |
| `confirmed`            | `cancelled`              | Account Owner                | At least 7 days before `startAt`; refund 100% of actually paid amount                                    |
| `confirmed`            | `cancelled`              | Account Owner                | From exactly 2 days to less than 7 days before `startAt`; refund 50% of actually paid amount             |
| `confirmed`            | `cancelled`              | Administrator                | Incomplete-payment resolution with required reason/refund decision; post-start capacity remains frozen   |
| `confirmed`            | `pending_cancellation`   | Account Owner                | Less than 2 days before or any time after `startAt`                                                      |
| `pending_cancellation` | `confirmed`              | Account Owner                | Withdraw unprocessed request                                                                             |
| `pending_cancellation` | `confirmed`              | Administrator                | Reject before Course completion                                                                          |
| `pending_cancellation` | `cancelled`              | Administrator                | Approve with any refund greater than zero                                                                |
| `pending_cancellation` | `withdrawn`              | Administrator                | Approve with zero refund                                                                                 |
| `confirmed`            | `withdrawn`              | Administrator                | Participation ends with zero refund                                                                      |
| `confirmed`            | `completed`              | Instructor                   | After final Course Day and within 24 hours; at least one explicit `present`                              |
| `confirmed`            | `no_show`                | Instructor                   | After final Course Day and within 24 hours; every Course Day explicitly `absent`                         |
| `confirmed`            | `completed` or `no_show` | Administrator                | During the 24-hour window or later Admin Issue/correction; sufficient Attendance decides                 |
| `confirmed`            | `completed` or `no_show` | System                       | After 24 hours, no payment issue, and sufficient Attendance determines the outcome                       |
| `pending_cancellation` | `completed`              | Administrator                | Request rejected after Course end and at least one explicit `present`                                    |
| `pending_cancellation` | `no_show`                | Administrator                | Request rejected after Course end and all days explicitly `absent`                                       |
| `withdrawn`            | `cancelled`              | Administrator                | Audited terminal correction when a later refund greater than zero is issued                              |
| `completed`            | `no_show`                | Administrator                | Audited Attendance/error correction only                                                                 |
| `no_show`              | `completed`              | Administrator                | Audited Attendance/error correction only                                                                 |

`withdrawn` exists only for Courses, always means zero refund, and never returns to `confirmed`. `pending_cancellation` never auto-resolves. If there is no explicit `present` and any Course Day lacks Attendance, the enrollment remains `confirmed` with an Admin Issue; one explicit `present` is sufficient for `completed` even if other day records are missing.

Course Progress is not completion. It is the derived percentage of required CourseDays whose
canonical `endsAt` is at or before `now`. Attendance coverage (`recorded / scheduled`) and
Attendance rate (`present / recorded`, or `null` without records) are separate metrics. Reaching
100% Course Progress does not transition lifecycle. Only the authorized Attendance outcome
resolver does that.

### Capacity

Before `course.startAt`, `pending`, `confirmed`, and `pending_cancellation` occupy one seat; `cancelled` and `withdrawn` release one seat exactly once. `completed` and `no_show` are not valid pre-start capacity-release mechanisms.

Admission capacity freezes at `course.startAt`. After that instant, `cancelled`, `withdrawn`, `completed`, `no_show`, and `isDeleted` never increase `availableSeats`. No normal joining of an already-started Course is allowed.

Capacity updates are transactional and keep `availableSeats` within `0..totalSeats` before start. The counter represents pre-start admission availability, not historical or post-start participant count.

### Course transfer

Only administration may transfer an enrollment from Course A to Course B, and only before Course A and Course B have started. Course B must have capacity and the Participant must be conflict-free and unblocked. One atomic operation releases A's seat, occupies B's seat, charges the difference when B is more expensive or refunds the difference to the Wallet when B is cheaper, updates the enrollment, and audits the transfer. Insufficient funds may create temporary underpayment but it must be cleared by B's `startAt`.

After Course A starts, direct transfer is forbidden; the old enrollment is closed under its lifecycle and any new enrollment is a separate operation subject to the no-late-join rule.

## Booking Proposal matrix

| From   | To            | Actor                    | Required conditions and effects                                                                                                  |
| ------ | ------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| —      | `open`        | Instructor               | Instructor proposes only their own service to one authorized Participant; no resource reservation                                |
| `open` | `accepted`    | Account Owner            | Participant cannot change; recheck availability, conflicts, blocks, and full Wallet funding; atomically create confirmed Booking |
| `open` | `declined`    | Account Owner            | No Booking or financial effect                                                                                                   |
| `open` | `expired`     | System                   | At `min(createdAt + 24h, proposed startAt)`                                                                                      |
| `open` | `unavailable` | System during acceptance | Proposed instructor slot became unavailable                                                                                      |
| `open` | `cancelled`   | Instructor               | Instructor withdraws proposal                                                                                                    |
| `open` | `cancelled`   | System                   | New Parent/Guardian block invalidates proposal with `instructor_blocked_by_owner`                                                |

Insufficient funds leave the proposal `open` until expiry so the Account Owner can top up and retry. Proposals may overlap and never reserve time. A failed Participant-conflict or block recheck cannot create a Booking; the approved rules do not assign an additional Proposal status beyond the explicit Parent/Guardian-block cancellation rule.

## Booking Change Request matrix

| From   | To          | Actor               | Required conditions and effects                                                                        |
| ------ | ----------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| —      | `open`      | Assigned Instructor | Type `instructor_unavailable`, Booking remains confirmed, reason required                              |
| `open` | `resolved`  | Administrator       | Resolution is `rescheduled`, `booking_cancelled`, or `no_change`; reschedule requires client agreement |
| `open` | `cancelled` | Instructor          | Instructor withdraws the request; Booking remains unchanged                                            |

School/instructor rescheduling never consumes the Account Owner's self-service reschedule allowance.

## Payment model and service-start gate

- Payment State and Booking lifecycle change independently but atomically when one business event affects both.
- For guest origin, confirmation is payment-driven: a pending guest subject becomes confirmed only when `isPaymentFullyFundedForService` is true. Primary confirmation occurs in the same financial Firestore transaction. A rare funding/lifecycle divergence produces a coupled AdminIssue and an idempotent reconciliation sweep; the sweep is recovery, not the primary confirmation mechanism.
- `paymentStatus` alone never authorizes service or guest confirmation. Whole-KZT accounting fields are authoritative.
- Refund percentages apply to `paidAmount`, never to nominal price, and total refunds never exceed money actually paid.
- Refunds go to the Account Wallet. An unlinked guest refund is handled manually outside the system and recorded; after linking, the account may receive future Wallet refunds without changing historical payer provenance.
- `cancelled` writes off unpaid remainder after the selected refund. `withdrawn` and `no_show` retain paid money, refund zero, and write off unpaid remainder.
- Financial history preserves original/current price, paid, refunded, retained, and written-off amounts.
- Global tariff changes never alter an existing price snapshot; only an explicit audited modification recalculates it.
- An Administrator may create temporary underpayment but never a negative Wallet.

A Participant cannot attend unless the Booking or Course Enrollment is fully paid by its applicable `startAt`. Underpayment at that instant creates an Admin Issue, blocks service and automation, and exposes only a “Payment required—do not start” message to the Instructor. This payment-start gate is defensive protection for confirmed or otherwise start-eligible underfunded states. It is not the normal mechanism used to approve unpaid guest requests; those remain `pending` until `isPaymentFullyFundedForService`.

Full payment received before `startAt` clears the payment restriction automatically.

There is no grace period. Late payment does not make the missed occurrence deliverable. For an individual lesson, administration may cancel or, with client agreement, reschedule the same Booking to a future fully paid slot. For a Course, late payment never reactivates admission; administration resolves it under incomplete-payment cancellation rules.

When administration cancels for incomplete payment at `startAt`, it selects a refund from zero through `paidAmount`, writes off the unpaid remainder, records a mandatory reason, and audits the decision.

## Lesson read ownership and freshness

Account lesson data is read in two account-scoped projections: `account_hot` (current/upcoming lessons the cabinet renders directly) and `account_history` (non-hot lesson history, including `completed` lessons). Read cost is owned per surface; no surface may read a projection it does not render.

- **A surface owns only the projections it renders.** `account_hot` is owned by the surfaces that show current/upcoming lessons: `/cabinet` and `/cabinet/home`, `/cabinet/calendar`, `/cabinet/coach`, `/cabinet/instructors`. Training, History, the Profile hubs, and public `/` do not own `account_hot`.
- **Post-command lesson reads are surface-aware.** After an authenticated lesson-booking command, normal cabinet surfaces refresh `account_hot` only. Only history-owning surfaces pay for the `account_history` read. The commands hook never inspects router state; the owning surface resolves the refresh strategy and passes it in.
- **`/cabinet/history` and `/cabinet/profile_journey` own `account_history`.** `/cabinet/history` is the full history surface. `/cabinet/profile_journey` renders the same completed-lesson events directly (a limited preview plus “Show all”), and `completed` lessons are never members of `account_hot` — so **Journey is a history-owning surface, not a hot consumer**. A cold Journey entry loads its own history rather than waiting for warm hot data.
- **There is no periodic polling of `account_hot`** and no timer/visibility drain of the account lesson history. Refresh is ensure-on-entry, freshness-gated, plus explicit post-command and mutation-driven refresh.
- **Participant lesson stats freshness is independent from account-hot freshness.** The complete-history drain that feeds Student lesson stats and achievements has its own freshness TTL, deliberately separate from the cheaper `account_hot` window; the two reads have unrelated owners and may drift to different windows. The stats drain authority itself is unchanged: it still requires complete Attendance-present evidence from `account_hot` ∪ `account_history`.
- **Reads remain bounded and surface-scoped.** Removing a projection from a surface must not change read-model scopes, payloads, page size, cursors, or authorization, and must never trade correctness for read savings.

**Known open follow-up:** `account_hot` page-1 reconciliation can prune valid hot bookings for accounts with more than 25 concurrent hot bookings, because the reconciliation window is the first page only. This is recorded for separate work and is not resolved by the surface-aware refresh.

## Instructor relationships, privacy, and blocking

- An Instructor sees only Participants covered by an active Instructor Relationship or minimum booking-scoped access.
- Confirmed individual training, confirmed Course Enrollment, explicit admin assignment, and explicit Parent/Guardian permission create qualifying access.
- General access and Parent/Guardian permission expire 12 months after the latest qualifying interaction or permission.
- Parent/Guardian revocation stops new access and proposals immediately but preserves minimum data required to deliver existing current or future confirmed Bookings until completion.
- Parent/Guardian-to-Instructor and Instructor-to-Participant blocks are independent; removing one never removes the other.
- Neither administration nor financial override bypasses a block.
- Existing confirmed Bookings survive a new block, but no new Booking is created while either applicable block is active.
- A new Parent/Guardian block cancels affected open proposals with an explicit reason.

## Roles and permissions matrix

| Capability                       | Account Owner                                | Guest                  | Instructor                               | Administrator                                                                   | System                                                     |
| -------------------------------- | -------------------------------------------- | ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Manage Participant profiles      | Own account                                  | No                     | Authorized learning fields only          | Operational administration                                                      | No                                                         |
| Create lesson                    | Confirmed, fully paid                        | Pending request        | Proposal only                            | Confirmed; underpayment allowed                                                 | No independent authority                                   |
| Create Course Enrollment         | Confirmed, fully paid                        | Pending request        | No                                       | Confirmed; underpayment allowed                                                 | No                                                         |
| Confirm guest request            | No                                           | No                     | No                                       | Lifecycle command only after Payment is fully funded; unpaid override forbidden | Same-transaction payment confirmation; rare reconciliation |
| Link guest identity              | Self-service where already authorized        | No                     | No                                       | `existing_managed` to an eligible managed Participant; does not confirm         | No                                                         |
| Cancel guest pending             | No                                           | Through secure token   | No                                       | Yes                                                                             | On expiry                                                  |
| Cancel/request cancellation      | Policy-bound owned records                   | Pending token only     | No                                       | Decide/correct with audit                                                       | Expiry only                                                |
| Record Attendance                | No                                           | No                     | Assigned/authorized training             | Yes/correct                                                                     | No guessing                                                |
| Set `completed`/`no_show`        | No                                           | No                     | After service with sufficient Attendance | Yes with audit                                                                  | After 24h with sufficient Attendance and no payment issue  |
| Set Course `withdrawn`           | No                                           | No                     | No                                       | Yes, zero refund only                                                           | No                                                         |
| Reschedule                       | One eligible self-service lesson change      | No                     | Change Request only                      | Yes with checks/audit                                                           | No                                                         |
| Change instructor/duration/price | No                                           | No                     | No                                       | Yes with reason/checks/audit                                                    | No                                                         |
| Change participant composition   | Policy-bound add/remove                      | No                     | No                                       | Yes with reason/checks/audit                                                    | Roll back an unpaid addition at `startAt`                  |
| Transfer Course Enrollment       | No                                           | No                     | No                                       | Before both Courses start                                                       | No                                                         |
| Create proposal                  | No                                           | No                     | For self and authorized Participant      | No                                                                              | No                                                         |
| Manage own block/permission      | As Parent/Guardian for a managed Participant | No                     | Instructor block                         | Cannot override                                                                 | Expiry enforcement                                         |
| View financial detail            | Own account                                  | Booking-scoped summary | Payment-required operational flag only   | Yes                                                                             | Automation only                                            |
| Archive terminal record          | No                                           | No                     | No                                       | Yes                                                                             | No                                                         |

Instructor capability and administrative role are independent dimensions and may coexist. When one person has both, each action is still authorized and audited under the capability used.

Instructor dashboard revenue is a separate sanitized aggregate: lifetime
`sum(Payment.retainedAmount)` for unique completed individual/family Bookings
currently assigned to that Instructor. It excludes CourseEnrollment and personal
compensation, preserves live/product_test isolation, and exposes no per-client
financial details. See [the projection contract](docs/INSTRUCTOR_LESSON_REVENUE.md)
and the aggregate-only visibility exception in ADR-0003. This source change
requires separate deployment and initial projection fill.

Administrator-created confirmed underpayment applies only to `bookingOrigin = admin` creation. It is not unpaid guest confirmation. Guest confirmation remains payment-funded as defined in ADR-0007.

## Archival, terminal states, and audit

`cancelled` is irreversible; an erroneous cancellation requires a new Booking. `completed` and `no_show` may be corrected into each other only by audited administration. Course `withdrawn` may become `cancelled` only when a later refund greater than zero is issued. No terminal state returns to `confirmed`.

Only administration may set `isDeleted`, and only on `cancelled`, `completed`, `no_show`, or `withdrawn`. Archival never changes status, money, capacity, or resources and never repeats release/refund effects.

Every action affecting money, lifecycle, schedule, participant composition, access, blocks, or corrections writes an Activity Log synchronously and atomically in the authoritative domain transaction. This includes creation, confirmation, cancellation decisions, completion/no-show/withdrawal and corrections, rescheduling, instructor/duration/price/participant changes, overrides, refunds, blocks, proposals, change requests, and account linking. Automatic actions use `actor = system`; a successful action must not commit when its required log cannot be written. Any required outbox obligations are distinct records that commit in the same transaction alongside that log, then are delivered asynchronously and may lag or retry without creating Activity Log materialization lag.

## Critical invariants

Future `$implement` and `$code-review` work must verify:

- `bookingOrigin` is explicit, immutable, and never inferred from identifiers or linking state.
- `bookedBy`, Participant, and optional `payerAccountId` remain separate.
- Participant-owned progress and Attendance never attach to the Account Owner merely because the owner paid.
- The server owns every lifecycle transition; unprivileged clients submit intent, not target status.
- Active Participant, instructor, Course Day, and block conflicts are checked atomically and cannot be overridden.
- Account self-service creation is confirmed and fully paid; normal pending is guest-only, expires safely while unpaid, and becomes confirmed only when the required Payment is fully funded.
- Identity linking, Payment, and confirmation remain distinct. Linking a guest record does not confirm it or fund it.
- Wallet balance never becomes negative; underpayment is explicit and blocks service at `startAt`. Administrator-created confirmed underpayment is not an unpaid guest-approval path.
- A terminal cancelled or expired guest subject is never resurrected to confirmed by delayed settlement or reconciliation.
- An unresolved Attendance or payment Admin Issue blocks automatic completion.
- Automation waits 24 hours, never guesses Attendance, and never auto-completes `pending_cancellation`.
- Course outcome automation must consume bounded Enrollment work due at final CourseDay `endsAt + 24h`; it must not scan all CourseEnrollments.
- Attendance sufficient for the service determines `completed` versus `no_show`.
- Refunds never exceed `paidAmount`; seat/resource release and refund amount are independent decisions.
- One Course Enrollment represents one Participant and one seat; multi-Participant enrollment creation is all-or-nothing.
- Before Course start, capacity mutations are transactional and idempotent; at `startAt`, admission capacity freezes.
- Course Enrollment uses explicit `courseId`; synthetic instructor identifiers and leftover `booking_course_` authorization are retired as of T41.
- Rescheduling releases old resources and acquires new resources atomically.
- Existing price is a snapshot; only an explicit audited modification changes it.
- Terminal transitions never reactivate a record except the explicitly allowed terminal corrections.
- `isDeleted` is visibility-only and never repeats lifecycle, money, or capacity effects.
- Instructor access is relationship-scoped, time-bounded, revocable, and reduced to minimum booking access when needed.
- Independent blocks remain non-overridable and removable only by their creator.
- Activity Logs are synchronous, atomic, complete audit history but never current-state authority; outbox delivery is asynchronous and independently retryable.

## Current implementation gaps

The following gaps were verified against the **pre-canonical** repository. They are
historical evidence of the starting state, **not** current production gaps.
Canonical migration is **COMPLETE** (T32.9A, T32.9B, T39, T40, T41 PASS / CLOSED).
They must not be mistaken for current canonical behavior. They are also not current
guest-confirmation, identity-linking, or Payment-authority policy; see ADR-0007 and
the accepted ADRs above.

- Booking supports only `pending`, `confirmed`, `pending_cancellation`, `cancelled`, and `completed`; `no_show`, `withdrawn`, Attendance, Admin Issues, and terminal correction rules are absent.
- `Booking.userId` conflates owner, Participant, and payer. `bookingOrigin`, `bookedBy`, Participant references, and `payerAccountId` are absent; guest linking overwrites identity markers and loses origin.
- Authenticated creation accepts client-selected lifecycle status. Administrator creation requires full Wallet funds, while some rescheduling paths can write a negative balance.
- Participant profiles without login, family/group composition, per-Participant progress/Attendance, participant tariffs, and participant conflict checks do not exist.
- Server scheduling protects individual instructor slots but does not enforce Participant conflicts or Course Day conflicts. Course dates are free-form strings rather than explicit intervals.
- Guest pending reservations have no TTL expiration workflow, signed action token, guest self-cancellation, or explicit expiration/cancellation reason and may hold resources indefinitely.
- Current cancellation callables do not enforce the 24-hour lesson policy or 7-day/2-day Course policy and calculate refunds from price rather than actual paid amount.
- Assigned Instructors can confirm states that canonically require administration. Manual completion lacks sufficient source-status, time, Attendance, and outcome checks; assigned Course Instructors cannot complete enrollments because authorization compares their profile ID with a synthetic course identifier.
- Scheduled completion runs at `endsAt`, includes `pending_cancellation`, and does not consult Attendance or payment issues. Normal Course Enrollment creation omits `endsAt`, so those enrollments usually do not enter automatic completion at all.
- Booking Proposal, Booking Change Request, Instructor Relationship, Parent/Guardian permission, and mutual block records/workflows are absent.
- Client self-rescheduling is absent. Administrator rescheduling is not comprehensively audited and does not enforce Participant rules.
- Course Enrollment remains booking-shaped, often identified through `instructorId = course_{courseId}`. Authenticated re-enrollment reuses a deterministic ID and can overwrite cancelled history.
- Current Course completion/cancellation can increase `availableSeats` after Course start. The cancellation callable also permits `completed → cancelled`, risking a second capacity release; Course transfer and atomic multi-Participant enrollment do not exist.
- Payment State and explicit paid/refunded/outstanding/retained/written-off amounts are absent; balances, ledgers, guest settlement, and synthesized history overlap.
- `isDeleted` currently mixes soft deletion and hard deletion and may release resources or alter statistics instead of acting only as archival visibility.
- Activity Logs cover only a subset of required events, may be written outside the domain transaction, and current rules permit overly broad client/instructor audit writes. Separate Participant-profile and Booking read permissions are broader than canonical Instructor Relationships.

## Architecture decision status

The canonical rewrite's architecture ADRs are accepted:

1. [ADR-0001: Canonical Aggregate Topology](docs/adr/0001-canonical-aggregate-topology.md)
2. [ADR-0002: Server Command, Transaction and Resource Model](docs/adr/0002-server-command-transaction-and-resource-model.md)
3. [ADR-0003: Payment Accounting Source](docs/adr/0003-payment-accounting-source.md)
4. [ADR-0004: Attendance, Outcome and Admin Issue Model](docs/adr/0004-attendance-outcome-and-admin-issue-model.md)
5. [ADR-0005: Audit Durability and Transaction Policy](docs/adr/0005-audit-durability-and-transaction-policy.md)
6. [ADR-0006: Lazy Canonical Self-Participant Provisioning](docs/adr/0006-lazy-canonical-self-participant-provisioning.md)
7. [ADR-0007: Guest Identity, Payment, and Confirmation Architecture](docs/adr/0007-guest-identity-payment-and-confirmation.md)
8. [ADR-0008: UX Preservation During Canonical Migration](docs/adr/0008-ux-preservation-during-canonical-migration.md)
9. [ADR-0009: Course Progress and Required CourseDay Freeze](docs/adr/0009-course-progress-and-required-day-freeze.md)
10. [ADR-0010: Canonical Test Sessions and Live/Test Data Isolation](docs/adr/0010-canonical-test-sessions-and-live-test-data-isolation.md) — superseded by ADR-0012
11. [ADR-0012: Separate Production and Staging Environments](docs/adr/0012-separate-production-and-staging-environments.md)

ADR-0007 supersedes the earlier guest rule that an Administrator confirms pending guest requests independently of payment. Compatibility/Cutover and legacy Participant migration are not separate ADRs under the completed canonical rewrite. ADR-0010 is **superseded by ADR-0012**: Test Sessions are being retired, see [CA-ARCH-01](docs/architecture/ca-arch-01-test-sessions-retirement.md). The TEST data and both Test Actors were deleted from Production on 2026-12-26 (A3).

Explicitly deferred by ADR-0007 and not current supported policy:

- `pay_on_site`, cash-at-start, deferred payment, and unpaid Admin override of a guest application;
- partially-paid pending guest rejection or refund policy;
- automatic cleanup of unused unmanaged guest Participants.

## UX preservation during migration

Canonical migration changes implementation and authority, not product capability by default.

Legacy implementation is not a legacy feature.

Existing useful screens, information, filters, interactions, and workflows must be preserved or restored unless explicitly superseded by a product decision. New canonical UX is additive where necessary.

Before removing a legacy frontend or runtime implementation, canonical replacement and UX feature parity must be proven.

Details, the parity inventory, role coverage, and the T32.9A / T32.9B boundary are in [ADR-0008](docs/adr/0008-ux-preservation-during-canonical-migration.md). Current T32.9A.8 / T32.9A.9 (FINAL CANONICAL CUTOVER) status lives in [T32_CANONICAL_ADMIN_AUDIT.md](docs/T32_CANONICAL_ADMIN_AUDIT.md). **T32.9A.9A is PASS / CLOSED** for the original F1–F4 + final integration / production smoke. **T32.9A.9A.F5** (guest CourseEnrollment reservation expiry) is **PASS / CLOSED** (inventory PASS 2026-09-14: `createGuestCourseEnrollment` ABSENT; scheduler ACTIVE; production expiry smoke PASS 2026-09-16). **T32.9A.9B is PASS / CLOSED.** **T32.9A.9C is PASS / CLOSED; T32.9A.9P is PASS / CLOSED for source / current production client; T32.9A.9D0 is PASS / CLOSED; T32.9A.9D is PASS / CLOSED** (physical source cleanup 2026-09-16; leftover source counters = 0; historical data untouched). Admin Lessons + Courses consolidation is **PASS / DEPLOYED / RUNTIME VERIFIED** (authenticated production smoke PASS 2026-09-16; Hosting + `executeCanonicalCommand` (`executecanonicalcommand-00054-yof`) + `queryAdminCourseEnrollmentReadModels` (`queryadmincourseenrollmentreadmodels-00011-cug`)). **T32.9A.9E is PASS / CLOSED** (2026-09-17). **T32.9A is PASS / CLOSED**. **T32.9B is PASS / CLOSED** (2026-09-18). **T39 is PASS / CLOSED** (2026-09-18; exact 4-document production delete after local JSON backup). **T40 is PASS / CLOSED.** **T41 is PASS / CLOSED** (release commit `908bb9676f0202605163edd70630b2d49bfc4176`). **Canonical migration is COMPLETE.** Recorded T32.9R follow-up **#42 — `account_hot` page-1 reconciliation >25** remains open and does not reopen T32.9A or T42. Current accepted work is **T42 Canonical Test Sessions** ([T42_CANONICAL_TEST_SESSIONS.md](docs/T42_CANONICAL_TEST_SESSIONS.md), [ADR-0010](docs/adr/0010-canonical-test-sessions-and-live-test-data-isolation.md)): T42A COMPLETE / APPROVED FOR T42B; T42B not implemented. Authoritative production sequence:

```text
T32.9A.9A — PASS / CLOSED (F1 / F2 / F3 / F4 / final integration smoke)
  T32.9A.9A.F5 — PASS / CLOSED: canonical guest CourseEnrollment reservation expiry
    (bounded `scheduledExpireGuestCourseReservations`; inventory PASS 2026-09-14; production expiry smoke PASS 2026-09-16)
  Admin Lessons + Courses consolidation — PASS / DEPLOYED / RUNTIME VERIFIED (authenticated production smoke PASS 2026-09-16)
→ T32.9A.9B — PASS / CLOSED: stats / progress / recommendations / Reviews and instructor rating
  T32.9A.9B.2 Participant Progress — PASS / CLOSED (production deploy + manual smoke PASS, 2026-09-11):
    authority `/participant_progress/{participantId}` (Participant, not Account);
    legacy `/users.level|skillScores|skillComments` NOT migrated, NOT authority, no UI fallback;
    Student Cabinet Participant selection: 1→auto; 2++self→self initial; persist manual choice; no participants[0] without self;
    Instructor: participantId identity; InstructorRelationship OR booking evidence; lesson card gate = present-only per Participant;
    booking evidence table aligned with UI gate (see T32 audit 9B.2).
  T32.9A.9B.3 — PASS / CLOSED (production deploy + manual smoke PASS, 2026-09-12):
    authority `/participant_lesson_feedback/{feedbackId}` (participantId + lessonBookingId);
    Instructor write + Student/Guardian completion = canonical commands; reads = canonical read models;
    attendance=present instructor gate; no InstructorRelationship bypass; no migration; no Booking rec fallback/dual-write;
    acceptance: Student/Guardian reads, completion, multi-participant isolation, dependent without /users, clean start — PASS;
    legacy recommendation readers/writers reachable = 0; Booking dual-write = 0; legacy fallback = 0;
    Chat Homework (`bookings/{threadId}/messages`) preserved, **not** ParticipantLessonFeedback;
    9P.HW1 participant-scoped homework (`homeworkForParticipantIds[]`, present-only, server enforcement) is implemented.
  T32.9A.9B.4 — PASS / CLOSED: Stats / Achievements.
    Student lesson stats = selectedParticipantId + Attendance.present + full account history drain;
    participant achievements authority `/participant_achievements/{participantId}`;
    lessons/hours/streak = Attendance.present; skill/level = `/participant_progress`;
    homework_done = ParticipantLessonFeedback; persisted badges = participant_achievements;
    feedback_given = canonical reviews (account-level, not participant persistence);
    course_graduate DEFERRED_TO_9C (not awarded now); activity logs presentation-only;
    Instructor: completed / no_show / occupied from booking lifecycle, one Booking = one slot;
    Admin: active = hot operational; completed/no_show = complete history; revenue = canonical finance;
    Course metrics not claimed canonicalized.
  Reviews / Instructor Rating Continuity — PASS / CLOSED:
    write authority `create_instructor_review` → `/instructor_reviews/{reviewId}` +
    `/instructor_rating_summaries/{instructorId}` in one transaction;
    read authority `queryInstructorReviewReadModels` (`public_summaries`, explicit 25-row
    page-at-a-time `instructor_reviews`, bounded exact-ID `account_reviews` with optional transport
    idempotencyKey); no full-history review drain; incomplete Account chunks reject atomically;
    eligibility = completed Booking + active managing Account for the entire party + at least one
    identity-matching managed Attendance.present; Instructor is derived server-side;
    one Review per Booking/managing Account, including multi-participant Bookings;
    legacy `/reviews` and instructor rating fields are not migrated, read, written, or used as fallback;
    legacy review write/read, rating fallback, and dual-write reachability = 0;
    production legacy data is preserved for later 9P/9D; production deploy + authenticated manual smoke PASS.
  No other accepted mandatory 9B capability remains: 9B.2–9B.4 and Reviews are PASS / CLOSED;
  9B.5 is not an accepted ticket; Course metrics belong to 9C and Chat Homework to 9P.HW1 (now implemented).
→ T32.9A.9C (Course progress / achievements) — PASS / CLOSED (2026-09-14):
  physical Account Enrollment cursor pagination reaches >100 rows; exact managed-Participant
  selection is server-authorized; CourseEnrollmentReadModel includes request-time Course Progress
  from verified CourseDays + one bounded page Attendance query; server-only
  course_enrollment_outcome_work is synchronized from Enrollment writes and swept every 5 minutes
  through existing resolve_attendance_outcome. Student course surfaces isolate the selected
  Participant and present canonical courseProgress. Server-side `course_graduate` issuance is
  bound to the canonical CourseEnrollment completed transition, once-earned and participant-scoped,
  with no historical backfill. Legacy Course WRITE / authority READ / fallback / dual-write = 0.
  Certificates remain out of 9C. The 2026-09-14 closure recorded no deploy of its own; the production
  deployment of this read surface is subsequently evidenced by the Admin Lessons + Courses
  consolidation cutover + authenticated production smoke, which exercised
  `queryAdminCourseEnrollmentReadModels`. 9C remains PASS / CLOSED.
→ T32.9A.9P (Global Product Parity & legacy Dependency Gate) — PASS / CLOSED (2026-09-14, source / current production client)
→ T32.9A.9D0 (production-like incremental rehearsal) — PASS / CLOSED (2026-09-14; source delete manifest; data delete NONE)
→ T32.9A.9D (physical source cleanup from the 9D0 DELETE_FILES / DELETE_EXPORTS lists) — PASS / CLOSED (2026-09-16; leftover source counters = 0; historical data untouched; production Function delete not executed)
→ T32.9A.9E (technical + product reachability) — PASS / CLOSED (2026-09-17)
→ T32.9A — PASS / CLOSED (2026-09-17)
#42 (account_hot page-1 reconciliation >25) remains a recorded T32.9R follow-up and is not a T32.9A blocker
→ T32.9B (physical compatibility source cleanup) — PASS / CLOSED (2026-09-18)
→ T39 (historical data cleanup) — PASS / CLOSED (2026-09-18; exact 4 documents)
→ T40 (Execute Rehearsed Selective Production Cutover) — PASS / CLOSED
→ T41 (Expanded Post-Cutover Verification) — PASS / CLOSED
  release commit 908bb9676f0202605163edd70630b2d49bfc4176
  Starter Credit = settings/starter_credit.amountKzt; amountUsd fallback removed
  homeworkForParticipantIds is canonical; homeworkForUserIds is not runtime authority
  leftover counters ACTIVE_WRITE / AUTHORITY_READ / FALLBACK / DUAL_WRITE = 0
→ Canonical migration — COMPLETE
→ T42A (Canonical Test Sessions architecture / preflight) — COMPLETE / APPROVED FOR T42B
  code/deploy/migration/production writes = NO
→ T42B-0 (Post-T41 rebase + fresh read-only production inventory) — COMPLETE (2026-09-20)
  T42A counts remain HISTORICAL / STALE; current production transactional collections are empty
→ T42B-1 (Core Test Session plumbing) — IMPLEMENTED / VALIDATED (source-only; deploy/migration/production writes = NO)
→ T42B-2 (scoped writers, key v2, outbox/work and scheduler inheritance) — IMPLEMENTED / VALIDATED (source-only)
→ T42B-3 (Canonical Domain Isolation: finance, course clone/capacity, progress, achievements, reviews, attendance, homework) — IMPLEMENTED / VALIDATED (source-only; deploy/migration/production writes = NO)
→ T42B-4 (Storage namespace + TestSideEffectPolicy) — IMPLEMENTED / VALIDATED (source-only; Storage Rules source YES, deploy NO)
→ CURRENT / NEXT T42B-5 (LIVE-only default read models + TestSession-scoped reads; wait for owner approval)
→ T42B-6 … T42B-9 — PLANNED IMPLEMENTATION
→ T43 — Test Session Guest Support — CANCELLED (ADR-0012)
```

**T32.9R optimization track (parallel; strategic decision unchanged).** **R1 is DEFERRED / BLOCKED** and **R2 is DEFERRED**; neither is promoted to NEXT and no new R-ticket is created. Remaining implemented optimization items are deploy/runtime verified first, then production Firestore / Functions usage is re-measured, and only then is the next optimization chosen from measured cost. Details: [T32_CANONICAL_ADMIN_AUDIT.md](docs/T32_CANONICAL_ADMIN_AUDIT.md).

Canonical Booking owns lifecycle, not progress/presentation/feedback/reviews data by default. Chat/Homework currently stored at `bookings/{threadId}/messages` must not be deleted with legacy Booking parents without an approved 9P policy. This does not reopen accepted domain or security decisions. A full empty-database reset remains nonproduction architectural rehearsal only. Testing runs in `ski-school-staging` or emulators ([ADR-0012](docs/adr/0012-separate-production-and-staging-environments.md)).

## Canonical Test Sessions (retired by ADR-0012)

**Test Sessions are removed** (CA-ARCH-01 is `DONE / PRODUCTION_VERIFIED`, 2026-12-27). Production holds real operations only; test work runs in `ski-school-staging` or emulators. The server refuses TEST Accounts and `requestedTestSessionId` with `TEST_SESSIONS_RETIRED`, and the Admin UI has no Testing section (in Production since 2026-12-26; tracked in [CA-ARCH-01](docs/architecture/ca-arch-01-test-sessions-retirement.md)). Since step A5 working code has one LIVE scope: it no longer reads the `test_actors` registry, and TEST or malformed records are only recognised in order to be refused. Since step A6 (Staging and Production, 2026-12-27) Rules decide by the Account record alone, and no index uses `testSessionId`; restored TEST records stay closed by `isLiveResource` and the default deny. `dataScope: "live"` stays in documents and keys. The remaining TEST checks are deliberate protection, not leftovers: see the list in the [A7 acceptance record](docs/operations/ca-arch-01-a7-acceptance.md) before removing any. The rest of this section is history.

T42 keeps one Firebase project (`ski-school-8f3ca`) and isolates test work with a server-authoritative `dataScope` of `live` or `test`. TEST transactional records also require `testSessionId`. There is no global `TEST_MODE`. Live users continue to create LIVE data while a Test Session is active. Test identity uses persistent dedicated Auth accounts and canonical test Accounts/Participants, not disposable Auth users and not real customers.

T42 v1 covers authenticated Owner/Admin, Test Student, Test Parent, and Test Instructor. TEST guest flows are **T43**. Same canonical collections; no parallel `test_*` domain mirrors. LIVE Course capacity and LIVE Instructor occupancy must not change because of test work. Scope belongs in uniqueness/idempotency keys. LIVE Wallets, live Starter Credit, live progress, live reviews, and live homework must not be affected by TEST operations.

As recorded at T42B-1: source plumbing is implemented, but Test Sessions cannot be created or used in production yet. No production Test Actor registry, `dataScope` migration, Rules, indexes, or scoped aggregate writes exist. Owner correction: Account `F5mwFT8KvAOkYHxlElpagT1yftr1` (`ksusha@test.ru`) is the approved future persistent Test Parent; email is never classification authority and no migration has run. Full invariants: [ADR-0010](docs/adr/0010-canonical-test-sessions-and-live-test-data-isolation.md). Status: [T42_CANONICAL_TEST_SESSIONS.md](docs/T42_CANONICAL_TEST_SESSIONS.md).

## Clean-rewrite and cutover risks

- Incomplete legacy-code removal could leave a reader, direct writer, callable, index dependency, or Storage authorization path that expects or recreates a retired shape.
- Stale browser clients or offline persistence may retry old writes unless canonical Rules, endpoint removal, release checks, and local-store invalidation all fail closed.
- Deployment ordering is safety-critical because Rules, Functions, scheduled jobs, selective legacy cleanup, seed (nonproduction only), and frontend deployment are not physically atomic.
- An incorrect allowlisted seed may introduce invalid Account, Instructor, Course, Course Day, capacity, timezone, assignment, or asset-reference data into an otherwise clean nonproduction database. That empty-database seed is not the production cutover procedure.
- Resetting Firestore does not reset Firebase Auth or Storage; stale identities, claims, chat/media objects, and orphaned assets require explicit handling and verification. Production 9D must not treat bookings/{id}/messages, reviews, notifications, or referenced assets as automatically disposable with leftover Booking rows.
- Family/Group and multi-day Course operations may exceed Firestore transaction or write limits unless the command/resource model defines and enforces bounded operation sizes.
- Security-rule regressions may allow direct mutation of server-owned state or broaden Participant, financial, Attendance, or audit access beyond canonical authorization.
- A scheduled legacy job or undeleted legacy endpoint could recreate retired documents after reset or mutate canonical data with old assumptions.
- Incomplete frontend migration could retain old queries, payloads, status maps, persisted stores, or course-shaped Booking behavior despite a canonical backend.

- A full collection-wide Firestore reset on a project that already holds canonical Booking, Payment, Attendance, claims, enrollments, reviews, chat, or notifications would destroy live product data. That procedure was superseded for production by T32.9A.9D0 / 9D / T40 selective incremental cutover, which is now **COMPLETE**. Future test isolation on the same Firebase project is Canonical Test Sessions (ADR-0010), not another production wipe and not a separate staging project.

## Evidence map

Repository evidence used for the gap analysis includes:

- `packages/shared-domain/src/booking.ts`
- `packages/shared-domain/src/entities.ts`
- `src/types/booking.ts`
- `src/types/user.ts`
- `src/types/course.ts`
- `src/types/activity.ts`
- `src/domain/availability/`
- `src/domain/wallet/`
- `src/features/bookings/`
- `src/features/courses/`
- `functions/src/bookings/`
- `functions/src/courses/`
- `functions/src/schoolGuestWallet.ts`
- `functions/src/walletLedger.ts`
- `firestore.rules`
- unit, callable, emulator, and security-rule tests

Repository behavior is evidence for migration and gap analysis, not automatic endorsement of the canonical business model.
