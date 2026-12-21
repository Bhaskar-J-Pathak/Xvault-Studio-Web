# Indexed character chat rollout

This release replaces inline, whole-story preparation on a message request with private durable jobs. A code push alone is not the complete rollout. The current environment has app/provider credentials but no database migration credentials or hosting deployment token; production migration and deployment have not been performed here.

## Release contents

- Migration `0051_character_work_queue.sql` adds private jobs, fenced checkpoints, independent memory publication, transactional message acceptance, dirty-story markers, and recovery scheduling functions.
- `/chat` persists admission and returns HTTP 202; status GETs expose only progress or accepted turns. Pending messages resume when the conversation is reopened.
- Memory is indexed per chapter. Unchanged source-checked chapters can be reused. Current state is selected separately, and specific messages retrieve older approved knowledge beyond that working profile.
- Model facts are native objects in provider-tested arrays of 32 initially and 20 during gap repair. Original evidence is attached from server-issued sentence IDs. Independent access reviews and reply reviews remain.
- Memory preparation checkpoints each successful model response and each completed chapter. A worker can yield at its request deadline and resume from saved results. A ready build survives a failed reply.
- An edit during a build or reply rebases the original pending message onto the latest revision before it can be accepted. No failed or stale reply consumes allowance.
- Optional character-first messages use ready memory and defer when preparation is incomplete. Explicit author messages have priority.
- Memory syncing appears as application status. Typing dots appear for reply generation. Closing the view stops polling, not the saved job.

## Required deployment order

1. Run the complete local/CI checks below. Review all new files, including the previously untracked test scripts and migrations. The GitHub workflow must be configured as a required check in repository settings if release enforcement is desired.
2. In an isolated staging database, apply migrations 0049, 0050, then 0051. For the existing production database where 0049/0050 are already installed, apply **only 0051**. Do not rerun the earlier migrations blindly.
3. Enable Supabase extensions `pg_cron` and `pg_net` in the target project. The setup RPC checks both and refuses to register a nonexistent recovery mechanism.
4. Deploy this application version, including `/api/internal/character-worker`. Keep this cutover controlled: do not announce the feature ready before the recovery scheduler is configured and checked.
5. From a trusted environment with the existing app Supabase variables, run:

   ```sh
   node scripts/configure-character-worker.cjs --url https://xvaultstudio.tech
   ```

   For staging, supply its own HTTPS hostname and its own database credentials. The script first checks the deployed endpoint with a worker-specific token derived from the existing service credential. It then registers one recovery sweep per minute. It does not print or send the service-role key to the HTTP worker. The derived token is stored only in the private worker configuration table. Setup then verifies the service-only `character_worker_status` RPC reports the schema, extensions, configuration and active schedule ready.
6. Confirm the `character-worker-recovery` cron job exists and is active, and that its executions can reach the deployed worker. Confirm work advances after closing the browser and after an interrupted worker lease. The local PostgreSQL tests do not exercise the hosted `pg_net` delivery mechanism.
7. Send and retrieve an actual message through the deployed UI, then check a specific recent event and an older personal fact. Confirm one accepted turn, one allowance charge for a free trial, and zero prose-credit charges. Test reload recovery and an edit while a message is pending before broader rollout.

`CHARACTER_WORKER_CONCURRENCY` optionally sets the maximum number of concurrently leased jobs (default 4, bounded 1–16). Increase only after measuring provider quota, cost, and queue wait. Admission kicks workers immediately; the one-minute scheduler recovers interrupted work and prepares dirty stories. A database queue without the deployed worker and scheduler is not a complete installation.

## Checks

```sh
npm ci
npm run test:characters
npx tsc --noEmit --incremental false
npm install --prefix /tmp/xvault-character-tests --no-package-lock --no-audit --no-fund @electric-sql/pglite@0.6.4
CHARACTER_TEST_TOOLS=/tmp/xvault-character-tests/node_modules npm run test:characters:db
```

The database suite executes migrations 0049–0051 against isolated PostgreSQL-compatible storage. The complete-engine integration suite connects the real queue API, SQL functions, worker, memory/actor verification pipeline, and client polling; it substitutes cookie ownership and the external AI provider. It is not a deployed browser test. Live-provider diagnostics remain separate and use only authorized or original synthetic material. The new repeatable evaluation is:

```sh
npm run test:characters:indexed:live
```

This explicitly opts into provider usage with six original synthetic chapters. It checks older biography, alias-only events, private-scene exclusion, current injury versus an appended flashback, and two independently verified replies. The evaluation passed during implementation; individual live runs do not establish an availability percentile.

## What to monitor

- `character_work_completed` / `character_work_failed`: work kind, stage/error code, elapsed time, checkpoint progress, and release metadata; never manuscript, model output, messages, names, or source quotations.
- Oldest queued job, expired leases, terminal failures, and accepted-turn latency. A long queue can be a capacity issue even when every model call succeeds.
- First-book preparation and incremental preparation separately. Initial indexing is substantial background work, not a claimed instantaneous operation.

## Known boundaries

Personal access and chronology still require semantic model review. Source IDs establish where evidence came from; they are not proof that a character witnessed it. The actor still receives only approved fact text, not raw scenes. Missing retrieved information is uncertainty, not proof the author omitted it.

There is no claim of exhaustive recall or zero hallucinations. Chapter extraction has bounded coverage; gaps can be filled during preparation, and the searchable ledger avoids treating one 100-fact summary as the entire novel. Current-state selection and behavior still need repeated genre/length evaluations.

Workers execute at least once. A crash between a paid provider response and its checkpoint can repeat that external call; fenced result publication and allowance charging remain idempotent.

The legacy inline handler is retained only as a regression-test reference in `scripts/fixtures/character-chat-legacy.ts`. The public route uses the queue. Rolling back to old code does not remove additive queue tables, and does not certify old memory safe. Do not drop migration 0051 while jobs are pending.
