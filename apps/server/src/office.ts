import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Config } from './config.ts';

/**
 * PowerPoint-Add-in (Office.js): Manifest, Content-Security-Policy der Add-in-Seiten
 * und die Routen, die ein Add-in-Token benutzen darf. Kopplung und Token in `addin.ts`.
 */

/** Microsoft verlangt office.js von seinem CDN (Store-Richtlinie, Aktualisierungen) */
export const OFFICE_JS = 'https://appsforoffice.microsoft.com/lib/1/hosted/office.js';
const OFFICE_CDN = 'https://appsforoffice.microsoft.com';

/**
 * Wer die Add-in-Seite einbetten darf. PowerPoint im Web lädt das Add-in in einem
 * iframe unter *.officeapps.live.com, das selbst in office.com, SharePoint/OneDrive,
 * Teams oder cloud.microsoft steckt – `frame-ancestors` prüft jede Ebene. Microsoft
 * veröffentlicht keine verbindliche Liste; diese ist aus der Praxis zusammengestellt
 * und nur ohne echtes PowerPoint im Web geprüft. Desktop-PowerPoint bettet nicht ein.
 */
export const OFFICE_FRAME_ANCESTORS = [
  "'self'",
  'https://*.officeapps.live.com',
  'https://*.office.com',
  'https://*.office365.com',
  'https://*.microsoft365.com',
  'https://*.cloud.microsoft',
  'https://*.sharepoint.com',
  'https://*.live.com',
  'https://teams.microsoft.com',
  'https://*.teams.microsoft.com',
];

/**
 * Wer die Seitenleiste für Google Slides einbetten darf: Das Apps Script zeigt sie über
 * HtmlService (iframe unter *.googleusercontent.com in docs.google.com) und bettet darin
 * diese Seite ein. Kein CDN nötig.
 */
export const GOOGLE_FRAME_ANCESTORS = ["'self'", 'https://*.googleusercontent.com', 'https://docs.google.com'];

/** Seiten, die in PowerPoint bzw. Google Slides laufen: nur dort gilt die CSP-Ausnahme */
const ADDIN_PAGES = new Map<string, 'office' | 'google'>([
  ['/office/taskpane.html', 'office'],
  ['/office/commands.html', 'office'],
  ['/office/google.html', 'google'],
]);

export function addinPageKind(url: string): 'office' | 'google' | null {
  return ADDIN_PAGES.get(url.split(/[?#]/, 1)[0] ?? '') ?? null;
}

export function isAddinPage(url: string): boolean {
  return addinPageKind(url) !== null;
}

export function contentSecurityPolicy(origin: string, addin: boolean | 'office' | 'google'): string {
  const kind = addin === true ? 'office' : addin || null;
  // Ältere Safari-Versionen zählen wss: nicht zu 'self' – deshalb explizit.
  const ws = origin.replace(/^http/, 'ws');
  // Add-in: office.js samt der Dateien, die es nachlädt, vom Microsoft-CDN; Einbetten durch Office im Web
  const cdn = kind === 'office' ? ` ${OFFICE_CDN}` : '';
  return [
    "default-src 'self'",
    // WASM für den PDF-Import (pdf.js-Decoder); erlaubt kein JavaScript-eval
    `script-src 'self' 'wasm-unsafe-eval'${cdn}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${ws}${cdn}`,
    `frame-ancestors ${kind === 'office' ? OFFICE_FRAME_ANCESTORS.join(' ') : kind === 'google' ? GOOGLE_FRAME_ANCESTORS.join(' ') : "'none'"}`,
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/**
 * Was ein Add-in-Token darf: den Abgleich einer Präsentation (lesen, Folienbilder
 * hochladen, mit der Datei verknüpfen, Ergebnis anwenden; Google: die Dateien über den
 * Server holen) und TakePart-Folien als Platzhalter einfügen und einstellen (Folien
 * anlegen, ändern, Dateien der Datei-Folie hochladen). Gelöscht wird nur über den Abgleich
 * (Platzhalter weg). Alles andere – auch das Lösen oder Umstellen der Verknüpfung – bleibt
 * der Anmeldung per Cookie vorbehalten.
 */
const ADDIN_ROUTES = new Set([
  'GET /api/presentations/:id',
  'POST /api/presentations/:id/slides/batch',
  'PATCH /api/slides/:id',
  'POST /api/presentations/:id/files',
  'GET /api/presentations/:id/source/file/:format',
  'POST /api/presentations/:id/assets',
  'PUT /api/assets/:asset/thumb',
  'PUT /api/assets/:asset/hires',
  'PUT /api/assets/:asset/text',
  'PUT /api/presentations/:id/source/file',
  'POST /api/presentations/:id/source/apply',
  'POST /api/presentations/:id/addin/progress',
]);

export function addinRouteAllowed(method: string, routeUrl: string | undefined): boolean {
  return !!routeUrl && ADDIN_ROUTES.has(`${method} ${routeUrl}`);
}

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Feste Id je Installation (aus der Adresse) – sonst hielte Office fremde Instanzen für dasselbe Add-in */
function manifestId(origin: string): string {
  const h = createHash('sha256').update(`takepart-office:${origin}`).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Add-in-only-Manifest (XML) für PowerPoint: Seitenbereich plus Knopf „TakePart“ auf
 * der Registerkarte Start. Alle Adressen aus `APP_ORIGIN` – TakePart wird selbst betrieben.
 */
export function officeManifest(config: Pick<Config, 'APP_ORIGIN'>): string {
  const origin = new URL(config.APP_ORIGIN).origin;
  const url = (path: string) => escapeXml(`${origin}${path}`);
  const icons = (indent: string) => [16, 32, 80].map((size) => `${indent}<bt:Image size="${size}" resid="Icon.${size}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- TakePart für PowerPoint – erzeugt von ${url('/')} -->
<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0" xmlns:ov="http://schemas.microsoft.com/office/taskpaneappversionoverrides" xsi:type="TaskPaneApp">
  <Id>${manifestId(origin)}</Id>
  <Version>1.0.0.0</Version>
  <ProviderName>TakePart</ProviderName>
  <DefaultLocale>de-DE</DefaultLocale>
  <DisplayName DefaultValue="TakePart"/>
  <Description DefaultValue="Die geöffnete Präsentation mit TakePart abgleichen: Folienbilder, Sprechernotizen und Animationen."/>
  <IconUrl DefaultValue="${url('/office/icon-32.png')}"/>
  <HighResolutionIconUrl DefaultValue="${url('/office/icon-64.png')}"/>
  <SupportUrl DefaultValue="${url('/')}"/>
  <AppDomains>
    <AppDomain>${escapeXml(origin)}</AppDomain>
  </AppDomains>
  <Hosts>
    <Host Name="Presentation"/>
  </Hosts>
  <DefaultSettings>
    <SourceLocation DefaultValue="${url('/office/taskpane.html')}"/>
  </DefaultSettings>
  <Permissions>ReadWriteDocument</Permissions>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/taskpaneappversionoverrides" xsi:type="VersionOverridesV1_0">
    <Hosts>
      <Host xsi:type="Presentation">
        <DesktopFormFactor>
          <GetStarted>
            <Title resid="GetStarted.Title"/>
            <Description resid="GetStarted.Description"/>
            <LearnMoreUrl resid="GetStarted.LearnMoreUrl"/>
          </GetStarted>
          <FunctionFile resid="Commands.Url"/>
          <ExtensionPoint xsi:type="PrimaryCommandSurface">
            <OfficeTab id="TabHome">
              <Group id="TakePart.Group">
                <Label resid="Group.Label"/>
                <Icon>
${icons('                  ')}
                </Icon>
                <Control xsi:type="Button" id="TakePart.Open">
                  <Label resid="Button.Label"/>
                  <Supertip>
                    <Title resid="Button.Label"/>
                    <Description resid="Button.Tooltip"/>
                  </Supertip>
                  <Icon>
${icons('                    ')}
                  </Icon>
                  <Action xsi:type="ShowTaskpane">
                    <TaskpaneId>TakePartPane</TaskpaneId>
                    <SourceLocation resid="Taskpane.Url"/>
                  </Action>
                </Control>
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
    </Hosts>
    <Resources>
      <bt:Images>
        <bt:Image id="Icon.16" DefaultValue="${url('/office/icon-16.png')}"/>
        <bt:Image id="Icon.32" DefaultValue="${url('/office/icon-32.png')}"/>
        <bt:Image id="Icon.80" DefaultValue="${url('/office/icon-80.png')}"/>
      </bt:Images>
      <bt:Urls>
        <bt:Url id="GetStarted.LearnMoreUrl" DefaultValue="${url('/')}"/>
        <bt:Url id="Commands.Url" DefaultValue="${url('/office/commands.html')}"/>
        <bt:Url id="Taskpane.Url" DefaultValue="${url('/office/taskpane.html')}"/>
      </bt:Urls>
      <bt:ShortStrings>
        <bt:String id="GetStarted.Title" DefaultValue="TakePart ist bereit"/>
        <bt:String id="Group.Label" DefaultValue="TakePart"/>
        <bt:String id="Button.Label" DefaultValue="TakePart"/>
      </bt:ShortStrings>
      <bt:LongStrings>
        <bt:String id="GetStarted.Description" DefaultValue="Auf der Registerkarte Start auf „TakePart“ klicken und die Präsentation mit dem Code aus dem TakePart-Editor verbinden."/>
        <bt:String id="Button.Tooltip" DefaultValue="Diese Präsentation mit TakePart abgleichen"/>
      </bt:LongStrings>
    </Resources>
  </VersionOverrides>
</OfficeApp>
`;
}

export function officeRoutes(app: FastifyInstance, config: Config) {
  const manifest = officeManifest(config);
  app.get('/office/manifest.xml', async (_request, reply) =>
    reply
      .header('Cache-Control', 'no-cache')
      .header('Content-Disposition', 'inline; filename="takepart-powerpoint.xml"')
      .type('application/xml; charset=utf-8')
      .send(manifest),
  );
}
