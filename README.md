# SocietyBook

Multi-tenant management and accounting software for cooperative housing societies in Maharashtra.
One platform hosts many societies; each society's data is isolated from every other society.

**What it covers**
- **Platform:** societies, plans and limits, a super admin.
- **Society setup:** buildings, wings, flats, owners and tenants, staff with custom roles and permissions.
- **Accounting:**
  - double-entry ledger with immutable, balanced vouchers
  - financial years and period locks
  - funds and vendors
  - bank reconciliation
  - year closing and the audit module
- **Billing and collection:**
  - maintenance billing
  - resident payments (UPI / bank transfer with verification, or Razorpay on the society's own account)
  - receipts
- **Expenses:** vendor bills and vendor payments.
- **Reports:** cash and bank books, ledger, trial balance, balance sheet, income & expenditure, receivables, payables, fund statement. Each exports as PDF, Excel or CSV.
- **Complaints, notices and in-app notifications.**
- **Society meetings:** single or repeating, with in-app reminders, agendas and minutes.
- **Resident portal:** one login per flat, for dues, payments, receipts, notices and complaints (raised for staff only or for everyone).

## Stack

- Next.js 16 (App Router; read `AGENTS.md`), React 19, TypeScript and Tailwind CSS 4.
- Neon Postgres via Drizzle ORM. Monetary values are `NUMERIC(14,2)` and decimal.js, never floats.
- Neon object storage (S3-compatible) through `files-sdk`.
- jose JWTs in HTTP-only cookies, with server-side sessions. Argon2id password hashing.
- Vitest for tests, against a real database.

## Getting started (development)

```bash
npm ci
cp .env.example .env.local        # fill in the values (see docs/deployment.md, section 2)
# Database: follow docs/deployment.md section 3 (new database) or 3.2 (existing one)
npm run dev                       # http://localhost:3000
```

The entry points are:
- `/login`: society staff
- `/resident-login`: flats
- `/platform-login`: platform super admin

Create the super admin with `SUPERADMIN_PASSWORD='<12+ chars>' npx tsx scripts/seed-superadmin.ts`.
There is no default password.

## Project layout

| Path | What |
| --- | --- |
| `app/api/**` | Route handlers: `admin/*` (society staff), `resident/*`, `platform/*`, `auth/*`, `webhooks/*` |
| `app/admin`, `app/resident`, `app/platform` | Screens |
| `lib/services/**` | Business logic. Every function takes the society id from the session. |
| `lib/auth/**` | Tokens, sessions, login throttling, permission checks (`requireSocietyStaff`, `requireResident`, ...) |
| `db/schema/**` | Drizzle schema. `db/sql/*.sql` adds the database guards per milestone (triggers, checks). |
| `proxy.ts`, `instrumentation.ts`, `lib/observability.ts` | CSRF check and request ids; error capture and reporting |
| `scripts/` | Migrations (`apply-sql.ts`), seeding, integrity check, maintenance, route verifiers, load test |
| `docs/` | `schema.md` (data model and rules per milestone), `deployment.md`, `security-review.md` |

## Useful commands

| Command | Does |
| --- | --- |
| `npm run dev` / `npm run build` / `npm start` | Develop / build / serve |
| `npm run lint` | ESLint |
| `npx tsc --noEmit -p .` | Type check |
| `npm run db:m8` (and `db:accounting-safeguards`, `db:collections`, `db:expenses`, `db:reporting`, `db:audit`, `db:meetings`) | Apply a milestone's SQL (idempotent) |
| `npx tsx scripts/check-schema-drift.ts` | Drizzle schema vs. live database |
| `npm run check:integrity` | Read-only ledger and tenant-isolation checks (exit 1 on any problem) |
| `npm run maintenance` | Daily purge of old operational data |

## Tests

Tests run against a real database and create and remove their own throw-away societies. Use a
development database or a Neon branch, **never production**.

```bash
npx vitest run                                              # service-level suites (tests/, local only)
npx next build && npx next start -p 3100                    # then, in another terminal:
npx tsx scripts/verify-m8-routes.ts http://localhost:3100   # live HTTP checks; also verify-m3 ... m7
npx tsx scripts/load-test.ts http://localhost:3100 --users 40 --seconds 60
```

`verify-m4-routes.ts` needs the server started with `RAZORPAY_API_BASE=http://127.0.0.1:4599`
(it runs its own Razorpay mock on that port).

## Deployment and security

- How to deploy, back up, restore and monitor: [`docs/deployment.md`](docs/deployment.md).
  Put the app and the database in the same region (Mumbai for Maharashtra).
- What was reviewed and what must be done before go-live: [`docs/security-review.md`](docs/security-review.md).
