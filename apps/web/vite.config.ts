import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { createPwaOptions } from './src/pwa/pwa-options';

// Цвета манифеста берутся из токенов темы, а не дублируются здесь
const themeCss = readFileSync(
  fileURLToPath(new URL('./src/styles/index.css', import.meta.url)),
  'utf8',
);

export default defineConfig({
  plugins: [react(), tailwindcss(), VitePWA(createPwaOptions(themeCss))],
  server: {
    port: 5173,
    strictPort: true,
  },
  // Офлайн-загрузку проверяют здесь: pnpm preview:offline (сборка + vite preview)
  preview: {
    port: 4173,
    strictPort: true,
  },
});
