export class HttpError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

export type User = { email: string; userId: string };
let csrf = '';

export async function http<T = void>(path: string, data?: unknown, options: RequestInit = {}): Promise<T> {
  const method = options.method ?? (data === undefined ? 'GET' : 'POST');
  const headers = new Headers(options.headers);
  if (data !== undefined && !(data instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (method !== 'GET' && (!path.startsWith('/auth/') || path === '/auth/logout')) {
    if (!csrf) await http<User>('/me');
    headers.set('X-CSRF-Token', csrf);
  }
  const response = await fetch('/api/v1' + path, {
    ...options, method, headers, body: data instanceof FormData ? data : JSON.stringify(data)
  });
  if (response.status === 401 || path === '/auth/login' || path === '/auth/logout') csrf = '';
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new HttpError(response.status, error.code ?? 'unavailable');
  }
  if (path === '/me') csrf = response.headers.get('x-csrf-token') ?? '';
  return response.status === 204 ? undefined as T : response.json();
}
