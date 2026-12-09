import { ApiClient, memoryStore } from '../src/api/client';
import { MOCK_PASSWORD } from '../src/api/mock/db';
import { mockTransport } from '../src/api/mock/mockTransport';
import { ApiError, type ApiResponse, type Transport } from '../src/api/transport';

export const EMAIL = (who: string) => `${who}@example.test`;
export async function signIn(transport: Transport, who: string) {
  const api = new ApiClient(transport, memoryStore());
  await api.login(EMAIL(who), MOCK_PASSWORD);
  return api;
}
export const mock = (now?: () => number) => mockTransport(now ? { now } : {});
export async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try { await promise; } catch (e) { if (e instanceof ApiError) return e; throw e; }
  throw new Error('Expected the request to fail.');
}
export const json = (status: number, body: unknown): ApiResponse => ({ status, body });
