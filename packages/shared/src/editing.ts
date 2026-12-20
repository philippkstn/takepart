/**
 * Gemeinsames Bearbeiten einer Präsentation: Rollen, Nachrichten des Editor-
 * WebSockets und das Zusammenführen paralleler Änderungen an einer Folie.
 */

export type PresentationRole = 'view' | 'edit' | 'host' | 'edit_host' | 'owner';

export const ROLE_LABELS: Record<PresentationRole, string> = {
  view: 'Ansehen',
  edit: 'Bearbeiten',
  host: 'Moderieren',
  edit_host: 'Bearbeiten & Moderieren',
  owner: 'Vollzugriff',
};

export const ROLE_HINTS: Record<Exclude<PresentationRole, 'owner'>, string> = {
  view: 'Nur ansehen – nicht bearbeiten, duplizieren oder durchführen',
  edit: 'Folien bearbeiten, duplizieren, Versionen wiederherstellen, exportieren (mit allen Ergebnissen und Namen)',
  host: 'Durchführen, steuern, das Archiv sehen und duplizieren – nicht bearbeiten',
  edit_host: 'Bearbeiten und durchführen – alles außer löschen, teilen und Branding wählen',
};

/** Was sich mit einer Präsentation tun lässt (Server prüft je Route, die Oberfläche blendet danach ein) */
export type Permission = 'view' | 'duplicate' | 'edit' | 'host' | 'owner';

/**
 * Rechte je Rolle. Bewusst keine Rangfolge: Moderieren darf durchführen, aber
 * nicht bearbeiten; Bearbeiten darf bearbeiten, aber nicht durchführen.
 */
const PERMISSIONS: Record<PresentationRole, readonly Permission[]> = {
  view: ['view'],
  edit: ['view', 'duplicate', 'edit'],
  host: ['view', 'duplicate', 'host'],
  edit_host: ['view', 'duplicate', 'edit', 'host'],
  owner: ['view', 'duplicate', 'edit', 'host', 'owner'],
};

export const can = (role: PresentationRole | null | undefined, permission: Permission) => !!role && PERMISSIONS[role].includes(permission);

/** Wer gerade im Editor ist (nur flüchtig, an der Verbindung) */
export interface EditorPresence {
  /** Kennung des Browser-Tabs */
  id: string;
  name: string;
  slideId: number | null;
}

/** Was sich geändert hat – der Editor lädt daraufhin neu */
export interface EditChange {
  /** Tab, der die Änderung auslöste (der ignoriert sie) */
  by: string | null;
  /** Benutzername der ändernden Person */
  who: string | null;
  /** Betroffene Folien; ohne Angabe: alles neu laden */
  slides?: number[];
  /** Folien hinzugefügt, gelöscht oder umsortiert */
  structure?: boolean;
  /** Versionen oder Google-Verknüpfung geändert */
  versions?: boolean;
  source?: boolean;
}

export type EditorServerMessage =
  | { type: 'presence'; editors: EditorPresence[]; self: string }
  | ({ type: 'changed' } & EditChange)
  /** Zugriff entzogen oder Präsentation gelöscht */
  | { type: 'gone' }
  /** Stand des PowerPoint-Add-ins beim Schicken (flüchtig, nur für die Anzeige im Editor) */
  | ({ type: 'addin-progress' } & AddinProgress);

/**
 * Wie weit das PowerPoint-Add-in mit dem Schicken ist: `prepare` (Präsentation aus PowerPoint holen,
 * ggf. Folie `done` von `total` rendern), `pages` (Folie `done` von `total` hochladen), `saving`,
 * `done` (fertig), `error` (abgebrochen, `message` wie im Seitenbereich).
 */
export interface AddinProgress {
  step: 'prepare' | 'pages' | 'saving' | 'done' | 'error';
  done?: number;
  total?: number;
  message?: string;
}

export type EditorClientMessage = { type: 'focus'; slideId: number | null };

/** Kennung eines Editor-Tabs (Header `X-Edit-Client`) */
export const EDIT_CLIENT_PATTERN = /^[A-Za-z0-9_-]{8,40}$/;

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, stable((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** JSON mit sortierten Schlüsseln – gleiche Inhalte ergeben gleiche Zeichenketten */
export const stableJson = (value: unknown) => JSON.stringify(stable(value)) ?? 'undefined';

export const sameValue = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/**
 * Drei-Wege-Zusammenführung auf oberster Ebene einer Folienkonfiguration.
 * Je Feld gilt: Wer es geändert hat, gewinnt; haben beide es verschieden
 * geändert, ist das ein Konflikt (dann bleibt der fremde Wert im Ergebnis).
 */
export function mergeConfig(
  base: Record<string, unknown>,
  mine: Record<string, unknown>,
  theirs: Record<string, unknown>,
): { merged: Record<string, unknown>; conflicts: string[] } {
  const merged: Record<string, unknown> = {};
  const conflicts: string[] = [];
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base)])) {
    const b = base[key];
    const m = mine[key];
    const t = theirs[key];
    let value: unknown;
    if (sameValue(m, b) || sameValue(m, t)) value = t;
    else if (sameValue(t, b)) value = m;
    else {
      conflicts.push(key);
      value = t;
    }
    if (value !== undefined) merged[key] = value;
  }
  return { merged, conflicts };
}

/**
 * Wert, den das Eingabefeld zeigt, wenn der Server `saved` gespeichert hat, hier aber `typed` steht:
 * Hat der Server nur Leerraum am Rand entfernt (auch in Listen/Objekten), bleibt das Getippte –
 * sonst verschwände ein gerade getipptes Leerzeichen. Sonst gilt der gespeicherte Wert.
 */
function keepTyped(saved: unknown, typed: unknown): unknown {
  if (typeof saved === 'string' && typeof typed === 'string') return typed.trim() === saved ? typed : saved;
  if (Array.isArray(saved) && Array.isArray(typed) && saved.length === typed.length) {
    return saved.map((v, i) => keepTyped(v, typed[i]));
  }
  if (isPlainObject(saved) && isPlainObject(typed)) {
    const keys = Object.keys(saved);
    if (keys.length !== Object.keys(typed).length || !keys.every((k) => k in typed)) return saved;
    return Object.fromEntries(keys.map((k) => [k, keepTyped(saved[k], typed[k])]));
  }
  return saved;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Entwurf und Basis nach dem Speichern: `base` war die Basis der Anfrage, `sent` wurde geschickt,
 * `draft` steht jetzt im Formular, `saved` hat der Server gespeichert (bereinigt, ggf. mit
 * Änderungen anderer zusammengeführt).
 *
 * Entwurf je Feld: seit dem Senden geändert → Entwurf; sonst der gespeicherte Wert (bloß
 * gekürzter Leerraum bleibt wie getippt). Basis je Feld: der gespeicherte Wert – außer bei Feldern,
 * die hier seit dem Senden geändert wurden, die die Anfrage selbst nicht änderte und die der
 * Server trotzdem anders zurückgibt (jemand anderes hat sie geändert): Dort bleibt die alte Basis,
 * damit das nächste Speichern den Konflikt meldet, statt die fremde Änderung still zu überschreiben.
 * Ohne diese Umsetzung gälte Weitertippen nach einem Leerzeichen als Konflikt (Basis mit, Server
 * ohne Leerzeichen). Text als Ganzes (Notizen führt der Server nie zusammen).
 */
export function rebaseDraft<T>(base: T, sent: T, draft: T, saved: T): { draft: T; base: T } {
  const field = (s: unknown, d: unknown, v: unknown) => (sameValue(d, s) ? keepTyped(v, d) : d);
  if (!isPlainObject(base) || !isPlainObject(sent) || !isPlainObject(draft) || !isPlainObject(saved)) {
    return { draft: field(sent, draft, saved) as T, base: saved };
  }
  const nextDraft: Record<string, unknown> = {};
  const nextBase: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(saved), ...Object.keys(draft), ...Object.keys(sent), ...Object.keys(base)])) {
    const d = key in draft || key in sent ? field(sent[key], draft[key], saved[key]) : saved[key];
    if (d !== undefined) nextDraft[key] = d;
    const keepOld = !sameValue(draft[key], sent[key]) && sameValue(sent[key], base[key]) && !sameValue(saved[key], sent[key]);
    const b = keepOld ? base[key] : saved[key];
    if (b !== undefined) nextBase[key] = b;
  }
  return { draft: nextDraft as T, base: nextBase as T };
}
