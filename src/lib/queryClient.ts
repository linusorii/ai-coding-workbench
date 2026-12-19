import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/http';

/**
 * Query defaults, tuned for an admin console:
 *   - 30s stale window: navigating between pages does not re-hit the network
 *   - retry only transport failures and 5xx, max 2 attempts — 4xx is a caller
 *     bug and retrying it just triples the noise
 *   - no refetch on window focus: dashboards already stream live data, and the
 *     extra refetch made every tab switch feel like a reload
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (failureCount >= 2) return false;
        if (error instanceof ApiError) return error.isTransportFailure || error.status >= 500;
        return false;
      },
    },
    mutations: {
      retry: false,
    },
  },
});
