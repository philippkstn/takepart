import type { Slide, SlideConfigs } from './slides.ts';
import type { RunState } from './state.ts';

/** Datei-Folie, wie Beamer und Handys sie bekommen: ohne Kennungen (die sind das Zugriffsrecht) */
export type PublicDownloadConfig = Omit<SlideConfigs['download'], 'files' | 'links'> & {
  files: { name: string; size: number }[];
  /** Nur die Bezeichnung – Freigabelinks (SharePoint, OneDrive …) sind ebenfalls Zugriffsrechte */
  links: { label: string }[];
};

export function publicDownloadConfig(config: SlideConfigs['download']): PublicDownloadConfig {
  return {
    ...config,
    files: config.files.map(({ name, size }) => ({ name, size })),
    links: (config.links ?? []).map(({ label }) => ({ label })),
  };
}

/** Link zum Herunterladen (ohne Anmeldung – die zufällige Kennung ist die Zugriffskontrolle) */
export const fileUrl = (id: string) => `/api/files/${id}`;

/** Freigegebene Unterlagen für die Kopfzeile der Teilnehmenden */
export interface DownloadItem {
  slideId: number;
  title: string;
  files: { name: string; size: number; url: string }[];
  links: { label: string; url: string }[];
}

/** Freigegebene Datei-Folien in Folienreihenfolge; gelöschte, andere und leere fallen weg */
export function releasedDownloads(slides: readonly Slide[], released: readonly number[] | undefined): DownloadItem[] {
  if (!released?.length) return [];
  const set = new Set(released);
  return slides.flatMap((s): DownloadItem[] =>
    s.type === 'download' && set.has(s.id) && s.config.files.length + (s.config.links?.length ?? 0) > 0
      ? [
          {
            slideId: s.id,
            title: s.config.title,
            files: s.config.files.map((f) => ({ name: f.name, size: f.size, url: fileUrl(f.id) })),
            links: (s.config.links ?? []).map(({ label, url }) => ({ label, url })),
          },
        ]
      : [],
  );
}

/** Beim Erreichen einer Datei-Folie mit „automatisch freigeben“ freigeben (verändert `state`) */
export function releaseOnShow(state: RunState, slide: Slide | undefined) {
  if (slide?.type !== 'download' || !slide.config.releaseOnShow) return;
  if (state.downloads?.includes(slide.id)) return;
  state.downloads = [...(state.downloads ?? []), slide.id];
}

/** `Content-Disposition`: immer als Anhang; ASCII-Ersatz plus RFC 5987 für Umlaute */
export function contentDisposition(name: string): string {
  const clean =
    name
      .replace(/\p{Cc}/gu, '')
      .replace(/[/\\]/g, '_')
      .trim() || 'datei';
  const ascii =
    clean
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\]/g, '_')
      .trim() || 'datei';
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
};

/** Dateityp nach Endung – nie HTML/SVG/XML (würde der Browser als Seite ausführen), Unbekanntes als Binärdaten */
export function downloadMime(name: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || 'application/octet-stream';
}

/** Dateigröße lesbar, z. B. „1,4 MB“ */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}
