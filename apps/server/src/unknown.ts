import type { RunState } from '@slides/shared';
import { exec, query, type Conn } from './db.ts';

/**
 * „Unbekannte“ Einträge: ohne Namen, nicht simuliert, nicht von der Moderation angelegt und ohne
 * jede Spur (Antworten, Beiträge, Stimmen auf Beiträge, geöffnete Dateien, eigene Gruppen). Solche
 * Einträge entstehen bei jedem Beitritt – und massenhaft per Skript, das nur den Code kennt.
 * Löschen kostet niemanden etwas: Ein echtes Gerät tritt beim nächsten Verbinden neu bei.
 * Nur Unterabfragen auf andere Tabellen – MySQL lehnt DELETE mit Unterabfrage auf `participants` ab (1093).
 */
const WITHOUT_DATA = `p.name IS NULL AND p.fake = 0 AND p.host_added = 0
  AND NOT EXISTS (SELECT 1 FROM responses x WHERE x.participant_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM posts x WHERE x.participant_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM post_votes x WHERE x.participant_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM downloads x WHERE x.participant_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM board_groups x WHERE x.participant_id = p.id)`;

const CHUNK = 1000;

/** IDs, die im Live-Zustand stehen (Handzeichen, Pausen-Rückmeldung, Hilferuf) – das ist Beteiligung */
export function stateParticipantIds(state: RunState): Set<number> {
  const ids = new Set<number>();
  for (const kind of Object.values(state.signals ?? {})) for (const id of Object.keys(kind ?? {})) ids.add(Number(id));
  for (const id of Object.keys(state.pauseVotes ?? {})) ids.add(Number(id));
  for (const entries of Object.values(state.taskHelp ?? {}))
    for (const key of Object.keys(entries)) if (key.startsWith('p')) ids.add(Number(key.slice(1)));
  return ids;
}

/** Kandidaten für „Unbekannte entfernen“ (ohne Blick auf Verbindungen – die kennt nur `live.ts`) */
export async function unknownEntryIds(db: Conn, runId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(db, `SELECT p.id FROM participants p WHERE p.run_id = ? AND ${WITHOUT_DATA}`, [runId]);
  return rows.map((r) => r.id);
}

/**
 * Löscht unbekannte Einträge außer `keep` (verbunden, im Live-Zustand). Die Bedingung steht im
 * DELETE selbst: Antwortet jemand zwischen Abfrage und Löschen, bleibt sein Eintrag.
 * Liefert die Kandidaten, die gelöscht werden sollten (für `live.forget`), und die Anzahl.
 */
export async function removeUnknown(db: Conn, runId: number, keep: ReadonlySet<number>): Promise<{ ids: number[]; removed: number }> {
  const ids = (await unknownEntryIds(db, runId)).filter((id) => !keep.has(id));
  let removed = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    removed += (await exec(db, `DELETE p FROM participants p WHERE p.run_id = ? AND p.id IN (?) AND ${WITHOUT_DATA}`, [runId, chunk]))
      .affectedRows;
  }
  return { ids, removed };
}

/**
 * Räumt alte, nie verbundene Einträge ohne Namen und ohne Spuren (aufgerufen, wenn eine
 * Durchführung an ihre Obergrenze stößt). `connected` = gerade verbundene, die bleiben immer.
 * `minutes`: so alt muss ein Eintrag sein – ein echtes Handy verbindet sich nach Sekunden.
 */
export async function pruneStaleEntries(db: Conn, runId: number, connected: readonly number[], minutes: number): Promise<number> {
  const keep = connected.length ? ' AND p.id NOT IN (?)' : '';
  const result = await exec(
    db,
    `DELETE p FROM participants p WHERE p.run_id = ? AND p.connected_at IS NULL
       AND p.created_at < UTC_TIMESTAMP(3) - INTERVAL ${Math.max(1, Math.floor(minutes))} MINUTE AND ${WITHOUT_DATA}${keep}`,
    connected.length ? [runId, connected] : [runId],
  );
  return result.affectedRows;
}
