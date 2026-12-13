import { describe, expect, it } from 'vitest';
import { addinPageKind, addinRouteAllowed, contentSecurityPolicy, isAddinPage, officeManifest } from './office.ts';

/*
 * Was beim PowerPoint-Add-in schiefgehen kann:
 *
 * Token-Rechte (Allowlist)
 * - Das Token öffnet mehr als Abgleich und Platzhalter-Folien (einfügen, einstellen): Löschen/Ändern
 *   der Verknüpfung, Folien löschen/umsortieren/duplizieren, Präsentation löschen, Durchführungen,
 *   Teilen → alles abgelehnt
 * - Gleicher Pfad, andere Methode (DELETE statt PUT) → abgelehnt
 * - Unbekannte Route (404, kein routeOptions.url) → abgelehnt
 *
 * CSP
 * - Die Ausnahme (Microsoft-CDN, Einbetten durch Office bzw. Google) gilt auch für andere Seiten → nein
 * - Die Google-Seitenleiste bekommt das Microsoft-CDN oder Office-Hosts (oder umgekehrt) → nein
 * - Ähnliche Pfade (/officex, /office/taskpane.html.map, /admin?x=/office/…) bekommen die Ausnahme → nein
 * - Die Add-in-Seite verliert 'wasm-unsafe-eval' (pdf.js) oder 'self' → nein
 *
 * Manifest
 * - Domain fest im Code statt aus APP_ORIGIN; Schrägstrich am Ende doppelt
 * - Sonderzeichen in der Adresse brechen das XML
 * - Gleiche Id für verschiedene Installationen (Office hält sie für dasselbe Add-in)
 *   oder wechselnde Id bei jedem Abruf (jede Installation wäre ein neues Add-in)
 * - Nicht wohlgeformt (offene/verschachtelte Tags)
 */

describe('Add-in-Token: erlaubte Routen', () => {
  it('erlaubt genau die Routen für den Abgleich', () => {
    for (const [method, url] of [
      ['GET', '/api/presentations/:id'],
      ['POST', '/api/presentations/:id/assets'],
      ['PUT', '/api/assets/:asset/thumb'],
      ['PUT', '/api/assets/:asset/hires'],
      ['PUT', '/api/assets/:asset/text'],
      ['PUT', '/api/presentations/:id/source/file'],
      ['POST', '/api/presentations/:id/source/apply'],
      ['GET', '/api/presentations/:id/source/file/:format'],
      ['POST', '/api/presentations/:id/slides/batch'],
      ['PATCH', '/api/slides/:id'],
      ['POST', '/api/presentations/:id/files'],
    ] as const) {
      expect(addinRouteAllowed(method, url), `${method} ${url}`).toBe(true);
    }
  });

  it('lehnt alles andere ab', () => {
    for (const [method, url] of [
      ['DELETE', '/api/presentations/:id/source'],
      ['PUT', '/api/presentations/:id/source'],
      ['PATCH', '/api/presentations/:id/source'],
      ['POST', '/api/presentations/:id/source/check'],
      ['DELETE', '/api/presentations/:id'],
      ['PATCH', '/api/presentations/:id'],
      ['DELETE', '/api/slides/:id'],
      ['PUT', '/api/presentations/:id/order'],
      ['POST', '/api/slides/:id/duplicate'],
      ['POST', '/api/presentations/:id/runs'],
      ['GET', '/api/presentations'],
      ['POST', '/api/presentations/:id/addin/code'],
      ['DELETE', '/api/presentations/:id/source/apply'],
      ['GET', undefined],
    ] as const) {
      expect(addinRouteAllowed(method, url), `${method} ${url}`).toBe(false);
    }
  });
});

describe('CSP', () => {
  const origin = 'https://takepart.example.org';

  it('lässt alle übrigen Seiten unverändert streng', () => {
    const csp = contentSecurityPolicy(origin, false);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('appsforoffice.microsoft.com');
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
  });

  it('erlaubt auf der Add-in-Seite das Microsoft-CDN und das Einbetten durch Office', () => {
    const csp = contentSecurityPolicy(origin, true);
    const script = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    expect(script).toContain("'self'");
    expect(script).toContain("'wasm-unsafe-eval'");
    expect(script).toContain('https://appsforoffice.microsoft.com');
    expect(script).not.toContain("'unsafe-inline'");
    const frame = csp.split('; ').find((d) => d.startsWith('frame-ancestors'))!;
    expect(frame).not.toContain("'none'");
    expect(frame).toContain('https://*.officeapps.live.com');
    expect(frame).not.toMatch(/(^|\s)(\*|https:)(\s|$)/);
  });

  it('erlaubt der Google-Seitenleiste nur das Einbetten durch Google, ohne Microsoft-CDN', () => {
    const csp = contentSecurityPolicy(origin, 'google');
    expect(csp).not.toContain('appsforoffice.microsoft.com');
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    const frame = csp.split('; ').find((d) => d.startsWith('frame-ancestors'))!;
    expect(frame).toContain('https://*.googleusercontent.com');
    expect(frame).not.toContain('officeapps');
    expect(frame).not.toMatch(/(^|\s)(\*|https:)(\s|$)/);
  });

  it('wählt die Ausnahme nur für die Add-in-Seiten', () => {
    expect(addinPageKind('/office/google.html')).toBe('google');
    expect(addinPageKind('/office/taskpane.html')).toBe('office');
    expect(isAddinPage('/office/taskpane.html')).toBe(true);
    expect(isAddinPage('/office/taskpane.html?_host_Info=PowerPoint$Win32$16.01$de-DE')).toBe(true);
    expect(isAddinPage('/office/commands.html')).toBe(true);
    for (const url of [
      '/',
      '/admin',
      '/officex/taskpane.html',
      '/office/taskpane.html.map',
      '/admin?x=/office/taskpane.html',
      '/office/',
      '/office/google.html.map',
    ]) {
      expect(isAddinPage(url), url).toBe(false);
    }
  });
});

describe('Manifest', () => {
  const xml = officeManifest({ APP_ORIGIN: 'https://takepart.example.org/' });

  it('nimmt die Adresse aus APP_ORIGIN, ohne doppelten Schrägstrich', () => {
    expect(xml).toContain('https://takepart.example.org/office/taskpane.html');
    expect(xml).not.toContain('org//');
    const urls = [...xml.matchAll(/DefaultValue="(https?:[^"]+)"/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls) expect(url.startsWith('https://takepart.example.org/')).toBe(true);
  });

  it('hat je Installation eine eigene, aber feste Id', () => {
    const id = (s: string) => /<Id>([^<]+)<\/Id>/.exec(s)![1];
    expect(id(xml)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(id(officeManifest({ APP_ORIGIN: 'https://takepart.example.org' }))).toBe(id(xml));
    expect(id(officeManifest({ APP_ORIGIN: 'https://andere.example.org' }))).not.toBe(id(xml));
  });

  it('übernimmt einen Port und ignoriert einen Pfad in APP_ORIGIN', () => {
    const odd = officeManifest({ APP_ORIGIN: 'https://a.example.org:8443/irgendwo?x=1&y=2' });
    expect(odd).toContain('https://a.example.org:8443/office/taskpane.html');
    expect(odd).not.toContain('irgendwo');
    expect(wellFormed(odd)).toBe(true);
  });

  it('ist wohlgeformt', () => {
    expect(xml.startsWith('<?xml')).toBe(true);
    expect(wellFormed(xml)).toBe(true);
  });
});

/** Einfache Prüfung: jedes geöffnete Element wird in der richtigen Reihenfolge geschlossen, kein rohes & */
function wellFormed(xml: string): boolean {
  if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml)) return false;
  const stack: string[] = [];
  for (const m of xml
    .replace(/<\?[^>]*\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(/<(\/?)([\w:.-]+)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (close) {
      if (stack.pop() !== name) return false;
    } else stack.push(name!);
  }
  return stack.length === 0;
}
