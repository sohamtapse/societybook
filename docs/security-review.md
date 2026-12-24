# SocietyBook: security review (Milestone 8)

Review date: 2026-12-14. Scope: the whole application as of Milestone 8: authentication and
sessions, tenant isolation, permissions, file handling, payments, error handling, HTTP hardening,
seed scripts and dependencies.

Every finding below was confirmed with a test, and every fix is covered by
`scripts/verify-m8-routes.ts` (live HTTP), `tests/milestone8.test.ts` or `scripts/load-test.ts`.

---

## 1. Findings

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | **Critical** | The platform super admin's password was written in the source: the `/platform-login` page **pre-filled the email and password** in code sent to every visitor, `scripts/seed.ts` created the account with it, and `scripts/seed-superadmin.ts` reset the account back to it on every run. | Fixed in code (form starts empty; seeding requires `SUPERADMIN_PASSWORD`, 12+ characters, never printed). **Action required:** the live super admin account still uses that password, and it remains in git history. Change it before go-live (section 3). |
| 2 | High | Refresh tokens were stateless: logout did not end a session, a stolen refresh token worked for 7 days, and a replayed token could not be detected. | Fixed. Sessions are stored server-side (`auth_sessions`, `resident_sessions`, token hashes only). Each refresh rotates the token; replaying an old one (after a 30 s grace for two open tabs) revokes the whole session. Logout and password changes end sessions immediately; every request checks that its session is live. |
| 3 | High | No brute-force protection on staff and platform logins; staff and platform attempts were not recorded. | Fixed. 5 wrong passwords block that account for up to 15 minutes; 50 failures from one address block the address. While blocked, the password is not checked. Every attempt is recorded. |
| 3a | **High** | Added 24 Dec 2026. An admin of one society could add somebody who works for another society (by email) and then reset that person's password, which opened the other society too. `staff.manage` would also have let its holder create a Society Admin or reset one's password, and `staff.manage_roles` give itself any permission (neither could be assigned until now). | Fixed (`lib/auth/staff-guard.ts`, `scripts/verify-staff-routes.ts`). A password cannot be reset by a society when the person also belongs to another one. Only a Society Admin can add, change or reset a Society Admin; everyone else can hand out, change or take over only permissions they hold. |
| 4 | Medium | Account enumeration: unknown emails answered faster than real ones, and disabled accounts said so before the password was checked. | Fixed. Unknown accounts run a dummy password check; account status is checked only after a correct password. Unknown, wrong-password and disabled-with-wrong-password all get the same 401 message. |
| 5 | Medium | No cross-site request forgery check beyond SameSite=Lax cookies. | Fixed. `proxy.ts` refuses state-changing API requests whose `Origin` is another site (or `null`), or that a browser marks `Sec-Fetch-Site: cross-site`. Payment webhooks are exempt (they are signature-verified). |
| 6 | Medium | The client address came from the first `X-Forwarded-For` entry, which the client controls: the per-address block could be dodged, and audit logs could record a forged IP. | Fixed. The entry written by our own proxy is used (`TRUSTED_PROXY_COUNT`), in throttling and in every audit log. |
| 7 | Medium | Missing security headers; `X-Powered-By` exposed. | Fixed. `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, page CSP (`frame-ancestors 'none'; base-uri 'self'; object-src 'none'`), HSTS in production. |
| 8 | Medium | Found during this review: the new page CSP replaced the stricter `default-src 'none'; sandbox` policy that every file download sends (bills, payment proofs, audit documents, complaint and notice files). | Fixed before release. The page policy now applies to pages only; downloads keep their own. Covered by a test. |
| 9 | Medium | Two links in platform subscription billing (invoice → subscription, payment → invoice) did not include `society_id`, so a row could point at another society's row. | Fixed with composite `(society_id, id)` foreign keys; the migration refuses to run if existing data already crosses societies. `scripts/check-integrity.ts` now checks **every** foreign key in the database for this. |
| 10 | Low | `/api/health` returned internal error messages and the database branch name. | Fixed. Returns only ok / degraded per dependency. |
| 11 | Low | Server errors were only printed to the console. | Fixed. Errors are stored (scrubbed of query parameters, tokens and long secrets) in `app_error_events`, optionally sent to `ERROR_WEBHOOK_URL`, and shown in platform monitoring, with a request id for each response. |
| 12 | Low | `.env.example` named storage and database variables the code does not read (`STORAGE_ENDPOINT`, `DATABASE_URL_DIRECT`). A deploy following it would fail on uploads. | Fixed. |
| 13 | Low | Dependency `cross-spawn` 7.0.6 (via `files-sdk` → `@modelcontextprotocol/sdk`) had a Windows command-injection advisory. SocietyBook never spawns processes through it. | Fixed (`npm audit fix`, now 7.1.2). `npm audit --omit=dev`: 0 vulnerabilities. 7 remain in development-only tools (vitest, esbuild); they need breaking upgrades and never run in production. |

---

## 2. Controls verified

**Tenant isolation**
- The society always comes from the signed-in session, never from the request. Request bodies are
  strict, so a `societyId` field is rejected.
- Every id in a request (flat, complaint, category, assignee, notice, file, payment, voucher...) is
  looked up inside the caller's society first, so another society's id gives 404.
- In the database, child rows reference parents by `(society_id, id)`, so cross-society rows are
  impossible. `npm run check:integrity` verifies this for every foreign key.
- Tested with two societies on every route: even society B's admin, who holds every permission,
  gets 404 for each of society A's records. Under load (40 simultaneous users), society B's
  responses never contained society A's data.

**Permissions**
- Every staff route requires a named permission, enforced in the service as well as the route.
- Residents are limited to their own flat, plus complaints another flat chose to share with everyone. Complaint status is visible to residents only when the
  society enables it, and never shows internal comments, staff names, phone numbers or staff files.
- Notices reach residents by audience (all / owners / tenants) based on occupancies active today;
  staff-only notices never reach the portal.

**Money and records**
- Amounts use exact decimals (`NUMERIC(14,2)`, decimal.js), never floating point.
- Ledger entries are immutable and must balance; database triggers enforce this even for writes
  that bypass the app.
- Concurrency (load test): numbering has no gaps or duplicates, two people approving the same
  payment produce exactly one receipt, and payments on one bill never over-collect.
- Complaint history, comments and audit observations are append-only (database triggers).

**Files**
- File types are decided from the file's content, never the browser's.
- Photos are re-encoded with metadata (GPS) removed.
- Downloads are served with `nosniff` and a sandbox CSP.
- Paths contain only server-generated ids.

**Secrets**
- Passwords are hashed with Argon2id; tokens are stored as SHA-256 hashes.
- Society Razorpay keys are encrypted at rest (`PAYMENT_SECRETS_KEY`).
- No secret or credential reaches browser code, and error reports are scrubbed.

---

## 3. Action required before go-live

1. **Change the platform super admin password** (finding 1). Run this with a new 12+ character password:

   ```powershell
   $env:SUPERADMIN_PASSWORD = '<new long random password>'
   npx tsx scripts/seed-superadmin.ts
   Remove-Item Env:SUPERADMIN_PASSWORD
   ```

   This also ends every existing session of that account. Store the password in a password manager.

2. Set strong, distinct `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` in production. They must not
   be the development values.
3. Set `TRUSTED_PROXY_COUNT` to match the hosting setup (Vercel: 1).
4. Set up the daily backup and run one restore rehearsal (`docs/deployment.md`, section 7).

---

## 4. Accepted risks and deferred items

- **No `script-src` in the CSP.** It would block Razorpay Checkout and Next.js inline scripts
  unless nonces were added everywhere. Mitigation: React escaping, no user HTML is rendered, and
  uploaded files are sandboxed. Revisit with nonce-based CSP.
- **No two-factor sign-in** for platform and staff accounts. Recommended next for the platform
  super admin.
- **Audit-log retention is 2 days** (`audit_logs`), by decision. The permanent financial trail
  (journal, receipts, payment verifications, year closings, audit observations, complaint history)
  is never purged.
- **JWT secret rotation** has no overlap window: changing a secret signs everyone out, which is
  acceptable, but plan it.
- **The git history contains the old super admin password.** It is harmless once the password is
  changed. Rewriting history is not needed.
