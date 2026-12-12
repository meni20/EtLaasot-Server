# Reconciled Production release — 2026-12-12

This is a future release plan, not authorization to deploy Production. The current
work merges main into dev only. Production database, variables, main branches and
deployments must remain unchanged until a separately authorized release.

## Preserved Production behavior

- Keep the attested Production applicant-password guard and Client password-flow
  gate from main, Production discount requests, legacy signature content-hash
  compatibility, normalized Documents payload IDs, volunteer renewal blocking,
  conditional trainee registration link, and the branch-manager association fix.
- Preserve every historical migration file, including 042. Do not replace main
  wholesale with a dev tree. Both repositories now have main as merge ancestry.
- Recurring current pairs come from active mentor_assignment rows, scoped to the
  activity branch and registered active volunteers/trainees with matching roles.
  Mobile starts lock/check those assignments. New sessions copy those pairs into
  event_pairing snapshots. Existing session rosters/pairings/reports are immutable
  under this integration; a changed current pair that conflicts with today's
  existing snapshot remains unavailable for that session. End an already-started
  report through the existing end mechanism. Ordinary events keep their old flow.

## 042 / 047 reconciliation — never blindly replay

The assessment found native Supabase 047 history on both projects, but no matching
public.schema_migrations entry. Production also has native/public 042; DEV's 047
superseded 042 without its public entry. The previous DEV 047 omitted Production's
explicit frozen-draft check (deletion_requested_at IS NOT NULL).

- `scripts/release/reconcile-047-dev.sql` accepts only the known DEV native 047
  version and exact whitespace-normalized old DEV or safeguarded function body.
  It installs the safeguarded completion function without altering ACLs or
  application records, and records 047 plus the superseded 042 baseline in the
  application ledger. The DEV baseline does not claim native 042 execution.
- `scripts/release/reconcile-047-production.sql` is PREPARED ONLY. It requires the
  known Production native 047 identity, the exact safeguarded function body, and
  the existing public 042 entry. It only records public 047. It never replaces the
  Production function or re-executes 042/047. Unknown definitions fail closed.
- Execute an approved reconciliation artifact as owner in one transaction with
  ON_ERROR_STOP (or transactional Supabase apply_migration). Inspect target native
  history, full function definition, ownership/grants and both ledgers first.
  The native versions in the artifacts also prevent cross-environment execution.
- The normal migration runner now stops before applying any files if a live
  completion function has unresolved public 042/047 history. Do not bypass it.
- Retain the historical one-off `002_add_user_214263220.sql` ledger entry. It is
  not a pending release migration and must not be recreated/replayed.

## Pending Production migrations and Storage

039–046, including Production 042, already exist in Production. Verify live
history again at release time; do not infer pending work from Git alone.

| Order | File | Effect |
|---|---|---|
| 1 | 048_webauthn_passkeys.sql | Public-key credentials and single-use challenges; server-only RLS |
| 2 | 049_association_documents.sql | Document metadata, private bucket, restrictive object policy |
| 3 | 050_document_categories.sql | Shared/branch scope, category index, narrowly scoped filename repair |
| 4 | 051_recurring_activities.sql | Activity/session tables, ordinary events default recurring_container=false |
| 5 | 052_recurring_mobile_integration.sql | Nullable request UUID deduplication and attendance_manual tracking |

Use the pinned artifacts with an owner connection, short lock timeout, bounded
statement timeout and one transaction per migration. Stop on unexpected schema,
role, data or policy state. Normal CREATE INDEX/ALTER TABLE can take locks; schedule
a bounded maintenance window. Existing Production is PostgreSQL 17 and has the
required etlaasot_app role. Do not use runtime DB_SYNC or disable RLS/triggers.

049 creates association-documents-private, public=false, 10,485,760 bytes, PDF,
Word (.doc/.docx), Excel (.xls/.xlsx), JPEG, PNG, WebP and GIF. Browser access stays
denied; Nest authorization and the Production service-role key handle files.
The restrictive association_objects_server_only policy is part of this migration.
Keep trainee-documents and discount-request-private private and unchanged; do not
copy DEV files/data. No new bucket environment variable is needed.

These migrations do not delete users, permanent assignments, ordinary pairings,
attendance, reports or existing files. 050 can repair document display names.
052 marks existing recurring manual attendance, without changing checked-in state.

## Production configuration

Preserve current Production DB/Supabase target and TLS CA, DB_SYNC=false,
DB_LOGGING=false, CORS_ORIGINS, COOKIE_CROSS_SITE=true, PUBLIC_CLIENT_ORIGIN,
registration/renewal/application schema flags, SMTP/welcome settings and private
Documents URL/key. Do not rotate JWT_SECRET, NATIONAL_ID_HASH_SECRET,
NATIONAL_ID_ENCRYPTION_KEY or registration/email keys as part of release.
Client must retain VITE_BRAND_THEME=production and Production API URLs and flags.

Passkeys may initially remain disabled on both sides until device acceptance.
For activation on the current hostname:

| Service | Variable | Value |
|---|---|---|
| Server | WEBAUTHN_ENABLED | true |
| Server | WEBAUTHN_RP_NAME | עת לעשות |
| Server | WEBAUTHN_RP_ID | etlaasot-client-main-main.up.railway.app |
| Server | WEBAUTHN_ORIGINS | https://etlaasot-client-main-main.up.railway.app |
| Server | WEBAUTHN_CHALLENGE_TTL_SECONDS | 300 |
| Client build | VITE_WEBAUTHN_ENABLED | true |

Choose a stable custom domain before enrollment if one is planned. Never use DEV
origins or RP IDs in Production. Existing passwords remain available. Do not copy
DEV passkeys. Verify Android/iOS/PWA registration, cancellation, removal and login
on physical devices before public activation. Browser hints are device/browser
local; a new browser first uses password login to obtain its trusted visibility
hint. Preserve this account-enumeration protection.

Install from committed lockfiles using npm ci. New direct dependencies relative
to main are @simplewebauthn/server 13.3.3 and @simplewebauthn/browser 13.3.0. Server
requires Node >=20. The existing pdf-lib and multer override are retained.

## Backup gate and future deployment order

Backup readiness is NOT ATTESTED. This task did not create or restore any Production
backup. Existing DEV backup artifacts are not Production recovery evidence.
Before any Production mutation record the project, timestamp, recoverable DB
snapshot/PITR range, protected configuration/role-secret recovery, separate Storage
object backup, and a successful isolated restore rehearsal. Supabase database
backups contain Storage metadata, not object contents. Preserve all current file
objects, grants, functions, policies and both migration ledgers.

1. Review the reconciled immutable commits and focused DEV results. Complete the
   backup gate and obtain separate Production release authorization.
2. Pause automatic Production deployments during configuration/migration staging.
3. Verify target and reconcile Production's public 047 ledger using the guarded
   ledger-only artifact. Apply only verified-pending 048→052, then recheck schema,
   private bucket, MIME/size limits and restrictive policies.
4. Keep WebAuthn disabled initially if physical acceptance is incomplete. Stage
   Production Server variables, deploy Server first, verify health and that the
   old Client still works (login, registration and private evidence access).
5. Build/deploy the reconciled Client with Production branding/API flags. Verify
   scoped documents, permanent assignment registration and mobile session start/
   end/attendance, password fallback and legacy signatures with controlled users.
6. Activate passkeys only with the correct RP/origin configuration and device
   acceptance; verify service health and deployment commit IDs.

## Rollback

Pre-release Production references: Server a736320f5c989ded293fe9748d2aea762af34887,
Client 2251f743f6b25aaf89d036c308ebbc08d8415f2c. Reconfirm and retain the deployed
Railway image IDs and configuration snapshot at the actual release window.

Disable new feature writes first. Roll back Client, then Server to compatible
known images/configuration; retain additive tables, credentials and document
objects. The old app will not expose all new records. Stop recurring writes and
review visibility of new recurring event containers before reverting an older
Server that lacks their filtering. There are no automatic destructive down
migrations. Do not reverse the safeguarded deletion function/ledger correction.
Restore a database only as a separately approved incident action after reconciling
post-backup writes and Storage; an application rollback must not erase them.

## Scope of validation

Reuse previous successful DEV tests. Run only focused checks for environment
guards, legacy signatures, discount access, permanent assignments/session
snapshots, authorization, concurrency/retry deduplication, corrections and history,
plus the affected browser flows, scoped lint and builds. No full regression suite.
Code readiness does not replace the backup, future migration or physical-device
acceptance gates. Production remains unchanged by this DEV-only work.

Validated on 2026-12-12: 69 focused Server Jest checks (9 selected suites), 3
migration-runner guard checks, 2 Client Production password-gate checks, 8 selected
browser scenarios (6 password/passkey and 2 recurring assignment/registration),
and the real DEV transactional recurring mobile check without manual container
pairings. Client/Server builds, scoped lint with the nonempty Server configuration,
and a local Production-configured Client build/branding artifact check passed.
No full regression suite was run.

DEV reconciliation applied through native migration
`reconcile_draft_deletion_guard_and_legacy_ledger`. The safeguarded function's
whitespace-normalized body MD5 is `742dd14f5bd331e95e09cac1df0a1a3b`; public 042/047
entries are present. This is a DEV correction only. Production reconciliation,
048–052, variables, backups and deployments have not been executed by this task.
