export type Method = 'GET' | 'POST' | 'PATCH';
export interface ApiRequest { method: Method; path: string; query?: Record<string, string>; body?: unknown; token?: string | null }
export interface ApiResponse { status: number; body: unknown }

/** The only seam between the application and a data source. HTTP and mock adapters implement it. */
export interface Transport {
  readonly mode: 'http' | 'mock';
  send(request: ApiRequest): Promise<ApiResponse>;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toApiError(response: ApiResponse): ApiError {
  const error = (response.body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
  return new ApiError(
    response.status,
    error?.code ?? 'bad_response',
    error?.message ?? `The server returned an unexpected response (HTTP ${response.status}).`,
    error?.details ?? {},
  );
}
