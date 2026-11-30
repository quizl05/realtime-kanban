import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
  },
  // esbuild не умеет emitDecoratorMetadata, без него не работает DI в NestJS
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
