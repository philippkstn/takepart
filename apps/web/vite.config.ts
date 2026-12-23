import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * `offline.json`: alle Dateien des Programms, die die Moderation ohne Netz braucht (`keepApp` in
 * `src/lib/offlineStore.ts`) – ohne PDF-/Office-Import und Add-ins, die ohnehin den Server brauchen.
 */
function offlineFiles(): Plugin {
  return {
    name: 'takepart-offline-files',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && !/pdf|jszip|taskpane|google/i.test(f))
        .map((f) => `/${f}`)
        .sort();
      const build = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'offline.json', source: JSON.stringify({ build, files }) });
    },
  };
}

// In der Entwicklung läuft die API auf :3000; Vite leitet /api dorthin weiter.
// WebSockets verbinden sich lokal direkt mit :3000 (siehe src/lib/live.ts).
export default defineConfig({
  plugins: [react(), offlineFiles()],
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      // Manifest des PowerPoint-Add-ins erzeugt der Server (Domain aus APP_ORIGIN)
      '/office/manifest.xml': 'http://127.0.0.1:3000',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      // Zweiter Einstieg: Seitenbereich des PowerPoint-Add-ins (eigene Seite, lädt office.js)
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        taskpane: fileURLToPath(new URL('office/taskpane.html', import.meta.url)),
        // Seitenleiste in Google Slides (eingebettet vom Apps Script, ohne office.js)
        google: fileURLToPath(new URL('office/google.html', import.meta.url)),
      },
    },
  },
});
