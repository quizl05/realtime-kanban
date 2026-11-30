import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { unauthorized } from '../../lib/http-error.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface IssuedRefreshToken {
  /** Сырой токен: уходит только в cookie, в базе его нет */
  token: string;
  expiresAt: Date;
}

/** В базе храним только SHA-256: у токена 256 бит энтропии, медленный хеш не нужен */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(ttlDays: number): IssuedRefreshToken & { tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlDays * DAY_MS) };
}

/** Новый токен при входе / регистрации: начинает новую семью */
export async function issueRefreshToken(
  prisma: PrismaClient,
  userId: string,
  ttlDays: number,
): Promise<IssuedRefreshToken> {
  const { token, tokenHash, expiresAt } = newToken(ttlDays);
  await prisma.refreshToken.create({
    data: { userId, familyId: randomUUID(), tokenHash, expiresAt },
  });
  return { token, expiresAt };
}

async function revokeFamily(prisma: PrismaClient, familyId: string): Promise<void> {
  await prisma.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Ротация: старый токен отзывается, выдаётся новый в той же семье.
 * Предъявление уже отозванного токена считаем кражей и отзываем всю семью.
 */
export async function rotateRefreshToken(
  prisma: PrismaClient,
  rawToken: string,
  ttlDays: number,
): Promise<IssuedRefreshToken & { userId: string }> {
  const current = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
  });
  if (!current) throw unauthorized('Invalid refresh token');

  if (current.revokedAt) {
    await revokeFamily(prisma, current.familyId);
    throw unauthorized('Refresh token reuse detected');
  }
  if (current.expiresAt <= new Date()) throw unauthorized('Refresh token expired');

  const next = newToken(ttlDays);
  const rotated = await prisma.$transaction(async (tx) => {
    // Условное обновление защищает от гонки двух одновременных refresh с одним токеном
    const claimed = await tx.refreshToken.updateMany({
      where: { id: current.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count === 0) return false;
    await tx.refreshToken.create({
      data: {
        userId: current.userId,
        familyId: current.familyId,
        tokenHash: next.tokenHash,
        expiresAt: next.expiresAt,
      },
    });
    return true;
  });

  if (!rotated) {
    await revokeFamily(prisma, current.familyId);
    throw unauthorized('Refresh token reuse detected');
  }

  return { token: next.token, expiresAt: next.expiresAt, userId: current.userId };
}

export async function revokeRefreshToken(prisma: PrismaClient, rawToken: string): Promise<void> {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashToken(rawToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
