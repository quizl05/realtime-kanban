import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import type { BoardRole } from '../src/generated/prisma/client.js';

// Интеграционный тест: нужны Postgres и Redis из docker compose (pnpm docker:up)

const EMAIL_PREFIX = 'members-spec-';
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface TestUser {
  id: string;
  email: string;
  name: string;
  token: string;
}

describe('участники доски', () => {
  let app: App;
  const createdBoards: string[] = [];

  const api = (user: TestUser | null, method: Method, url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: user ? { authorization: `Bearer ${user.token}` } : {},
      ...(payload ? { payload } : {}),
    });

  async function registerUser(name = 'Участник'): Promise<TestUser> {
    const email = `${EMAIL_PREFIX}${randomUUID()}@example.com`;
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: uniqueIp(),
      payload: { email, password: 'correct horse battery', name },
    });
    expect(res.statusCode).toBe(201);
    const { accessToken, user } = res.json();
    return { id: user.id, email, name, token: accessToken };
  }

  /** Доска с owner, editor и viewer; stranger на ней не участник */
  async function boardWithTeam() {
    const [owner, editor, viewer, stranger] = await Promise.all([
      registerUser('Оля'),
      registerUser('Эдик'),
      registerUser('Вика'),
      registerUser('Чужой'),
    ]);
    const res = await api(owner, 'POST', '/boards', { title: 'Команда' });
    const boardId: string = res.json().id;
    createdBoards.push(boardId);
    await app.prisma.boardMember.createMany({
      data: [
        { boardId, userId: editor.id, role: 'editor' },
        { boardId, userId: viewer.id, role: 'viewer' },
      ],
    });
    const members = `/boards/${boardId}/members`;
    return { boardId, members, owner, editor, viewer, stranger };
  }

  const roleOn = async (boardId: string, userId: string): Promise<BoardRole | null> =>
    (
      await app.prisma.boardMember.findUnique({
        where: { boardId_userId: { boardId, userId } },
      })
    )?.role ?? null;

  beforeAll(async () => {
    app = buildApp({ env: loadEnv() });
    await app.ready();
  });

  afterAll(async () => {
    await app.prisma.board.deleteMany({ where: { id: { in: createdBoards } } });
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  describe('GET /boards/:boardId/members', () => {
    it('доступен всем участникам и отдаёт id, имя, email и роль', async () => {
      const { members, owner, editor, viewer } = await boardWithTeam();

      for (const user of [owner, editor, viewer]) {
        const res = await api(user, 'GET', members);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual([
          { id: owner.id, name: owner.name, email: owner.email, role: 'owner' },
          { id: editor.id, name: editor.name, email: editor.email, role: 'editor' },
          { id: viewer.id, name: viewer.name, email: viewer.email, role: 'viewer' },
        ]);
      }
    });

    it('не участнику отвечает 404, без токена 401', async () => {
      const { members, stranger } = await boardWithTeam();

      const res = await api(stranger, 'GET', members);
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe('Board not found');
      expect((await api(null, 'GET', members)).statusCode).toBe(401);
    });
  });

  describe('POST /boards/:boardId/members', () => {
    it('owner добавляет пользователя по email: регистр и пробелы не важны, лишние поля отброшены', async () => {
      const { boardId, members, owner, stranger } = await boardWithTeam();

      const res = await api(owner, 'POST', members, {
        email: `  ${stranger.email.toUpperCase()}  `,
        role: 'editor',
        userId: owner.id,
        isAdmin: true,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        id: stranger.id,
        name: stranger.name,
        email: stranger.email,
        role: 'editor',
      });
      expect(await roleOn(boardId, stranger.id)).toBe('editor');
      // Новый участник сразу видит доску
      expect((await api(stranger, 'GET', `/boards/${boardId}`)).statusCode).toBe(200);
    });

    it('editor и viewer получают 403, не участник 404', async () => {
      const { boardId, members, editor, viewer, stranger } = await boardWithTeam();
      const outsider = await registerUser();
      const body = { email: outsider.email, role: 'viewer' };

      expect((await api(editor, 'POST', members, body)).statusCode).toBe(403);
      expect((await api(viewer, 'POST', members, body)).statusCode).toBe(403);
      expect((await api(stranger, 'POST', members, body)).statusCode).toBe(404);
      expect(await roleOn(boardId, outsider.id)).toBeNull();
    });

    it('несуществующий email: 404 с понятным сообщением', async () => {
      const { members, owner } = await boardWithTeam();

      const res = await api(owner, 'POST', members, {
        email: `${EMAIL_PREFIX}nobody-${randomUUID()}@example.com`,
        role: 'viewer',
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe('No registered user with this email');
    });

    it('уже участник: 409, роль не меняется', async () => {
      const { boardId, members, owner, viewer } = await boardWithTeam();

      const res = await api(owner, 'POST', members, { email: viewer.email, role: 'editor' });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe('User is already a member of this board');
      expect(await roleOn(boardId, viewer.id)).toBe('viewer');

      // Себя owner тоже добавить не может
      expect(
        (await api(owner, 'POST', members, { email: owner.email, role: 'viewer' })).statusCode,
      ).toBe(409);
    });

    it('второго owner добавить нельзя, неизвестная роль и плохой email: 400', async () => {
      const { boardId, members, owner, stranger } = await boardWithTeam();

      for (const body of [
        { email: stranger.email, role: 'owner' },
        { email: stranger.email, role: 'admin' },
        { email: 'not-an-email', role: 'viewer' },
        { email: stranger.email },
      ]) {
        expect((await api(owner, 'POST', members, body)).statusCode).toBe(400);
      }
      expect(await roleOn(boardId, stranger.id)).toBeNull();
    });
  });

  describe('PATCH /boards/:boardId/members/:userId', () => {
    it('owner меняет роль участника, лишние поля отброшены', async () => {
      const { boardId, members, owner, viewer } = await boardWithTeam();

      const res = await api(owner, 'PATCH', `${members}/${viewer.id}`, {
        role: 'editor',
        email: 'hijack@example.com',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        id: viewer.id,
        name: viewer.name,
        email: viewer.email,
        role: 'editor',
      });
      expect(await roleOn(boardId, viewer.id)).toBe('editor');
    });

    it('editor и viewer получают 403, не участник 404', async () => {
      const { boardId, members, editor, viewer, stranger } = await boardWithTeam();

      expect(
        (await api(editor, 'PATCH', `${members}/${viewer.id}`, { role: 'editor' })).statusCode,
      ).toBe(403);
      expect(
        (await api(viewer, 'PATCH', `${members}/${viewer.id}`, { role: 'editor' })).statusCode,
      ).toBe(403);
      expect(
        (await api(stranger, 'PATCH', `${members}/${viewer.id}`, { role: 'editor' })).statusCode,
      ).toBe(404);
      expect(await roleOn(boardId, viewer.id)).toBe('viewer');
    });

    it('не участник доски в качестве цели: 404', async () => {
      const { members, owner, stranger } = await boardWithTeam();

      const res = await api(owner, 'PATCH', `${members}/${stranger.id}`, { role: 'viewer' });
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe('Member not found');
    });

    it('роль единственного owner менять нельзя', async () => {
      const { boardId, members, owner } = await boardWithTeam();

      const res = await api(owner, 'PATCH', `${members}/${owner.id}`, { role: 'editor' });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe('The only owner of the board cannot change their role');
      expect(await roleOn(boardId, owner.id)).toBe('owner');
    });

    it('owner может передать права: назначить второго owner и затем понизить себя', async () => {
      const { boardId, members, owner, editor } = await boardWithTeam();

      expect(
        (await api(owner, 'PATCH', `${members}/${editor.id}`, { role: 'owner' })).statusCode,
      ).toBe(200);
      expect(
        (await api(owner, 'PATCH', `${members}/${owner.id}`, { role: 'viewer' })).statusCode,
      ).toBe(200);
      expect(await roleOn(boardId, editor.id)).toBe('owner');
      expect(await roleOn(boardId, owner.id)).toBe('viewer');
    });

    it('два owner, одновременно понижающие друг друга, не оставят доску без владельца', async () => {
      const { boardId, members, owner, editor } = await boardWithTeam();
      await app.prisma.boardMember.update({
        where: { boardId_userId: { boardId, userId: editor.id } },
        data: { role: 'owner' },
      });

      const results = await Promise.all([
        api(owner, 'PATCH', `${members}/${editor.id}`, { role: 'viewer' }),
        api(editor, 'PATCH', `${members}/${owner.id}`, { role: 'viewer' }),
      ]);

      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 403]);
      expect(await app.prisma.boardMember.count({ where: { boardId, role: 'owner' } })).toBe(1);
    });
  });

  describe('DELETE /boards/:boardId/members/:userId', () => {
    it('owner удаляет участника, тот теряет доступ к доске', async () => {
      const { boardId, members, owner, viewer } = await boardWithTeam();

      expect((await api(owner, 'DELETE', `${members}/${viewer.id}`)).statusCode).toBe(204);
      expect(await roleOn(boardId, viewer.id)).toBeNull();
      expect((await api(viewer, 'GET', `/boards/${boardId}`)).statusCode).toBe(404);
    });

    it('editor выходит из доски сам', async () => {
      const { boardId, members, editor } = await boardWithTeam();

      expect((await api(editor, 'DELETE', `${members}/${editor.id}`)).statusCode).toBe(204);
      expect(await roleOn(boardId, editor.id)).toBeNull();
      expect((await api(editor, 'GET', `/boards/${boardId}`)).statusCode).toBe(404);
      const boards = (await api(editor, 'GET', '/boards')).json() as { id: string }[];
      expect(boards.map((b) => b.id)).not.toContain(boardId);
    });

    it('viewer тоже может выйти', async () => {
      const { boardId, members, viewer } = await boardWithTeam();

      expect((await api(viewer, 'DELETE', `${members}/${viewer.id}`)).statusCode).toBe(204);
      expect(await roleOn(boardId, viewer.id)).toBeNull();
    });

    it('editor и viewer не могут удалять других, не участник получает 404', async () => {
      const { boardId, members, owner, editor, viewer, stranger } = await boardWithTeam();

      const editorRes = await api(editor, 'DELETE', `${members}/${viewer.id}`);
      expect(editorRes.statusCode).toBe(403);
      expect(editorRes.json().message).toBe('Only the owner can remove other members');
      expect((await api(viewer, 'DELETE', `${members}/${owner.id}`)).statusCode).toBe(403);
      expect((await api(stranger, 'DELETE', `${members}/${viewer.id}`)).statusCode).toBe(404);
      expect(await roleOn(boardId, viewer.id)).toBe('viewer');
    });

    it('единственный owner не может выйти из доски', async () => {
      const { boardId, members, owner } = await boardWithTeam();

      const res = await api(owner, 'DELETE', `${members}/${owner.id}`);
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe('The only owner of the board cannot leave it');
      expect(await roleOn(boardId, owner.id)).toBe('owner');
    });

    it('удаление не участника: 404', async () => {
      const { members, owner, stranger } = await boardWithTeam();

      expect((await api(owner, 'DELETE', `${members}/${stranger.id}`)).statusCode).toBe(404);
    });
  });

  it('owner одной доски не управляет участниками чужой доски', async () => {
    const team = await boardWithTeam();
    const other = await boardWithTeam();

    expect((await api(team.owner, 'GET', other.members)).statusCode).toBe(404);
    expect(
      (await api(team.owner, 'POST', other.members, { email: team.editor.email, role: 'viewer' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await api(team.owner, 'PATCH', `${other.members}/${other.viewer.id}`, { role: 'editor' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await api(team.owner, 'DELETE', `${other.members}/${other.viewer.id}`)).statusCode,
    ).toBe(404);
    // Участника своей доски через чужую тоже не удалить
    expect((await api(team.owner, 'DELETE', `${other.members}/${team.editor.id}`)).statusCode).toBe(
      404,
    );
    expect(await roleOn(other.boardId, other.viewer.id)).toBe('viewer');
  });
});
