import { useQuery, keepPreviousData } from "@tanstack/react-query";
import type { MatchedJobsResult, PostedWithin, CuratedSort } from "@/lib/db/job-matching";
import { DEFAULT_PAGE_SIZE } from "@/lib/job-utils";
import { authClient } from "@/lib/auth/client";

export interface UseMatchedJobsQueryProps {
  page: number;
  debouncedSearchQuery: string;
  activeTab?: "jobs" | "requested";
  limit?: number;
  postedWithin?: PostedWithin;
  sort?: CuratedSort;
}

export function useMatchedJobsQuery(props: UseMatchedJobsQueryProps) {
  const {data:session,isPending:sessionPending}=authClient.useSession();
  const userId=session?.user?.id;
  const {
    page,
    debouncedSearchQuery,
    activeTab = "jobs",
    limit = DEFAULT_PAGE_SIZE,
    postedWithin = "all",
    sort = "match",
  } = props;

  const query=useQuery<MatchedJobsResult>({
    queryKey: ["matched-jobs", userId, activeTab, debouncedSearchQuery, postedWithin, sort, page, limit],
    enabled:!!userId,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams();
      params.append("page", page.toString());
      params.append("limit", limit.toString());
      params.append("tab", activeTab);
      params.append("postedWithin", postedWithin);
      params.append("sort", sort);
      if (debouncedSearchQuery) {
        params.append("keyword", debouncedSearchQuery);
      }

      const res = await fetch(`/api/jobs/matched?${params.toString()}`, { cache: "no-store", signal });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || (res.status === 401 ? "Sign in to view your curated jobs" : "Could not load curated jobs. Please retry."));
      }
      return res.json();
    },
    placeholderData: (previousData, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key?.[1] === userId && key?.[2] === activeTab &&
        key?.[3] === debouncedSearchQuery &&
        key?.[4] === postedWithin &&
        key?.[5] === sort
        ? keepPreviousData(previousData)
        : undefined;
    },
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    refetchInterval: query=>query.state.data?.scoring?.status==='working' ? 3000 : 60_000,
    staleTime: 30 * 1000,
  });
  return {...query,isLoading:sessionPending || query.isLoading};
}
