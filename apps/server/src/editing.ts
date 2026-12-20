import { EDIT_CLIENT_PATTERN, type AddinProgress, type EditChange, type EditorPresence, type EditorServerMessage } from '@slides/shared';
import type { FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { exec, query, type Db } from './db.ts';
import type { LiveHub } from './live.ts';

/**
 * Gemeinsames Bearbeiten: Jeder offene Editor hält einen WebSocket
 * (`/ws?editor=<Präsentation>`). Darüber kommen nur Hinweise („Folie 12 hat sich
 * geändert“, wer gerade wo ist) – die Inhalte lädt der Editor per REST neu.
 * Anwesenheit ist flüchtig (nur an der Verbindung), wie die Live-Verbindungen.
 */

interface EditClient {
  ws: WebSocket;
  /** Kennung des Browser-Tabs (auch als Header `X-Edit-Client` bei REST-Aufrufen) */
  id: string;
  userId: number;
  name: string;
  slideId: number | null;
  alive?: boolean;
  /** Anwesenheit übersprungen (Puffer nicht leer) – bekommt den neuesten Stand, sobald er leer ist */
  stale?: boolean;
  /** Empfangene Nachrichten im laufenden Zeitfenster (Schutz gegen Fluten) */
  frames?: number;
  windowStart?: number;
}

const MAX_EDITORS_PER_PRESENTATION = 50;
const PING_MS = 25_000;
/** Anwesenheit je Präsentation höchstens so oft verschicken – dazwischen gewinnt der neueste Stand */
const PRESENCE_MS = 50;
/** Mehr Nachrichten je Zeitfenster schickt kein Editor (Fokus wechselt nur beim Folienwechsel) – Verbindung trennen */
const MAX_FRAMES = 5000;
const FRAME_WINDOW_MS = 10_000;
/** Liest ein Editor nicht mehr mit (Sendepuffer voll), wird die Verbindung getrennt statt weiter zu puffern */
const MAX_BUFFERED = 128 * 1024;
const CATCH_UP_MS = 2000;

export class EditHub {
  private rooms = new Map<number, Set<EditClient>>();
  /** Geplante Anwesenheits-Meldung je Präsentation (gebündelt) */
  private presenceTimers = new Map<number, NodeJS.Timeout>();
  private roomOf = new WeakMap<EditClient, Set<EditClient>>();
  /** Wie in `LiveHub`: hält Verbindungen hinter Proxys offen und räumt schlafende Laptops ab (sonst bliebe ihre Anwesenheit stehen) */
  private pinger = setInterval(() => {
    for (const room of this.rooms.values()) {
      for (const c of room) {
        if (c.alive === false) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }
  }, PING_MS);

  /** Rückfall, falls der Puffer ohne Sende-Rückmeldung leer wurde: übersprungene Anwesenheit nachreichen */
  private catchUp = setInterval(() => {
    for (const room of this.rooms.values()) for (const c of room) if (c.stale) this.presenceTo(c);
  }, CATCH_UP_MS);

  constructor() {
    this.pinger.unref();
    this.catchUp.unref();
  }

  attach(presentationId: number, client: EditClient): boolean {
    // Schon geschlossen (während der Prüfung in `/ws`): `close` kam vor dem Listener, die Verbindung bliebe für immer im Raum
    if (client.ws.readyState !== client.ws.OPEN) return false;
    let room = this.rooms.get(presentationId);
    if (!room) {
      room = new Set();
      this.rooms.set(presentationId, room);
    }
    if (room.size >= MAX_EDITORS_PER_PRESENTATION) return false;
    room.add(client);
    this.roomOf.set(client, room);
    client.alive = true;
    client.ws.on('pong', () => {
      client.alive = true;
    });
    client.ws.on('close', () => {
      room.delete(client);
      if (room.size === 0) {
        this.rooms.delete(presentationId);
        clearTimeout(this.presenceTimers.get(presentationId));
        this.presenceTimers.delete(presentationId);
      } else this.presence(presentationId);
    });
    client.ws.on('message', (raw: unknown) => {
      const now = Date.now();
      if (client.windowStart === undefined || now - client.windowStart >= FRAME_WINDOW_MS) {
        client.windowStart = now;
        client.frames = 0;
      }
      client.frames = (client.frames ?? 0) + 1;
      if (client.frames > MAX_FRAMES) {
        client.ws.terminate();
        return;
      }
      try {
        const msg = JSON.parse(String(raw)) as { type?: unknown; slideId?: unknown };
        if (msg.type !== 'focus') return;
        const slideId = typeof msg.slideId === 'number' && Number.isInteger(msg.slideId) ? msg.slideId : null;
        if (slideId === client.slideId) return;
        client.slideId = slideId;
        this.presence(presentationId);
      } catch {
        // Unlesbares ignorieren
      }
    });
    this.presence(presentationId);
    return true;
  }

  /** Schickt eine fertig serialisierte Nachricht; wer nicht mitliest, wird getrennt statt endlos zu puffern */
  private sendRaw(client: EditClient, data: string) {
    const ws = client.ws;
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) {
      ws.terminate();
      return;
    }
    ws.send(data, () => {
      // Puffer geleert: übersprungene Anwesenheit nachreichen (nur der neueste Stand)
      if (client.stale && ws.readyState === ws.OPEN && ws.bufferedAmount === 0) this.presenceTo(client);
    });
  }

  private send(client: EditClient, msg: EditorServerMessage) {
    this.sendRaw(client, JSON.stringify(msg));
  }

  /** Anwesenheit gebündelt: viele Änderungen kurz hintereinander ergeben eine Meldung mit dem neuesten Stand */
  private presence(presentationId: number) {
    if (this.presenceTimers.has(presentationId)) return;
    const timer = setTimeout(() => {
      this.presenceTimers.delete(presentationId);
      this.flushPresence(presentationId);
    }, PRESENCE_MS);
    timer.unref();
    this.presenceTimers.set(presentationId, timer);
  }

  /** Liste einmal serialisieren, je Empfänger nur `self` anhängen */
  private presenceJson(room: Set<EditClient>): string {
    const editors: EditorPresence[] = [...room].map((c) => ({ id: c.id, name: c.name, slideId: c.slideId }));
    return `{"type":"presence","editors":${JSON.stringify(editors)},"self":`;
  }

  private presenceSend(client: EditClient, prefix: string) {
    // Liegt noch etwas im Puffer, nicht nachlegen – der neueste Stand kommt, sobald er leer ist
    if (client.ws.bufferedAmount > 0) {
      client.stale = true;
      if (client.ws.bufferedAmount > MAX_BUFFERED) client.ws.terminate();
      return;
    }
    client.stale = false;
    this.sendRaw(client, `${prefix}${JSON.stringify(client.id)}}`);
  }

  private flushPresence(presentationId: number) {
    const room = this.rooms.get(presentationId);
    if (!room) return;
    const prefix = this.presenceJson(room);
    for (const c of room) this.presenceSend(c, prefix);
  }

  private presenceTo(client: EditClient) {
    const room = this.roomOf.get(client);
    if (room?.has(client)) this.presenceSend(client, this.presenceJson(room));
  }

  changed(presentationId: number, change: EditChange) {
    const room = this.rooms.get(presentationId);
    if (!room) return;
    const msg = JSON.stringify({ type: 'changed', ...change } satisfies EditorServerMessage);
    for (const c of room) this.sendRaw(c, msg);
  }

  /** Zugriff entzogen (Freigabe gelöscht) oder Präsentation gelöscht: Editoren schließen */
  /** Stand des PowerPoint-Add-ins an alle Editoren der Präsentation (flüchtig) */
  addinProgress(presentationId: number, progress: AddinProgress) {
    const room = this.rooms.get(presentationId);
    if (!room) return;
    const msg = JSON.stringify({ type: 'addin-progress', ...progress } satisfies EditorServerMessage);
    for (const c of room) this.sendRaw(c, msg);
  }

  revoke(presentationId: number, userId?: number) {
    const room = this.rooms.get(presentationId);
    if (!room) return;
    for (const c of room) {
      if (userId !== undefined && c.userId !== userId) continue;
      this.send(c, { type: 'gone' });
      c.ws.close(4004, 'Kein Zugriff mehr');
    }
  }

  close() {
    clearInterval(this.pinger);
    clearInterval(this.catchUp);
    for (const timer of this.presenceTimers.values()) clearTimeout(timer);
    this.presenceTimers.clear();
    for (const room of this.rooms.values()) for (const c of room) c.ws.close(1001, 'Server fährt herunter');
    this.rooms.clear();
  }
}

/** Tab-Kennung aus dem Header (für „das war ich selbst“) */
export function editClientOf(request: FastifyRequest): string | null {
  const raw = request.headers['x-edit-client'];
  return typeof raw === 'string' && EDIT_CLIENT_PATTERN.test(raw) ? raw : null;
}

export interface Touch {
  /** Bearbeitende Person – `null` bei Änderungen ohne Konto (z. B. Hintergrund-Abgleich) */
  userId: number | null;
  username: string | null;
  client: string | null;
}

export function touchOf(request: FastifyRequest): Touch {
  return { userId: request.account?.id ?? null, username: request.account?.username ?? null, client: editClientOf(request) };
}

/**
 * Nach jeder inhaltlichen Änderung einer Präsentation: Zeitstempel setzen, merken
 * wer bearbeitet (für die nächste Version), laufende Durchführungen und offene
 * Editoren benachrichtigen.
 */
export async function touchPresentation(
  db: Db,
  live: LiveHub,
  edits: EditHub,
  presentationId: number,
  who: Touch,
  change: Omit<EditChange, 'by' | 'who'> = {},
) {
  await exec(db, 'UPDATE presentations SET updated_at = UTC_TIMESTAMP(3), edited_at = UTC_TIMESTAMP(3) WHERE id = ?', [presentationId]);
  if (who.userId !== null) {
    await exec(
      db,
      `INSERT INTO presentation_edits (presentation_id, user_id, edited_at) VALUES (?, ?, UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE edited_at = VALUES(edited_at)`,
      [presentationId, who.userId],
    );
  }
  const runs = await query<{ id: number }>(db, 'SELECT id FROM runs WHERE presentation_id = ? AND ended_at IS NULL', [presentationId]);
  for (const r of runs) live.notify(r.id, true);
  edits.changed(presentationId, { by: who.client, who: who.username, ...change });
}
