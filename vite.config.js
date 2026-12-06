import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function copyWadOnBuild() {
  return {
    name: 'copy-doom1-wad',
    closeBundle() {
      const src = path.resolve('DOOM1.WAD');
      const dst = path.resolve('dist', 'DOOM1.WAD');
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dst);
      }
    },
  };
}

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'esnext',
  },
  assetsInclude: ['**/*.wad', '**/*.WAD'],
  plugins: [copyWadOnBuild()],
});
