# UI team release: curated resume–job scores

Deliver the complete Next.js patch, including its API/server files. A visual-only UI deployment will not run scoring. This handoff adds Microsoft Decision-1 fit scores after the existing curated SQL filters. New scoring and retries cover only roles first seen in the rolling last 24 hours. Older curated roles remain visible; completed unchanged scores are reused.

## What to take

- `curated-decision.patch`: incremental patch, applied from your Next.js app root.
- `files/`: the exact 17 updated/new files, for review or resolving integration conflicts.
- `BASELINE.sha256.json`: previous-file hashes and baseline commit.
- `FILES.sha256.json`: delivered-file SHA-256 hashes, using LF line endings.
- `verification.json`: release verification results, with no customer data or credentials.

The patch baseline is commit `3c3845dd6a5304b934f8352a7eea97237edf48f3`, directory `ui-handoff/my-app`, in `jobnex/jobnex`. It is not a whole UI replacement and does not include previous resume changes. If your UI already differs, review conflicts and port the same changes; do not overwrite later UI work. This is the latest scoring handoff and includes the 24-hour restriction; do not use an earlier all-time scoring patch.

Existing prerequisites: the previous UI handoff's `lib/db.ts` (`db`, `pool`), `lib/resume-document.ts` (`canonicalJson`) and its shared schema, session authentication, and current matched-jobs filtering. The verified app uses Next.js 16.3.8 with Node server routes, React Query, Drizzle, pg and tsx. No new npm dependency is introduced. Do not mark the route as Edge: it uses Node crypto/Postgres and Next.js `after`.

## Release steps

1. From the application root, run `git apply --check <handoff-path>/curated-decision.patch`, review the patch, then `git apply <handoff-path>/curated-decision.patch`. Paths inside the patch are app-relative, without `my-app/`.
2. Verify `public.curated_job_scores` exists in the target DB. `migrations/20261126_curated_decision_scores.sql` is **already applied** to `trail_dev` → `production` → `neondb` (project `broad-base-06154424`, branch `br-plain-morning-ayf71kf3`). It adds only the cache table and indexes. Apply the idempotent SQL if using a different database. Do not drop or recreate existing data.
3. Configure these **server-only** environment variables in the production Next.js hosting project:

   ```dotenv
   CURATED_DECISION_SCORING_ENABLED=false
   OPENROUTER_API_KEY=<existing authorized server credential>
   ```

   An authorized maintainer can supply the existing GCP Secret Manager credential `job-hunt-openrouter-api-key` in project `job-scout-508222`. No secret value is included in this package. Never use a `NEXT_PUBLIC_` variable or put the key in client code. The normal server `DATABASE_URL` and auth settings remain required.
4. Run `npm ci`, `npx tsc --noEmit`, `npm run lint`, and `npm run build` using the project's existing scripts/toolchain. Run `node scripts/check-decision-scoring.cjs` as well. Deploy with scoring disabled first and verify normal curated browsing/authentication.
5. Enable `CURATED_DECISION_SCORING_ENABLED=true`, redeploy, and complete the authenticated production smoke checks below. Keep the server function duration at 60 seconds, as exported by the route; hosting must support `after` work after the response.

No new GCP service is needed: scoring runs in the Next.js server deployed with the UI, using Neon and OpenRouter. This handoff does not deploy production UI or change the resume-generation model, upload policy, strict-publication flags, credit rules, or ingestion schedule.

## Files to integrate

| Area | Paths relative to app root |
|---|---|
| Server configuration | `.env.example` |
| Types | `types/job.ts`, `types/job-match.ts` |
| Cards and progress | `components/PremiumJobCard.tsx`, `components/JobMatchScore.tsx`, `app/(main)/job-hunt/page.tsx` |
| Session-aware fetching/polling | `lib/hooks/useMatchedJobsQuery.ts` |
| Existing matched API | `app/api/jobs/matched/route.ts` |
| Filtering, ranking, cache and inference | `lib/db/job-matching.ts`, `lib/db/job-match-scores.ts`, `lib/job-match-scoring.ts` |
| Additive migration | `migrations/20261126_curated_decision_scores.sql` |
| Checks | `scripts/check-decision-scoring.cjs`, `scripts/check-decision-cache.cjs`, `scripts/check-decision-ranking.cjs`, `scripts/check-decision-provider.cjs` |
| Implementation contract | `docs/curated-decision-scoring.md` |

## Endpoints and UI contract

The existing authenticated endpoints remain `GET /api/jobs/matched` and `POST /api/jobs/matched`. GET keeps current query parameters, including `page`, `limit`, `keyword`, `tab`, `mode`, `postedWithin` (`24h`, `7d`, `all`) and `sort` (`match`, `newest`). POST keeps its existing preference-body contract. Both resolve the user from the session; a submitted user ID cannot change ownership.

Example request: `GET /api/jobs/matched?page=1&limit=10&postedWithin=all&sort=match`.

The response retains existing fields and adds the following (illustrative values; other job fields omitted):

```json
{
  "jobs": [{
    "id": "<job-uuid>",
    "aiMatch": {
      "status": "completed",
      "score": 82.0,
      "breakdown": {"skills": 90, "experience": 80, "work": 85, "education": 70, "company": 50},
      "confidence": {"skills": 70, "experience": 60, "work": 75, "education": 60, "company": 50},
      "model": "microsoft/microsoft-decision-1-20261009"
    }
  }],
  "total": 403,
  "scoring": {"status": "working", "scored": 12, "total": 47, "failed": 0}
}
```

`response.total` counts all filtered listed jobs. `response.scoring.total` counts only scoring-eligible recent jobs, even when browsing All Time. `aiMatch.status` is `completed`, `pending`, `running`, `failed`, `needs_resume` or `not_eligible`; numeric fields are only present for completed results. `not_eligible` means an older unscored role, not a zero match. Progress status is `working`, `complete`, `needs_resume` or `unavailable`, with an optional configuration message. When the feature is disabled, scoring fields are omitted. Missing configuration/outages must never display a fabricated score of zero.

Use `JobMatchScore` for the expandable score breakdown. The page shows recent scoring progress. The hook includes the session user ID in its cache key, waits for session loading, polls every 3 seconds while working, and returns to the existing 60-second interval otherwise. Background-tab polling is disabled. Existing generated-resume selection/credits remain unchanged.

## Score and cache behavior

Pinned provider model: `microsoft/microsoft-decision-1-20261009`, via `POST https://openrouter.ai/api/alpha/decisions`. One resume/JD input answers five score questions. The app calculates a 0–100 weighted result: skills 30%, experience 25%, work done 30%, education 10%, company/domain context 5%. Company context means demonstrated industry/product/work relevance, not employer prestige. This is an AI fit estimate, not a hiring probability.

The cache identity includes session owner, job, selected resume-facts hash, JD hash, pinned model and rubric version (`resume-fit-v1`). Completed unchanged results are never rescored. Changed source/JD/model/rubric uses a new identity; old entries remain stored. Both SQL candidate selection and atomic database claims enforce the rolling 24-hour first-seen window (`LEAST(published_at,created_at)`); reimports and republishing cannot refresh that age. Older valid saved scores can still display/rank.

Each visit returns cached data immediately and schedules up to 12 candidates through `after`, with at most four concurrent provider calls per user. Calls time out after 12 seconds. Claims use a 90-second lease, stale-worker token protection, 60-second retry backoff and at most three attempts. A final expired attempt becomes unavailable, preventing endless polling. Page visits/polling advance batches; this is not an autonomous full-database scoring cron. A crash after inference but before persistence may repeat an uncertain request; a persisted completed result is reused.

Best Match sorts cached scores globally within existing SQL filters, then existing relevance/date ties; Newest retains date ordering. Rankings can change while scoring progresses. No low-scoring eligible role is hidden.

## Checks before enabling production

- Confirm normal browsing with the flag disabled and no API/auth regression.
- With an authenticated account and active resume, recent filtered roles receive scores and a five-part breakdown; refreshing and concurrent tabs reuse completed cache rows without new completed-pair inference.
- Browse All Time and Last 7 Days: older jobs remain listed; old unscored roles do not trigger inference. Any previously completed old scores remain available. Progress counts recent jobs only.
- Verify role/location/type/keyword filters still bound candidates and ranking; Newest remains chronological and pagination totals remain unchanged.
- Change a resume fact or JD in staging: only the new recent identity gets scored; stale values must not rank as current.
- Test missing resume, missing provider configuration, and provider failure in staging: clear pending/unavailable states, no fake zeros, no credit/resume-generation side effects.
- Verify unauthenticated GET/POST return 401 and forged user IDs cannot access another user's scores. Switch accounts: previous user's client cache must not appear.
- Watch function/provider errors and latency during the first enabled batch. Verify the hosting plan honors the route duration and completes `after` callbacks.

Offline contract check: `node scripts/check-decision-scoring.cjs`.

Database checks: set `DECISION_TEST_DATABASE_URL` to a **different-host isolated clone**, with auth users, jobs and an active resume, then run `node scripts/check-decision-cache.cjs` and `node scripts/check-decision-ranking.cjs` sequentially. They mutate cloned fixture/profile data and clean up synthetic rows. Never run them on production. They reject the configured production hostname.

Optional provider check: `node scripts/check-decision-provider.cjs` with an authorized server key. It makes two billable synthetic-only calls and writes `scratch/verification/decision-provider-evidence.json`; no customer resume is sent by this test.

## Rollback

Set `CURATED_DECISION_SCORING_ENABLED=false` and redeploy. Revert the feature deployment if necessary. Already-started work may finish. Retain the additive table and cached rows; do not delete scores, reset credits, or change unrelated resume feature flags. Existing curated browsing then uses its previous ranking and omits the score UI.

## Current release status

The local app and the additive shared-production database migration have been verified. The production Next.js feature deployment is the UI team's remaining step. Local verification is recorded in `verification.json`; production authenticated end-to-end smoke checks must be completed after deployment, not inferred from local checks.
