import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { ZodError, z } from 'zod';
import { can, EDIT_CLIENT_PATTERN, type ServerMessage } from '@slides/shared';
import { assetRoutes, deleteAllOrphanAssets } from './assets.ts';
import { deleteOrphanFiles, fileRoutes } from './files.ts';
import { accessTo } from './access.ts';
import { authRoutes, currentAccount, sessionOf } from './auth.ts';
import { blockRoutes } from './blocks.ts';
import { brandRoutes } from './brands.ts';
import { compareRoutes } from './compare.ts';
import type { Config } from './config.ts';
import { one, type Db } from './db.ts';
import { EditHub } from './editing.ts';
import { followupRoutes } from './followup.ts';
import { checkSources, googleRoutes } from './google.ts';
import { LiveHub } from './live.ts';
import { noteRoutes } from './notes.ts';
import { addinPageKind, contentSecurityPolicy, officeRoutes } from './office.ts';
import { addinRoutes } from './addin.ts';
import { networkKey } from './network.ts';
import { addressKey } from './joinGuard.ts';
import { markConnected, participantByToken, participantRoutes } from './participants.ts';
import { moderationRoutes } from './moderation.ts';
import { taskRoutes } from './tasks.ts';
import { breakoutRoutes } from './breakout.ts';
import { presentationRoutes, purgeTrash } from './presentations.ts';
import { sectionRoutes } from './sections.ts';
import { skippedRoutes } from './skipped.ts';
import { rehearsalRoutes, simulateRehearsals } from './rehearsal.ts';
import { shareRoutes } from './shares.ts';
import { isIndexable, linkPreview, renderIndex, seoRoutes, sharedLink } from './seo.ts';
import { protocolRoutes } from './protocol.ts';
import { collectionOverview, protocolCollectionRoutes, sharedCollection } from './protocolCollections.ts';
import { offlineRoutes } from './offline.ts';
import { endedLinks, handoutData, runRoutes } from './runs.ts';
import { transferRoutes } from './transfer.ts';
import { userRoutes } from './users.ts';
import { autoVersions, versionRoutes } from './versions.ts';

/**
 * Titel der Präsentation für die Vorschau – nur bei Freigabe und Fotoprotokoll
 * (zufällige Tokens, Fotoprotokoll nur solange gültig), nie über den Teilnahme-Code.
 */
async function presentationTitle(db: Db, link: NonNullable<ReturnType<typeof sharedLink>>): Promise<string | null> {
  if (link.kind === 'code') return null;
  const where =
    link.kind === 'handout'
      ? 'r.handout_token = ?'
      : 'r.protocol_token = ? AND (r.protocol_expires IS NULL OR r.protocol_expires > UTC_TIMESTAMP(3))';
  const row = await one<{ title: string }>(
    db,
    `SELECT p.title FROM runs r JOIN presentations p ON p.id = r.presentation_id WHERE ${where} AND p.deleted_at IS NULL`,
    [link.token],
  ).catch(() => null);
  if (row || link.kind !== 'protocol') return row?.title ?? null;
  // Sammel-Link: dessen eigener Titel
  return (await sharedCollection(db, link.token).catch(() => null))?.title ?? null;
}

export async function buildApp(config: Config, db: Db): Promise<{ app: FastifyInstance; live: LiveHub }> {
  const app = Fastify({
    logger: { level: config.NODE_ENV === 'test' ? 'warn' : 'info' },
    // Nur so vielen Proxys glauben, wie wirklich davor sitzen, und nur von deren Adressen
    // (TRUSTED_PROXIES, `proxy.ts`). `true` würde den ersten – vom Client frei wählbaren –
    // Eintrag aus X-Forwarded-For nehmen.
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
  });
  const live = new LiveHub(db, app.log);
  const edits = new EditHub();
  const cleanup = async () => {
    try {
      // Papierkorb zuerst: Was endgültig weg ist, braucht keine Bilder mehr
      const purged = await purgeTrash(db);
      if (purged > 0) app.log.info({ purged }, 'Papierkorb: Präsentationen endgültig gelöscht');
      const removed = await deleteAllOrphanAssets(db);
      if (removed > 0) app.log.info({ removed }, 'Verwaiste Folienbilder entfernt');
      const files = await deleteOrphanFiles(db, null);
      if (files > 0) app.log.info({ files }, 'Verwaiste Dateien entfernt');
    } catch (err) {
      app.log.warn({ err }, 'Aufräumen der Folienbilder fehlgeschlagen');
    }
  };
  const cleanupTimer = setInterval(() => void cleanup(), 6 * 60 * 60 * 1000);
  cleanupTimer.unref();
  app.addHook('onReady', async () => void cleanup());
  app.addHook('onClose', async () => clearInterval(cleanupTimer));
  // Automatische Versionen (nach einer Bearbeitungspause) und Google-Abgleich prüfen – Zustand liegt in der DB
  let busy = false;
  const background = async () => {
    if (busy) return;
    busy = true;
    try {
      await autoVersions(db, app.log);
    } catch (err) {
      // Nur Code und Meldung – mysql2 hängt das SQL samt Werten an
      const { code, message } = err as { code?: unknown; message?: unknown };
      app.log.warn({ code, message: String(message) }, 'Automatische Versionen fehlgeschlagen');
    }
    // Eigener Versuch: Der Google-Abgleich läuft auch, wenn die Versionen scheitern
    try {
      await checkSources(db, edits, app.log);
    } catch (err) {
      app.log.warn({ err }, 'Hintergrundaufgabe fehlgeschlagen');
    } finally {
      busy = false;
    }
  };
  const backgroundTimer = config.NODE_ENV === 'test' ? null : setInterval(() => void background(), 60 * 1000);
  backgroundTimer?.unref();
  // Probelauf: simuliertes Publikum antwortet nach und nach (Zeitplan aus der DB, siehe rehearsal.ts)
  let simulating = false;
  const simulate = async () => {
    if (simulating) return;
    simulating = true;
    try {
      await simulateRehearsals(db, live);
    } catch (err) {
      app.log.warn({ err }, 'Simuliertes Publikum fehlgeschlagen');
    } finally {
      simulating = false;
    }
  };
  const simTimer = config.NODE_ENV === 'test' ? null : setInterval(() => void simulate(), 1000);
  simTimer?.unref();
  app.addHook('onClose', async () => {
    if (backgroundTimer) clearInterval(backgroundTimer);
    if (simTimer) clearInterval(simTimer);
    edits.close();
  });
  const csp = contentSecurityPolicy(config.APP_ORIGIN, false);
  // PowerPoint-Add-in: office.js vom Microsoft-CDN, Einbetten durch Office im Web – nur auf diesen Seiten
  const addinCsp = {
    office: contentSecurityPolicy(config.APP_ORIGIN, 'office'),
    google: contentSecurityPolicy(config.APP_ORIGIN, 'google'),
  };
  app.addHook('onClose', async () => live.close());

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    if (!request.url.startsWith('/api/')) {
      const addin = addinPageKind(request.url);
      reply.header('Content-Security-Policy', addin ? addinCsp[addin] : csp);
    }
    // Token-Links (Teilnahme, Beamer, Freigabe, Fotoprotokoll), Admin und API nie in den Suchindex
    if (!isIndexable(request.url)) reply.header('X-Robots-Tag', 'noindex, nofollow');
    return payload;
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? 'Ungültige Eingabe' });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) request.log.error({ err }, 'Unerwarteter Fehler');
    if (status >= 500) return reply.code(status).send({ error: 'Da ist etwas schiefgegangen' });
    // Fastify-Meldungen sind englisch – die häufigen auf Deutsch übersetzen
    const code = (err as { code?: string }).code;
    const message =
      code === 'FST_ERR_CTP_BODY_TOO_LARGE'
        ? 'Die Daten sind zu groß für eine Anfrage'
        : code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE'
          ? 'Unbekanntes Datenformat'
          : code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || code === 'FST_ERR_CTP_INVALID_JSON_BODY'
            ? 'Ungültige Anfrage'
            : status === 429
              ? 'Zu viele Anfragen – bitte kurz warten und noch einmal versuchen'
              : (err as Error).message;
    return reply.code(status).send({ error: message });
  });

  /** Öffentliche Einstellungen für die Web-App (Fußzeilen-Links) */
  app.get('/api/config', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=300');
    return { imprintUrl: config.IMPRINT_URL ?? null, privacyUrl: config.PRIVACY_URL ?? null, sourceUrl: config.SOURCE_URL };
  });

  /** Öffentliche Freigabe: Folien und zusammengefasste Ergebnisse einer Durchführung */
  app.get('/api/handout/:token', async (request, reply) => {
    const { token } = z.object({ token: z.string().max(64) }).parse(request.params);
    const data = await handoutData(db, token);
    if (!data) return reply.code(404).send({ error: 'Diese Freigabe gibt es nicht (mehr)' });
    return data;
  });

  app.get('/api/health', async () => {
    await one(db, 'SELECT 1');
    return { status: 'ok', release: config.RELEASE };
  });

  authRoutes(app, db, config, live);
  presentationRoutes(app, db, live, edits);
  sectionRoutes(app, db, live, edits);
  skippedRoutes(app, db, live, edits);
  shareRoutes(app, db, edits, live);
  versionRoutes(app, db, live, edits);
  googleRoutes(app, db, live, edits);
  assetRoutes(app, db);
  fileRoutes(app, db, live);
  brandRoutes(app, db, live);
  runRoutes(app, db, live);
  offlineRoutes(app, db);
  userRoutes(app, db, live);
  transferRoutes(app, db);
  participantRoutes(app, db, live, networkKey(config));
  moderationRoutes(app, db, live);
  breakoutRoutes(app, db, live);
  taskRoutes(app, db, live);
  rehearsalRoutes(app, db, live);
  blockRoutes(app, db);
  // Nach dem Workshop: Protokollnotizen, geteiltes Fotoprotokoll, Folgetermin, Vergleich
  noteRoutes(app, db);
  protocolRoutes(app, db, (token) => collectionOverview(db, token));
  protocolCollectionRoutes(app, db);
  followupRoutes(app, db);
  compareRoutes(app, db);
  seoRoutes(app, config);
  // PowerPoint-Add-in: Manifest, Kopplung per Code, Token
  officeRoutes(app, config);
  addinRoutes(app, db, edits);

  /**
   * Live-Verbindung. Drei Rollen:
   *   participant  ?token=<Teilnehmer-Token>
   *   display      ?display=<Anzeige-Token>  (Beamer, nur lesen)
   *   host         ?run=<id>                 (Cookie-Anmeldung)
   *   editor       ?editor=<Präsentation>&client=<Tab>  (Cookie-Anmeldung; Anwesenheit, Änderungshinweise)
   */
  app.get('/ws', { websocket: true }, async (socket, request) => {
    const q = z
      .object({
        token: z.string().optional(),
        display: z.string().optional(),
        run: z.coerce.number().int().optional(),
        editor: z.coerce.number().int().optional(),
        client: z.string().regex(EDIT_CLIENT_PATTERN).optional(),
      })
      .safeParse(request.query);
    const reject = (code: number, reason: string) => socket.close(code, reason);
    if (!q.success) return reject(4000, 'Ungültige Anfrage');
    // Was der Client gleich nach dem Öffnen schickt (z. B. „Tab verdeckt“), kommt an, während
    // hier noch die Datenbank gefragt wird – bis der eigentliche Handler steht, zwischenspeichern.
    const early: unknown[] = [];
    const buffer = (raw: unknown) => {
      if (early.length < 20) early.push(raw);
    };
    socket.on('message', buffer);
    const listen = (handler: (raw: unknown) => void) => {
      socket.off('message', buffer);
      socket.on('message', handler);
      for (const raw of early.splice(0)) handler(raw);
    };

    if (q.data.token) {
      const p = await participantByToken(db, q.data.token);
      if (!p) {
        // Beendet: wer wiederkommt (Seite neu geladen, später), bekommt die Links zum Nachlesen
        const ended = await one<{ run_id: number }>(
          db,
          'SELECT p.run_id FROM participants p JOIN runs r ON r.id = p.run_id WHERE p.token = ? AND r.ended_at IS NOT NULL',
          [q.data.token],
        );
        if (!ended) return reject(4001, 'Unbekannt oder beendet');
        socket.send(JSON.stringify({ type: 'ended', ...(await endedLinks(db, ended.run_id)) } satisfies ServerMessage));
        return socket.close(1000, 'Beendet');
      }
      const client = {
        ws: socket,
        role: 'participant' as const,
        participantId: p.id,
        net: addressKey(request.ip),
        alive: true,
        hidden: false,
      };
      if (!live.attach(p.runId, client)) return reject(1013, 'Zu viele Verbindungen');
      // Erst ab der ersten Verbindung zählt der Eintrag gegen die Obergrenze der Durchführung
      markConnected(db, p).catch((err: unknown) => request.log.warn({ err }, 'Verbindung nicht vermerkt'));
      // Handys melden nur, ob ihr Tab sichtbar ist (Laserpointer/Zeichnungen nur an sichtbare)
      listen((raw) => live.participantMessage(p.runId, client, raw));
      return;
    }
    if (q.data.display) {
      const run = await one<{ id: number }>(
        db,
        'SELECT id FROM runs WHERE display_token = ? AND presentation_id IN (SELECT id FROM presentations WHERE deleted_at IS NULL)',
        [q.data.display],
      );
      if (!run) return reject(4001, 'Anzeige-Link ungültig');
      const client = { ws: socket, role: 'display' as const, alive: true };
      if (!live.attach(run.id, client)) return reject(1013, 'Zu viele Verbindungen');
      // Der Beamer meldet nur, ob sein Fenster sichtbar ist (Anzeige im Steuerpult)
      listen((raw) => live.displayMessage(run.id, client, raw));
      return;
    }
    if (q.data.run) {
      // Cookie-Anmeldung über WebSocket nur von der eigenen Seite (Schutz vor Cross-Site-WebSocket-Hijacking).
      if (request.headers.origin !== config.APP_ORIGIN) return reject(4003, 'Herkunft nicht erlaubt');
      const account = await currentAccount(db, request);
      const session = sessionOf(request);
      if (!account || !session) return reject(4001, 'Nicht angemeldet');
      const run = { id: q.data.run };
      const access = await accessTo(db, 'run', run.id, account.id);
      if (!access || !can(access.role, 'host')) return reject(4004, 'Nicht gefunden');
      // An Konto und Sitzung gebunden: Entziehen, Abmelden und beendete Sitzungen schließen es (live.ts)
      const client = {
        ws: socket,
        role: 'host' as const,
        alive: true,
        runId: run.id,
        presentationId: access.presentationId,
        userId: account.id,
        session,
      };
      // Erst erreichbar machen, dann noch einmal prüfen, dann aufnehmen: Was während der Prüfung
      // oben entzogen wurde, findet die zweite Prüfung, was danach entzogen wird, schließt es –
      // bevor die Verbindung irgendetwas bekommt.
      if (!live.trackHost(client)) return;
      try {
        if (!(await live.hostAllowed(client))) return;
      } catch (err) {
        request.log.warn({ err }, 'Prüfung des Steuerpults fehlgeschlagen');
        return socket.close(1011, 'Bitte erneut verbinden');
      }
      if (socket.readyState !== socket.OPEN) return;
      if (!live.attach(run.id, client)) return reject(1013, 'Zu viele Verbindungen');
      // Nur Hosts senden: Laserpointer und Zeichnen
      listen((raw) => live.ink(run.id, client, raw));
      return;
    }
    if (q.data.editor && q.data.client) {
      if (request.headers.origin !== config.APP_ORIGIN) return reject(4003, 'Herkunft nicht erlaubt');
      const account = await currentAccount(db, request);
      if (!account) return reject(4001, 'Nicht angemeldet');
      const access = await accessTo(db, 'presentation', q.data.editor, account.id);
      if (!access) return reject(4004, 'Nicht gefunden');
      socket.off('message', buffer);
      const client = { ws: socket, id: q.data.client, userId: account.id, name: account.username, slideId: null };
      if (!edits.attach(access.presentationId, client)) return reject(1013, 'Zu viele Verbindungen');
      return;
    }
    reject(4000, 'Ungültige Anfrage');
  });

  const staticDir = config.STATIC_DIR;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: false,
      // `/` liefert die Startseite mit Meta-Angaben und Inhalt (unten), nicht die rohe index.html
      index: false,
      setHeaders(res, path) {
        // Gebaute Dateien tragen einen Hash im Namen und ändern sich nie.
        const value = path.includes(join(staticDir, 'assets')) ? 'public, max-age=31536000, immutable' : 'no-cache';
        res.header('Cache-Control', value);
      },
    });
    const template = readFileSync(join(staticDir, 'index.html'), 'utf8');
    const homeHtml = renderIndex(template, config, 'home');
    const appHtml = renderIndex(template, config, linkPreview('/', null));
    const html = (reply: FastifyReply, body: string) =>
      reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(body);
    app.get('/', (_request, reply) => html(reply, homeHtml));
    // Single-Page-App: alle unbekannten Pfade außerhalb von /api liefern index.html (mit noindex).
    app.setNotFoundHandler((request, reply) => {
      // HEAD wie GET (Link-Prüfer, Crawler fragen damit an), Node lässt den Inhalt weg
      if ((request.method !== 'GET' && request.method !== 'HEAD') || request.url.startsWith('/api/') || request.url === '/ws') {
        return reply.code(404).send({ error: 'Nicht gefunden' });
      }
      // Geteilte Links (Teilnahme, Freigabe, Fotoprotokoll) bekommen eine eigene Vorschau
      const path = request.url.split(/[?#]/, 1)[0] ?? '/';
      const link = sharedLink(path);
      if (!link) return html(reply, appHtml);
      return presentationTitle(db, link).then((title) => html(reply, renderIndex(template, config, linkPreview(path, link, title))));
    });
  }

  return { app, live };
}
