export const MATCH_DIMENSIONS = {
  skills: { label: "Skills", weight: 30 },
  experience: { label: "Experience", weight: 25 },
  work: { label: "Work done", weight: 30 },
  education: { label: "Education", weight: 10 },
  company: { label: "Company/domain relevance", weight: 5 },
} as const;
export type MatchDimension = keyof typeof MATCH_DIMENSIONS;
export type MatchScores = Record<MatchDimension, number>;
export interface AiJobMatch {
  status: "completed" | "running" | "pending" | "failed" | "needs_resume" | "not_eligible";
  score?: number;
  breakdown?: MatchScores;
  confidence?: MatchScores;
  model?: string;
}
export interface MatchScoringProgress {
  status: "working" | "complete" | "needs_resume" | "unavailable";
  scored: number;
  total: number;
  failed: number;
  message?: string;
}
