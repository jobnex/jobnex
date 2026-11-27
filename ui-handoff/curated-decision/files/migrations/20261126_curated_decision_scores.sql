CREATE TABLE IF NOT EXISTS public.curated_job_scores (
  user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  resume_hash text NOT NULL CHECK (resume_hash ~ '^[0-9a-f]{64}$'),
  jd_hash text NOT NULL CHECK (jd_hash ~ '^[0-9a-f]{64}$'),
  model text NOT NULL,
  policy_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','completed','failed')),
  score real CHECK (score BETWEEN 0 AND 100),
  breakdown jsonb,
  confidence jsonb,
  request_id text,
  claim_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 3),
  retry_after timestamptz,
  error_code text,
  computed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, job_id, resume_hash, jd_hash, model, policy_version),
  CHECK (status <> 'completed' OR (score IS NOT NULL AND jsonb_typeof(breakdown)='object' AND jsonb_typeof(confidence)='object' AND computed_at IS NOT NULL)),
  CHECK (status <> 'running' OR (claim_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS curated_job_scores_running_user_idx
  ON public.curated_job_scores(user_id,lease_until) WHERE status='running';
CREATE INDEX IF NOT EXISTS curated_job_scores_ranking_idx
  ON public.curated_job_scores(user_id,resume_hash,model,policy_version,score DESC) WHERE status='completed';
