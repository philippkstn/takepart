import { can, type Permission } from '@slides/shared';
import type { FastifyReply, FastifyRequest, onRequestAsyncHookHandler, preHandlerAsyncHookHandler } from 'fastify';
import { addinAccount } from './addin.ts';
import { accountOf, requireHost } from './auth.ts';
import { one, type Db } from './db.ts';

/**
 * Zugriff auf Präsentationen samt Folien, Bildern und Durchführungen.
 *
 * Jede Präsentation gehört einem Konto (`user_id`). Der Eigentümer kann sie mit
 * anderen Konten teilen (`presentation_shares`):
 *   view  – nur ansehen
 *   edit  – Folien bearbeiten, für sich duplizieren (nicht durchführen)
 *   host  – Durchführungen starten, steuern, das Archiv sehen, für sich
 *           duplizieren (nicht bearbeiten)
 *   edit_host – bearbeiten und durchführen
 *   owner – alles, dazu löschen, teilen, Branding wählen
 * Keine Rangfolge – was jede Rolle darf, steht in `can` (shared `editing.ts`).
 *
 * Ohne jeden Zugriff antworten Routen wie bei nicht vorhandenen Objekten (404),
 * damit sich nichts erraten lässt; mit zu kleiner Rolle 403.
 * Brandings bleiben Sache des eigenen Kontos.
 */

export const ROLES = ['view', 'edit', 'host', 'edit_host', 'owner'] as const;
export type Role = (typeof ROLES)[number];
export type ShareRole = Exclude<Role, 'owner'>;
export const SHARE_ROLES = ['view', 'edit', 'host', 'edit_host'] as const satisfies readonly ShareRole[];

/** Wie die Präsentation zu einem Objekt gefunden wird */
const PRESENTATION_OF = {
  presentation: ['?', 'Präsentation nicht gefunden'],
  slide: ['(SELECT presentation_id FROM slides WHERE id = ?)', 'Folie nicht gefunden'],
  run: ['(SELECT presentation_id FROM runs WHERE id = ?)', 'Durchführung nicht gefunden'],
  asset: ['(SELECT presentation_id FROM assets WHERE public_id = ?)', 'Bild nicht gefunden'],
} as const;

export type AccessKind = keyof typeof PRESENTATION_OF;

export interface Access {
  presentationId: number;
  ownerId: number;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    access?: Access;
  }
}

/**
 * Rolle eines Kontos für das Objekt – `null`, wenn es nicht existiert oder nicht geteilt ist.
 * Präsentationen im Papierkorb gibt es für alle Routen nicht – außer mit `trashed` (Wiederherstellen,
 * endgültig Löschen): dann nur sie.
 */
export async function accessTo(db: Db, kind: AccessKind, key: string | number, userId: number, trashed = false): Promise<Access | null> {
  const row = await one<{ id: number; user_id: number; role: ShareRole | null }>(
    db,
    `SELECT p.id, p.user_id, sh.role
       FROM presentations p
       LEFT JOIN presentation_shares sh ON sh.presentation_id = p.id AND sh.user_id = ?
      WHERE p.id = ${PRESENTATION_OF[kind][0]} AND p.deleted_at IS ${trashed ? 'NOT NULL' : 'NULL'}`,
    [userId, key],
  );
  if (!row) return null;
  const role: Role | null = row.user_id === userId ? 'owner' : row.role;
  return role ? { presentationId: row.id, ownerId: row.user_id, role } : null;
}

export async function hasAccess(db: Db, kind: AccessKind, key: string | number, userId: number, permission: Permission): Promise<boolean> {
  return can((await accessTo(db, kind, key, userId))?.role, permission);
}

/**
 * preHandler: angemeldet und Recht `permission` am Objekt aus dem
 * Pfad-Parameter `param`. Legt das Ergebnis in `request.access` ab.
 */
export function requireAccess(
  db: Db,
  kind: AccessKind,
  permission: Permission,
  param = 'id',
  /** Nur Präsentationen im Papierkorb (Wiederherstellen, endgültig Löschen) */
  trashed = false,
): { preHandler: preHandlerAsyncHookHandler[] } {
  const check = async (request: FastifyRequest, reply: FastifyReply) => {
    const key = (request.params as Record<string, string | undefined>)[param];
    const access = key ? await accessTo(db, kind, key, accountOf(request).id, trashed) : null;
    if (!access) return reply.code(404).send({ error: PRESENTATION_OF[kind][1] });
    if (!can(access.role, permission)) return reply.code(403).send({ error: 'Dafür fehlen dir die Rechte an dieser Präsentation' });
    // PowerPoint-Add-in: nur die verbundene Präsentation, immer mit Bearbeitungsrecht (auch beim Lesen)
    if (request.addin) {
      if (access.presentationId !== request.addin.presentationId) return reply.code(404).send({ error: PRESENTATION_OF[kind][1] });
      if (!can(access.role, 'edit')) return reply.code(403).send({ error: 'Du darfst diese Präsentation nicht mehr bearbeiten' });
    }
    request.access = access;
  };
  const host = requireHost(db);
  /** Authorization-Header (Add-in-Token) oder Cookie – nie beides */
  const login = async (request: FastifyRequest, reply: FastifyReply) => {
    const addin = await addinAccount(db, request, reply);
    if (addin === null) return host(request, reply);
  };
  return { preHandler: [login, check] };
}

/**
 * Wie `requireAccess`, aber schon in `onRequest` – bevor der Body gelesen wird. Für Routen mit eigenem,
 * großem `bodyLimit`: sonst nähme der Server von Fremden erst Megabytes entgegen und antwortete dann mit 401.
 * Bei jedem Aufruf eine neue Liste, nicht zwischen Routen teilen (`@fastify/rate-limit` hängt seinen Hook an).
 */
export function requireAccessBeforeBody(
  db: Db,
  kind: AccessKind,
  permission: Permission,
  param = 'id',
): { onRequest: onRequestAsyncHookHandler[] } {
  return { onRequest: [...requireAccess(db, kind, permission, param).preHandler] };
}

export function accessOf(request: FastifyRequest): Access {
  if (!request.access) throw new Error('requireAccess fehlt');
  return request.access;
}

/** Brandings gehören immer genau einem Konto */
export async function ownsBrand(db: Db, brandId: number, userId: number): Promise<boolean> {
  return !!(await one<{ ok: number }>(db, 'SELECT 1 AS ok FROM brands WHERE id = ? AND user_id = ?', [brandId, userId]));
}

export function requireBrandOwner(db: Db, param = 'id'): { preHandler: preHandlerAsyncHookHandler[] } {
  const check = async (request: FastifyRequest, reply: FastifyReply) => {
    const key = Number((request.params as Record<string, string | undefined>)[param]);
    if (!Number.isInteger(key) || !(await ownsBrand(db, key, accountOf(request).id))) {
      return reply.code(404).send({ error: 'Branding nicht gefunden' });
    }
  };
  return { preHandler: [requireHost(db), check] };
}

/** Wie `requireBrandOwner`, aber vor dem Lesen des Bodys (siehe `requireAccessBeforeBody`) */
export function requireBrandOwnerBeforeBody(db: Db, param = 'id'): { onRequest: onRequestAsyncHookHandler[] } {
  return { onRequest: [...requireBrandOwner(db, param).preHandler] };
}
