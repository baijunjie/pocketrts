import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] },
  server: { port: 5186 },
  preview: { port: 5186 },
});
