const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');process.env.TSX_TSCONFIG_PATH=path.join(root,'tsconfig.json');
require(path.join(root,'node_modules/tsx/dist/cjs/index.cjs'));
const {scoreJob,resumeFacts,DECISION_MODEL}=require(path.join(root,'lib/job-match-scoring.ts'));
const facts=resumeFacts({experience:[{role:'Backend Engineer',company:'Example Software',duration:'3 years',bullets:[{text:'Built Python REST APIs, optimized PostgreSQL queries, maintained Docker CI pipelines and production services.'}]}],skills:[{category:'Backend',items:[{text:'Python'},{text:'PostgreSQL'},{text:'Docker'}]}],education:[{degree:'BS',field:'Computer Science'}]});
const base={id:'synthetic',company:'Example Software',experienceRequired:3,jdHash:'a'.repeat(64)};
(async()=>{
  const start=Date.now();
  const matching=await scoreJob(facts,{...base,title:'Python Backend Engineer',description:'Requires 3 years building Python REST APIs, PostgreSQL optimization and Docker CI. BS Computer Science or equivalent experience. Build and maintain production backend services. No industry-specific experience required.'});
  const unrelated=await scoreJob(facts,{...base,title:'Senior Cardiac Surgeon',description:'Requires an MD, medical license, cardiac surgery fellowship and 10 years of performing cardiac surgery. Operate on cardiac patients and supervise clinical surgery teams.',experienceRequired:10});
  assert.ok(matching.score>unrelated.score,'Positive match must outrank unrelated job');
  const evidence={model:DECISION_MODEL,positiveScore:matching.score,negativeScore:unrelated.score,elapsedMs:Date.now()-start,syntheticOnly:true};
  const evidenceDir=process.env.DECISION_TEST_EVIDENCE_DIR || path.join(root,'scratch/verification');
  fs.mkdirSync(evidenceDir,{recursive:true});fs.writeFileSync(path.join(evidenceDir,'decision-provider-evidence.json'),JSON.stringify(evidence,null,2));
  console.log('DECISION_LIVE_PROVIDER_PASS',JSON.stringify(evidence));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
