# Database Recovery

The application database can be recreated from this repository even if the original Supabase project is deleted.

## What Is Preserved

| File | Purpose |
| --- | --- |
| `migrations/0001_initial_schema.sql` | Seven tables, primary/foreign keys, check constraints, defaults, indexes, and row level security |
| `migrations/20261201215804_scoped_conversation_turns.sql` | Visitor ownership and an atomic, retry-safe turn write |
| `migrations/20261202052811_policy_vector_search.sql` | Versioned policy vectors and a service-only cosine search function |
| `seed.sql` | 15 synthetic customers, 15 orders, and 16 order items for the demo scenarios |
| `verify.sql` | Checks the schema, RLS, seeded examples, and writes/reads a sample conversation, message, decision, and trace inside a rolled-back transaction |
| `../lib/db/repositories.ts` | Application database queries and mappings, plus the in-memory implementation |
| `../lib/db/types.ts` | Application data types |
| `../lib/fixtures/scenarios.ts` | In-memory CRM data and demo scenarios |
| `../lib/policy/` | Written refund policy, evaluator, and response renderer; these live in code rather than database tables |
| `../.env.example` | Environment variable template without credentials |

The migration enables RLS on every application table. There are no browser access policies: the server uses `SUPABASE_SERVICE_ROLE_KEY` to access the database.

## Before Shutting Down Supabase

The seed recreates demo data. It does **not** preserve existing conversations, messages, refund decisions, traces, or changes made directly to the hosted database.

To retain those records, export the database while the project is reachable. Install PostgreSQL client tools with a `pg_dump` major version equal to or newer than the source database, then set `PGHOST`, `PGPORT`, `PGUSER`, and `PGDATABASE` from the project's Connect panel. Use the direct connection or session pooler, and store the database password in `~/.pgpass` with mode `0600`. The database password is different from the Supabase API keys.

```bash
mkdir -p supabase/backups
PGSSLMODE=require pg_dump \
  --schema=public \
  --data-only \
  --no-owner \
  --no-privileges \
  --format=custom \
  --file="supabase/backups/loopp-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

This captures the rows in `public` in one consistent database snapshot and orders table data for foreign key dependencies. The schema is preserved in the migration. If you made hosted-only schema changes, also export the schema and save the missing changes as migrations before shutting down:

```bash
PGSSLMODE=require pg_dump \
  --schema=public \
  --schema-only \
  --no-owner \
  --no-privileges \
  --file=supabase/backups/archived-schema.sql
```

The data archive covers the application’s tables; it does not export Supabase Auth users, Storage files, project settings, API keys, or hosted logs. The current application does not depend on Auth or Storage.

Backups are ignored by Git because they can contain message content and trace data. Keep a separate private copy outside this checkout. Check the archive with `pg_restore --list <backup.dump>` and test restoring it to a fresh database before relying on it.

For Supabase's broader project backup procedure, see the [official backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

## Recreate the Demo in a New Supabase Project

1. Create a new Supabase project.
2. In its SQL Editor, apply the migrations in filename order, then run `seed.sql`.
3. Run `verify.sql`. Successful output includes `Database verification passed`; its sample writes, including a failed turn and a replay, are rolled back.
4. Copy `.env.example` to `.env.local` if the local file does not exist. Set the **new** project's URL and server service-role key. Set `OPENAI_API_KEY` and `OPENAI_MODEL` for LLM-driven tool selection.
5. Run `npm ci`, `npm run db:index-policy`, and then `npm run dev`. Update the same environment variables in Vercel if redeploying.

Alternatively, after configuring the PostgreSQL connection variables above, run these commands from the app directory against the **new, empty** project:

```bash
PGSSLMODE=require npm run db:setup
PGSSLMODE=require npm run db:verify
```

`db:setup` applies the saved schema and seed in one transaction and stops on SQL errors. Use the setup command for a fresh demo database; the seed upserts its synthetic IDs and can overwrite corresponding records in an existing database.

Configure the app environment for the new project and run `npm run db:index-policy` before deploying. After deployment, run `npm run smoke:chat -- https://your-app.vercel.app`. It sends two synthetic turns over HTTP and checks that the second uses the order from the first. It leaves the synthetic test conversation in storage.

## Restore Existing History from an Archive

For a data archive created above, create the tables from the saved migrations in a fresh Supabase project, then restore the archive's rows. Skip the seed so its demo IDs do not conflict with archived records:

```bash
PGSSLMODE=require psql -X \
  --set=ON_ERROR_STOP=1 \
  --single-transaction \
  --file=supabase/migrations/0001_initial_schema.sql \
  --file=supabase/migrations/20261201215804_scoped_conversation_turns.sql \
  --file=supabase/migrations/20261202052811_policy_vector_search.sql

PGSSLMODE=require pg_restore \
  --data-only \
  --single-transaction \
  --exit-on-error \
  --no-owner \
  --no-privileges \
  --dbname=postgres \
  supabase/backups/<backup.dump>

PGSSLMODE=require npm run db:verify
```

Use the new project's PostgreSQL connection variables. Do not restore over a populated database. This avoids recreating the `public` schema that already exists in a new project. If there were hosted-only schema changes, review `archived-schema.sql` and save/apply the missing changes as migrations before restoring rows. Configure the app's URL and server key for the restored project, then run `npm run db:index-policy` from the revision you will deploy. The indexing command also covers archives created before the policy table existed.

Conversations created before visitor ownership was added remain available in the database for operators. Visitors start new conversations after upgrading. Apply the ownership migration before deploying the new app.

If the old project is no longer reachable and no archive exists, the source files can recreate the demo database, but cannot recover its previous conversation history or hosted-only schema changes.

## Run Without Supabase

Leave these values empty in `.env.local`, then restart the application:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
```

Run `npm ci`, then `npm run dev`. The application uses the synthetic in-memory CRM and still shows decisions and traces. In-memory history disappears when the process restarts. Keep `OPENAI_API_KEY` configured to retain LLM-driven investigation; without it, the app uses its deterministic fallback.

The demo policy evaluator intentionally uses June 10, 2026 as its default evaluation date, matching the fixed seed dates, so reopening the project later does not age every demo order out of the refund window.
