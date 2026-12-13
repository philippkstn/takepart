import { hasDownloads, type Slide, type SlideConfigs } from './slides.ts';
import type { RunState } from './state.ts';

/** Datei-Folie, wie Beamer und Handys sie bekommen: ohne Kennungen (die sind das Zugriffsrecht) */
export type PublicFiles<C> = Omit<C, 'files' | 'links'> & {
  files: { name: string; size: number }[];
  /** Nur die Bezeichnung – Freigabelinks (SharePoint, OneDrive …) sind ebenfalls Zugriffsrechte */
  links: { label: string }[];
};
export type PublicDownloadConfig = PublicFiles<SlideConfigs['download']>;
/**
 * Aufgaben-Folie, wie Beamer und Handys sie bekommen: Unterlagen ohne Kennungen, nur die für
 * diese Person sichtbaren (`visibleTaskItems`), ohne Ziele (deren Schlüssel enthalten die
 * Dateikennungen) und ohne Treffpunkte (Links sind Zugangsdaten – den eigenen liefert
 * `ParticipantView.taskTeam`, Räume auf dem Beamer `TaskGroupView.place`)
 */
export type PublicTasksConfig = Omit<PublicFiles<SlideConfigs['tasks']>, 'places' | 'targets'>;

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
/** `open`: im Browser öffnen (`?open=1`, der Server prüft selbst, ob das geht) */
export const fileUrl = (id: string, name: string, open = false) => `/api/files/${id}/${encodeURIComponent(name)}${open ? '?open=1' : ''}`;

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
  /** `open`: im Browser (neuer Tab) statt herunterladen – nur PDFs (`opensInBrowser`) */
  files: { name: string; size: number; url: string; key: string; open: boolean }[];
  links: { label: string; url: string; key: string }[];
}

/**
 * Wer schaut auf eine Aufgaben-Folie (`taskAudienceAt`): `groups` = Gruppen gelten (Einteilung
 * davor, nicht abgeschaltet), `team` = eigene Gruppe (null: keine), `step` = erreichte
 * Unteraufgabe (null: Phasen nicht gestartet, unendlich: Folie liegt hinter der aktuellen).
 */
export interface TaskAudience {
  groups: boolean;
  team: number | null;
  step: number | null;
}

/** Ohne Angabe der Person: keine Gruppe, keine Unteraufgabe erreicht – nur Unterlagen für alle */
const NOBODY: TaskAudience = { groups: true, team: null, step: null };

type TaskTarget = { group: number | null; step: number | null };

/**
 * Ziele der Unterlagen einer Aufgaben-Folie je Schlüssel. Verwaiste Einträge (Datei/Link nicht
 * mehr da) gelten nicht; ein Schritt hinter der letzten Unteraufgabe zählt als letzte.
 */
function taskTargetMap(config: Partial<Pick<SlideConfigs['tasks'], 'files' | 'links' | 'targets' | 'steps'>>): Map<string, TaskTarget> {
  const keys = new Set([...(config.files ?? []).map(downloadItemKey), ...(config.links ?? []).map(downloadItemKey)]);
  const last = config.steps ? Math.max(0, config.steps.length - 1) : Number.POSITIVE_INFINITY;
  const map = new Map<string, TaskTarget>();
  for (const t of config.targets ?? []) {
    if (!keys.has(t.key) || map.has(t.key)) continue;
    const group = t.group ?? null;
    const step = t.step === null || t.step === undefined ? null : Math.min(t.step, last);
    if (group === null && step === null) continue;
    map.set(t.key, { group, step });
  }
  return map;
}

/** Darf diese Person den Eintrag sehen? Gruppen-Ziele nur, wenn Gruppen gelten (sonst bekäme ihn niemand) */
function targetOpen(target: TaskTarget | undefined, audience: TaskAudience): boolean {
  if (!target) return true;
  if (target.group !== null && audience.groups && audience.team !== target.group) return false;
  if (target.step !== null && (audience.step === null || audience.step < target.step)) return false;
  return true;
}

/**
 * Unterlagen einer Aufgaben-Folie, die diese Person sehen darf – Zugriffskontrolle: Kennungen
 * und Adressen fremder Gruppen bzw. noch nicht erreichter Unteraufgaben verlassen den Server nie.
 * Für Datei-Folien (ohne `targets`) alles.
 */
export function visibleTaskItems<
  C extends Partial<Pick<SlideConfigs['tasks'], 'targets' | 'steps'>> & Pick<SlideConfigs['download'], 'files' | 'links'>,
>(config: C, audience: TaskAudience): Pick<C, 'files' | 'links'> {
  const targets = taskTargetMap(config);
  if (targets.size === 0) return { files: config.files, links: config.links ?? [] };
  return {
    files: config.files.filter((f) => targetOpen(targets.get(downloadItemKey(f)), audience)),
    links: (config.links ?? []).filter((l) => targetOpen(targets.get(downloadItemKey(l)), audience)),
  };
}

/** Ziele bereinigen (Editor, Speichern): nur vorhandene Einträge, je Eintrag einer, keine wirkungslosen */
export function pruneTaskTargets(
  config: Partial<Pick<SlideConfigs['tasks'], 'files' | 'links' | 'targets' | 'steps'>>,
): SlideConfigs['tasks']['targets'] {
  return [...taskTargetMap({ ...config, steps: undefined })].map(([key, t]) => ({ key, ...t }));
}

/** Aufgaben-Folie für Beamer, Handys und geteilte Links: nur sichtbare Unterlagen ohne Kennungen, ohne Ziele und Treffpunkte */
export function publicTasksConfig(config: SlideConfigs['tasks'], audience: TaskAudience = NOBODY): PublicTasksConfig {
  const { places: _places, targets: _targets, ...rest } = config;
  return publicDownloadConfig({ ...rest, ...visibleTaskItems(config, audience) });
}

/** Kopie/Import mit neuen Dateikennungen: `f:`-Schlüssel umschreiben, unbekannte Dateien fallen weg */
export function remapTaskTargets(
  targets: SlideConfigs['tasks']['targets'] | undefined,
  map: (id: string) => string | undefined,
): SlideConfigs['tasks']['targets'] {
  return (targets ?? []).flatMap((t) => {
    if (!t.key.startsWith('f:')) return [t];
    const id = map(t.key.slice(2));
    return id ? [{ ...t, key: `f:${id}` }] : [];
  });
}

/** Ziel eines Eintrags (für die Anzeige im Steuerpult); null = für alle, sofort */
export function taskTargetOf(
  config: Partial<Pick<SlideConfigs['tasks'], 'files' | 'links' | 'targets' | 'steps'>>,
  key: string,
): TaskTarget | null {
  return taskTargetMap(config).get(key) ?? null;
}

/**
 * Freigegebene Folien mit Unterlagen (Datei- und Aufgaben-Folien) in Folienreihenfolge; gelöschte,
 * andere und leere fallen weg. `audienceOf`: wer schaut (Aufgaben-Folien mit Unterlagen je Gruppe
 * bzw. Unteraufgabe) – ohne nur die Unterlagen für alle.
 */
export function releasedDownloads(
  slides: readonly Slide[],
  released: readonly number[] | undefined,
  audienceOf: (slide: Slide) => TaskAudience = () => NOBODY,
): DownloadItem[] {
  if (!released?.length) return [];
  const set = new Set(released);
  return slides.flatMap((s): DownloadItem[] => {
    if (!hasDownloads(s) || !set.has(s.id)) return [];
    const { files, links } =
      s.type === 'tasks' ? visibleTaskItems(s.config, audienceOf(s)) : { files: s.config.files, links: s.config.links ?? [] };
    if (files.length + links.length === 0) return [];
    return [
      {
        slideId: s.id,
        title: s.config.title,
        files: files.map((f) => {
          const open = opensInBrowser(f);
          return { name: f.name, size: f.size, url: fileUrl(f.id, f.name, open), key: downloadItemKey(f), open };
        }),
        links: links.map(({ label, url }) => ({ label, url, key: downloadItemKey({ url }) })),
      },
    ];
  });
}

/** Wer hat welche Unterlagen geöffnet – nur fürs Steuerpult (Namen, keine IDs) */
export interface DownloadStats {
  slideId: number;
  title: string;
  /** Je Eintrag: wie viele Personen ihn geöffnet haben; Aufgaben-Folie: nur für Gruppe/ab Unteraufgabe (Index) */
  items: { kind: 'file' | 'link'; label: string; count: number; group: number | null; step: number | null }[];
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
    const targets = s.type === 'tasks' ? taskTargetMap(s.config) : new Map<string, TaskTarget>();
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
        items: entries.map((e) => ({
          kind: e.kind,
          label: e.label,
          count: byItem.get(e.key)?.size ?? 0,
          group: targets.get(e.key)?.group ?? null,
          step: targets.get(e.key)?.step ?? null,
        })),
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
const isPdf = (name: string) => downloadMime(name) === 'application/pdf';

/** Lässt sich die Datei im Browser öffnen (neuer Tab)? Nur PDFs – alles andere liefe auf unserer Domain. */
export const canOpenInBrowser = (name: string) => isPdf(name);

/** Datei im Browser öffnen statt herunterladen: PDFs ohne Wahl ja, `open: false` = herunterladen */
export function opensInBrowser(file: { name: string; open?: boolean }): boolean {
  return canOpenInBrowser(file.name) && (file.open ?? true);
}

/**
 * `Content-Disposition` für `?open=1`: inline nur, wenn die hochgeladene Datei (`stored`, bestimmt den
 * Inhaltstyp) und der gezeigte Name PDFs sind – sonst wie immer als Anhang.
 */
export function inlineDisposition(stored: string, name: string): string {
  const header = contentDisposition(name);
  return isPdf(stored) && isPdf(name) ? header.replace(/^attachment;/, 'inline;') : header;
}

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
