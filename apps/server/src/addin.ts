import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  can,
  formatPairingCode,
  normalizePairingCode,
  PAIRING_ALPHABET,
  PAIRING_LENGTH,
  PAIRING_MINUTES,
  type AddinLink,
} from '@slides/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { accessTo, requireAccess } from './access.ts';
import { accountOf, type Account } from './auth.ts';
import { exec, one, query, type Db } from './db.ts';
import type { EditHub } from './editing.ts';
import { addinRouteAllowed } from './office.ts';

/**
 * PowerPoint-Add-in und Google-Slides-Seitenleiste: Kopplung per Code statt Anmeldung. Im Add-in (PowerPoint im Web
 * lädt es als Drittanbieter-iframe) taugen weder Cookies noch Passkeys zuverlässig.
 *
 * 1. Der Editor (Cookie, Recht `edit`) erzeugt einen Code – zehn Minuten gültig, einmalig.
 * 2. Das Add-in löst ihn ein (`POST /api/addin/pair`, Rate-Limit) und bekommt ein Token,
 *    gebunden an Konto + Präsentation. Gespeichert werden Code und Token nur gehasht.
 * 3. Das Add-in schickt `Authorization: Bearer <Token>`. `requireAccess` nimmt es nur für
 *    die Routen in `addinRouteAllowed` (Abgleich, Live-Folien einfügen und einstellen) und nur
 *    für diese Präsentation an und prüft
 *    jedes Mal das Recht `edit` des Kontos – Rolle entzogen, Token wirkungslos.
 * 4. „Verbindung trennen“ (Editor oder Add-in) löscht die Zeile.
 */

const TOKEN_PREFIX = 'tpa_';
const TOKEN_PATTERN = /^tpa_[A-Za-z0-9_-]{43}$/;
/** Einlösen: wenige Versuche je Minute und IP */
const PAIR_LIMIT = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
/** Offene Codes je Konto und Präsentation */
const MAX_OPEN_CODES = 5;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface AddinAuth {
  linkId: number;
  presentationId: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Anfrage kommt vom PowerPoint-Add-in (Bearer-Token) – gesetzt von `addinAccount` */
    addin?: AddinAuth;
  }
}

interface TokenRow {
  link_id: number;
  presentation_id: number;
  last_used_recent: number;
  id: number;
  username: string;
  is_admin: number;
  has_password: number;
}

async function byToken(db: Db, token: string): Promise<{ account: Account; addin: AddinAuth } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = await one<TokenRow>(
    db,
    `SELECT l.id AS link_id, l.presentation_id, (l.last_used_at > UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE) AS last_used_recent,
            u.id, u.username, u.is_admin, (u.password_hash IS NOT NULL) AS has_password
       FROM addin_links l JOIN users u ON u.id = l.user_id
      WHERE l.token_hash = ?`,
    [sha256(token)],
  );
  if (!row) return null;
  if (!row.last_used_recent) await exec(db, 'UPDATE addin_links SET last_used_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.link_id]);
  return {
    account: { id: row.id, username: row.username, isAdmin: !!row.is_admin, hasPassword: !!row.has_password },
    addin: { linkId: row.link_id, presentationId: row.presentation_id },
  };
}

/**
 * Add-in-Token aus dem Header – nur `Bearer tpa_…`. Andere Authorization-Header (z. B.
 * Basic-Auth eines vorgeschalteten Proxys) gehen unverändert an die Cookie-Anmeldung.
 */
const bearerOf = (request: FastifyRequest): string | null => {
  const header = request.headers.authorization;
  if (!header?.startsWith(`Bearer ${TOKEN_PREFIX}`)) return null;
  return header.slice('Bearer '.length).trim();
};

/**
 * Für `requireAccess`: Trägt die Anfrage ein Add-in-Token, gilt nur es (nie zusätzlich
 * das Cookie) – und nur auf den erlaubten Routen. `null` = kein Token, weiter mit der
 * Cookie-Anmeldung.
 */
export async function addinAccount(db: Db, request: FastifyRequest, reply: FastifyReply): Promise<'handled' | 'ok' | null> {
  const token = bearerOf(request);
  if (token === null) return null;
  if (!addinRouteAllowed(request.method, request.routeOptions.url)) {
    reply.code(403).send({ error: 'Das geht mit der Verbindung aus PowerPoint nicht – bitte im TakePart-Editor.' });
    return 'handled';
  }
  const found = await byToken(db, token);
  if (!found) {
    reply.code(401).send({ error: 'Die Verbindung zu TakePart besteht nicht mehr. Bitte neu verbinden.' });
    return 'handled';
  }
  request.account = found.account;
  request.addin = found.addin;
  return 'ok';
}

function newCode(): string {
  return Array.from({ length: PAIRING_LENGTH }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]).join('');
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

const progressBody = z.object({
  step: z.enum(['prepare', 'pages', 'saving', 'done', 'error']),
  done: z.number().int().min(0).max(10_000).optional(),
  total: z.number().int().min(0).max(10_000).optional(),
  message: z.string().max(500).optional(),
});

export function addinRoutes(app: FastifyInstance, db: Db, edits: EditHub) {
  const edit = requireAccess(db, 'presentation', 'edit');
  const idParam = z.object({ id: z.coerce.number().int() });

  /** Add-in: Stand beim Schicken – geht nur flüchtig an offene Editoren (Fortschrittsbalken) */
  app.post(
    '/api/presentations/:id/addin/progress',
    { ...edit, config: { rateLimit: { max: 240, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = idParam.parse(request.params);
      const parsed = progressBody.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Ungültiger Stand' });
      edits.addinProgress(id, parsed.data);
      return reply.code(204).send();
    },
  );

  /** Editor: Code zum Koppeln erzeugen */
  app.post(
    '/api/presentations/:id/addin/code',
    { ...edit, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = idParam.parse(request.params);
      const userId = accountOf(request).id;
      // Abgelaufene, nie eingelöste Codes aufräumen (alle Konten – kostet nichts)
      await exec(db, 'DELETE FROM addin_links WHERE token_hash IS NULL AND code_expires < UTC_TIMESTAMP(3)');
      const open = await one<{ n: number }>(
        db,
        'SELECT COUNT(*) AS n FROM addin_links WHERE user_id = ? AND presentation_id = ? AND token_hash IS NULL',
        [userId, id],
      );
      if (Number(open?.n ?? 0) >= MAX_OPEN_CODES) {
        // Ältesten offenen Code verwerfen statt abzulehnen („neuen Code erzeugen“ soll immer gehen)
        await exec(
          db,
          'DELETE FROM addin_links WHERE user_id = ? AND presentation_id = ? AND token_hash IS NULL ORDER BY created_at LIMIT 1',
          [userId, id],
        );
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newCode();
        try {
          const result = await exec(
            db,
            `INSERT INTO addin_links (user_id, presentation_id, code_hash, code_expires)
           VALUES (?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL ${PAIRING_MINUTES} MINUTE)`,
            [userId, id, sha256(code)],
          );
          const row = await one<{ code_expires: Date }>(db, 'SELECT code_expires FROM addin_links WHERE id = ?', [result.insertId]);
          return { id: result.insertId, code: formatPairingCode(code), expiresAt: iso(row!.code_expires) };
        } catch (err) {
          // Gleicher Code schon offen (sehr unwahrscheinlich): neu würfeln
          if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
        }
      }
      return reply.code(500).send({ error: 'Kein Code frei – bitte gleich noch einmal versuchen' });
    },
  );

  /** Editor: eigene Verbindungen dieser Präsentation (für den Assistenten, fragt regelmäßig ab) */
  app.get('/api/presentations/:id/addin', edit, async (request) => {
    const { id } = idParam.parse(request.params);
    const rows = await query<{ id: number; device: string | null; connected_at: Date; last_used_at: Date | null }>(
      db,
      `SELECT id, device, connected_at, last_used_at FROM addin_links
        WHERE user_id = ? AND presentation_id = ? AND token_hash IS NOT NULL ORDER BY connected_at DESC`,
      [accountOf(request).id, id],
    );
    const links: AddinLink[] = rows.map((r) => ({
      id: r.id,
      device: r.device,
      connectedAt: iso(r.connected_at)!,
      lastUsedAt: iso(r.last_used_at),
    }));
    return { links };
  });

  /** Editor: Verbindung trennen (auch einen noch offenen Code verwerfen) */
  app.delete('/api/presentations/:id/addin/:linkId', edit, async (request, reply) => {
    const { id, linkId } = z.object({ id: z.coerce.number().int(), linkId: z.coerce.number().int() }).parse(request.params);
    const result = await exec(db, 'DELETE FROM addin_links WHERE id = ? AND user_id = ? AND presentation_id = ?', [
      linkId,
      accountOf(request).id,
      id,
    ]);
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'Verbindung nicht gefunden' });
    return { ok: true };
  });

  /** Add-in: Code einlösen → Token. Ohne Anmeldung, deshalb streng begrenzt. */
  app.post('/api/addin/pair', PAIR_LIMIT, async (request, reply) => {
    const body = z.object({ code: z.string().max(40), device: z.string().trim().max(100).optional() }).parse(request.body);
    const code = normalizePairingCode(body.code);
    const invalid = () =>
      reply.code(400).send({ error: 'Dieser Code stimmt nicht oder ist abgelaufen. Bitte im TakePart-Editor einen neuen erzeugen.' });
    if (!code) return invalid();
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    // Einmalig: nur die erste Anfrage setzt das Token (atomar)
    const result = await exec(
      db,
      `UPDATE addin_links
          SET token_hash = ?, code_hash = NULL, code_expires = NULL, device = ?,
              connected_at = UTC_TIMESTAMP(3), last_used_at = UTC_TIMESTAMP(3)
        WHERE code_hash = ? AND token_hash IS NULL AND code_expires > UTC_TIMESTAMP(3)`,
      [sha256(token), body.device || null, sha256(code)],
    );
    if (result.affectedRows !== 1) return invalid();
    const link = await one<{ id: number; user_id: number; presentation_id: number }>(
      db,
      'SELECT id, user_id, presentation_id FROM addin_links WHERE token_hash = ?',
      [sha256(token)],
    );
    const access = link ? await accessTo(db, 'presentation', link.presentation_id, link.user_id) : null;
    if (!link || !can(access?.role, 'edit')) {
      if (link) await exec(db, 'DELETE FROM addin_links WHERE id = ?', [link.id]);
      return reply.code(403).send({ error: 'Dafür fehlen dir inzwischen die Rechte an dieser Präsentation.' });
    }
    const pres = await one<{ title: string }>(db, 'SELECT title FROM presentations WHERE id = ?', [link.presentation_id]);
    return { token, presentationId: link.presentation_id, title: pres?.title ?? '' };
  });

  /** Add-in: wer bin ich, mit welcher Präsentation verbunden – prüft auch das Recht `edit` */
  app.get('/api/addin/me', async (request, reply) => {
    const found = await byToken(db, bearerOf(request) ?? '');
    if (!found) return reply.code(401).send({ error: 'Die Verbindung zu TakePart besteht nicht mehr. Bitte neu verbinden.' });
    const access = await accessTo(db, 'presentation', found.addin.presentationId, found.account.id);
    if (!can(access?.role, 'edit')) {
      return reply
        .code(403)
        .send({ error: 'Du darfst diese Präsentation nicht mehr bearbeiten. Bitte die Person fragen, die sie mit dir geteilt hat.' });
    }
    return { presentationId: found.addin.presentationId, username: found.account.username };
  });

  /** Add-in: selbst trennen */
  app.delete('/api/addin/me', async (request, reply) => {
    const found = await byToken(db, bearerOf(request) ?? '');
    if (!found) return reply.code(401).send({ error: 'Nicht verbunden' });
    await exec(db, 'DELETE FROM addin_links WHERE id = ?', [found.addin.linkId]);
    return { ok: true };
  });
}
