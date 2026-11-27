"use client";
import { MATCH_DIMENSIONS, type AiJobMatch } from "@/types/job-match";

export function JobMatchScore({match}: {match?: AiJobMatch}) {
  if (!match) return null;
  if (match.status!=="completed" || match.score===undefined || !match.breakdown) return (
    <p className="text-xs text-text-muted mb-3" role="status">
      {match.status==='not_eligible' ? 'AI scoring covers roles from the last 24 hours' : match.status==='needs_resume' ? 'Upload a resume for AI matching' : match.status==='failed' ? 'AI match unavailable' : 'Scoring resume match…'}
    </p>
  );
  return (
    <details className="text-xs text-text-muted mb-3" onClick={e=>e.stopPropagation()}>
      <summary className="cursor-pointer font-semibold text-text-primary dark:text-white" aria-label={`AI resume match ${match.score} out of 100; show breakdown`}>
        {match.score}/100 AI resume match
      </summary>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 mt-2">
        {Object.entries(MATCH_DIMENSIONS).map(([key,dimension])=>(
          <div key={key} className="contents">
            <dt>{dimension.label} <span className="opacity-70">({dimension.weight}% weight)</span></dt>
            <dd>{match.breakdown![key as keyof typeof MATCH_DIMENSIONS]}/100</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2">AI estimate of resume–JD fit, not a hiring probability. Missing evidence can lower a score.</p>
    </details>
  );
}
