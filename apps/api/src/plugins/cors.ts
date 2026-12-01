import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

export interface CorsPluginOptions {
  /** Единственный origin фронтенда, которому разрешены запросы с cookie */
  webOrigin: string;
}

async function corsPlugin(app: FastifyInstance, opts: CorsPluginOptions): Promise<void> {
  await app.register(cors, {
    origin: opts.webOrigin,
    // Нужно для refresh-cookie: браузер отправляет и принимает её только при credentials
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Id'],
  });
}

export default fp(corsPlugin, { name: 'cors' });
