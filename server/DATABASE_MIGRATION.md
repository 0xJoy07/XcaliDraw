# MongoDB to Neon PostgreSQL

Implementation is prepared, but **no production data has been migrated** until
the commands below succeed and print verification results. Do not deploy the
new backend before the import succeeds. Keep the MongoDB deployment available
for rollback.

## Configuration

Fill the existing blank values in `server/.env`:

```dotenv
# Neon pooled connection string; keep sslmode=require (and channel_binding if supplied)
DATABASE_URL=
# Neon direct connection string for the same database and branch
DIRECT_URL=
# Optional separate test branch, never the production database
TEST_DATABASE_URL=
```

Retain `MONGODB_URI` for the read-only export. All JWT secrets, JWT lifetimes,
cookie configuration, OAuth credentials/callbacks, and Gmail credentials remain
unchanged. Changing JWT secrets would invalidate migrated sessions. Never commit
`.env`, Neon CLI credential files, or database snapshots.

## Install and prepare

The backend remains Bun/Express. Prisma 7 uses the PostgreSQL driver adapter.
Use Node 22.12+ or a supported newer Node release for Prisma tooling.

```sh
cd server
bun install
bun run db:generate
bun run db:deploy
```

`bun install` must refresh `bun.lock`; dependency installation was blocked in the
editing session, so the existing lockfile does not yet include Prisma. Do not
use `--frozen-lockfile` until installation succeeds and the refreshed lockfile
is committed. If Bun fails, `npm install` is a local fallback; retain one
canonical package-manager lockfile for deployment.

The checked-in initial SQL migration creates six tables, enums, unique indexes,
and foreign keys. It does not modify MongoDB. Review/apply it to an empty Neon
database. No reset/drop commands are needed.

## Export, import, verify, then switch

1. Pause all writers to MongoDB (the currently deployed backend too). Keep them
   paused through verification and cutover to avoid changes after the snapshot.
2. Run `bun run db:export`. This takes a consistent read-only MongoDB snapshot
   and saves it under `server/migration-data/`, which is ignored by Git.
3. Run `bun run db:import migration-data/<exported-filename>.json`.
4. Run `bun run db:verify migration-data/<exported-filename>.json` **before**
   starting the backend. Every field and collection count must match.
5. Run `npm run build` from the repository root, then `bun run dev` in `server`.
6. Check `/health`, login with an existing account, load an existing canvas,
   and check a known sharing link. Run the dedicated test-branch checks below.
7. Deploy with `DATABASE_URL` and the same auth/mail secrets. Keep the old database
   and snapshot until the migration has been accepted.

Exports contain password hashes and token hashes: treat them as private backups.
The export refuses unknown collections/fields or unsupported JSON values rather
than discarding them. Invalid references and duplicates require source review;
they are not silently dropped. MongoDB TTL expiry can remove expired records
before the snapshot; the exporter copies everything still present in that snapshot.

Imports preserve IDs, timestamps, bcrypt hashes, OAuth identifiers, JSON drawings,
sharing links, active/revoked refresh tokens, replacement hashes, reset tokens,
and access-token blacklist entries. Imports use one transaction, verify every
row before commit, and never update/delete MongoDB. Identical reruns are safe;
differing or extra target records cause a rollback instead of an overwrite.
The tools load the snapshot in memory and use a five-minute import transaction;
large databases may require a batched migration strategy before use.

The application replaces MongoDB TTL indexes with startup/periodic token cleanup.
Consequently expired records disappear after startup; exact snapshot verification
must happen before startup. The auth code keeps the existing refresh rotation,
revocation/replay grace period, bcrypt cost, JWT payloads, cookie settings, and
Google/GitHub Passport flows. PostgreSQL atomically claims a refresh token only
when `revokedAt` is null. Nodemailer code is unchanged.

Existing auth limitation retained at the user's request: logout blacklists the
access token and clears the refresh cookie, but does not revoke the refresh-token
database record. The refresh cookie is scoped to `/api/auth/refresh` and is not
normally sent to `/api/auth/logout`. Fixing server-side logout revocation requires
a separate auth change; the migration preserves previously revoked tokens but
does not imply that logout already revokes refresh tokens.

## Tests

```sh
cd server
npm test
```

Migration unit tests run without PostgreSQL. Integration tests are explicitly
skipped unless `TEST_DATABASE_URL` is supplied. Set it to a separate Neon test
branch and apply the schema to that branch (temporarily override `DIRECT_URL`
for `prisma migrate deploy`; do not overwrite production credentials). Then run:

```sh
npm run test:integration
```

The test creates uniquely named test accounts, exercises real HTTP routes and
Prisma queries, and deletes only its own records. It covers registration/login,
refresh rotation and replay rejection, password reset/session invalidation,
access-token blacklisting, canvas CRUD, and link revocation. It does not send
mail or complete browser-based OAuth login. Verify those manually after cutover.

Rollback before accepting writes on Neon: restore the previous backend revision
and its MongoDB configuration. After accepting new Neon writes, do not simply
switch back: reconcile those writes first to avoid data loss.

## Requested Neon CLI setup

The requested project is `patient-bread-47983103`, organization
`org-cold-frost-05054862`, branch `production`. The editing environment could
not resolve the npm registry, so neither `npm i -g neon@latest` nor the `npx`
fallback could install the CLI. `neon init` and `neon deploy` have **not** run.

Once the CLI is available, the requested commands from the repository root are:

```sh
neon init -y --org-id org-cold-frost-05054862 --project-id patient-bread-47983103 --branch production --services postgres,realtime
neon deploy
```

Complete browser sign-in if requested. Review generated configuration before
deployment. Copy the PostgreSQL URLs from the generated root env file into
`server/.env`; the backend intentionally loads its own env file. Do not replace
existing auth or mail credentials. This database migration does not add realtime
collaboration or wire a realtime service; that is separate application work.

## Validation status in the editing session

Prisma installation, schema validation/client generation, production export,
Neon provisioning, and live PostgreSQL tests require working network access and
database credentials. A successful syntax/unit check alone is not an end-to-end
migration success. Fill credentials and complete all steps above before deploying.
