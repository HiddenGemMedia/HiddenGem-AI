# Supabase Database Migration Runbook - hiddengem-ai-platform (FINAL)

**Source:** `ahpzvyhrnvzetpygujws` (Postgres 17) → **Destination:** new project in a different Supabase account/org.
**App:** Next.js 16 on Netlify (auto-deploy on push to `main`; build = `npm run build`). `NEXT_PUBLIC_*` env vars are inlined at build time. Migrations are applied MANUALLY.

---

## Risks addressed (top corrections folded in from review)

1. **Sequence reordered so the freeze owns the dump.** The draft physically printed dump/restore (§4) before the freeze (§5) and buried the fix in an optional "delta re-dump." That strands every write between dump and freeze. This version has **one** authoritative dump, taken *after* an all-writers freeze. There is no delta mechanism and none is needed.
2. **The freeze now blocks ALL writers, not just crons.** The old list was hand-typed and missing `meta-security-monitor` and `ops-scheduled` (both hourly) and `pms-sync-bg`. It also ignored inbound webhooks (Meta CAPI, GHL push, PMS/generic) and interactive logged-in writes. There is **no maintenance mode in the codebase**, so a real write-block is now a required, separately-deployed step.
3. **`auth.users`/`identities`/`mfa_factors` are verified INSIDE `data.sql` before the destructive restore** - not discovered missing mid-outage at §7. The malformed `-x "storage.buckets_vectors"` flags (which are `pg_dump --no-privileges`, take no argument, and name non-existent tables) are removed.
4. **Destination Auth is fully configured and tested BEFORE the traffic flip.** Configuring Site URL / redirect allow-list / OAuth providers / SMTP *after* cutover (as the draft ordered it) hard-locks out every OAuth-only user and breaks all auth email the instant you cut over.
5. **"Clear cache and deploy" is now the only sanctioned rebuild** (Netlify/Next build cache can otherwise re-serve the old inlined URL), with a served-artifact assertion - the repo grep alone never proved the deployed bundle.
6. **OAuth callback URLs are ADDED, not replaced,** and destination sessions/refresh tokens handling is made explicit - so rollback doesn't leave you locked out of the revived source.
7. **Region is confirmed from the dashboard / Management API, not `SELECT version()`** (SQL cannot return region), and that decision moved into §1 where it gates the path.
8. **App-secret guardrail:** do NOT rotate `PMS_ENCRYPTION_KEY` or any GHL/Meta/Google app secret - only the 3 Supabase vars change. Stored OAuth/PMS tokens are app-layer ciphertext under `PMS_ENCRYPTION_KEY` and would be bricked otherwise.

---

## Schema migration ordering (applies to every deploy, not just a project move)

`supabase/migrations/*.sql` is **not** applied by any pipeline. The Netlify build is `npm run build` and nothing else, so a merge to `main` puts the new code in front of the old schema until a human pastes the SQL into the Supabase SQL editor. Code and schema are therefore two separate releases, and **the SQL goes first**.

Rules:

1. **Paste the SQL before merging the code**, for any migration the new code reads or writes. The files are written to be idempotent (`add column if not exists`, `create index if not exists`), so applying one early or twice is safe; applying one late is not.
2. **New code must degrade, not 500, when its columns are missing.** Precedent: `src/app/api/v1/admin/sync-sheet/route.ts` probes for `tenants.business_tier` / `business_type` with a `select ... limit 1` and keeps writing the old shape when the probe errors. `src/lib/ops-agent/session-schema.ts` does the same for `ops_sessions`. Without a probe, PostgREST answers `PGRST204 Could not find the '<col>' column of '<table>' in the schema cache` and every request that touches the column fails.
3. **State the degraded behaviour in the PR**, so "safe to land ahead of the SQL" is never an assumption.

Currently outstanding (apply before the matching code reaches `main`):

| Migration | Applied? | If the code ships first |
| --- | --- | --- |
| `00083_ops_sessions_owner.sql` (`ops_sessions.owner_email`, `ops_sessions.session_key`) | **NOT applied** | Jarvis keeps answering, but every session is created unowned and nobody can list, open, resume or delete a session: `GET /api/v1/agents/sessions` returns `{"sessions":[]}`, `GET /api/v1/agents/sessions/<id>/messages` and `DELETE` return 404, and a resumed `sessionId` silently starts a fresh conversation, so the chat panel loses its memory on every message. Google Chat sessions fall back to title-keyed lookup. Applying the SQL restores all of it within about a minute (60s probe cache), no redeploy needed. If you applied an earlier draft of 00083 that only added `owner_email`, re-run the whole file. |
| `00084_tenant_tier_business_type.sql` (`tenants.business_tier`, `tenants.business_type`) | Unknown, check the dashboard | `sync-sheet` keeps syncing AM/MA assignments and skips the two capacity fields; the run report shows `capacityFields.columnsLive: false`. |
| `00097_capacity_lateness.sql` (`capacity_task_due_dates` + `capacity_remember_due_dates()`, `late_tasks` on both weekly tables, `first_due_date`/`late` on `capacity_tasks`) | Applied 6 Sep 2026 via `scripts/apply-migration.sh` | The sweep writes `capacity_tasks` without the two new columns and marks the run truncated with the reason in words; the ledger call degrades to "judge by the current date" with a warning; the weekly writes fail on `late_tasks` and the run is recorded `partial`. Every late figure on /capacity then reads from a stale week. Apply the SQL and the next sweep repairs all of it. |

---

## 0. Two mutually exclusive paths

Section 1 decides. If the §1 transfer is possible it is dramatically lower-risk and you skip everything else. Otherwise run the full migrate path (§2 onward).

---

## 1. Decision: in-place transfer vs. full migrate

An **in-place Project Transfer** moves the project to another org without touching infrastructure - same ref, URL, anon/service_role keys, JWT secret, data, auth sessions. **Zero env changes, zero rebuild, zero forced re-login, no data reload.** Correct choice whenever possible.

### Confirm region FIRST (this gates the whole decision; needs no DB access)

SQL cannot return the Supabase region. Get it from **one** of:
- Dashboard → source project → **Settings → General** (region shown there).
- Management API: `curl -s -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" https://api.supabase.com/v1/projects/ahpzvyhrnvzetpygujws | jq '.region'`
- `supabase projects list` (region column).

Record source region: `__________`.

### Transfer is possible IF AND ONLY IF ALL hold:

- [ ] Destination org is in the **SAME REGION** as source (transfers cannot cross regions).
- [ ] You are **Owner of the source organization** (not merely Admin/member).
- [ ] You are **at least a member of the destination organization**.
- [ ] Project has **no active GitHub integration connection**.
- [ ] Project has **no project-scoped roles** (Team/Enterprise feature).
- [ ] Project has **no log drains** configured.
- [ ] Destination is not a Free org that would exceed the two-free-project cap (upgrade to Pro first if so).

**If all boxes check:** Dashboard → source project → General Settings → **Transfer Project**. No downtime for paid→paid. Nothing in the app changes - sidesteps the inlining, manual-migration, and re-auth problems entirely. Verify billing moved and **stop here.**

**If ANY box fails** (most commonly region mismatch or not-Owner) - transfer is impossible; run §2 onward. "Different account" is not itself a blocker; region mismatch and the GitHub/log-drain/scoped-role pre-conditions are.

---

## 2. Access & credentials

**Do NOT paste secrets into chat.** Put them in a file outside the repo tree:

```bash
# gitignored, and outside the working tree entirely:
SECRETS=/Users/Leshan/Desktop/.migration-secrets.env
cd /Users/Leshan/Desktop/Projects/hiddengem-ai-platform
printf '\n.migration-secrets.env\n' >> .gitignore
git check-ignore -v "$SECRETS" 2>/dev/null || echo "note: file is outside repo, not tracked"
```

Populate (values from each project's Dashboard → Settings → Database → Connection string **[Session/direct, port 5432 - NOT the pooler]**, and Settings → API). Capture source keys too, so rollback is possible:

```bash
# SOURCE (ahpzvyhrnvzetpygujws) - pre-flight + dump + rollback
SRC_DB_URL="postgresql://postgres:<SRC_DB_PASSWORD>@db.ahpzvyhrnvzetpygujws.supabase.co:5432/postgres"
SRC_PROJECT_REF="ahpzvyhrnvzetpygujws"
SRC_ANON_KEY="<ORIGINAL_SRC_ANON_KEY>"          # for rollback
SRC_SERVICE_ROLE_KEY="<ORIGINAL_SRC_SERVICE_ROLE_KEY>"  # for rollback

# DESTINATION - filled after §4.1
DST_DB_URL="postgresql://postgres:<DST_DB_PASSWORD>@db.<DST_REF>.supabase.co:5432/postgres"
DST_PROJECT_REF="<DST_REF>"
DST_SUPABASE_URL="https://<DST_REF>.supabase.co"
DST_ANON_KEY="<DST_ANON_OR_PUBLISHABLE_KEY>"
DST_SERVICE_ROLE_KEY="<DST_SERVICE_ROLE_OR_SECRET_KEY>"
```

- DB password must be **percent-encoded** in the URL if it contains `@ : / ? #` etc.
- The **direct** connection (port 5432) is required; the transaction pooler (6543) does not support the session-level statements a restore needs.
- **Do NOT rotate any non-Supabase secret during this migration.** `PMS_ENCRYPTION_KEY` and the GHL/Meta/Google app secrets stay identical on the same Netlify site - `pms_connections`/`ghl_connections`/`meta_connections`/`google_drive_connections` tokens are AES-256-GCM ciphertext keyed by `PMS_ENCRYPTION_KEY` (`src/lib/crypto/credentials.ts`). The dump carries ciphertext verbatim; rotating the key silently bricks every stored token.
- **Rotate the SOURCE DB password only after** you're sure you won't roll back. `rm "$SECRETS"` when the whole migration is done and verified.

---

## 3. Pre-flight verification (read-only against LIVE source)

```bash
set -a; source /Users/Leshan/Desktop/.migration-secrets.env; set +a

# 3.1 Postgres version + DB size (region comes from §1, NOT from SQL)
psql "$SRC_DB_URL" -c "SELECT version();"
psql "$SRC_DB_URL" -c "SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size;"

# 3.2 Extensions actually enabled (watch for pg_cron, pg_net, pgsodium, vault, postgis beyond 'vector')
psql "$SRC_DB_URL" -c "SELECT extname, extversion, n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY 1;"

# 3.3 pg_cron jobs (expected NONE)
psql "$SRC_DB_URL" -c "SELECT to_regclass('cron.job') IS NOT NULL AS has_cron;"
psql "$SRC_DB_URL" -c "SELECT jobname, schedule, command FROM cron.job;" 2>/dev/null || echo "no cron.job (expected)"

# 3.4 Database Webhooks + deployed Edge Functions (draft §6 promised to recreate these but never enumerated them)
psql "$SRC_DB_URL" -c "SELECT * FROM supabase_functions.hooks;" 2>/dev/null || echo "no supabase_functions.hooks (expected)"
supabase functions list --project-ref "$SRC_PROJECT_REF" 2>/dev/null || echo "no edge functions (expected)"

# 3.5 Storage buckets + object count
psql "$SRC_DB_URL" -c "SELECT id, name, public FROM storage.buckets;"
psql "$SRC_DB_URL" -c "SELECT count(*) AS storage_objects FROM storage.objects;"

# 3.6 Auth counts - the acceptance numbers for §8 (record all three)
psql "$SRC_DB_URL" -c "SELECT count(*) AS auth_users FROM auth.users;"
psql "$SRC_DB_URL" -c "SELECT count(*) AS auth_identities FROM auth.identities;"
psql "$SRC_DB_URL" -c "SELECT count(*) AS mfa_factors FROM auth.mfa_factors;"
psql "$SRC_DB_URL" -c "SELECT count(*) AS sessions FROM auth.sessions;"
psql "$SRC_DB_URL" -c "SELECT count(*) AS refresh_tokens FROM auth.refresh_tokens;"

# 3.7 Auth extras that migrate as DATA but whose project-level enablement does NOT (SSO/SAML)
psql "$SRC_DB_URL" -c "SELECT id, resource_id FROM auth.sso_providers;" 2>/dev/null || echo "no SSO providers"
psql "$SRC_DB_URL" -c "SELECT count(*) FROM auth.saml_providers;" 2>/dev/null || echo "no SAML"

# 3.8 Custom LOGIN roles (passwords are NOT dumped)
psql "$SRC_DB_URL" -c "SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT IN ('postgres','anon','authenticated','service_role','supabase_admin','supabase_auth_admin','supabase_storage_admin','authenticator','dashboard_user','supabase_read_only_user','supabase_replication_admin','pgbouncer') ORDER BY 1;"

# 3.9 Roles REFERENCED by policies or grants (a NOLOGIN role here aborts schema restore if missing from roles.sql)
psql "$SRC_DB_URL" -c "SELECT DISTINCT r.rolname FROM pg_policy p, LATERAL unnest(p.polroles) pr JOIN pg_roles r ON r.oid=pr ORDER BY 1;"
psql "$SRC_DB_URL" -c "SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema IN ('public','auth','storage') ORDER BY 1;"

# 3.10 Sequences anywhere OUTSIDE auth/storage (drift tables ads_roi / client_performance_metrics were created out-of-band; their DDL is unknown - do NOT assume UUID-only from the migration files)
psql "$SRC_DB_URL" -c "SELECT sequence_schema, sequence_name FROM information_schema.sequences WHERE sequence_schema NOT IN ('auth','storage') ORDER BY 1,2;"

# 3.11 Drift tables must exist post-restore
psql "$SRC_DB_URL" -c "SELECT to_regclass('public.ads_roi') AS ads_roi, to_regclass('public.client_performance_metrics') AS client_perf;"

# 3.12 Per-schema table + row snapshot (diffed against destination in §8)
psql "$SRC_DB_URL" -c "SELECT schemaname, count(*) AS tables FROM pg_tables WHERE schemaname IN ('public','auth','storage') GROUP BY 1 ORDER BY 1;"
psql "$SRC_DB_URL" -c "SELECT relname, n_live_tup FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY n_live_tup DESC;"

# 3.13 Non-app DB consumers - enumerate anything connecting to source outside the Next.js app
psql "$SRC_DB_URL" -c "SELECT usename, application_name, client_addr, count(*) FROM pg_stat_activity WHERE datname=current_database() GROUP BY 1,2,3 ORDER BY 4 DESC;"
```

**Decision gates from this output:**
- 3.2 shows anything beyond `vector` → enable it on destination in §4.1.
- 3.3 has cron rows / 3.4 has hooks or edge functions → recreate them on destination in §6; they are NOT in the SQL dump.
- 3.5 shows buckets with objects → run the storage copy sub-procedure (§4.6). Storage **files** and `storage.objects` rows do not ride the DB dump.
- 3.7 shows SSO/SAML → re-enable in §6 (data migrates, enablement does not).
- 3.8 returns custom login roles → reset their passwords post-restore (§5.4).
- 3.9 returns any non-built-in role → it MUST appear in `roles.sql` or the schema restore aborts under `--single-transaction`. Cross-check after §5.2.
- 3.10 returns any sequence → treat those tables as sequence-backed; verify `setval` post-restore (§5.4).
- 3.13 shows clients that are not your app/Netlify (BI/Metabase/Looker, ETL, a personal psql, external services) → each needs a cutover action (new URL / new role password / re-point) or it silently breaks after the source is paused. Add to §6 and §8 checks.

Record: 3.6 auth counts, 3.10 sequences, 3.12 row counts - these are the §8 acceptance numbers.

---

## 4. Build & fully configure the destination (BEFORE any freeze)

Everything in §4 happens while the source is still live and serving. Nothing here touches production traffic.

### 4.0 Local tooling (I run)

```bash
brew install postgresql@17
export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"
psql --version   # must report 17.x

# Pin the CLI version - data-dump schema-inclusion behavior is version-dependent
supabase --version || brew install supabase/tap/supabase
supabase --version   # RECORD this exact version; use the same one throughout
docker info >/dev/null 2>&1 || echo "START Docker Desktop - supabase db dump needs it"
```

> Use `supabase db dump`, not raw `pg_dump`, for schema/roles/data - the CLI filters Supabase internals and reserved roles and adds idempotent clauses. Raw `pg_dump` is used only as the narrow `auth`-only fallback in §5.3.

### 4.1 Create the destination project - **YOU (dashboard)**

1. Destination org → **New Project**. Set a strong DB password.
2. Copy ref / URL / DB connection string / API keys into the secrets file (`DST_*`).
3. **Decide the destination key scheme now** (this is a fresh project - you choose):
   - **New `sb_publishable_…` / `sb_secret_…` keys (recommended for a clean project):** you do NOT need to keep a legacy HS256 signing key. Put these in `DST_ANON_KEY`/`DST_SERVICE_ROLE_KEY`.
   - **Legacy anon/service_role JWT keys:** then, and only then, retain a legacy HS256 signing key (mirrors the source posture). The `service_role`-bypass and RLS role claims the app relies on must match whichever scheme you embed. Do not mix schemes.
4. Enable extensions: Dashboard → Database → Extensions → **`vector`** (pgvector), plus anything else 3.2 showed live. Managed `auth`/`storage`/`extensions` schemas and the `anon`/`authenticated`/`service_role` roles ship with every new project, so FKs to `auth.users`, `auth.uid()`, and role-targeted policies resolve.

### 4.2 Configure destination AUTH fully - **YOU (dashboard)** - this MUST be done before cutover

A DB dump carries `auth.users`, password hashes, `auth.identities`, `auth.mfa_factors`, `auth.sessions`, `auth.refresh_tokens`. It carries **none** of the project-level config below. A fresh project ships with Site URL `http://localhost:3000`, an empty redirect allow-list, and no OAuth providers - so if this is skipped, OAuth-only users are 100% locked out and all auth email points at localhost the moment you cut over.

- **Signing keys:** set the posture consistent with the §4.1 key-scheme decision. (If you deliberately kept legacy JWT keys, retain the legacy HS256 key while they're in use.) JWKS discovery is per-project (`https://<DST_REF>.supabase.co/auth/v1/.well-known/jwks.json`); the SDK fetches it automatically - no hardcoded JWKS URL in code.
- **URL Configuration:** set **Site URL** and the **Redirect allow-list** to the production app domain (+ preview domains). The app uses `getPublicOrigin()` for `redirectTo`, but the allow-list lives in the project; a mismatch rejects Google/email callbacks. `supabase/config.toml` only holds local `127.0.0.1` values.
- **OAuth providers:** re-enter every provider's **client ID + secret**. In each provider's own console (Google, etc.), **ADD** `https://<DST_REF>.supabase.co/auth/v1/callback` to the Authorized-redirect-URI list - **do not remove the source callback.** Most IdPs allow multiple URIs; keeping both means rollback (§7) still authenticates against the revived source. The same client ID/secret can serve both Supabase projects.
- **Custom SMTP - blocking pre-cutover item.** A new project's built-in sender is aggressively rate-limited (a few emails/hour, sometimes org-members-only), which will strand the post-cutover login/reset wave. Configure real SMTP and send one live test reset email that arrives before you proceed.
- **Email templates:** re-author confirm/reset/magic-link/invite.
- **MFA:** enrolled factors migrate as data, but enablement/enforcement must be re-set.
- **Session controls:** JWT/access-token expiry, inactivity timeout, single-session-per-user.
- **Auth Hooks, CAPTCHA / Attack Protection / leaked-password protection, SSO/SAML:** the DB functions/rows migrate but project-level enablement does not. Re-enable anything 3.4/3.7 flagged (none expected today).

### 4.3 Restore-target hygiene

Do **not** run `ALTER DEFAULT PRIVILEGES` as a pre-step. pg_dump restores each table's explicit ACLs (the `00052`/`00060` REVOKEs are non-default, so they are emitted per-table); `ALTER DEFAULT PRIVILEGES` only affects *future* objects and would not protect the restored tables. The dump reproduces the deny-by-default posture on its own; §8 confirms it.

### 4.4 Pre-cutover preview test - **hard gate before the window**

Deploy a **preview** build (not production) pointed at `DST_*`, or run the app locally against `DST_*`, and prove the restored+configured destination actually authenticates:

- [ ] A real **Google (OAuth) login** round-trips against the destination.
- [ ] A real **email magic-link / password-reset** round-trips (proves SMTP + allow-list + templates).

If either fails, fix §4.2 before opening the maintenance window. (The DB is restored at §5.2, so on a strict reading run this test right after §5.2 against a preview; if you prefer, restore into the destination first at rehearsal, run this test, then TRUNCATE/recreate per §5.1 before the real window.)

### 4.5 Deploy the write kill-switch - **YOU, as its own deploy before the window**

There is **no maintenance mode in the codebase** (confirmed: nothing in `middleware.ts` or `app/`). Interactive logged-in users can write via server actions/API routes through the OLD bundle right up until the §6 rebuild. You need a real write-block. Pick one and have it ready BEFORE the window:

- **(a) Middleware kill-switch (graceful):** add an env-var-gated read-only/maintenance check in `middleware.ts` that returns 503 for writes and short-circuits the write API routes and the inbound webhook routes (Meta CAPI `00029`, GHL push `00063`, PMS/generic `00009`). This itself requires a deploy, so ship it as a separate deploy in advance and flip it via env at window start.
- **(b) DB-level revoke (blunt, breaks the app):** `psql "$SRC_DB_URL" -c "REVOKE INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public FROM authenticated, anon, service_role;"` - pair with an announced outage; it errors the running app rather than degrading gracefully.

### 4.6 Storage copy sub-procedure - only if 3.5 showed buckets with objects (not expected)

The DB dump does not carry storage files or `storage.objects` rows.
```bash
# Files: S3-compatible sync or CLI copy, per bucket
supabase storage cp --recursive "ss://<bucket>" "ss://<bucket>" \
  --experimental --linked   # after linking each project, or use the S3 endpoints from Settings → Storage
# Object metadata rows: dump/restore the storage schema data explicitly
pg_dump "$SRC_DB_URL" --data-only --schema=storage -Fp -f storage_data.sql
psql "$DST_DB_URL" -v ON_ERROR_STOP=1 -f storage_data.sql
```
Verify destination `storage.objects` count equals 3.5.

---

## 5. Maintenance window - freeze, then the ONE authoritative dump & restore

> **The dump is taken AFTER the freeze. There is no earlier dump and no delta.** If you took a rehearsal dump earlier, the destination must be wiped first (§5.2) so the real load goes into a clean DB - a second data load into a non-empty destination will hit PK/unique conflicts (`00013` pms unique-tenant, `00028` ghl contact unique, `00055` ops sessions unique) and abort.

Estimate the window from 3.1 DB size. Announce downtime to operators **and** notify end users they may need to re-authenticate afterward.

### 5.1 Freeze EVERY writer

1. **Crons - disable every scheduled function, derived from `netlify.toml` (not from memory):**
   ```bash
   grep -n 'schedule' /Users/Leshan/Desktop/Projects/hiddengem-ai-platform/netlify.toml
   ```
   Toggle **all** of them **OFF in the Netlify UI** (UI toggle, not `netlify.toml` edits - a toml edit is itself a deploy, doubling the rebuilds and re-hitting the cache trap). The set includes at least:
   `pms-sync, ghl-sync, ghl-reservations-sync, meta-sync, meta-capi-sync, ads-roi-sync, sheet-sync, email-sync, performance-sync, roi-generate, meta-security-monitor (0 * * * *), ops-scheduled (0 * * * *)`.
   `pms-sync-bg` is fed by `pms-sync` and is contained once its parent is off.
   Verify the count you toggled equals the `grep` count.
2. **Inbound webhooks + interactive writes:** activate the §4.5 kill-switch. Confirm the webhook routes (Meta CAPI, GHL push, PMS/generic) and interactive write paths return 503.
3. **Confirm quiescent** - no writer is landing rows. Watch the hottest tables hold steady for a few minutes:
   ```bash
   for i in 1 2 3; do
     psql "$SRC_DB_URL" -c "SELECT max(updated_at) FROM public.pms_bookings;
       SELECT max(created_at) FROM public.pms_bookings;"
     psql "$SRC_DB_URL" -c "SELECT max(updated_at) FROM public.ghl_contacts;" 2>/dev/null
     psql "$SRC_DB_URL" -c "SELECT max(updated_at) FROM public.meta_insights;" 2>/dev/null
     sleep 60
   done
   ```
   The max timestamps must not advance. Re-run 3.6 and 3.12 and note the frozen numbers.

### 5.2 Dump from source (after freeze)

```bash
set -a; source /Users/Leshan/Desktop/.migration-secrets.env; set +a
mkdir -p /private/tmp/claude-502/-Users-Leshan-Desktop-Projects-hiddengem-ai-platform/6a394157-f9a9-4aa2-bb23-8e9e6045b701/scratchpad/migration
cd /private/tmp/claude-502/-Users-Leshan-Desktop-Projects-hiddengem-ai-platform/6a394157-f9a9-4aa2-bb23-8e9e6045b701/scratchpad/migration

# 1) Roles (definitions, NOT passwords)
supabase db dump --db-url "$SRC_DB_URL" -f roles.sql --role-only

# 2) Schema (managed auth/storage/extension-owned DDL intentionally excluded by the CLI)
supabase db dump --db-url "$SRC_DB_URL" -f schema.sql

# 3) Data - the ONLY dump carrying auth.users/identities/mfa_factors/sessions/refresh_tokens.
#    (No bogus -x flags - the draft's storage.buckets_vectors/vector_indexes do not exist and
#     -x is pg_dump --no-privileges, which takes no argument.)
supabase db dump --db-url "$SRC_DB_URL" -f data.sql --use-copy --data-only
```

**Cross-check §3.9 roles now:** every role returned by 3.9 must appear in `roles.sql`, else the §5.3 schema restore aborts on `role "x" does not exist`:
```bash
grep -E 'CREATE ROLE|CREATE USER' roles.sql
```

**HARD STOP - verify auth rows are in `data.sql` BEFORE touching the destination:**
```bash
for t in users identities mfa_factors sessions refresh_tokens; do
  c=$(awk -v tbl="\"auth\".\"$t\"" '
    $0 ~ "^COPY .*"tbl" " {f=1; next}
    f && /^\\\.$/ {f=0}
    f {c++}
    END{print c+0}' data.sql)
  echo "auth.$t rows in data.sql: $c"
done
```
Each count must equal its §3.6 number (allow for the writes you may deliberately drop - sessions/refresh_tokens per §5.4). **If `auth.users` or `auth.identities` is 0, abort** - the pinned CLI excluded the auth schema from the data dump. Fall back to an explicit auth-data dump and load it alongside:
```bash
pg_dump "$SRC_DB_URL" --data-only --schema=auth --enable-row-security=off -Fp -f auth_data.sql
```

**Column-parity check (guards GoTrue version skew - a missing column aborts the `COPY`):**
```bash
for t in users identities mfa_factors; do
  psql "$SRC_DB_URL" -Atc "SELECT string_agg(column_name,',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema='auth' AND table_name='$t';" > src_$t.cols
  psql "$DST_DB_URL" -Atc "SELECT string_agg(column_name,',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema='auth' AND table_name='$t';" > dst_$t.cols
  diff src_$t.cols dst_$t.cols && echo "auth.$t columns match" || echo "MISMATCH auth.$t - reconcile GoTrue version before restore"
done
```

### 5.3 Restore into a CLEAN destination

If a rehearsal dump was ever loaded, wipe first:
```bash
psql "$DST_DB_URL" -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
# (or recreate the project). Re-enable 'vector' + any 3.2 extras after a DROP.
```

Single atomic restore:
```bash
set -a; source /Users/Leshan/Desktop/.migration-secrets.env; set +a
psql \
  --single-transaction \
  --variable ON_ERROR_STOP=1 \
  --file roles.sql \
  --file schema.sql \
  --command 'SET session_replication_role = replica' \
  --file data.sql \
  --dbname "$DST_DB_URL"
# If the auth fallback was needed:
# psql "$DST_DB_URL" -v ON_ERROR_STOP=1 -c 'SET session_replication_role=replica' -f auth_data.sql
```

- **Order is load-bearing:** roles → schema → `session_replication_role=replica` → data. `replica` disables user triggers during the load so FK ordering holds and audit/`updated_at` triggers don't fire. (It has nothing to do with encryption - token encryption is app-layer, not a DB trigger.)
- `--single-transaction` + `ON_ERROR_STOP=1` make the restore atomic: first error rolls everything back, leaving a clean DB to retry.

### 5.4 Post-restore DB fixups

```bash
# Custom login roles from 3.8 - reset each password
psql "$DST_DB_URL" -c "ALTER USER \"<role>\" WITH PASSWORD '<new-password>';"

# Sequences from 3.10 (drift tables) - align each to its table's max, if any existed
psql "$DST_DB_URL" -c "SELECT setval('<seq>', (SELECT COALESCE(MAX(<col>),1) FROM <table>));"

# Session intent - DECIDE explicitly:
#  Refresh tokens migrated in data.sql, so sessions survive a signing-key change
#  (supabase-js refreshes via DB lookup, not signature). If you want the clean-key
#  forced-logout posture, TRUNCATE them now; otherwise leave them and drop any
#  "forced re-login is unavoidable" language from operator comms.
psql "$DST_DB_URL" -c "TRUNCATE auth.sessions, auth.refresh_tokens;"   # if forced logout desired
```

> **Why dump/restore, not migration replay:** replaying the 63 files onto empty fails - early files (`00001/00003/00008/00010`) use bare `CREATE TABLE`/`CREATE POLICY` with no `IF NOT EXISTS`, and the whole depends on the out-of-band `ads_roi`/`client_performance_metrics` drift and the `00060` drop-and-replace of `tenant_isolation`. A dump of the live DB captures final state directly.

---

## 6. Cutover - the traffic flip

> Point of no return. After the rebuild completes, production reads/writes the destination. Everything in §4.2 (destination Auth) and §4.4 (preview auth test) must already be green.

1. **Swap local `.env`** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` → `DST_*`). Keep the originals for rollback.
2. **Edit the 4 hardcoded-URL scripts** (they bypass env and would hit the OLD project):
   - `scripts/check-guesty-status.mjs:4`
   - `scripts/check-pms-data.mjs:6`
   - `scripts/reset-and-test-guesty.mjs:4`
   - `scripts/test-guesty-pull.mjs:7`
   Replace `https://ahpzvyhrnvzetpygujws.supabase.co` with the destination URL (better: read `process.env.NEXT_PUBLIC_SUPABASE_URL`). Confirm repo is clean:
   ```bash
   grep -rn "ahpzvyhrnvzetpygujws" /Users/Leshan/Desktop/Projects/hiddengem-ai-platform \
     --include=*.mjs --include=*.ts --include=*.tsx --include=*.toml --include=.env
   ```
   (This proves only the **repo** is clean - see §7.6 for the served-artifact check.)
3. **Set Netlify env** (YOU, or me if `netlify` CLI is authed):
   ```bash
   netlify env:set NEXT_PUBLIC_SUPABASE_URL      "$DST_SUPABASE_URL"
   netlify env:set NEXT_PUBLIC_SUPABASE_ANON_KEY "$DST_ANON_KEY"
   netlify env:set SUPABASE_SERVICE_ROLE_KEY     "$DST_SERVICE_ROLE_KEY"
   ```
4. **REBUILD with cache cleared - mandatory, and this is the ONLY sanctioned method.** `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` are inlined at build time. A push-triggered or plain `netlify deploy --build` deploy can reuse `.next/cache` and re-serve the OLD URL/anon key from unchanged Supabase-client modules even after `netlify env:set` succeeds. Use **"Clear cache and deploy"** in the Netlify UI (or `netlify deploy --build --prod` immediately after clearing the cache). `SUPABASE_SERVICE_ROLE_KEY` is server-runtime only, so it needs the env change but not the inlining - the cache-clear is still required for the two `NEXT_PUBLIC_*` vars.
5. **Recreate anything the dump didn't carry** (only if 3.3/3.4/3.7 flagged them): pg_cron jobs, Database Webhooks, Edge Functions, SSO/SAML enablement. Re-point any non-app consumer from 3.13 to the destination URL / new role password.
6. **Do NOT un-freeze yet** - §7 must pass first.

---

## 7. Post-cutover verification

```bash
set -a; source /Users/Leshan/Desktop/.migration-secrets.env; set +a

# 7.1 Auth landed - must EQUAL §3.6 (sessions/refresh_tokens may be 0 if you truncated in §5.4)
psql "$DST_DB_URL" -c "SELECT count(*) AS auth_users FROM auth.users;"
psql "$DST_DB_URL" -c "SELECT count(*) AS auth_identities FROM auth.identities;"
psql "$DST_DB_URL" -c "SELECT count(*) AS mfa_factors FROM auth.mfa_factors;"   # do NOT skip - a silent MFA regression locks out or disables factors

# 7.2 Drift tables present
psql "$DST_DB_URL" -c "SELECT to_regclass('public.ads_roi') AS ads_roi, to_regclass('public.client_performance_metrics') AS client_perf;"

# 7.3 Key business tables present + populated
psql "$DST_DB_URL" -c "SELECT to_regclass('public.pms_bookings'), to_regclass('public.pms_connections'), to_regclass('public.tenants');"
psql "$DST_DB_URL" -c "SELECT count(*) FROM public.pms_bookings; SELECT count(*) FROM public.ads_roi;"

# 7.4 Full public row-count diff vs §3.12
psql "$DST_DB_URL" -c "SELECT relname, n_live_tup FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY n_live_tup DESC;"

# 7.5 SECURITY DEFINER helpers restored
psql "$DST_DB_URL" -c "SELECT proname, prosecdef FROM pg_proc WHERE proname IN ('accessible_tenant_ids','resolve_api_key','get_occupancy_rate','upsert_pms_derived_metrics','match_knowledge_chunks') ORDER BY 1;"

# 7.6 RLS lockdown intact on credential tables (00060 deny-all)
psql "$DST_DB_URL" -c "SELECT tablename, policyname FROM pg_policies WHERE tablename IN ('pms_connections','meta_connections','google_drive_connections') ORDER BY 1,2;"

# 7.7 vector extension usable
psql "$DST_DB_URL" -c "SELECT extname FROM pg_extension WHERE extname='vector';"
```

**Served-artifact check (the only test that catches the inlining/cache trap end-to-end):**
```bash
# Old ref and old anon key must both be ABSENT from the deployed bundle
curl -s "https://<APP_DOMAIN>/" | grep -c "ahpzvyhrnvzetpygujws"        # expect 0
# Sweep the served JS chunks too (or hit a debug route that echoes NEXT_PUBLIC_SUPABASE_URL)
curl -s "https://<APP_DOMAIN>/" \
  | grep -oE '/_next/static/chunks/[^" ]+\.js' | sort -u \
  | while read -r p; do curl -s "https://<APP_DOMAIN>$p"; done \
  | grep -c "ahpzvyhrnvzetpygujws"                                       # expect 0
```

**App-level (manual):**
- [ ] Load production → forced to log in **only if you truncated sessions in §5.4**; log in with an existing user's **old password** → succeeds (password hashes migrated).
- [ ] A dashboard route renders (middleware verifies sessions against the new JWKS).
- [ ] A service-role read shows rows (new `SUPABASE_SERVICE_ROLE_KEY` bypasses RLS).
- [ ] `api/mcp/ghl/[tenantId]` responds (service-role direct).
- [ ] **Google OAuth login** succeeds end-to-end (proves §4.2 provider + ADDED callback + allow-list).
- [ ] An **email magic-link/reset** arrives and completes (proves custom SMTP, not the throttled built-in sender).
- [ ] A stored PMS/OAuth token still **decrypts and calls out** (proves `PMS_ENCRYPTION_KEY` untouched).
- [ ] No unexpected client from 3.13 is still hitting the source: re-run 3.13 against `SRC_DB_URL`.

### Un-freeze (only after all of the above pass)

Re-enable the cron schedules in the **Netlify UI** and flip off the §4.5 kill-switch / restore write grants. Observe one full cron cycle writing to the destination before decommissioning source.

---

## 8. Rollback plan

The source is untouched by the read-only dump and stays intact until you delete it - **do not pause or delete source until §7 passes and you've observed a full cron cycle.** If §7 fails:

1. **Revert Netlify env** to source values, then **"Clear cache and deploy"** (same cache trap applies - a plain rebuild can keep serving the destination URL). Rollback therefore costs another rebuild-length outage; the real safety is the §7 gate before un-freezing, not this rollback.
   ```bash
   netlify env:set NEXT_PUBLIC_SUPABASE_URL      "https://ahpzvyhrnvzetpygujws.supabase.co"
   netlify env:set NEXT_PUBLIC_SUPABASE_ANON_KEY "$SRC_ANON_KEY"
   netlify env:set SUPABASE_SERVICE_ROLE_KEY     "$SRC_SERVICE_ROLE_KEY"
   ```
2. **Revert local `.env` and the 4 scripts:** `git checkout -- scripts/check-guesty-status.mjs scripts/check-pms-data.mjs scripts/reset-and-test-guesty.mjs scripts/test-guesty-pull.mjs` (and restore your saved `.env` - it's gitignored).
3. **OAuth keeps working on the revived source** because §4.2 ADDED the destination callback without removing the source one. No provider-console change needed to roll back.
4. **Re-enable source-writing crons** (frozen in §5.1) and flip off the kill-switch.
5. **Stranded-write caveat:** the only data at risk is writes attempted during the frozen window (all blocked by §5.1, so ideally none). If you un-froze and took destination writes before discovering the failure, those destination-only rows do NOT exist on source - reconcile by hand before rolling back. This is why §7 must pass **before** un-freezing.

---

## 9. Division of labor

**Only YOU (dashboards / account-level):**
- §1 region confirmation + transfer decision/execution.
- §4.1 create project + enable extensions + choose key scheme.
- §4.2 all destination Auth config (signing keys, Site URL, allow-list, OAuth providers + ADD callbacks in provider consoles, SMTP, templates, MFA, session controls, Auth Hooks/CAPTCHA/SSO).
- §4.4 preview auth test sign-off.
- §4.5 deploy the write kill-switch (its own pre-window deploy).
- §5.1 toggle crons + kill-switch in Netlify UI.
- §6.3-6.4 `netlify env:set` + Clear-cache-and-deploy (or I run if `netlify` CLI is authed).
- Provide §2 secrets; rotate source DB password afterward.

**I execute (given connection strings/keys):**
- All §3 read-only pre-flight (incl. the 3.9/3.10/3.13 gates).
- §4.0 tooling; §4.6 storage copy if needed.
- §5.2 dumps + the in-file auth-row hard-stop + column-parity check; §5.3 restore; §5.4 fixups.
- §6.1-6.2 `.env` edit + script edits + repo grep.
- All §7 psql + served-artifact checks; assemble the acceptance report.
- §8 file/env reverts (Netlify reverts if CLI authed).

---

### One-line recommendation
If the destination org is **same-region** (confirmed in §1) and you hold the org roles with no GitHub-integration/log-drains/scoped-roles → **do the §1 transfer** and skip everything else. Otherwise the migrate path's non-negotiables are: **freeze every writer before the single authoritative dump; verify `auth.users`/`identities`/`mfa_factors` counts inside `data.sql` before the destructive restore; fully configure and preview-test destination Auth before the traffic flip; and "Clear cache and deploy" (never a plain rebuild) with a served-artifact grep to prove the old inlined URL is gone.**