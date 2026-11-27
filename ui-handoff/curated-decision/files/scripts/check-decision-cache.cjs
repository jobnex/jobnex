const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{randomUUID,createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),workspace=path.resolve(root,'..');
require(path.join(root,'node_modules/@next/env')).loadEnvConfig(root);
const productionUrl=new URL(process.env.DATABASE_URL);
const url=process.env.DECISION_TEST_DATABASE_URL ? new URL(process.env.DECISION_TEST_DATABASE_URL) : new URL(productionUrl);
if(!process.env.DECISION_TEST_DATABASE_URL) {
  const host=fs.readFileSync(path.join(workspace,'.unlazy/curated-decision/branch-host.txt'),'utf8').trim();
  assert.equal(host,'ep-flat-frog-ay7y5bj0-pooler.c-5.us-east-2.aws.neon.tech','Only the dedicated local test branch is permitted');url.hostname=host;
}
assert.notEqual(productionUrl.hostname,url.hostname,'Tests must use an isolated database host, not production');
process.env.DATABASE_URL=url.toString();delete process.env.DIRECT_URL;
process.env.TSX_TSCONFIG_PATH=path.join(root,'tsconfig.json');require(path.join(root,'node_modules/tsx/dist/cjs/index.cjs'));
const {pool}=require(path.join(root,'lib/db.ts'));
const {claimMatches,completeMatch,runScoreBatch}=require(path.join(root,'lib/db/job-match-scores.ts'));
const {DECISION_MODEL,MATCH_POLICY}=require(path.join(root,'lib/job-match-scoring.ts'));
const hash=x=>createHash('sha256').update(x).digest('hex'),testHash=hash(randomUUID());
const result={score:80,breakdown:{skills:80,experience:80,work:80,education:80,company:80},confidence:{skills:90,experience:90,work:90,education:90,company:90},requestId:'synthetic-test'};
let context,job;
(async()=>{
  await pool.query(fs.readFileSync(path.join(root,'migrations/20261126_curated_decision_scores.sql'),'utf8'));
  const users=await pool.query('SELECT id FROM neon_auth."user" ORDER BY id LIMIT 2');assert.equal(users.rows.length,2);
  const jobs=await pool.query("SELECT id FROM jobs WHERE status='published' AND published_at IS NOT NULL AND LEAST(published_at,created_at)>=now()-interval '24 hours' AND published_at<=now() AND created_at<=now() ORDER BY id LIMIT 2");assert.equal(jobs.rows.length,2);
  context={userId:users.rows[0].id,resumeHash:testHash,facts:{skills:['Python']}};
  job={id:jobs.rows[0].id,title:'Synthetic',company:'Example',description:'Python',experienceRequired:2,jdHash:hash('synthetic-jd')};
  let calls=0;const scorer=async()=>{calls++;return result;};
  await Promise.all([runScoreBatch(context,[job],scorer),runScoreBatch(context,[job],scorer)]);
  assert.equal(calls,1,'Concurrent requests must not duplicate provider calls');
  await runScoreBatch(context,[job],scorer);assert.equal(calls,1,'Completed scores must not be recalculated');
  const oldToken=randomUUID();assert.equal((await completeMatch(context,job,oldToken,{...result,score:0})).rowCount,0,'Stale callbacks cannot overwrite completed scores');
  await runScoreBatch({...context,userId:users.rows[1].id},[job],scorer);assert.equal(calls,2,'Scores are owned separately per user');
  await runScoreBatch(context,[{...job,jdHash:hash('changed-jd')}],scorer);assert.equal(calls,3,'Changed JD must get its own score');
  const changedContext={...context,resumeHash:hash(testHash+'changed')};
  await runScoreBatch(changedContext,[job],scorer);assert.equal(calls,4,'Changed resume must get its own score');
  const failedJob={...job,id:jobs.rows[1].id};let failures=0;
  await runScoreBatch(context,[failedJob],async()=>{failures++;throw new Error('DECISION_PROVIDER_HTTP_503');});
  let failed=(await pool.query('SELECT status,score,attempts,error_code FROM curated_job_scores WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3',[context.userId,failedJob.id,testHash])).rows[0];
  assert.equal(failed.status,'failed');assert.equal(failed.score,null);assert.equal(failed.error_code,'DECISION_PROVIDER_HTTP_503');
  await runScoreBatch(context,[failedJob],scorer);assert.equal(calls,4,'Failure backoff must prevent immediate provider retries');
  await pool.query("UPDATE curated_job_scores SET retry_after=now()-interval '1 second' WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3",[context.userId,failedJob.id,testHash]);
  await runScoreBatch(context,[failedJob],scorer);assert.equal(calls,5);assert.equal(failures,1);
  const expiredJob={...failedJob,jdHash:hash('expired-jd')};const first=await claimMatches(context,[expiredJob]);assert.equal(first.jobs.length,1);
  await pool.query("UPDATE curated_job_scores SET lease_until=now()-interval '1 second' WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3 AND jd_hash=$4",[context.userId,expiredJob.id,testHash,expiredJob.jdHash]);
  const recovered=await claimMatches(context,[expiredJob]);assert.equal(recovered.jobs.length,1);assert.notEqual(first.token,recovered.token);
  assert.equal((await completeMatch(context,expiredJob,first.token,result)).rowCount,0);
  assert.equal((await completeMatch(context,expiredJob,recovered.token,result)).rowCount,1);
  const stored=(await pool.query('SELECT score,breakdown,model,policy_version FROM curated_job_scores WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3 AND jd_hash=$4',[context.userId,job.id,testHash,job.jdHash])).rows[0];
  assert.equal(stored.score,80);assert.deepEqual(stored.breakdown,result.breakdown);assert.equal(stored.model,DECISION_MODEL);assert.equal(stored.policy_version,MATCH_POLICY);
  console.log('DECISION_SCORE_CACHE_PASS');
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  // Exact random test fingerprints, on the dedicated branch only; never production rows.
  await pool.query('DELETE FROM curated_job_scores WHERE resume_hash=ANY($1::text[])',[[testHash,hash(testHash+'changed')]]).catch(()=>{});
  await pool.end();
});
