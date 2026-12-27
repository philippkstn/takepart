/** Beendete Durchführung zur Auswahl (`GET /api/protocol-runs`, neueste zuerst) */
export interface PickableRun {
  id: number;
  presentationId: number;
  title: string;
  startedAt: string;
  endedAt: string;
  participants: number;
}

/** Sammel-Link (`GET /api/protocol-collections`) */
export interface Collection {
  id: number;
  title: string;
  url: string;
  names: boolean;
  slides: boolean;
  files: boolean;
  expiresAt: string | null;
  runIds: number[];
}

const DEFAULT_EXPIRY_DAYS = 30;

export function dateInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const endOfDay = (date: string) => new Date(`${date}T23:59:59.999`).toISOString();
/** Vorgeschlagener Ablauf eines neuen Sammel-Links (`YYYY-MM-DD`) */
export const defaultExpiry = () => dateInput(new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86_400_000));

/** Eingaben im Dialog */
export interface CollectionDraft {
  title: string;
  runIds: number[];
  withoutNames: boolean;
  slides: boolean;
  files: boolean;
  /** `YYYY-MM-DD` (Ortszeit) oder `null` = läuft nicht ab */
  expiry: string | null;
}

/** Im Dialog geöffnet: neuer (`id: null`) oder vorhandener Sammel-Link */
export interface EditedCollection {
  id: number | null;
  draft: CollectionDraft;
}

export function newDraft(runIds: number[], title: string): CollectionDraft {
  return {
    title,
    runIds,
    withoutNames: false,
    slides: false,
    files: false,
    expiry: defaultExpiry(),
  };
}

export function editDraft(c: Collection, runs: PickableRun[]): EditedCollection {
  const known = new Set(runs.map((r) => r.id));
  return {
    id: c.id,
    draft: {
      title: c.title,
      runIds: c.runIds.filter((id) => known.has(id)),
      withoutNames: !c.names,
      slides: c.slides,
      files: c.files,
      expiry: c.expiresAt ? dateInput(new Date(c.expiresAt)) : null,
    },
  };
}

/** Datum mit Uhrzeit – mehrere Durchführungen am selben Tag bleiben unterscheidbar */
export const runDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
};
