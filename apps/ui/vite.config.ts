import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Standalone dev server for the renderer (`pnpm --filter @strukt/ui dev`), handy for browser checks.
export default defineConfig({ plugins: [react()], server: { port: 5310, strictPort: true } });
