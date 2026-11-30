import { PrismaPg } from '@prisma/adapter-pg';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { PrismaClient } from '../generated/prisma/client.js';

declare module 'fastify' {
  interface FastifyInstance {
    prisma: PrismaClient;
  }
}

export interface PrismaPluginOptions {
  databaseUrl: string;
}

async function prismaPlugin(app: FastifyInstance, opts: PrismaPluginOptions): Promise<void> {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: opts.databaseUrl, connectionTimeoutMillis: 2000 }),
  });

  app.decorate('prisma', prisma);
  app.addHook('onClose', async () => {
    await prisma.$disconnect();
  });
}

export default fp(prismaPlugin, { name: 'prisma' });
