import { z } from 'zod';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { USE_MOCK_API } from './env';
import { apiRequest, ApiError } from './http';
import { fetchMockCurrentUser } from './mock/users';

/**
 * `/users/me` — the first real resource of the data layer.
 *
 * The response schema is the single source of truth: types are inferred from it
 * and BOTH the mock adapter and the HTTP path are validated against it, so a
 * contract drift on either side fails loudly at the boundary instead of
 * exploding as `Cannot read properties of undefined` somewhere in the shell.
 *
 * Swap to a real backend with `VITE_USE_MOCK=false` — no component changes.
 */
export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  plan: z.string(),
});

export const currentUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(['owner', 'admin', 'member']),
  workspace: workspaceSchema,
});

export type Workspace = z.infer<typeof workspaceSchema>;
export type UserRole = z.infer<typeof currentUserSchema>['role'];
export type CurrentUser = z.infer<typeof currentUserSchema>;

function parseCurrentUser(payload: unknown): CurrentUser {
  const result = currentUserSchema.safeParse(payload);
  if (result.success) return result.data;

  // 422 rather than 0: the server answered, the answer is unusable. Keeping it
  // out of the 5xx/transport bucket means the query client will not retry it.
  throw new ApiError('Unexpected payload from /users/me', {
    status: 422,
    code: 'invalid_payload',
    details: result.error.issues,
  });
}

async function fetchCurrentUser(): Promise<CurrentUser> {
  const payload = USE_MOCK_API ? await fetchMockCurrentUser() : await apiRequest<unknown>('/users/me');
  return parseCurrentUser(payload);
}

export const currentUserQuery = queryOptions({
  queryKey: ['users', 'me'] as const,
  queryFn: fetchCurrentUser,
  staleTime: 5 * 60_000,
});

/** Read the signed-in user. `data` is `undefined` while loading, and stays undefined on failure. */
export function useCurrentUser() {
  return useQuery(currentUserQuery);
}
