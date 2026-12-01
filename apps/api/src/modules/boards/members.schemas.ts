import { z } from 'zod';
import { email } from '../auth/auth.schemas.js';
import { boardParams } from './boards.schemas.js';

const role = z.enum(['owner', 'editor', 'viewer']);

// — params —
export const memberParams = boardParams.extend({ userId: z.uuid() });

// — body (z.object отбрасывает лишние поля) —

/** Добавить можно только editor или viewer: второго owner через добавление не создать */
export const addMemberBody = z.object({
  email,
  role: z.enum(['editor', 'viewer']),
});

/** Смена роли, в том числе передача прав owner другому участнику */
export const updateMemberBody = z.object({ role });

// — responses —
export const memberSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role,
});
