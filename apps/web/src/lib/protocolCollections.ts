import { api } from './api.ts';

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

/**
 * Sammel-Link für die letzte beendete Durchführung einer Präsentation („Teilen“ in der Liste). Gibt es schon
 * einen gültigen nur für sie, gilt der weiter – mit seinen Einstellungen. Neu: ohne Namen, mit Folien und
 * Dateien (wie beim Beenden einer Durchführung). `null` = noch keine beendet.
 */
export async function shareLastRun(presentationId: number): Promise<Collection | null> {
  const [runs, collections] = await Promise.all([api<PickableRun[]>('/api/protocol-runs'), api<Collection[]>('/api/protocol-collections')]);
  const run = runs.find((r) => r.presentationId === presentationId);
  if (!run) return null;
  const valid = (c: Collection) => !c.expiresAt || new Date(c.expiresAt).getTime() > Date.now();
  const existing = collections.find((c) => c.runIds.length === 1 && c.runIds[0] === run.id && valid(c));
  if (existing) return existing;
  return api<Collection>('/api/protocol-collections', {
    body: { title: run.title, runIds: [run.id], names: false, slides: true, files: true, expiresAt: endOfDay(defaultExpiry()) },
  });
}
