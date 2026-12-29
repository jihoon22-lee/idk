import type { Pool, PoolClient } from 'pg'

/** Serialize only schema changes. No migration drops data or overwrites a newer database. */
const migrations = [
  `CREATE TABLE idk_users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    preferences jsonb NOT NULL DEFAULT '[]',
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE idk_sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES idk_users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX idk_session_expiry ON idk_sessions(expires_at);

  CREATE TABLE idk_auth_attempts (
    bucket text PRIMARY KEY,
    attempts integer NOT NULL,
    expires_at timestamptz NOT NULL
  );

  CREATE TABLE idk_openrouter_authorizations (
    token_hash text PRIMARY KEY REFERENCES idk_sessions ON DELETE CASCADE,
    state_hash text NOT NULL,
    verifier bytea NOT NULL,
    used boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE idk_openrouter_keys (
    user_id uuid PRIMARY KEY REFERENCES idk_users ON DELETE CASCADE,
    encrypted bytea NOT NULL
  );

  CREATE TABLE idk_projects (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES idk_users ON DELETE CASCADE,
    title text NOT NULL,
    state jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(user_id,id)
  );
  CREATE INDEX idk_project_recency ON idk_projects(user_id,updated_at DESC);

  CREATE TABLE idk_uploads (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES idk_users ON DELETE CASCADE,
    backend text NOT NULL,
    name text NOT NULL,
    mime_type text NOT NULL,
    size integer NOT NULL CHECK(size>0),
    sha256 text NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','ready','deleting')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX idk_upload_owner ON idk_uploads(user_id);

  CREATE TABLE idk_daily_jobs (
    user_id uuid NOT NULL REFERENCES idk_users ON DELETE CASCADE,
    day date NOT NULL,
    count integer NOT NULL CHECK(count>=0),
    PRIMARY KEY(user_id,day)
  );

  CREATE TABLE idk_runs (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    user_id uuid NOT NULL,
    exploration_id text,
    idempotency_key text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued'
      CHECK(status IN ('queued','running','succeeded','failed','cancelled','unknown')),
    result jsonb,
    error text,
    logs text[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    cancel_requested boolean NOT NULL DEFAULT false,
    claimed_by uuid,
    lease_until timestamptz,
    started_at timestamptz,
    tokens_reserved bigint,
    cost_reserved numeric,
    seconds_reserved integer NOT NULL,
    FOREIGN KEY (user_id, project_id) REFERENCES idk_projects(user_id,id) ON DELETE CASCADE,
    UNIQUE (user_id,project_id,idempotency_key)
  );
  CREATE INDEX idk_runs_ready ON idk_runs(created_at) WHERE status='queued';
  CREATE INDEX idk_runs_active ON idk_runs(user_id,status) WHERE status IN ('queued','running');
  CREATE INDEX idk_runs_recency ON idk_runs(project_id,created_at DESC);
  CREATE INDEX idk_runs_scope ON idk_runs(project_id,exploration_id);`,
  `CREATE TABLE idk_cloud_usage (
    day date PRIMARY KEY,
    seconds_reserved bigint NOT NULL CHECK(seconds_reserved>0)
  )`,
  "CREATE INDEX idk_runs_ticket ON idk_runs(project_id,(payload->>'ticket'))",
  `ALTER TABLE idk_runs ADD COLUMN overview jsonb;
  CREATE FUNCTION idk_run_overview(p jsonb, r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'payload',jsonb_build_object(
        'ticket',p->'ticket','kind',p->'kind','via',p->'via','location',p->'location',
        'angle',left(p->>'angle',240),'explorationId',p->'explorationId',
        'runId',p->'runId','buildId',p->'buildId','seal',p->'seal','channel',p->'channel'
      ),
      'title', left(r#>>'{artifact,title}',300),
      'summary',left(r#>>'{artifact,summary}',360),
      'result',jsonb_build_object('model',left(r->>'model',250),'usage',r->'usage','published',r->'published')
    ))
  $$;
  CREATE FUNCTION idk_stamp_run() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.overview:=idk_run_overview(NEW.payload,NEW.result);
      RETURN NEW;
    END
  $$;
  CREATE TRIGGER idk_stamp_run BEFORE INSERT OR UPDATE OF payload,result ON idk_runs
  FOR EACH ROW EXECUTE FUNCTION idk_stamp_run();
  CREATE INDEX idk_runs_timeline ON idk_runs(project_id,created_at DESC,id DESC)`,
  `ALTER TABLE idk_projects
      ADD COLUMN starred boolean NOT NULL DEFAULT false,
      ADD COLUMN bucket text NOT NULL DEFAULT 'active' CHECK(bucket IN ('active','archive','trash')),
      ADD COLUMN overview jsonb,
      ADD COLUMN receipt uuid,
      ADD COLUMN receipt_digest text;
   CREATE TABLE idk_checkpoints(
     id uuid PRIMARY KEY,
     user_id uuid NOT NULL,
     project_id uuid NOT NULL,
     revision bigint NOT NULL,
     name text NOT NULL,
     title text NOT NULL,
     kind text NOT NULL CHECK(kind IN ('manual','recovery','automatic')),
     state jsonb NOT NULL,
     rounds integer NOT NULL,
     created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
     FOREIGN KEY (user_id,project_id) REFERENCES idk_projects(user_id,id) ON DELETE CASCADE
   );
   CREATE INDEX idk_checkpoint_project ON idk_checkpoints(user_id,project_id,created_at DESC)`,
  `ALTER TABLE idk_projects ADD COLUMN catalog jsonb;
   CREATE FUNCTION idk_catalog(s jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
     WITH recent AS MATERIALIZED (
       SELECT r.item,r.n FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s->'rounds')='array' THEN s->'rounds' ELSE '[]'::jsonb END)
         WITH ORDINALITY AS r(item,n) ORDER BY r.n DESC LIMIT 150
     ), items AS (
       SELECT r.n,0 AS position, r.item->>'id' AS rid, NULL AS cid,NULL AS ticket,
         left(concat_ws(' · ',left(r.item->>'goal',220),nullif(left(r.item->>'change',200),''),
           left(r.item#>>'{decisions,-1}',180)),620) AS label FROM recent r
       UNION ALL
       SELECT r.n,c.ord, r.item->>'id', c.item->>'id',c.item->>'ticket',
         concat_ws(' · ',left(c.item#>>'{content,title}',180),left(c.item#>>'{content,summary}',200),
           left(c.item->>'notes',180),left(c.item->>'decision',180)) FROM recent r
       CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.item->'candidates')='array' THEN r.item->'candidates' ELSE '[]'::jsonb END)
         WITH ORDINALITY AS c(item,ord) WHERE c.ord<=6
     )
     SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('r',left(rid,100),'c',left(cid,100),
       't',left(ticket,100),'l',label)) ORDER BY n DESC,position),'[]'::jsonb)
     FROM items WHERE rid IS NOT NULL
   $$;
   CREATE FUNCTION idk_index_project() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       NEW.catalog:=idk_catalog(NEW.state);
       RETURN NEW;
     END
   $$;
   CREATE TRIGGER idk_index_project BEFORE INSERT OR UPDATE OF state ON idk_projects
   FOR EACH ROW EXECUTE FUNCTION idk_index_project()`,
  `CREATE INDEX idk_runs_owner_date ON idk_runs(user_id,created_at DESC)`,
  `ALTER TABLE idk_projects ADD COLUMN creation_receipt uuid;
   CREATE UNIQUE INDEX idk_creation_receipt ON idk_projects(user_id,creation_receipt)
     WHERE creation_receipt IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS idk_runners (
    user_id uuid PRIMARY KEY REFERENCES idk_users(id) ON DELETE CASCADE,
    digest text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  UPDATE idk_runs SET overview = idk_run_overview(payload, result) WHERE overview IS NULL;
  UPDATE idk_projects SET catalog = idk_catalog(state) WHERE catalog IS NULL;
  DROP INDEX IF EXISTS idk_runs_recency;
  CREATE INDEX IF NOT EXISTS idk_runs_running_lease ON idk_runs(lease_until) WHERE status='running';
  CREATE INDEX IF NOT EXISTS idk_uploads_reaper ON idk_uploads(backend, created_at) WHERE status IN ('pending','deleting');
  CREATE INDEX IF NOT EXISTS idk_uploads_owner_created ON idk_uploads(user_id, created_at DESC) WHERE status='ready';
  CREATE INDEX IF NOT EXISTS idk_sessions_user ON idk_sessions(user_id);
  CREATE INDEX IF NOT EXISTS idk_auth_attempts_expiry ON idk_auth_attempts(expires_at);
  CREATE INDEX IF NOT EXISTS idk_openrouter_auth_expiry ON idk_openrouter_authorizations(expires_at);
  CREATE INDEX IF NOT EXISTS idk_daily_jobs_day ON idk_daily_jobs(day);`,
  `CREATE TABLE IF NOT EXISTS idk_user_usage (
    user_id uuid PRIMARY KEY REFERENCES idk_users(id) ON DELETE CASCADE,
    projects_bytes bigint NOT NULL DEFAULT 0,
    checkpoints_bytes bigint NOT NULL DEFAULT 0,
    runs_bytes bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  INSERT INTO idk_user_usage (user_id, projects_bytes, checkpoints_bytes, runs_bytes, updated_at)
  SELECT u.id,
    coalesce(p.bytes, 0),
    coalesce(c.bytes, 0),
    coalesce(r.bytes, 0),
    now()
  FROM idk_users u
  LEFT JOIN (
    SELECT user_id,
      sum(pg_column_size(state) + coalesce(pg_column_size(catalog), 0) + coalesce(pg_column_size(overview), 0))::bigint AS bytes
    FROM idk_projects GROUP BY user_id
  ) p ON p.user_id = u.id
  LEFT JOIN (
    SELECT user_id,
      sum(pg_column_size(state))::bigint AS bytes
    FROM idk_checkpoints GROUP BY user_id
  ) c ON c.user_id = u.id
  LEFT JOIN (
    SELECT user_id,
      sum(
        pg_column_size(payload) + coalesce(pg_column_size(overview), 0) +
        CASE WHEN status IN ('queued', 'running') THEN 0
        ELSE coalesce(pg_column_size(result), 0) + pg_column_size(logs) + coalesce(pg_column_size(error), 0) END
      )::bigint AS bytes
    FROM idk_runs GROUP BY user_id
  ) r ON r.user_id = u.id
  ON CONFLICT (user_id) DO UPDATE SET
    projects_bytes = excluded.projects_bytes,
    checkpoints_bytes = excluded.checkpoints_bytes,
    runs_bytes = excluded.runs_bytes,
    updated_at = now();
  ALTER TABLE idk_runs ADD COLUMN IF NOT EXISTS size_bytes integer;
  CREATE OR REPLACE FUNCTION idk_stamp_run() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'INSERT' OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.result IS DISTINCT FROM OLD.result THEN
        NEW.overview := idk_run_overview(NEW.payload, NEW.result);
      END IF;
      NEW.size_bytes := least(
        2147483647,
        octet_length(NEW.payload::text)
        + coalesce(octet_length(NEW.result::text), 0)
        + octet_length(NEW.logs::text)
      )::integer;
      RETURN NEW;
    END
  $$;
  DROP TRIGGER IF EXISTS idk_stamp_run ON idk_runs;
  CREATE TRIGGER idk_stamp_run BEFORE INSERT OR UPDATE OF payload, result, logs ON idk_runs
  FOR EACH ROW EXECUTE FUNCTION idk_stamp_run();
  UPDATE idk_runs SET size_bytes = least(
    2147483647,
    octet_length(payload::text) + coalesce(octet_length(result::text), 0) + octet_length(logs::text)
  )::integer WHERE size_bytes IS NULL;
  DO $$ BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE INDEX IF NOT EXISTS idk_projects_title_trgm ON idk_projects USING gin (lower(title) gin_trgm_ops);
  EXCEPTION WHEN OTHERS THEN NULL;
  END $$;`,
]

export async function transaction<T>(pool: Pool, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect()
  let failed = false
  try {
    await db.query('BEGIN')
    const result = await fn(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    try {
      await db.query('ROLLBACK')
    } catch {
      failed = true
    }
    throw error
  } finally {
    db.release(failed)
  }
}

export async function migrate(pool: Pool) {
  await transaction(pool, async (db) => {
    await db.query('SET LOCAL statement_timeout = 0')
    await db.query("SELECT pg_advisory_xact_lock(hashtext('idk.migrations.v1'))")
    await db.query(`CREATE TABLE IF NOT EXISTS idk_schema_versions (
      version integer PRIMARY KEY CHECK(version>0),
      installed_at timestamptz NOT NULL DEFAULT now()
    )`)
    const result = await db.query('SELECT version FROM idk_schema_versions ORDER BY version')
    if (result.rows.length > migrations.length || result.rows.some((r, i) => r.version !== i + 1)) {
      throw new Error('Unsupported idk database version. No changes made.')
    }
    for (let i = result.rows.length; i < migrations.length; i++) {
      await db.query(migrations[i])
      await db.query('INSERT INTO idk_schema_versions(version) VALUES ($1)', [i + 1])
    }
  })
}
