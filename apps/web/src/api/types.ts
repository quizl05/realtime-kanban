// Типы ответов API. Источник правды — Zod-схемы в apps/api (modules/auth, plugins/errors);
// здесь описано только то, что нужно фронту.

export interface PublicUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthResponse {
  accessToken: string;
  user: PublicUser;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput extends LoginInput {
  name: string;
}

/** Единый формат ошибки API */
export interface ErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  details?: { path: string; message: string }[];
  path: string;
  timestamp: string;
}
