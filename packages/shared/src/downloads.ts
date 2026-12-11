import { hasDownloads, type Slide, type SlideConfigs } from './slides.ts';
import type { RunState } from './state.ts';

/** Datei-Folie, wie Beamer und Handys sie bekommen: ohne Kennungen (die sind das Zugriffsrecht) */
export type PublicFiles<C> = Omit<C, 'files' | 'links'> & {
  files: { name: string; size: number }[];
  /** Nur die Bezeichnung – Freigabelinks (SharePoint, OneDrive …) sind ebenfalls Zugriffsrechte */
  links: { label: string }[];
};
export type PublicDownloadConfig = PublicFiles<SlideConfigs['download']>;
/** Aufgaben-Folie, wie Beamer und Handys sie bekommen (Unterlagen ohne Kennungen) */
export type PublicTasksConfig = PublicFiles<SlideConfigs['tasks']>;

/** Unterlagen einer Folie (Datei- oder Aufgaben-Folie) ohne Kennungen und Link-Adressen */
export function publicDownloadConfig<C extends Pick<SlideConfigs['download'], 'files' | 'links'>>(config: C): PublicFiles<C> {
  return {
    ...config,
    files: config.files.map(({ name, size }) => ({ name, size })),
    links: (config.links ?? []).map(({ label }) => ({ label })),
  };
}

/**
 * Link zum Herunterladen (ohne Anmeldung – die zufällige Kennung ist die Zugriffskontrolle).
 * Der Name im Pfad wird zum Dateinamen: so gilt der in der Folie umbenannte Name, auch wenn
 * zwei Folien (Kopie) dieselbe Datei verschieden benennen.
 */
export const fileUrl = (id: string, name: string) => `/api/files/${id}/${encodeURIComponent(name)}`;

/** Dateinamen bereinigen: keine Steuerzeichen, keine Pfade, höchstens `max` Zeichen */
export function cleanFileName(name: string, max = 200): string {
  return name
    .replace(/\p{Cc}/gu, '')
    .replace(/[/\\]/g, '_')
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * Neuer Name für eine hochgeladene Datei: Die echte Endung bleibt immer erhalten (sonst ließe sich
 * die Datei auf dem Handy nicht öffnen) – fehlt sie oder steht eine andere da, kommt sie dazu.
 */
export function renamedFile(requested: string, original: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(original)?.[0] ?? '';
  const base = cleanFileName(requested, 200 - ext.length);
  if (!base) return original;
  if (!ext || base.toLowerCase().endsWith(ext.toLowerCase())) return base;
  return base + ext;
}

/** Schlüssel eines Eintrags für „wer hat geöffnet“: Dateien über ihre Kennung, Links über ihre Adresse (FNV-1a) */
export function downloadItemKey(item: { id: string } | { url: string }): string {
  if ('id' in item) return `f:${item.id}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < item.url.length; i++) {
    h ^= item.url.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `l:${(h >>> 0).toString(36)}`;
}

/** Freigegebene Unterlagen für die Kopfzeile der Teilnehmenden */
export interface DownloadItem {
  slideId: number;
  title: string;
  files: { name: string; size: number; url: string; key: string }[];
  links: { label: string; url: string; key: string }[];
}

/** Freigegebene Folien mit Unterlagen (Datei- und Aufgaben-Folien) in Folienreihenfolge; gelöschte, andere und leere fallen weg */
export function releasedDownloads(slides: readonly Slide[], released: readonly number[] | undefined): DownloadItem[] {
  if (!released?.length) return [];
  const set = new Set(released);
  return slides.flatMap((s): DownloadItem[] =>
    hasDownloads(s) && set.has(s.id) && s.config.files.length + (s.config.links?.length ?? 0) > 0
      ? [
          {
            slideId: s.id,
            title: s.config.title,
            files: s.config.files.map((f) => ({ name: f.name, size: f.size, url: fileUrl(f.id, f.name), key: downloadItemKey(f) })),
            links: (s.config.links ?? []).map(({ label, url }) => ({ label, url, key: downloadItemKey({ url }) })),
          },
        ]
      : [],
  );
}

/** Wer hat welche Unterlagen geöffnet – nur fürs Steuerpult (Namen, keine IDs) */
export interface DownloadStats {
  slideId: number;
  title: string;
  /** Je Eintrag: wie viele Personen ihn geöffnet haben */
  items: { kind: 'file' | 'link'; label: string; count: number }[];
  /** Personen mit Namen, alphabetisch, mit Anzahl geöffneter Einträge */
  people: { name: string; items: number }[];
  /** Personen ohne Namen, die etwas geöffnet haben */
  unnamed: number;
  /** Personen insgesamt, die etwas geöffnet haben */
  total: number;
}

export interface DownloadRow {
  participantId: number;
  slideId: number;
  item: string;
}

/** Datei-Folien, die freigegeben sind oder schon Meldungen haben – in Folienreihenfolge */
export function downloadStats(
  slides: readonly Slide[],
  released: readonly number[] | undefined,
  rows: readonly DownloadRow[],
  names: ReadonlyMap<number, string>,
): DownloadStats[] {
  const shown = new Set(released ?? []);
  for (const r of rows) shown.add(r.slideId);
  return slides.flatMap((s): DownloadStats[] => {
    if (!hasDownloads(s) || !shown.has(s.id)) return [];
    const entries = [
      ...s.config.files.map((f) => ({ key: downloadItemKey(f), kind: 'file' as const, label: f.name })),
      ...(s.config.links ?? []).map((l) => ({ key: downloadItemKey(l), kind: 'link' as const, label: l.label })),
    ];
    const keys = new Set(entries.map((e) => e.key));
    const byItem = new Map<string, Set<number>>();
    const byPerson = new Map<number, number>();
    for (const r of rows) {
      if (r.slideId !== s.id || !keys.has(r.item)) continue;
      const who = byItem.get(r.item) ?? new Set<number>();
      if (who.has(r.participantId)) continue;
      who.add(r.participantId);
      byItem.set(r.item, who);
      byPerson.set(r.participantId, (byPerson.get(r.participantId) ?? 0) + 1);
    }
    if (!shown.has(s.id) || (!released?.includes(s.id) && byPerson.size === 0)) return [];
    const people: DownloadStats['people'] = [];
    let unnamed = 0;
    for (const [id, items] of byPerson) {
      const name = names.get(id);
      if (name === undefined) unnamed++;
      else people.push({ name, items });
    }
    people.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    return [
      {
        slideId: s.id,
        title: s.config.title,
        items: entries.map((e) => ({ kind: e.kind, label: e.label, count: byItem.get(e.key)?.size ?? 0 })),
        people,
        unnamed,
        total: byPerson.size,
      },
    ];
  });
}

/** Beim Erreichen einer Datei-Folie mit „automatisch freigeben“ freigeben (verändert `state`) */
export function releaseOnShow(state: RunState, slide: Slide | undefined) {
  if (!slide || !hasDownloads(slide) || !slide.config.releaseOnShow) return;
  if (state.downloads?.includes(slide.id)) return;
  state.downloads = [...(state.downloads ?? []), slide.id];
}

/** `Content-Disposition`: immer als Anhang; ASCII-Ersatz plus RFC 5987 für Umlaute */
export function contentDisposition(name: string): string {
  const clean = cleanFileName(name) || 'datei';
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
