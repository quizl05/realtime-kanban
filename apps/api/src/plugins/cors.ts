import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

export interface CorsPluginOptions {
  /** Origin'ы фронтенда, которым разрешены запросы с cookie (WEB_ORIGIN) */
  webOrigins: string[];
}

async function corsPlugin(app: FastifyInstance, opts: CorsPluginOptions): Promise<void> {
  await app.register(cors, {
    origin: opts.webOrigins,
    // Нужно для refresh-cookie: браузер отправляет и принимает её только при credentials
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    // X-Op-Id — id операции офлайн-очереди (идемпотентность записей)
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Id', 'X-Op-Id'],
  });
}

export default fp(corsPlugin, { name: 'cors' });
