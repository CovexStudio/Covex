import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// This entry is separate from index.html, public/, the site worker and its
// deployment inventory. Build it only for isolated, offline evaluation.
export default defineConfig({
  root:fileURLToPath(new URL('.',import.meta.url)),
  publicDir:false,
  plugins:[react(),tailwindcss()],
  build:{outDir:'../offline-dist', emptyOutDir:true, modulePreload:false},
  preview:{host:'127.0.0.1'},
});
