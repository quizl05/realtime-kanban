import argon2 from 'argon2';

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

// Хеш-заглушка: проверяем пароль даже для несуществующего email,
// чтобы по времени ответа нельзя было понять, зарегистрирован ли адрес
let dummyHash: Promise<string> | undefined;

export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  const target = hash ?? (await dummyHash);
  const ok = await argon2.verify(target, password);
  return hash !== null && ok;
}
