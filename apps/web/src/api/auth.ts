import type { ApiClient } from './client';
import type { AuthResponse, LoginInput, RegisterInput } from './types';

export async function login(client: ApiClient, input: LoginInput): Promise<AuthResponse> {
  const session = await client.request<AuthResponse>('/auth/login', {
    method: 'POST',
    body: input,
    auth: false,
  });
  client.setAccessToken(session.accessToken);
  return session;
}

export async function register(client: ApiClient, input: RegisterInput): Promise<AuthResponse> {
  const session = await client.request<AuthResponse>('/auth/register', {
    method: 'POST',
    body: input,
    auth: false,
  });
  client.setAccessToken(session.accessToken);
  return session;
}

/** Отзывает refresh-токен на сервере и забывает access-токен */
export async function logout(client: ApiClient): Promise<void> {
  try {
    await client.request<null>('/auth/logout', { method: 'POST', auth: false });
  } finally {
    client.setAccessToken(null);
  }
}
