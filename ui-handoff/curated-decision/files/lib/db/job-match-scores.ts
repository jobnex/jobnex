import { randomUUID } from "node:crypto";
import { pool } from "@/lib/db";
import { DECISION_MODEL, MATCH_POLICY, SCORE_BATCH_SIZE, SCORE_CONCURRENCY, resumeFacts, resumeFactsHash, scoreJob, type ResumeFacts, type ScoringJob, type DecisionMatch } from "@/lib/job-match-scoring";

export interface ScoreContext { userId: string; resumeHash: string; facts: ResumeFacts }
export async function loadScoreContext(userId: string): Promise<ScoreContext | null> {
  const result=await pool.query(`SELECT r.parsed_data,p.resume_details FROM user_job_preferences p
    JOIN user_pref_resumes r ON r.id=p.active_resume_id AND r.user_id=p.user_id
    WHERE p.user_id=$1 AND r.is_primary=true`,[userId]);
  if (!result.rows[0]) return null;
  const row=result.rows[0], parsed=row.parsed_data || {}, edited=row.resume_details || {};
  const canonical=edited.resumeDocument || parsed.resumeDocument;
  const facts=resumeFacts(canonical || {...parsed,...edited});
  return facts ? {userId,resumeHash:resumeFactsHash(facts),facts} : null;
}

export async function claimMatches(context: ScoreContext, candidates: ScoringJob[]) {
  const client=await pool.connect(), token=randomUUID(), claimed: ScoringJob[]=[];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['curated-scores:'+context.userId]);
    const active=await client.query(`SELECT 1 FROM curated_job_scores WHERE user_id=$1 AND status='running' AND lease_until>now() LIMIT 1`,[context.userId]);
    if (!active.rowCount) for (const job of candidates.slice(0,SCORE_BATCH_SIZE)) {
      const result=await client.query(`INSERT INTO curated_job_scores
        (user_id,job_id,resume_hash,jd_hash,model,policy_version,status,claim_token,lease_until)
        SELECT $1,$2,$3,$4,$5,$6,'running',$7,now()+interval '90 seconds'
        FROM jobs WHERE id=$2::uuid AND status='published' AND published_at IS NOT NULL
          AND LEAST(published_at,created_at)>=now()-interval '24 hours'
          AND published_at<=now() AND created_at<=now()
        ON CONFLICT (user_id,job_id,resume_hash,jd_hash,model,policy_version) DO UPDATE SET
          status='running',claim_token=$7,lease_until=now()+interval '90 seconds',attempts=curated_job_scores.attempts+1,updated_at=now()
        WHERE curated_job_scores.status<>'completed' AND curated_job_scores.attempts<3
          AND (curated_job_scores.lease_until IS NULL OR curated_job_scores.lease_until<=now())
          AND (curated_job_scores.retry_after IS NULL OR curated_job_scores.retry_after<=now())
        RETURNING job_id`,[context.userId,job.id,context.resumeHash,job.jdHash,DECISION_MODEL,MATCH_POLICY,token]);
      if (result.rowCount) claimed.push(job);
    }
    await client.query('COMMIT');return {token,jobs:claimed};
  } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
}

export async function completeMatch(context: ScoreContext, job: ScoringJob, token: string, result: DecisionMatch) {
  return pool.query(`UPDATE curated_job_scores SET status='completed',score=$8,breakdown=$9,confidence=$10,
    request_id=$11,computed_at=now(),updated_at=now(),claim_token=NULL,lease_until=NULL,retry_after=NULL,error_code=NULL
    WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3 AND jd_hash=$4 AND model=$5 AND policy_version=$6
      AND status='running' AND claim_token=$7 AND lease_until>now()`,
    [context.userId,job.id,context.resumeHash,job.jdHash,DECISION_MODEL,MATCH_POLICY,token,result.score,JSON.stringify(result.breakdown),JSON.stringify(result.confidence),result.requestId]);
}
export async function failMatch(context: ScoreContext, job: ScoringJob, token: string, error: unknown) {
  const message=error instanceof Error ? error.message : '';
  const code=/^[A-Z][A-Z_0-9]{0,80}$/.test(message) ? message : 'DECISION_REQUEST_FAILED';
  return pool.query(`UPDATE curated_job_scores SET status='failed',error_code=$8,retry_after=now()+interval '60 seconds',
    claim_token=NULL,lease_until=NULL,updated_at=now()
    WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3 AND jd_hash=$4 AND model=$5 AND policy_version=$6
      AND status='running' AND claim_token=$7`,[context.userId,job.id,context.resumeHash,job.jdHash,DECISION_MODEL,MATCH_POLICY,token,code]);
}

export async function runScoreBatch(context: ScoreContext, candidates: ScoringJob[], scorer=scoreJob) {
  const batch=await claimMatches(context,candidates);
  // ponytail: four concurrent calls per user; a leased batch fits the route's 60-second lifetime.
  let index=0;
  await Promise.all(Array.from({length:Math.min(SCORE_CONCURRENCY,batch.jobs.length)},async()=>{
    while(index<batch.jobs.length) {
      const job=batch.jobs[index++];
      try {await completeMatch(context,job,batch.token,await scorer(context.facts,job));}
      catch(error) {await failMatch(context,job,batch.token,error);}
    }
  }));
}

export function scheduleScoreBatch(context: ScoreContext, jobs: ScoringJob[], schedule: (task:()=>Promise<void>)=>void) {
  if (!jobs.length || !process.env.OPENROUTER_API_KEY) return;
  schedule(async()=>{
    try {
      const current=await loadScoreContext(context.userId);
      if (current?.resumeHash===context.resumeHash) await runScoreBatch(context,jobs);
    } catch {console.error('Curated score batch unavailable; existing scores retained');}
  });
}
