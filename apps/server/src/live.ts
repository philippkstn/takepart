import {
  collectInk,
  countLost,
  displayMessage,
  nextRejoinChange,
  emptyPendingInk,
  inkEvent,
  nextTaskStepAt,
  takeInk,
  type InkEvent,
  type InkStroke,
  type PendingInk,
  type EndedLinks,
  type ServerMessage,
} from '@slides/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { WebSocket } from 'ws';
import { hasAccess } from './access.ts';
import { sessionAlive } from './auth.ts';
import type { Db } from './db.ts';
import { effectiveQuiz, loadSnapshot, type Snapshot } from './snapshot.ts';
import { displayView, hostView, participantShared, participantView, type ParticipantShared } from './views.ts';

/**
 * Live-Verteilung über WebSockets.
 *
 * Jede Änderung ruft `notify(runId)`. Gesendet wird höchstens alle BROADCAST_MS
 * (die erste Änderung sofort, weitere gebündelt), damit 300 Teilnehmende, die
 * gleichzeitig abstimmen, nicht 300 Snapshots auslösen. Der Zustand selbst liegt
 * in der Datenbank – nach einem Neustart verbinden sich alle neu und bekommen
 * ihn wieder.
 */

const BROADCAST_MS = 250;
const PING_MS = 25_000;
/** Obergrenzen gegen das massenhafte Öffnen von Verbindungen */
const MAX_CONNECTIONS_PER_RUN = 6000;
const MAX_CONNECTIONS_PER_PARTICIPANT = 5;
/**
 * Handy-Verbindungen je Netz (`addressKey`: IPv4 genau, IPv6 je /64) und Durchführung – sonst füllte
 * ein einziges Netz mit vielen Tokens die Obergrenze der Durchführung. 1500 = 300 Personen hinter
 * einer Firmen-IP mit je 5 Verbindungen (mehrere Tabs).
 */
const MAX_CONNECTIONS_PER_NETWORK = 1500;
/** Laserpointer & Zeichnen: Obergrenzen gegen Überlastung */
const INK_MAX_MESSAGES_PER_SECOND = 80;
const INK_MAX_STROKES = 300;
const INK_MAX_POINTS_PER_STROKE = 3000;
/** Handys bekommen Laserpointer und Striche höchstens alle INK_PARTICIPANT_MS gesammelt (~12 Sendungen/s) */
const INK_PARTICIPANT_MS = 80;
/**
 * Handys und Beamer schicken nur die Sichtbarkeit ihres Tabs (beim Verbinden und je
 * `visibilitychange`). Wer mehr als CLIENT_MAX_MESSAGES in CLIENT_MESSAGE_WINDOW_MS schickt,
 * flutet den Server (jedes Aufdecken schickt den Zeichenstand, jede Änderung löst ein
 * `notify` aus) – seine Verbindung wird getrennt, nur seine.
 */
const CLIENT_MAX_MESSAGES = 30;
const CLIENT_MESSAGE_WINDOW_MS = 10_000;
/**
 * Gegendruck: Liegt bei einem Handy schon so viel ungesendet im Puffer, lässt es Zeichnungen
 * aus (und bekommt danach den ganzen Stand) – Ansichten gehen weiter.
 */
const INK_MAX_BUFFERED = 512 * 1024;
/**
 * Liest ein Handy oder Beamer gar nicht mehr mit (Funkloch, absichtlich nicht gelesen),
 * wächst sein Sendepuffer im Speicher des einzigen Prozesses. Ab dieser Größe wird die
 * Verbindung getrennt; der Client verbindet sich neu und bekommt den aktuellen Stand.
 */
const MAX_BUFFERED = 4 * 1024 * 1024;
/** Nach ausgelassenen Zeichnungen: so oft erneut versuchen, den ganzen Stand zu schicken */
const INK_RETRY_MS = 1000;

/** Zähler für die Obergrenze der Nachrichten von Handys und Beamern */
interface MessageLimit {
  msgWindow?: number;
  msgCount?: number;
}

type Client =
  | ({
      ws: WebSocket;
      role: 'participant';
      participantId: number;
      /** Netz des Geräts (`addressKey`) für die Obergrenze je Netz */
      net: string;
      alive: boolean;
      /** Tab verdeckt (Page Visibility) – bekommt dann keine Zeichnungen, beim Zurückkehren den Stand */
      hidden?: boolean;
      /** Seit wann verdeckt – für „inaktiv seit …“ im Steuerpult */
      hiddenAt?: number;
      /** Eintrag übernommen (`forget`) – das Schließen zählt nicht als Weggehen */
      forgotten?: boolean;
      /** Ein Zeichenstand ist noch unterwegs – weitere warten darauf (höchstens einer je Verbindung) */
      inkStateBusy?: boolean;
      /** Während er unterwegs war, wurde erneut aufgedeckt: danach den neuesten Stand schicken */
      inkStateAgain?: boolean;
      /** Zeichnungen wegen vollen Puffers ausgelassen – bekommt bei nächster Gelegenheit den ganzen Stand */
      inkStale?: boolean;
      /** Neuer Versuch für den ausgelassenen Stand, falls bis dahin nichts anderes sendet */
      inkRetry?: NodeJS.Timeout;
    } & MessageLimit)
  | ({
      ws: WebSocket;
      role: 'display';
      alive: boolean;
      inkWindow?: number;
      inkCount?: number;
      /** Beamer-Fenster meldet, dass es verdeckt/minimiert ist (Page Visibility) – nur flüchtig */
      hidden?: boolean;
    } & MessageLimit)
  | HostClient;

/**
 * Steuerpult: gebunden an Konto und Sitzung, mit der es geöffnet wurde. Der Zugriff wird nicht
 * nur beim Verbinden geprüft – Entziehen, Abmelden und beendete Sitzungen schließen es
 * (`revokeHosts`/`endHostSessions` sofort, `recheckHosts` bei jedem Ping).
 */
export interface HostClient {
  ws: WebSocket;
  role: 'host';
  alive: boolean;
  runId: number;
  presentationId: number;
  userId: number;
  /** SHA-256 des Sitzungs-Cookies wie `host_sessions.token_hash` */
  session: string;
  inkWindow?: number;
  inkCount?: number;
}

interface Room {
  clients: Set<Client>;
  lastSent: number;
  timer: NodeJS.Timeout | null;
  running: boolean;
  again: boolean;
  quizTimer: NodeJS.Timeout | null;
  /** Weckt beim Wechsel der Unteraufgabe einer Aufgaben-Folie mit Unterlagen ab einer Unteraufgabe */
  stepTimer: NodeJS.Timeout | null;
  /**
   * Teilnehmende ohne offene Verbindung → Zeitpunkt der Trennung (nur im Speicher,
   * wie die Verbindungen selbst). Daraus entsteht der Beitritts-Hinweis auf dem Beamer.
   */
  left: Map<number, number>;
  /** Weckt nach Ablauf der Schonfrist, damit der Hinweis ohne weitere Änderung erscheint */
  rejoinTimer: NodeJS.Timeout | null;
  /**
   * Striche der aktuellen Folie. Bewusst nur im Speicher (die einzige Ausnahme von
   * „Live-Zustand liegt in der Datenbank“): flüchtig, gehen bei Folienwechsel und
   * Neustart verloren.
   */
  ink: {
    slideId: number | null;
    strokes: Map<string, [number, number][]>;
    /** Zeigen die Handys gerade die Folie, auf der gezeichnet wird? (siehe `inkAudience`) */
    audience: boolean;
    /** Für die Handys gesammelte Änderungen bis zur nächsten Sendung */
    pending: PendingInk;
    flushTimer: NodeJS.Timeout | null;
    lastFlush: number;
    /** `ink-state` mit allen Strichen, einmal serialisiert – verworfen bei jeder Änderung der Striche */
    stateJson: string | null;
  };
}

/**
 * Laserpointer und Zeichnungen gehen nur an Handys, die dieselbe Bildfolie zeigen:
 * „Folien auf Handys zeigen“ an, Bildfolie, keine Rangliste, kein Schwarz-/Weißbild,
 * keine Pause.
 */
export function inkAudience(snap: Pick<Snapshot, 'run' | 'current'>): boolean {
  const state = snap.run.state;
  return snap.run.shareSlides && snap.current?.type === 'image' && !state.leaderboard && !state.blank && !state.pause;
}

const emptyInk = (slideId: number | null): Room['ink'] => ({
  slideId,
  strokes: new Map(),
  audience: false,
  pending: emptyPendingInk(),
  flushTimer: null,
  lastFlush: 0,
  stateJson: null,
});

const EMPTY_INK_STATE = JSON.stringify({ type: 'ink-state', strokes: [] } satisfies ServerMessage);

/**
 * Obergrenze je Verbindung (Handys, Beamer): true, wenn die Nachricht verarbeitet werden darf.
 * Darüber wird die Verbindung des Absenders getrennt.
 */
function withinLimit(sender: MessageLimit & { ws: WebSocket }): boolean {
  const now = Date.now();
  if (!sender.msgWindow || now - sender.msgWindow >= CLIENT_MESSAGE_WINDOW_MS) {
    sender.msgWindow = now;
    sender.msgCount = 0;
  }
  if ((sender.msgCount = (sender.msgCount ?? 0) + 1) <= CLIENT_MAX_MESSAGES) return true;
  sender.ws.terminate();
  return false;
}

/**
 * An ein Handy oder einen Beamer senden – außer sein Sendepuffer ist übervoll (liest nicht mehr
 * mit), dann wird die Verbindung getrennt. Steuerpulte (angemeldet) sind ausgenommen.
 */
function deliver(c: Client, msg: string): boolean {
  if (c.role !== 'host' && c.ws.bufferedAmount > MAX_BUFFERED) {
    c.ws.terminate();
    return false;
  }
  c.ws.send(msg);
  return true;
}

export class LiveHub {
  private rooms = new Map<number, Room>();

  /** Schaut gerade jemand zu (Steuerpult oder Beamer)? Sonst muss z. B. das simulierte Publikum nicht antworten. */
  watched(runId: number): boolean {
    for (const c of this.rooms.get(runId)?.clients ?? []) if (c.role === 'host' || c.role === 'display') return true;
    return false;
  }
  /** Hat diese Person gerade ein Gerät verbunden? (Wiederkommen unter demselben Namen nur ohne) */
  connected(runId: number, participantId: number): boolean {
    for (const c of this.rooms.get(runId)?.clients ?? []) if (c.role === 'participant' && c.participantId === participantId) return true;
    return false;
  }

  /** Alle Teilnehmer-IDs mit offener Verbindung */
  connectedIds(runId: number): Set<number> {
    const ids = new Set<number>();
    for (const c of this.rooms.get(runId)?.clients ?? []) if (c.role === 'participant') ids.add(c.participantId);
    return ids;
  }

  /**
   * Eintrag gelöscht (Gerät hat einen bestehenden übernommen): Das Gerät verbindet sich
   * gleich mit dem neuen Token neu; seine alte Verbindung zählt beim Schließen nicht als
   * „weg“ für den Beitritts-Hinweis. Nicht selbst schließen – ein 4xxx vor der Antwort
   * ließe das Handy „beendet“ anzeigen.
   */
  forget(runId: number, participantId: number) {
    const room = this.rooms.get(runId);
    if (!room) return;
    for (const c of room.clients) if (c.role === 'participant' && c.participantId === participantId) c.forgotten = true;
    room.left.delete(participantId);
  }
  private pinger: NodeJS.Timeout;

  private db: Db;
  private log: FastifyBaseLogger;

  constructor(db: Db, log: FastifyBaseLogger) {
    this.db = db;
    this.log = log;
    // Pings halten die Verbindung durch den Apache-Proxy offen und finden tote Sockets.
    this.pinger = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room.clients) {
          if (!client.alive) {
            client.ws.terminate();
            continue;
          }
          client.alive = false;
          client.ws.ping();
        }
      }
      void this.recheckHosts();
    }, PING_MS);
  }

  /** Alle Steuerpulte – auch die, deren Zugriff beim Verbinden noch geprüft wird (`trackHost`) */
  private hosts = new Set<HostClient>();
  private recheckRunning = false;

  /**
   * Steuerpult ab sofort für `revokeHosts`/`endHostSessions` erreichbar machen – vor der
   * letzten Prüfung in `hostAllowed`. Was danach entzogen wird, schließt es; was davor
   * entzogen wurde, sieht die Prüfung. Aufgenommen (`attach`) wird es erst danach.
   * Schon geschlossen (während der Anmeldung getrennt): false, nicht merken – sein `close` kam schon.
   */
  trackHost(client: HostClient): boolean {
    if (client.ws.readyState !== client.ws.OPEN) return false;
    this.hosts.add(client);
    client.ws.on('close', () => this.hosts.delete(client));
    return true;
  }

  /**
   * Darf das Steuerpult weiter steuern? Sitzung besteht noch (nicht abgemeldet, nicht beendet,
   * nicht abgelaufen) und das Konto hat das Recht „durchführen“ (Freigabe nicht entzogen oder
   * verkleinert, Präsentation nicht gelöscht). Sonst wird es geschlossen (4xxx: kein Neuversuch).
   * Datenbankfehler werfen – dann entscheidet der Aufrufer.
   */
  async hostAllowed(client: HostClient): Promise<boolean> {
    const denied = await this.hostDenied(client);
    if (denied) client.ws.close(...denied);
    return !denied;
  }

  private async hostDenied(client: HostClient): Promise<[number, string] | null> {
    if (!(await sessionAlive(this.db, client.session, client.userId))) return [4001, 'Nicht angemeldet'];
    if (!(await hasAccess(this.db, 'run', client.runId, client.userId, 'host'))) return [4004, 'Kein Zugriff mehr'];
    return null;
  }

  /**
   * Bei jedem Ping alle Steuerpulte neu prüfen (abgelaufene Sitzungen, gelöschte Präsentationen,
   * alles, was kein sofortiges Schließen auslöst). Nacheinander und je Sitzung + Durchführung
   * nur einmal, damit viele Verbindungen den Pool nicht fluten; läuft eine Runde noch, entfällt die nächste.
   */
  private async recheckHosts() {
    if (this.recheckRunning) return;
    this.recheckRunning = true;
    try {
      const checked = new Map<string, [number, string] | null>();
      for (const client of this.hosts) {
        if (client.ws.readyState !== client.ws.OPEN) continue;
        const key = `${client.runId}:${client.session}`;
        let denied = checked.get(key);
        if (denied === undefined) checked.set(key, (denied = await this.hostDenied(client)));
        if (denied) client.ws.close(...denied);
      }
    } catch (err) {
      // Datenbank kurz weg: niemanden mitten im Vortrag hinauswerfen, beim nächsten Ping wieder
      this.log.warn({ err }, 'Prüfung der Steuerpulte fehlgeschlagen');
    } finally {
      this.recheckRunning = false;
    }
  }

  /** Freigabe entzogen oder ohne „durchführen“: Steuerpulte dieses Kontos an der Präsentation sofort schließen */
  revokeHosts(presentationId: number, userId: number) {
    for (const c of this.hosts) if (c.presentationId === presentationId && c.userId === userId) c.ws.close(4004, 'Kein Zugriff mehr');
  }

  /**
   * Sitzungen beendet (Abmelden, Passwort geändert, Passkey entfernt, Passwort zurückgesetzt,
   * Konto gelöscht): passende Steuerpulte sofort schließen – je Sitzung oder alle eines Kontos,
   * auf Wunsch außer der eigenen Sitzung.
   */
  endHostSessions(match: { session: string } | { userId: number; except?: string | null }) {
    for (const c of this.hosts) {
      const hit = 'session' in match ? c.session === match.session : c.userId === match.userId && c.session !== match.except;
      if (hit) c.ws.close(4001, 'Nicht angemeldet');
    }
  }

  close() {
    clearInterval(this.pinger);
    for (const room of this.rooms.values()) {
      if (room.timer) clearTimeout(room.timer);
      if (room.quizTimer) clearTimeout(room.quizTimer);
      if (room.stepTimer) clearTimeout(room.stepTimer);
      if (room.ink.flushTimer) clearTimeout(room.ink.flushTimer);
      for (const c of room.clients) c.ws.close(1001, 'Server startet neu');
    }
  }

  private room(runId: number): Room {
    let room = this.rooms.get(runId);
    if (!room) {
      room = {
        clients: new Set(),
        lastSent: 0,
        timer: null,
        running: false,
        again: false,
        quizTimer: null,
        stepTimer: null,
        left: new Map(),
        rejoinTimer: null,
        ink: emptyInk(null),
      };
      this.rooms.set(runId, room);
    }
    return room;
  }

  /**
   * Meldet false, wenn eine Obergrenze erreicht ist oder die Verbindung nicht mehr offen ist – dann wird sie
   * nicht aufgenommen. Ging sie während der Datenbankabfrage in `/ws` schon zu, kam ihr einziges `close` vor
   * dem Listener hier an: aufgenommen bliebe sie für immer im Raum (zählte gegen die Obergrenzen).
   */
  attach(runId: number, client: Client): boolean {
    if (client.ws.readyState !== client.ws.OPEN) return false;
    const room = this.room(runId);
    if (room.clients.size >= MAX_CONNECTIONS_PER_RUN) return false;
    if (client.role === 'participant') {
      let own = 0;
      let net = 0;
      for (const c of room.clients) {
        if (c.role !== 'participant') continue;
        if (c.participantId === client.participantId) own++;
        if (c.net === client.net) net++;
      }
      if (own >= MAX_CONNECTIONS_PER_PARTICIPANT || net >= MAX_CONNECTIONS_PER_NETWORK) return false;
    }
    room.clients.add(client);
    if (client.role === 'participant') room.left.delete(client.participantId);
    client.ws.on('pong', () => (client.alive = true));
    client.ws.on('close', () => {
      room.clients.delete(client);
      if (client.role === 'participant' && !client.forgotten) this.markLeft(room, client.participantId);
      if (room.clients.size === 0 && !room.timer) {
        if (room.quizTimer) clearTimeout(room.quizTimer);
        if (room.stepTimer) clearTimeout(room.stepTimer);
        if (room.ink.flushTimer) clearTimeout(room.ink.flushTimer);
        if (room.rejoinTimer) clearTimeout(room.rejoinTimer);
        this.rooms.delete(runId);
      } else {
        this.notify(runId); // Teilnehmerzahl aktualisieren
      }
    });
    client.ws.on('error', () => client.ws.terminate());
    if ((client.role !== 'participant' || room.ink.audience) && room.ink.strokes.size > 0) {
      client.ws.send(this.inkState(room));
    }
    this.notify(runId, true);
    return true;
  }

  /** Letzte Verbindung einer Person zu: Zeitpunkt merken (den Timer stellt `scheduleRejoin` beim Senden) */
  private markLeft(room: Room, participantId: number) {
    for (const c of room.clients) if (c.role === 'participant' && c.participantId === participantId) return;
    room.left.set(participantId, Date.now());
  }

  /** Neu senden, sobald jemand als getrennt zu zählen beginnt oder wieder herausfällt (QR-Code an/aus) */
  private scheduleRejoin(runId: number, room: Room, at: number | null) {
    if (room.rejoinTimer) clearTimeout(room.rejoinTimer);
    room.rejoinTimer = null;
    if (at === null) return;
    room.rejoinTimer = setTimeout(
      () => {
        room.rejoinTimer = null;
        this.notify(runId, true);
      },
      Math.max(0, at - Date.now()) + 500,
    );
  }

  private strokes(room: Room): InkStroke[] {
    return [...room.ink.strokes.entries()].map(([id, points]) => ({ id, points }));
  }

  /** Alle Striche als `ink-state` – zwischengespeichert, bis sich die Striche ändern */
  private inkState(room: Room): string {
    return (room.ink.stateJson ??= JSON.stringify({ type: 'ink-state', strokes: this.strokes(room) } satisfies ServerMessage));
  }

  /** Nachricht eines Hosts (Laserpointer/Zeichnen): prüfen, merken, an Beamer und Hosts weiterreichen. */
  ink(runId: number, sender: Client, raw: unknown) {
    // Geschlossene (z. B. Zugriff entzogen) zeichnen nicht weiter, auch wenn noch Nachrichten ankommen
    if (sender.role !== 'host' || sender.ws.readyState !== sender.ws.OPEN) return;
    const now = Date.now();
    if (!sender.inkWindow || now - sender.inkWindow >= 1000) {
      sender.inkWindow = now;
      sender.inkCount = 0;
    }
    if ((sender.inkCount = (sender.inkCount ?? 0) + 1) > INK_MAX_MESSAGES_PER_SECOND) return;

    let parsed: InkEvent;
    try {
      const result = inkEvent.safeParse(JSON.parse(String(raw)));
      if (!result.success) return;
      parsed = result.data;
    } catch {
      return;
    }
    const room = this.rooms.get(runId);
    if (!room) return;
    // Für die Handys nur, was der Server sich auch merkt (Obergrenzen je Strich)
    let forParticipants: InkEvent = parsed;
    if (parsed.type === 'clear') {
      room.ink.strokes.clear();
      room.ink.stateJson = null;
    }
    if (parsed.type === 'stroke') {
      room.ink.stateJson = null;
      const points = room.ink.strokes.get(parsed.id);
      if (points) {
        const added = parsed.points.slice(0, Math.max(0, INK_MAX_POINTS_PER_STROKE - points.length));
        points.push(...added);
        forParticipants = { ...parsed, points: added };
      } else if (room.ink.strokes.size < INK_MAX_STROKES) {
        room.ink.strokes.set(parsed.id, [...parsed.points]);
      } else {
        return;
      }
    }
    this.relayInk(room, { type: 'ink', event: parsed });
    if (room.ink.audience) {
      collectInk(room.ink.pending, forParticipants);
      this.scheduleInkFlush(room);
    }
  }

  /** Gesammelte Änderungen höchstens alle INK_PARTICIPANT_MS an die Handys – einmal serialisiert. */
  private scheduleInkFlush(room: Room) {
    if (room.ink.flushTimer) return;
    const ink = room.ink;
    const wait = Math.max(0, ink.lastFlush + INK_PARTICIPANT_MS - Date.now());
    ink.flushTimer = setTimeout(() => {
      ink.flushTimer = null;
      ink.lastFlush = Date.now();
      // Nach Folienwechsel gehört der Timer zu einem verworfenen Stand
      if (room.ink !== ink || !ink.audience) return;
      const events = takeInk(ink.pending);
      if (events.length === 0) return;
      const msg = JSON.stringify({ type: 'ink-batch', events } satisfies ServerMessage);
      for (const c of room.clients) {
        if (c.role !== 'participant' || c.hidden || c.ws.readyState !== c.ws.OPEN) continue;
        // Vorher etwas ausgelassen oder Puffer voll: der ganze Stand ersetzt alles (enthält auch
        // diese Änderungen) – `sendInkState` lässt ihn bei vollem Puffer aus und versucht es erneut
        if (c.inkStale || c.ws.bufferedAmount > INK_MAX_BUFFERED) {
          this.sendInkState(room, c);
          continue;
        }
        deliver(c, msg);
      }
    }, wait);
  }

  /**
   * Den ganzen Zeichenstand an ein Handy (Zurückkehren in den Tab, nach ausgelassenen Zeichnungen).
   * Höchstens einer je Verbindung unterwegs: Kommt währenddessen ein weiterer Anlass, geht nach dem
   * Senden einmal der dann neueste Stand hinterher (das Handy ersetzt seinen Stand damit ganz).
   * Bei vollem Puffer bleibt er aus und wird spätestens nach INK_RETRY_MS erneut versucht.
   */
  private sendInkState(room: Room, c: Extract<Client, { role: 'participant' }>) {
    if (c.inkStateBusy) {
      c.inkStateAgain = true;
      return;
    }
    if (c.ws.readyState !== c.ws.OPEN || c.hidden) return;
    if (c.ws.bufferedAmount > INK_MAX_BUFFERED) {
      c.inkStale = true;
      c.inkRetry ??= setTimeout(() => {
        c.inkRetry = undefined;
        if (c.inkStale) this.sendInkState(room, c);
      }, INK_RETRY_MS);
      return;
    }
    c.inkStale = false;
    // Auch ohne Striche: Im verdeckten Tab kann ein Löschen verpasst worden sein
    const msg = room.ink.audience ? this.inkState(room) : EMPTY_INK_STATE;
    c.inkStateBusy = true;
    c.ws.send(msg, () => {
      c.inkStateBusy = false;
      if (!c.inkStateAgain) return;
      c.inkStateAgain = false;
      // Solange die Verbindung offen ist, bleibt ihr Raum bestehen; `room.ink` wird frisch gelesen
      this.sendInkState(room, c);
    });
  }

  /** Nachricht eines Handys: Sichtbarkeit des Tabs. Beim Zurückkehren bekommt es den aktuellen Stand. */
  participantMessage(runId: number, sender: Client, raw: unknown) {
    if (sender.role !== 'participant' || !withinLimit(sender)) return;
    let hidden: boolean;
    try {
      const result = displayMessage.safeParse(JSON.parse(String(raw)));
      if (!result.success) return;
      hidden = result.data.hidden;
    } catch {
      return;
    }
    if (sender.hidden === hidden) return;
    sender.hidden = hidden;
    sender.hiddenAt = hidden ? Date.now() : undefined;
    // Steuerpult: aktiv/inaktiv – gebündelt, wie jede andere Änderung
    this.notify(runId);
    const room = this.rooms.get(runId);
    if (hidden || !room || sender.ws.readyState !== sender.ws.OPEN) return;
    this.sendInkState(room, sender);
  }

  /** Nachricht eines Beamer-Fensters: Sichtbarkeit für die Anzeige im Steuerpult merken. */
  displayMessage(runId: number, sender: Client, raw: unknown) {
    if (sender.role !== 'display' || !withinLimit(sender)) return;
    let hidden: boolean;
    try {
      const result = displayMessage.safeParse(JSON.parse(String(raw)));
      if (!result.success) return;
      hidden = result.data.hidden;
    } catch {
      return;
    }
    if (sender.hidden === hidden) return;
    sender.hidden = hidden;
    this.notify(runId);
  }

  private relayInk(room: Room, message: ServerMessage) {
    const msg = JSON.stringify(message);
    for (const c of room.clients) if (c.role !== 'participant' && c.ws.readyState === c.ws.OPEN) deliver(c, msg);
  }

  /** An alle sichtbaren Handys – einmal serialisiert. */
  private sendParticipants(room: Room, message: ServerMessage) {
    const msg = JSON.stringify(message);
    for (const c of room.clients) if (c.role === 'participant' && !c.hidden && c.ws.readyState === c.ws.OPEN) deliver(c, msg);
  }

  /** Neue Daten für eine Durchführung – gebündelt verschicken. */
  notify(runId: number, immediate = false) {
    const room = this.rooms.get(runId);
    if (!room) return;
    if (room.running) {
      room.again = true;
      return;
    }
    if (room.timer) return;
    const wait = immediate ? 0 : Math.max(0, room.lastSent + BROADCAST_MS - Date.now());
    room.timer = setTimeout(() => {
      room.timer = null;
      void this.broadcast(runId, room);
    }, wait);
  }

  /** Alle Verbindungen einer beendeten Durchführung informieren und schließen. */
  end(runId: number, links: EndedLinks = { handoutUrl: null, protocolUrl: null }) {
    const room = this.rooms.get(runId);
    if (!room) return;
    const msg = JSON.stringify({ type: 'ended', ...links } satisfies ServerMessage);
    for (const c of room.clients) {
      if (c.role === 'host') continue;
      c.ws.send(msg);
      c.ws.close(1000, 'Beendet');
    }
    this.notify(runId);
  }

  /** Beamer-Verbindungen trennen (z. B. nach neuem Anzeige-Link). */
  dropDisplays(runId: number) {
    const room = this.rooms.get(runId);
    if (!room) return;
    for (const c of room.clients) if (c.role === 'display') c.ws.close(4001, 'Anzeige-Link ungültig');
  }

  private async broadcast(runId: number, room: Room) {
    room.running = true;
    room.again = false;
    try {
      const snap = await loadSnapshot(this.db, runId);
      if (!snap) return;
      if (room.ink.slideId !== snap.run.state.slideId) {
        const hadInk = room.ink.strokes.size > 0;
        const { audience, flushTimer } = room.ink;
        if (flushTimer) clearTimeout(flushTimer);
        room.ink = { ...emptyInk(snap.run.state.slideId), audience };
        if (hadInk) {
          this.relayInk(room, { type: 'ink', event: { type: 'clear' } });
          if (audience) this.sendParticipants(room, { type: 'ink', event: { type: 'clear' } });
        }
      }
      // Handys zeigen die Folie nicht (mehr) bzw. wieder: leeren bzw. den Stand nachreichen
      const audience = inkAudience(snap);
      if (audience !== room.ink.audience) {
        room.ink.audience = audience;
        room.ink.pending = emptyPendingInk();
        // Leer bzw. ganzer Stand – je Handy über `sendInkState` (Gegendruck, höchstens einer unterwegs)
        if (!audience || room.ink.strokes.size > 0) {
          for (const c of room.clients) if (c.role === 'participant' && !c.hidden) this.sendInkState(room, c);
        }
      }
      const participantIds = new Set<number>();
      const connections: { participantId: number; hiddenAt: number | null }[] = [];
      for (const c of room.clients) {
        if (c.role !== 'participant') continue;
        participantIds.add(c.participantId);
        connections.push({ participantId: c.participantId, hiddenAt: c.hidden ? (c.hiddenAt ?? Date.now()) : null });
      }
      // Probelauf: simulierte Testteilnehmende zählen mit (sie haben keine Verbindung)
      const participants = participantIds.size + snap.run.fakeParticipants;
      // Wer länger als die eingestellte Zeit weg ist, zählt nicht mehr (gegangen oder neu beigetreten)
      const maxAge = snap.run.rejoinHint.minutes * 60_000;
      const now = Date.now();
      const rejoin = { lost: countLost(room.left, participantIds, now, maxAge), seen: participantIds.size + room.left.size };
      this.scheduleRejoin(runId, room, nextRejoinChange(room.left, participantIds, now, maxAge));
      const displays = { connected: 0, hidden: 0 };
      for (const c of room.clients) {
        if (c.role !== 'display' || c.ws.readyState !== c.ws.OPEN) continue;
        displays.connected++;
        if (c.hidden) displays.hidden++;
      }

      let display: string | null = null;
      let host: string | null = null;
      // Für alle Handys gleich (begrenzte Beiträge, Kartenwand …) – einmal statt je Verbindung
      let shared: ParticipantShared | null = null;
      for (const c of room.clients) {
        if (c.ws.readyState !== c.ws.OPEN) continue;
        let msg: string;
        if (c.role === 'participant') {
          msg = JSON.stringify({
            type: 'view',
            view: participantView(snap, c.participantId, (shared ??= participantShared(snap))),
          } satisfies ServerMessage);
        } else if (c.role === 'display') {
          msg = display ??= JSON.stringify({
            type: 'view',
            view: displayView(snap, participants, rejoin, participantIds),
          } satisfies ServerMessage);
        } else {
          msg = host ??= JSON.stringify({
            type: 'view',
            view: hostView(snap, participants, participantIds, displays, { connections, left: room.left }, rejoin),
          } satisfies ServerMessage);
        }
        // Zeichnungen ausgelassen (voller Puffer): bei jeder Sendung erneut versuchen, sonst bliebe
        // z. B. ein verpasstes Löschen stehen, bis wieder gezeichnet wird
        if (deliver(c, msg) && c.role === 'participant' && c.inkStale) this.sendInkState(room, c);
      }
      this.scheduleQuizClose(runId, room, snap);
      this.scheduleTaskStep(runId, room, snap);
    } catch (err) {
      this.log.error({ err, runId }, 'Broadcast fehlgeschlagen');
    } finally {
      room.lastSent = Date.now();
      room.running = false;
      if (room.again) this.notify(runId);
    }
  }

  /**
   * Unterlagen ab einer Unteraufgabe: Die Unteraufgabe ist aus dem Countdown abgeleitet (kein
   * gespeicherter Wechsel), also beim Wechsel neu senden – sonst kämen sie erst mit der
   * nächsten Änderung. Maßgeblich ist die Folie, die den Countdown gestartet hat.
   */
  private scheduleTaskStep(runId: number, room: Room, snap: Snapshot) {
    if (room.stepTimer) {
      clearTimeout(room.stepTimer);
      room.stepTimer = null;
    }
    const countdown = snap.run.state.countdown;
    const slide = snap.slides.find((s) => s.id === countdown?.slideId);
    if (slide?.type !== 'tasks' || !(slide.config.targets ?? []).some((t) => t.step !== null)) return;
    const delay = wakeDelay(nextTaskStepAt(countdown, Date.now()));
    if (delay !== null) room.stepTimer = setTimeout(() => this.notify(runId, true), delay);
  }

  /** Wenn bei einer Quizfrage die Zeit abläuft, allen den geschlossenen Zustand schicken. */
  private scheduleQuizClose(runId: number, room: Room, snap: NonNullable<Awaited<ReturnType<typeof loadSnapshot>>>) {
    if (room.quizTimer) {
      clearTimeout(room.quizTimer);
      room.quizTimer = null;
    }
    const slide = snap.current;
    if (!slide || slide.type !== 'quiz') return;
    const q = effectiveQuiz(snap.run.state, slide.id, Date.now());
    if (q.phase !== 'open') return;
    const delay = wakeDelay(q.closesAt);
    if (delay !== null) room.quizTimer = setTimeout(() => this.notify(runId, true), delay);
  }
}

/** Größte Wartezeit, die setTimeout annimmt – darüber feuert Node sofort (nach 1 ms) */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Wartezeit bis kurz nach `at` (Serverzeit) für einen Weck-Timer, oder null, wenn es
 * nichts zu wecken gibt. Kein Zeitpunkt, `Infinity` oder kein Zahlwert (etwa aus einem
 * importierten Zustand) dürfen nie einen Timer stellen: setTimeout macht daraus 1 ms,
 * und jedes notify stellt ihn neu – eine Schleife.
 */
function wakeDelay(at: unknown): number | null {
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  return Math.min(Math.max(at - Date.now() + 50, 0), MAX_TIMER_MS);
}
