import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { port: 5174 },
  resolve: {
    alias: {
      // ../backend lives outside dashboard/, so resolve the SDK from here.
      '@supabase/supabase-js': fileURLToPath(
        new URL('./node_modules/@supabase/supabase-js', import.meta.url),
      ),
    },
  },
});
