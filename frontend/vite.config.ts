/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the API is reached through Vite's proxy (same origin, no CORS).
// In Docker, nginx does the same job (see nginx.conf).
export default defineConfig(({ mode }) => {
  // '.' = the folder vite runs in (avoids needing Node's `process` types here).
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: { '/api': { target: env.API_PROXY_TARGET ?? 'http://localhost:4000', changeOrigin: true } },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
    },
  };
});
