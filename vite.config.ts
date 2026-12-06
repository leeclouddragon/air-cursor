import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ command }) => ({
  plugins: [
    svelte({
      compilerOptions: {
        discloseVersion: false,
        ...(command === 'build' ? { cssHash: ({ hash, css }) => `s${hash(css).slice(0, 3)}` } : {}),
      },
    }),
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  esbuild: {
    legalComments: 'none',
    drop: ['debugger'],
  },
  build: {
    target: 'safari17',
    minify: 'esbuild',
    modulePreload: false,
    sourcemap: false,
    cssCodeSplit: false,
  },
}));
