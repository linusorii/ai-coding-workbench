import { delay } from './delay';
import type { CurrentUser } from '../users';

/**
 * Mock adapter for `/users/me`. Same shape the real endpoint must return —
 * when the backend lands, delete this file and flip VITE_USE_MOCK=false.
 * The artificial delay keeps loading states honest during development.
 */
const DEMO_USER: CurrentUser = {
  id: 'usr_01HZX',
  name: 'Ava Reyes',
  email: 'ava@acme.io',
  role: 'admin',
  workspace: {
    id: 'ws_acme',
    name: 'Acme Inc.',
    plan: 'Scale',
  },
};

export async function fetchMockCurrentUser(): Promise<CurrentUser> {
  await delay(280);
  return DEMO_USER;
}
