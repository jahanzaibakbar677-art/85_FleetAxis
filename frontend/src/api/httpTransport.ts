import { ApiError, type ApiRequest, type ApiResponse, type Transport } from './transport';

/** Real adapter. The backend sends no CORS headers, so `base` must be same-origin (see scripts/serve.mjs). */
export function httpTransport(base = '/api/v1', fetcher: typeof fetch = (...args) => fetch(...args), timeoutMs = 20000): Transport {
  return {
    mode: 'http',
    async send({ method, path, query, body, token }: ApiRequest): Promise<ApiResponse> {
      const search = new URLSearchParams(query).toString();
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      let response: Response;
      let text: string;
      try {
        response = await fetcher(`${base}/${path}${search ? `?${search}` : ''}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch {
        throw new ApiError(0, 'network_error', 'The FleetAxis API could not be reached. Check that the backend is running.');
      }
      if (!text) return { status: response.status, body: null };
      try {
        return { status: response.status, body: JSON.parse(text) };
      } catch {
        return { status: response.status, body: { error: { code: 'bad_response', message: `The server did not return JSON (HTTP ${response.status}).` } } };
      }
    },
  };
}
