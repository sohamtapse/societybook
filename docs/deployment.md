# SocietyBook: deployment, backup and operations

For whoever deploys and runs SocietyBook in production. It covers where to host, environment
variables, database setup and upgrades, deploying, checks after a deploy, backup and restore,
monitoring and routine maintenance.

---

## 1. Where to host (read this first)

SocietyBook makes several database queries per request. Its speed depends mostly on the **distance
between the app server and the database**, not on server size.

Measured on 2026-12-14 (`scripts/load-test.ts`, 40 simultaneous users):

| Setup | One database round trip | Typical page | Throughput (10 connections) |
| --- | --- | --- | --- |
| App on a PC in India, database in AWS us-east-2 | 236 ms | 1.2 s (light load), 5 s (40 users) | ~7 requests/s |
| App and database in the same region (expected) | 1-3 ms | 20-60 ms | hundreds of requests/s |

All correctness checks passed under load (concurrent approvals, numbering, payments on one bill,
idempotent retries, tenant isolation, ledger integrity); only speed depends on location.

**Recommendation:** run the database and the app in the same region, close to the users.
For societies in Maharashtra: **Neon `aws-ap-south-1` (Mumbai) + Vercel region `bom1` (Mumbai)**.
If the database stays in `us-east-2`, deploy the app in the same region (Vercel `cle1` / `iad1`).
Never put the app and database on different continents.

Moving the Neon database to another region means creating a new Neon project there and copying
the data (section 7.3). Do this before go-live, while the data is small.

---

## 2. Environment variables

Set these in the hosting platform (never commit them). `.env.example` lists them all.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Neon **pooled** connection string (host contains `-pooler`). Used by the app. |
| `DATABASE_URL_UNPOOLED` | yes for migrations | Neon direct connection string. Used by `npm run db:*` and `drizzle-kit`. |
| `JWT_ACCESS_SECRET` | yes | 32+ random characters. Signs 15-minute access tokens. |
| `JWT_REFRESH_SECRET` | yes | 32+ random characters, different from the access secret. Signs 7-day refresh tokens. |
| `APP_URL` | yes | Public URL, e.g. `https://app.societybook.in`. Also allowed as a request origin. |
| `PAYMENT_SECRETS_KEY` | yes | 32 random bytes, base64. Encrypts each society's Razorpay keys at rest. **Losing it makes the stored keys unreadable**: keep a copy in a password manager. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` | yes | Neon object storage (S3-compatible) for bills, proofs, QR images and documents. |
| `STORAGE_BUCKET` | no | Bucket name (default `uploads`). |
| `TRUSTED_PROXY_COUNT` | no | Proxies in front of the app that append to `X-Forwarded-For` (default 1; Vercel: 1). Used for per-address login throttling. A wrong value lets clients forge their address. |
| `ALLOWED_ORIGINS` | no | Extra origins (comma separated) allowed to send state-changing requests, if the app is served on several domains. |
| `ERROR_WEBHOOK_URL` | no | Server errors are also POSTed here as JSON (e.g. a Slack or Teams incoming webhook). |
| `DATABASE_POOL_MAX` | no | Database connections per server process (default 10). Raise to 20-30 for a long-running server under heavy load; leave at 10 on serverless. |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | only when seeding | Used by `scripts/seed.ts` / `scripts/seed-superadmin.ts`. The password must be 12+ characters; there is no default. Remove them from the environment afterwards. |
| `RAZORPAY_API_BASE` | never in production | Test-only override of the Razorpay API URL. |

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"   # JWT secrets
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"      # PAYMENT_SECRETS_KEY
```

---

## 3. Database setup

### 3.1 New (empty) database

Run once, in this order, with `DATABASE_URL` and `DATABASE_URL_UNPOOLED` set:

```bash
npx drizzle-kit push                 # base tables from db/schema (EMPTY database only)
npm run db:accounting-safeguards     # M3: ledger triggers (immutable, balanced entries, locks)
npm run db:collections               # M4: billing, payments, receipts
npm run db:expenses                  # M5: vendors, bills, funds
npm run db:reporting                 # M6: reports, bank reconciliation
npm run db:audit                     # M7: year closing, audit module
npm run db:m8                        # M8: complaints, notices, notifications, sessions, monitoring
npm run db:meetings                  # society meetings and reminders
npx tsx scripts/seed.ts              # permissions catalogue and plans
SUPERADMIN_PASSWORD='<12+ chars>' npx tsx scripts/seed-superadmin.ts
npx tsx scripts/check-schema-drift.ts   # must print "Drizzle schema matches the database"
```

> `drizzle-kit push` is **only for an empty database**. Never run it against a database that
> already has data: the SQL files add triggers, checks and indexes that Drizzle does not track,
> and `push` may try to remove them.

The upgrade path (3.2) is what has been tested on the live database. The fresh-install path above
has **not yet been rehearsed end to end**: rehearse it once on a new Neon branch before go-live.

### 3.2 Upgrading an existing database

Every `db/sql/*.sql` file is idempotent (safe to run again). For each release, run the files of
the milestones that are new since the last deploy, then deploy the code:

```bash
npm run db:collections                # re-apply after billing changes (e.g. extra bills, unit types, special amounts, billing frequency, full-year discount, late penalty)
npm run db:m8                         # e.g. upgrading from Milestone 7 to 8
npm run db:meetings                   # society meetings and reminders
npx tsx scripts/seed.ts               # adds any new permissions; safe to repeat
npx tsx scripts/check-schema-drift.ts
npm run check:integrity               # must pass before and after
```

Take a Neon branch (section 7.1) right before running migrations, so you can go back instantly.

---

## 4. Deploying the code

On Vercel (recommended): import the repository, set the variables from section 2 for the
**Production** environment, set the function region next to the database (`bom1` for Mumbai),
and deploy. The build command is `next build`.

On any Node host: `npm ci && npm run build && npm start` (Node 20+), behind HTTPS.

The app must be served over **HTTPS only**. In production it sends HSTS, so browsers will refuse
plain HTTP after the first visit.

### What users notice after the Milestone 8 deploy

- **Everyone signs in once more.** Sessions are now tracked on the server, so tokens issued before
  M8 (which have no session id) are refused. Tell society admins in advance.
- After 5 wrong passwords an account is blocked for up to 15 minutes; after 50 failures from one
  address, that address is blocked for up to 15 minutes. The block ends by itself.

---

## 5. Checks after every deploy

1. `GET /api/health` returns `200` with `"status": "ok"` (database and storage reachable).
2. Sign in as a society admin and open Overview and Reports.
3. Sign in to the resident portal with a test flat.
4. As platform admin, open `GET /api/platform/monitoring?hours=1`: `errors.total` should be 0.
5. `npm run check:integrity` passes (it is read-only and safe on production).

Before a release, run the full test set against a staging copy (a Neon branch):

```bash
npx next build && npx next start -p 3100
npx tsx scripts/verify-m8-routes.ts http://localhost:3100   # and verify-m3 ... m7
npx tsx scripts/verify-meetings-routes.ts http://localhost:3100
npx tsx scripts/verify-staff-routes.ts http://localhost:3100
npx tsx scripts/verify-penalty-routes.ts http://localhost:3100
npx vitest run
npx tsx scripts/load-test.ts http://localhost:3100 --users 40 --seconds 60
```

These scripts create and remove their own throw-away societies. **Do not run them against
production.**

---

## 6. Monitoring and error reporting

- **Server errors** (any 500, uncaught route or page error) are written as one JSON line to the
  server log, stored in `app_error_events` (message scrubbed of query parameters, tokens and long
  secrets; never request bodies or passwords) and, if `ERROR_WEBHOOK_URL` is set, posted there.
  Each response carries an `x-request-id`; quote it from a user's report to find the error.
- **`GET /api/platform/monitoring?hours=24`** (platform admin only): database latency, errors by
  source with the latest 25, sign-ins succeeded / failed / throttled, live sessions, token-reuse
  revocations, stored files and society counts. It contains no society financial data.
- **`GET /api/health`**: for an uptime monitor (e.g. every minute; alert on non-200).
- Watch for: `errors.total` rising, `logins.throttled` spikes (password guessing), any
  `sessions.token_reuse` (a stolen refresh token was replayed; that session was revoked).

---

## 7. Backup and restore

What needs protecting:

| Data | Where | How it is protected |
| --- | --- | --- |
| All records (ledger, flats, payments, complaints...) | Neon Postgres | Point-in-time restore + branches + `pg_dump` |
| Files (bills, payment proofs, QR images, audit documents, complaint / notice files) | Neon object storage, under `societies/{societyId}/...` | Periodic copy to a second bucket |
| `PAYMENT_SECRETS_KEY`, JWT secrets | Hosting platform | Copy in a password manager |

### 7.1 Point-in-time restore (first line of defence)

Neon keeps a history of every change for the project's **history retention window** (set it to
at least 7 days; longer on paid plans). To undo a mistake or recover from bad data:

1. In the Neon console, create a **branch** from the main branch at a time just before the problem.
2. Point a staging deployment at the branch, check the data, and run `npm run check:integrity`.
3. Either copy the needed rows back, or make the branch the new primary (Neon: "Reset from
   parent" / restore), then redeploy.

Always create a branch right before running migrations; it is an instant, free snapshot.

### 7.2 Daily logical backup (off-site copy)

Neon's history does not protect against deleting the Neon project itself. Keep a daily dump
elsewhere (e.g. a scheduled GitHub Action or a small server):

```bash
pg_dump "$DATABASE_URL_UNPOOLED" --format=custom --no-owner --no-acl \
  --file="societybook-$(date +%F).dump"
```

Keep 30 daily and 12 monthly dumps, encrypted, in storage the app's credentials cannot delete.

**Restore a dump** into an empty database (a new Neon project or branch):

```bash
pg_restore --dbname="$TARGET_DATABASE_URL_UNPOOLED" --no-owner --no-acl --exit-on-error \
  societybook-2026-12-14.dump
npx tsx scripts/check-schema-drift.ts
npm run check:integrity
```

The dump includes the triggers and constraints from `db/sql/*.sql`; do not run `drizzle-kit
push` on a restored database.

**Rehearse a restore every quarter** (into a throw-away branch) and record how long it took. A
backup that was never restored is not a backup.

### 7.3 Moving to another region

1. Create a Neon project in the new region (e.g. `aws-ap-south-1`).
2. Announce a short maintenance window; stop writes (pause the deployment).
3. `pg_dump` the old database, `pg_restore` into the new one (7.2).
4. Copy the object-storage bucket (`aws s3 sync` between the two endpoints).
5. Run the drift and integrity checks, update `DATABASE_URL*` and `AWS_*`, redeploy in the new region.

### 7.4 Files

Copy the bucket to a second bucket or provider daily (`aws s3 sync s3://uploads s3://uploads-backup
--endpoint-url ...`). Files are never overwritten (each upload has its own id), so an incremental
sync is enough.

---

## 8. Routine maintenance

Run daily (cron, Vercel Cron, or a scheduled GitHub Action):

```bash
npm run maintenance
```

It suspends societies whose subscription period has ended (unless another subscription is still
running) and prints their codes. Nothing is deleted: extending the date on the platform Societies
page brings a society back. Opening that page does the same check.

It also removes error events older than 30 days, login attempts older than 90 days, sessions 30 days
past expiry, and audit-log rows older than the retention window. Platform admins can also run the
operational part from `POST /api/platform/monitoring` with `{"action": "purge"}`.

**Audit-log retention is 2 days, by decision.** `audit_logs` (the general activity log) is kept for
2 days to save storage (`purgeExpiredAuditLogs(2)`). The permanent financial trail is elsewhere and
is never purged: the journal itself (immutable vouchers and reversals), `year_closings`,
`audit_observation_events`, `complaint_events`, `payment_verifications` and receipts. If a
regulator or auditor needs a longer activity log, raise the number in `app/platform/page.tsx` and
`scripts/maintenance.ts`.

Run `npm run check:integrity` weekly and after any restore or data fix; it exits with code 1 and
names the problem if the ledger or tenant links are inconsistent.

---

## 9. Deferred (not in this release)

- **Email and SMS notifications.** Notifications are in-app only.
- **Fresh-install rehearsal** (section 3.1) and the **first restore rehearsal** (section 7.2) are
  still to be done on a Neon branch.
