const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..');require(path.join(root,'node_modules/@next/env')).loadEnvConfig(root);
const productionUrl=new URL(process.env.DATABASE_URL);
const url=process.env.DECISION_TEST_DATABASE_URL ? new URL(process.env.DECISION_TEST_DATABASE_URL) : new URL(productionUrl);
if(!process.env.DECISION_TEST_DATABASE_URL) {
  const host=fs.readFileSync(path.join(root,'../.unlazy/curated-decision/branch-host.txt'),'utf8').trim();
  assert.equal(host,'ep-flat-frog-ay7y5bj0-pooler.c-5.us-east-2.aws.neon.tech');url.hostname=host;
}
assert.notEqual(productionUrl.hostname,url.hostname,'Tests must use an isolated database host, not production');process.env.DATABASE_URL=url.toString();
process.env.CURATED_DECISION_SCORING_ENABLED='true';process.env.OPENROUTER_API_KEY='synthetic';
process.env.TSX_TSCONFIG_PATH=path.join(root,'tsconfig.json');require(path.join(root,'node_modules/tsx/dist/cjs/index.cjs'));
const {pool}=require(path.join(root,'lib/db.ts'));
const {getMatchedJobs}=require(path.join(root,'lib/db/job-matching.ts'));
const {loadScoreContext,runScoreBatch,claimMatches}=require(path.join(root,'lib/db/job-match-scores.ts'));
const {MATCH_DIMENSIONS}=require(path.join(root,'types/job-match.ts'));
const marker='decisionfixture'+randomUUID().replaceAll('-','').slice(0,8),ids=Array.from({length:35},()=>randomUUID());
const pending=[];let snapshot,userId,apiCalls=0;const oldFetch=global.fetch;
const details={skills:['Python'],experienceHistory:[{role:'Developer',company:'Example',startDate:'2020',endDate:'2024',responsibilities:'Built Python APIs'}],educationHistory:[{degree:'BS',field:'Computer Science'}]};
const params={page:1,limit:10,domains:[marker],sort:'match'};
const load=()=>getMatchedJobs({...params,userId},task=>pending.push(task));
(async()=>{
  await pool.query(fs.readFileSync(path.join(root,'migrations/20261126_curated_decision_scores.sql'),'utf8'));
  snapshot=(await pool.query(`SELECT p.user_id,p.preferences,p.resume_details,r.parsed_data,r.id AS resume_id
    FROM user_job_preferences p JOIN user_pref_resumes r ON r.id=p.active_resume_id AND r.user_id=p.user_id
    WHERE r.is_primary=true LIMIT 1`)).rows[0];assert.ok(snapshot,'An active resume is needed on the cloned branch');userId=snapshot.user_id;
  await pool.query("UPDATE user_job_preferences SET preferences='{}',resume_details=$2 WHERE user_id=$1",[userId,JSON.stringify(details)]);
  await pool.query("UPDATE user_pref_resumes SET parsed_data='{}' WHERE id=$1",[snapshot.resume_id]);
  for(let i=0;i<ids.length;i++) await pool.query(`INSERT INTO jobs (id,job_role_title,company_name,job_description,location,employment_type,work_model,status,created_at,published_at)
    VALUES ($1,$2,'Synthetic Example',$3,'Test','full_time','remote','published',now()-($4::integer*interval '1 minute'),now()-($4::integer*interval '1 minute'))`,[ids[i],marker+' job '+i,'Synthetic fixture '+i+' needs Python APIs.',i+1]);
  global.fetch=async(_url,options)=>{apiCalls++;const body=JSON.parse(options.body);assert.equal(body.model,'microsoft/microsoft-decision-1-20261009');
    return new Response(JSON.stringify({id:'synthetic',answers:Object.fromEntries(Object.keys(MATCH_DIMENSIONS).map(k=>[k,{type:'score',score:3,probabilities:{0:0,1:0,2:0,3:1,4:0}}]))}),{status:200});};
  const first=await load();assert.equal(first.total,35);assert.equal(first.scoring.scored,0);assert.equal(first.scoring.status,'working');assert.equal(first.jobs.length,10);assert.equal(pending.length,1);
  assert.ok(first.jobs.every(j=>j.aiMatch.status==='pending'));assert.equal(apiCalls,0,'List response must not wait for a model call');
  const outside=ids.find(id=>!first.jobs.some(j=>j.id===id));
  const candidate=(await pool.query(`SELECT id,job_role_title AS title,company_name AS company,job_description AS description,experience_required AS "experienceRequired",
    encode(sha256(convert_to(jsonb_build_array(job_role_title,company_name,job_description,experience_required)::text,'UTF8')),'hex') AS "jdHash" FROM jobs WHERE id=$1`,[outside])).rows[0];
  const context=await loadScoreContext(userId);assert.ok(context);
  const full={score:100,breakdown:Object.fromEntries(Object.keys(MATCH_DIMENSIONS).map(k=>[k,100])),confidence:Object.fromEntries(Object.keys(MATCH_DIMENSIONS).map(k=>[k,100])),requestId:'synthetic-top'};
  await runScoreBatch(context,[candidate],async()=>full);
  const ranked=await load();assert.equal(ranked.jobs[0].id,outside,'A cached score outside the initial page must rank across the whole eligible query');assert.equal(ranked.jobs[0].aiMatch.score,100);
  for(let i=0;i<8;i++){
    while(pending.length) await pending.shift()();
    const result=await load();if(result.scoring.status==='complete')break;
  }
  while(pending.length)await pending.shift()();
  const complete=await load();assert.equal(complete.scoring.scored,35);assert.equal(complete.scoring.status,'complete');assert.equal(apiCalls,34);
  await load();assert.equal(pending.length,0);assert.equal(apiCalls,34,'Repeated filters/page loads must reuse saved scores');
  const next=await getMatchedJobs({...params,userId,page:2},task=>pending.push(task));assert.equal(next.scoring.scored,35);assert.equal(pending.length,0);assert.equal(apiCalls,34);
  const newest=await getMatchedJobs({...params,userId,sort:'newest'});assert.equal(newest.jobs[0].id,ids[0],'Newest sort must remain newest-first');
  delete process.env.OPENROUTER_API_KEY;assert.equal((await load()).scoring.scored,35,'Saved scores remain available without a provider key');
  await pool.query('UPDATE jobs SET job_description=job_description||$2 WHERE id=$1',[ids[0],' New Java requirement.']);
  const changedJd=await load();assert.equal(changedJd.scoring.scored,34);assert.equal(changedJd.scoring.status,'unavailable');
  const narrowed=await getMatchedJobs({...params,userId,keyword:marker+' job 0'});assert.equal(narrowed.total,1);assert.equal(narrowed.jobs[0].id,ids[0]);assert.notEqual(narrowed.jobs[0].aiMatch.status,'completed');
  process.env.OPENROUTER_API_KEY='synthetic';
  await pool.query('UPDATE jobs SET job_description=job_description||$2 WHERE id=$1',[ids[1],' Changed outside the narrowed filter.']);
  const outsideRetry=(await pool.query(`SELECT id,job_role_title AS title,company_name AS company,job_description AS description,experience_required AS "experienceRequired",
    encode(sha256(convert_to(jsonb_build_array(job_role_title,company_name,job_description,experience_required)::text,'UTF8')),'hex') AS "jdHash" FROM jobs WHERE id=$1`,[ids[1]])).rows[0];
  await runScoreBatch(context,[outsideRetry],async()=>{throw new Error('DECISION_PROVIDER_HTTP_503');});
  await pool.query("UPDATE curated_job_scores SET retry_after=now()-interval '1 second' WHERE user_id=$1 AND job_id=$2 AND jd_hash=$3",[userId,ids[1],outsideRetry.jdHash]);
  const narrowedTasks=[];await getMatchedJobs({...params,userId,keyword:marker+' job 0'},task=>narrowedTasks.push(task));
  for(const task of narrowedTasks)await task();
  assert.equal(apiCalls,35,'Only the changed job inside the filter should be scored');
  assert.equal((await pool.query('SELECT status FROM curated_job_scores WHERE user_id=$1 AND job_id=$2 AND jd_hash=$3',[userId,ids[1],outsideRetry.jdHash])).rows[0].status,'failed','Retryable failed jobs outside SQL filters must stay excluded');
  const oldTasks=[];await getMatchedJobs({...params,userId},task=>oldTasks.push(task));
  await pool.query('UPDATE user_job_preferences SET resume_details=$2 WHERE user_id=$1',[userId,JSON.stringify({...details,skills:['Java']})]);
  const changedResume=await load();assert.equal(changedResume.scoring.scored,0);assert.ok(changedResume.jobs.every(j=>j.aiMatch.score===undefined));
  for(const task of oldTasks)await task();assert.equal(apiCalls,35,'A task from an old resume must stop before calling the provider');
  const newContext=await loadScoreContext(userId);await claimMatches(newContext,[candidate]);
  await pool.query("UPDATE curated_job_scores SET attempts=3,lease_until=now()-interval '1 second' WHERE user_id=$1 AND job_id=$2 AND resume_hash=$3",[userId,candidate.id,newContext.resumeHash]);
  const exhausted=await getMatchedJobs({...params,userId,keyword:candidate.title});
  assert.equal(exhausted.total,1);assert.equal(exhausted.scoring.failed,1);assert.equal(exhausted.scoring.status,'complete');assert.equal(exhausted.jobs[0].aiMatch.status,'failed');assert.equal(exhausted.jobs[0].aiMatch.score,undefined);
  await runScoreBatch(newContext,[candidate],async()=>{throw new Error('Exhausted lease must not call the provider');});
  assert.equal(apiCalls,35);
  const jobInput=async id=>(await pool.query(`SELECT id,job_role_title AS title,company_name AS company,job_description AS description,experience_required AS "experienceRequired",
    encode(sha256(convert_to(jsonb_build_array(job_role_title,company_name,job_description,experience_required)::text,'UTF8')),'hex') AS "jdHash" FROM jobs WHERE id=$1`,[id])).rows[0];
  const oldCached=await jobInput(ids[34]),oldUnscored=await jobInput(ids[33]);
  await runScoreBatch(newContext,[oldCached],async()=>full);
  await pool.query("UPDATE jobs SET published_at=now()-interval '25 hours',created_at=now()-interval '25 hours' WHERE id=$1",[ids[34]]);
  // Reimporting an old posting today must not turn it into a recent role.
  await pool.query("UPDATE jobs SET published_at=now()-interval '25 hours',created_at=now() WHERE id=$1",[ids[33]]);
  const allAges=await load();assert.equal(allAges.total,35,'Older curated jobs must remain visible');assert.equal(allAges.scoring.total,33,'Progress covers only recent jobs');
  assert.equal(allAges.jobs[0].id,ids[34]);assert.equal(allAges.jobs[0].aiMatch.score,100,'Previously saved old scores must stay available');
  const onlyOldTasks=[];const onlyOld=await getMatchedJobs({...params,userId,keyword:oldUnscored.title},task=>onlyOldTasks.push(task));
  assert.equal(onlyOld.total,1);assert.equal(onlyOld.scoring.total,0);assert.equal(onlyOld.scoring.status,'complete');assert.equal(onlyOld.jobs[0].aiMatch.status,'not_eligible');assert.equal(onlyOldTasks.length,0);
  assert.equal((await claimMatches(newContext,[oldUnscored])).jobs.length,0,'An already-queued job that ages out must not be claimed');
  let oldCalls=0;await runScoreBatch(newContext,[oldUnscored],async()=>{oldCalls++;return full;});assert.equal(oldCalls,0);
  await pool.query("UPDATE jobs SET published_at=now(),created_at=now()-interval '25 hours' WHERE id=$1",[ids[31]]);
  const republished=await jobInput(ids[31]);assert.equal((await claimMatches(newContext,[republished])).jobs.length,0,'Republishing must not reset first-seen eligibility');
  await pool.query("UPDATE jobs SET published_at=now()+interval '1 hour' WHERE id=$1",[ids[32]]);
  const future=await jobInput(ids[32]);assert.equal((await claimMatches(newContext,[future])).jobs.length,0,'Future dates must not enter the rolling scoring window');
  await pool.query("UPDATE jobs SET published_at=now()-interval '1 minute',created_at=now()+interval '1 hour' WHERE id=$1",[ids[32]]);
  const futureCreated=await getMatchedJobs({...params,userId,keyword:future.title});
  assert.equal(futureCreated.total,1);assert.equal(futureCreated.scoring.total,0);assert.equal(futureCreated.scoring.status,'complete');assert.equal(futureCreated.jobs[0].aiMatch.status,'not_eligible');
  assert.equal((await claimMatches(newContext,[future])).jobs.length,0);
  assert.equal(apiCalls,35);
  console.log('DECISION_FILTERED_RANKING_PASS');
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  global.fetch=oldFetch;
  if(snapshot){await pool.query('UPDATE user_job_preferences SET preferences=$2,resume_details=$3 WHERE user_id=$1',[userId,JSON.stringify(snapshot.preferences),JSON.stringify(snapshot.resume_details)]).catch(()=>{});await pool.query('UPDATE user_pref_resumes SET parsed_data=$2 WHERE id=$1',[snapshot.resume_id,JSON.stringify(snapshot.parsed_data)]).catch(()=>{});}
  await pool.query('DELETE FROM jobs WHERE id=ANY($1::uuid[])',[ids]).catch(()=>{});
  await pool.end();
});
