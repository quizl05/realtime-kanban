import { z } from 'zod';

/** Email без пробелов по краям и в нижнем регистре: так он хранится в User.email */
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const password = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const registerBodySchema = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(100),
});

export const loginBodySchema = z.object({
  email,
  password,
});

export const publicUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
});

export const authResponseSchema = z.object({
  accessToken: z.string(),
  user: publicUserSchema,
});

export type PublicUser = z.infer<typeof publicUserSchema>;
