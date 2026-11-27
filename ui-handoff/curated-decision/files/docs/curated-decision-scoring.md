# Curated resume–job scoring

Implementation status: enabled and verified in the local app. The additive cache table is installed in the shared Neon database. The production UI and Cloud Run application code have not been deployed as part of this change.

Existing country, city, role, seniority, job type, search and posted-date SQL filters remain the eligibility boundary. Microsoft Decision-1 evaluates the eligible roles against the signed-in user's active resume. This supports the candidate's own search; it does not make hiring decisions or hide low-scoring eligible jobs.

New scoring and retries are restricted to a rolling last-24-hour window, using the existing first-seen date (`LEAST(published_at,created_at)`). Both candidate selection and database claims enforce the window. Choosing All Time or Last 7 Days for browsing does not expand scoring. Older jobs remain listed and any saved scores are preserved; older unscored jobs are marked outside the scoring window. Progress counts only recent eligible jobs, so older unscored jobs cannot cause endless polling.

## Score contract

The pinned OpenRouter snapshot is `microsoft/microsoft-decision-1-20261009`, called through `POST https://openrouter.ai/api/alpha/decisions`. Each request shares one resume/JD state across five ordered-score questions. The model returns numerical decisions, not explanations.

| Dimension | Weight |
|---|---:|
| Demonstrated skills | 30% |
| Relevant experience and role scope | 25% |
| Responsibilities, achievements and projects | 30% |
| Relevant education | 10% |
| Company/industry operating context | 5% |

Each question uses five documented levels, from no relevant evidence through directly meeting requirements. Its 0–4 expected value is normalized to 0–100. The application computes the weighted total; the model cannot replace the formula. Response types, finite ranges, probability sums and expected-value consistency are checked. Refused, missing or malformed answers do not become scores.

The rubric instructs the model not to penalize education and company dimensions when the JD has no requirement in that dimension. Company relevance refers to industry, product and work context evidenced in the source, never employer prestige. Identity/contact fields and structured institution names are omitted from the candidate projection. The instructions prohibit using university prestige or protected attributes, including when those appear in legacy narrative text. Resume and JD content are explicitly treated as untrusted data.

Scores are AI estimates of resume–JD fit, not a probability of being hired. The UI exposes each dimension and weight. Provider confidence is stored separately; it is not mixed into fit scores. This initial rubric should be validated on representative labeled examples before using thresholds or claiming calibrated job-fit accuracy.

## Fast loading and persistence

The list returns saved results without waiting for model inference. Next.js `after` performs batches of at most 12 eligible jobs with at most four concurrent calls per user. Each provider request has a 12-second deadline; the route allows 60 seconds. Scoring progresses while the curated page is open and polling. Closing the page does not start an autonomous full-database crawl; the current batch can finish and later visits resume.

Best Match sorts completed scores across the entire currently eligible query, then uses existing query relevance/date ordering for unscored jobs and ties. There is no hidden top-N candidate cap. The progress message identifies incomplete scoring, because the final order is not known before all eligible jobs are evaluated. Newest continues to sort by date. Low scores remain visible.

`public.curated_job_scores` is keyed by authenticated owner, job UUID, SHA-256 of selected resume facts, SHA-256 of JD/title/company/experience requirements, pinned model and policy version. A completed unchanged pair is reused across pages, filters, refreshes and server restarts. A changed resume, JD, configured model or rubric gets a new cache identity. Old rows do not rank under the new identity. Requested-resume tracking and resume-generation credits are unchanged.

A short transaction advisory lock serializes batch claims per user. Conditional unique-key upserts prevent duplicate concurrent calls across tabs/processes. A 90-second lease, claim token and conditional completion reject stale workers. Failed calls have a 60-second backoff and at most three attempts. Only incomplete/failed work can retry. As with any external API, a crash after inference but before persistence can repeat an uncertain request; already persisted completed results are never rescored.

Historical `user_job_matches` and application `match_results` remain untouched: they use different legacy/provisional contracts and are not evidence of a completed Decision-1 evaluation.

## Integration and operation

Apply `migrations/20261126_curated_decision_scores.sql` to the application's Neon database. It creates only the new table and indexes. Set server-only `CURATED_DECISION_SCORING_ENABLED=true` and `OPENROUTER_API_KEY`. Never use a `NEXT_PUBLIC_` provider key. Disable the feature flag for rollback; retain saved scores.

The existing authenticated `GET /api/jobs/matched` and `POST /api/jobs/matched` gain:

- `jobs[].aiMatch`: `status`, and for completed rows `score`, `breakdown`, `confidence`, `model`.
- `scoring`: `status`, `scored`, `total`, `failed`, and an optional configuration message.

The existing session determines ownership. Query/body user IDs, scores, model names and resume text are not accepted as trusted scoring inputs. The active resume is loaded from the database. No resume means no model request. Missing provider configuration keeps completed scores available. Outages or exhausted attempts show unavailable states rather than fabricated zero scores.

Missing/blank JDs and inputs exceeding 60,000 serialized characters are not scored. Content is not silently truncated to manufacture a result. A final expired lease also counts as unavailable, so an interrupted third attempt cannot leave the page polling forever.

After a successful source upload or profile edit, the normal matched-jobs refetch loads the new source fingerprint. Query keys include the authenticated user ID so account switches do not reuse another user's client-side results. The page refetches every three seconds while scoring is incomplete, and uses its normal interval after completion. Polling pauses in the background.

Tests:

```text
node scripts/check-decision-scoring.cjs
node scripts/check-decision-cache.cjs
node scripts/check-decision-ranking.cjs
node scripts/check-decision-provider.cjs
node scripts/check-release.cjs
```

Database checks require `DECISION_TEST_DATABASE_URL` pointing to an isolated cloned development database with existing auth users, jobs and an active resume. They refuse the production database hostname. The author's private test-branch file is only a local fallback. These checks temporarily change cloned profile data and create/delete synthetic rows; never point them at production. The provider check uses synthetic controls only and makes two billable provider calls. Its evidence goes to `scratch/verification`, or `DECISION_TEST_EVIDENCE_DIR` when supplied. Private source resumes and provider keys must stay out of code, patches and test output.
