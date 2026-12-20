import type { SlideSchedule } from './schedule.ts';
import type { SlideType } from './slides.ts';
import { sameValue } from './editing.ts';

/**
 * Versionen einer Präsentation (Schnappschuss, wie ihn der Server speichert) und
 * der Vergleich zweier Versionen für die Zeitleiste im Versionen-Dialog.
 */

export interface VersionSlide {
  id: number;
  type: SlideType;
  config: Record<string, unknown>;
  notes: string;
  schedule: SlideSchedule;
  sourceKey: string | null;
  /** Abschnitt, der an dieser Folie beginnt (fehlt in älteren Versionen und ohne Abschnitt) */
  section?: string | null;
  /** Ausgeblendet (beim Blättern übersprungen; fehlt in älteren Versionen und bei sichtbaren Folien) */
  skipped?: boolean;
}

export interface VersionSnapshot {
  v: 1;
  presentation: { title: string; brandId: number | null; shareSlides: boolean; targetMinutes: number | null };
  slides: VersionSlide[];
}

export type SlideChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface SlideChange {
  id: number;
  type: SlideType;
  title: string;
  kind: SlideChangeKind;
  /** Geänderte Felder: Schlüssel der Konfiguration, `notes`, `schedule`, `position` */
  fields: string[];
}

export interface VersionDiff {
  /** Erste Version – es gibt nichts zum Vergleichen */
  initial: boolean;
  /** Geänderte Einstellungen der Präsentation (`title`, `brandId`, …) */
  meta: string[];
  slides: SlideChange[];
}

/** Überschrift einer Folie aus ihrer Konfiguration (für Listen) */
export function versionSlideTitle(config: Record<string, unknown>): string {
  for (const key of ['title', 'question', 'prompt', 'text']) {
    const v = config[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
  }
  return '';
}

/** Welche Felder unterscheiden sich (ohne Position) */
function changedFields(a: VersionSlide, b: VersionSlide): string[] {
  const keys = [...new Set([...Object.keys(a.config), ...Object.keys(b.config)])].filter((k) => !sameValue(a.config[k], b.config[k]));
  if (a.notes !== b.notes) keys.push('notes');
  if (!sameValue(a.schedule, b.schedule)) keys.push('schedule');
  if ((a.section ?? null) !== (b.section ?? null)) keys.push('section');
  if (!!a.skipped !== !!b.skipped) keys.push('skipped');
  return keys;
}

/**
 * Folien, die ihre Reihenfolge behalten: die längste gemeinsame Teilfolge beider
 * Listen (gleiche, eindeutige IDs), bei mehreren gleich langen die mit den frühesten
 * Stellen in `prev`. Über die längste aufsteigende Teilfolge der Stellen in `next`
 * in O(n log n) – eine LCS-Tabelle bräuchte n·m Speicher.
 */
function stableOrder(prev: number[], next: number[]): Set<number> {
  const at = new Map(next.map((id, i) => [id, i]));
  const pos = prev.map((id) => at.get(id)!);
  const n = pos.length;
  // longest[i] = Länge der längsten aufsteigenden Teilfolge, die bei i beginnt (von hinten:
  // absteigende Folge der Stellen, `tails[k]` = größte Startstelle einer Folge der Länge k+1)
  const longest = Array.from<number>({ length: n }).fill(0);
  const tails: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = pos[i]!;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! > p) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = p;
    longest[i] = lo + 1;
  }
  // Von vorn: jede Stelle nehmen, die noch zu einer längsten Folge passt
  const stay = new Set<number>();
  let need = tails.length;
  let last = -1;
  for (let i = 0; i < n && need > 0; i++) {
    if (longest[i] === need && pos[i]! > last) {
      stay.add(prev[i]!);
      last = pos[i]!;
      need--;
    }
  }
  return stay;
}

/** Was hat sich von `prev` zu `next` geändert? */
export function diffVersions(prev: VersionSnapshot | null, next: VersionSnapshot): VersionDiff {
  if (!prev) return { initial: true, meta: [], slides: [] };
  const meta = (Object.keys(next.presentation) as (keyof VersionSnapshot['presentation'])[]).filter(
    (k) => !sameValue(prev.presentation[k], next.presentation[k]),
  );
  const before = new Map(prev.slides.map((s) => [s.id, s]));
  const after = new Set(next.slides.map((s) => s.id));

  // Verschoben: gemeinsame Folien außerhalb der längsten gleich geordneten Folge
  const commonPrev = prev.slides.filter((s) => after.has(s.id)).map((s) => s.id);
  const commonNext = next.slides.filter((s) => before.has(s.id)).map((s) => s.id);
  const stay = stableOrder(commonPrev, commonNext);

  const slides: SlideChange[] = [];
  for (const s of next.slides) {
    const old = before.get(s.id);
    const entry = { id: s.id, type: s.type, title: versionSlideTitle(s.config) };
    if (!old) {
      slides.push({ ...entry, kind: 'added', fields: [] });
      continue;
    }
    const fields = changedFields(old, s);
    const moved = !stay.has(s.id);
    if (fields.length > 0) slides.push({ ...entry, kind: 'changed', fields: moved ? [...fields, 'position'] : fields });
    else if (moved) slides.push({ ...entry, kind: 'moved', fields: ['position'] });
  }
  for (const s of prev.slides) {
    if (!after.has(s.id)) slides.push({ id: s.id, type: s.type, title: versionSlideTitle(s.config), kind: 'removed', fields: [] });
  }
  return { initial: false, meta, slides };
}

/** Bezeichnungen der häufigsten Felder; alles andere heißt „Einstellungen“ */
export const CHANGE_FIELD_LABELS: Record<string, string> = {
  title: 'Titel',
  body: 'Text',
  question: 'Frage',
  prompt: 'Frage',
  text: 'Text',
  task: 'Aufgabe',
  options: 'Antworten',
  choices: 'Auswahl',
  correct: 'Lösung',
  asset: 'Folienbild',
  width: 'Folienbild',
  height: 'Folienbild',
  builds: 'Animationen',
  columns: 'Bereiche',
  lanes: 'Bahnen',
  scales: 'Kriterien',
  board: 'Wand',
  mode: 'Art',
  notes: 'Notizen',
  schedule: 'Ablaufplan',
  section: 'Abschnitt',
  skipped: 'Ausgeblendet',
  position: 'Reihenfolge',
  startHidden: 'Aufdecken',
  showJoin: 'Beitritt',
  brandId: 'Branding',
  shareSlides: 'Folien bei den Teilnehmenden',
  targetMinutes: 'Dauer',
};

/** Feldnamen für die Anzeige, ohne Doppelte: „Titel, Antworten, Einstellungen“ */
export function changeFieldLabels(fields: string[]): string[] {
  return [...new Set(fields.map((f) => CHANGE_FIELD_LABELS[f] ?? 'Einstellungen'))];
}
