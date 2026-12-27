---
status: accepted
date: 2026-12-25
supersedes: ADR-0010
---

# ADR-0012: Separate Production and Staging Environments

Accepted by the owner on 2026-12-25. Supersedes
[ADR-0010](0010-canonical-test-sessions-and-live-test-data-isolation.md). Implementation is
complete and verified in Production since 2026-12-27 (CA-ARCH-01): the server refusal, the Admin UI removal, the TEST data deletion and the removal of
the two Functions are in Production since 2026-12-26. The LIVE-only code (A5) is on Staging and
in Production since 2026-12-26. The removal of the
TEST branches in Rules and of the 13 `testSessionId` indexes (A6; 10 of them in Production)
is on Staging and in Production since 2026-12-27.
The final acceptance (A7) passed on 2026-12-27. Its results and the TEST checks that stay on purpose are in the
[A7 record](../operations/ca-arch-01-a7-acceptance.md).
Evidence, plan and status are in
[CA-ARCH-01](../architecture/ca-arch-01-test-sessions-retirement.md).

## Context

ADR-0010 kept one Firebase project and isolated test work inside it through Test Sessions,
TestActors and `dataScope = test`. It rejected a separate staging project because of duplicated
operations.

That premise no longer holds:

- `ski-school-staging` exists with its own Auth, Firestore, Storage, Functions, Rules and release
  procedure, and all test work runs there;
- on 2026-12-25 Staging held no Test Session, TestActor or TEST document;
- Production held one unused session from 2026-09-22 and two TestActors;
- every signed-in request still pays for the mechanism with one to three extra sequential reads,
  and every authorization path carries TEST branches.

## Decision

1. Production (`ski-school-8f3ca`) holds real operations only. Test work runs in
   `ski-school-staging` or in emulators. There is no test mode inside a project.
2. Test Sessions, TestActors, their Admin UI and the Functions `executeTestSessionLifecycle` and
   `queryTestSessionReadModels` are retired.
3. The execution and read scope is always LIVE. The server never derives it from a client field.
4. `dataScope: "live"` stays on existing and new documents. There is no LIVE data migration.
5. The `live` part of idempotency, resource-claim and enrollment-guard keys stays unchanged. So do
   the identifiers of monetary events, Payments, Bookings and Enrollments.
6. Existing TEST records are archived and deleted by an exact approved manifest. They are never
   converted to LIVE.

## Invariants

- A record with `dataScope = "test"`, a `testSessionId` or a malformed scope is never visible to a
  LIVE read and never takes part in a LIVE transaction, even after cleanup.
- An Account with `dataScope = "test"` is refused by commands, reads, Firestore Rules and Storage
  Rules. The refusal depends on the Account itself, not on the `test_actors` registry.
- A request carrying `requestedTestSessionId` is rejected with `TEST_SESSIONS_RETIRED`. It is never
  ignored: ignoring it would run a TEST command from an old tab in LIVE.
- A missing `dataScope` still means LIVE. Several collections are unscoped by design.
- The `test_actors` registry is deleted only after the previous rules are live in Production.

## Alternatives considered

| Option                                       | Why not                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| Keep ADR-0010                                | Unused, costs reads on every signed-in request, widens authorization         |
| Hide the Admin UI only                       | Leaves the server paths, the reads and the enabled test accounts             |
| Remove `dataScope` everywhere                | Migrates all LIVE data and risks new keys, double debits and double bookings |
| Delete the TEST data first, then change code | A TestActor without a registry record is resolved as LIVE by commands        |

## Consequences

- The Production and Staging fleets go from 69 to 67 Functions through a pinned Deploy Guard
  transition. Ordinary releases still cannot delete a Function.
- Production cannot be used for product testing. Post-release checks there are read-only or use
  real operations approved by the owner.
- T43 (Test Session guest support) and multiple concurrent sessions are cancelled.
- Test coverage of TEST isolation is replaced by tests that TEST and malformed records are refused.
