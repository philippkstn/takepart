import { assetThumbUrl, assetUrl, coldStart, newNote, type OfflineNote, type OfflinePack } from '@slides/shared';
import { useSyncExternalStore } from 'react';
import { api, ApiError, authRequest } from './api.ts';
import type { Account, AuthStatus } from './passkey.ts';

/**
 * Was der Browser der Moderation vorhält, damit TakePart ganz ohne Netz aufgeht: das angemeldete Konto, die
 * Präsentationen (IndexedDB), ihre Bilder und das Programm selbst (Cache Storage, liest auch `public/sw.js`)
 * und je Durchführung ein Merkzettel mit der Position. Nur Seiten der Moderation legen hier etwas ab – nie die
 * der Teilnehmenden. Abmelden und ein anderes Konto löschen alles.
 */

/**
 * Für Abfragen, auf die der Offline-Modus wartet: ohne Netz gleich scheitern – sonst hielte react-query sie
 * unbemerkt an, bis der Browser wieder „online“ meldet, und die gespeicherten Seiten kämen nie
 */
export const FAIL_OFFLINE = { networkMode: 'always', refetchOnReconnect: true } as const;

/* ── Konto ── */
const ACCOUNT_KEY = 'takepart-offline-account';

function rememberedAccount(): Account | null {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null') as Account | null;
  } catch {
    return null;
  }
}

/** Anmeldestatus merken bzw. ohne Server aus der Erinnerung beantworten */
export async function withRememberedAccount(load: (timeout?: number) => Promise<AuthStatus>): Promise<AuthStatus> {
  const known = rememberedAccount();
  try {
    const status = await load(known ? 4000 : undefined);
    if (status.loggedIn && status.account) {
      if (known && known.id !== status.account.id) await purgeOffline();
      localStorage.setItem(ACCOUNT_KEY, JSON.stringify(status.account));
    }
    return status;
  } catch (err) {
    if (known && err instanceof ApiError && [0, 502, 503, 504].includes(err.status))
      return { loggedIn: true, account: known, setupNeeded: false, setupPossible: false, offline: true };
    throw err;
  }
}

/* ── Präsentationen (IndexedDB) ── */
interface StoredPack {
  id: number;
  pack: OfflinePack;
  savedAt: number;
  /** Alle Bilder sind im Browser */
  complete: boolean;
}

let database: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('takepart-offline', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('packs', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB'));
  }).catch((err: unknown) => {
    database = null;
    throw err;
  }));
}

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = run(db.transaction('packs', mode).objectStore('packs'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB'));
  });
}

/** Gespeicherte Präsentation – ohne Speicher (privates Fenster) `null` */
export const getPack = (id: number): Promise<OfflinePack | null> =>
  store<StoredPack | undefined>('readonly', (s) => s.get(id)).then(
    (e) => e?.pack ?? null,
    () => null,
  );

const allPacks = () => store<StoredPack[]>('readonly', (s) => s.getAll()).catch(() => [] as StoredPack[]);

/* Zustand für die Oberfläche: was ist gespeichert? */
let saved: StoredPack[] | null = null;
const listeners = new Set<() => void>();
async function changed() {
  saved = (await allPacks()).sort((a, b) => b.pack.updatedAt.localeCompare(a.pack.updatedAt));
  for (const l of listeners) l();
}
/** Alle gespeicherten Präsentationen, zuletzt geänderte zuerst; `null`, solange gelesen wird */
export function useOfflinePacks(): StoredPack[] | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      if (saved === null) void changed();
      return () => listeners.delete(l);
    },
    () => saved,
  );
}

/* ── Bilder ── */
export const IMAGE_CACHE = 'takepart-images';
const hasCaches = 'caches' in window;

export function packImages(pack: Pick<OfflinePack, 'deck'> & { view?: OfflinePack['view'] }): string[] {
  const logo = pack.view?.run.brand?.logoUrl;
  return [
    ...new Set([
      ...(logo ? [logo] : []),
      ...pack.deck.slides.flatMap(({ slide }) =>
        slide.type === 'image'
          ? [
              assetUrl(slide.config.asset),
              assetThumbUrl(slide.config.asset),
              ...(slide.config.builds?.startImage ? [assetUrl(slide.config.builds.startImage)] : []),
            ]
          : [],
      ),
    ]),
  ];
}

/** Bild dauerhaft im Browser ablegen (ändert sich nie); `false`, wenn es gerade nicht geht */
export async function keepImage(url: string): Promise<boolean> {
  try {
    if (!hasCaches) {
      const res = await fetch(url, { priority: 'low' });
      await res.blob();
      return res.ok;
    }
    const cache = await caches.open(IMAGE_CACHE);
    if (await cache.match(url)) return true;
    const res = await fetch(url, { priority: 'low' });
    if (!res.ok) return false;
    await cache.put(url, res);
    return true;
  } catch {
    return false;
  }
}

async function pruneImages() {
  if (!hasCaches) return;
  const used = new Set((await allPacks()).flatMap((e) => packImages(e.pack)));
  const cache = await caches.open(IMAGE_CACHE);
  for (const request of await cache.keys()) {
    const { pathname, search } = new URL(request.url);
    if (!used.has(pathname + search)) await cache.delete(request);
  }
}

/* ── Speichern ── */
/** So viele Präsentationen bleiben höchstens gespeichert – die am längsten nicht erneuerten gehen zuerst */
const MAX_PACKS = 20;
/** So viele der zuletzt geänderten speichert die Liste von selbst */
const AUTO_PACKS = 10;
const STALE_MS = 24 * 3_600_000;
const RETRY_PACK_MS = 10 * 60_000;

/** Daten sparen bzw. langsames Netz oder Handy: nur, was man selbst öffnet */
export function sparingData(): boolean {
  const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const small = window.matchMedia('(max-width: 700px)').matches;
  return !!net?.saveData || small || (!!net?.effectiveType && net.effectiveType !== '4g');
}

let queue: Promise<unknown> = Promise.resolve();
const waiting = new Set<number>();

/** Präsentation für den Start ohne Netz speichern bzw. auffrischen (nacheinander, im Hintergrund) */
export function savePack(id: number): Promise<void> {
  if (waiting.has(id)) return Promise.resolve();
  waiting.add(id);
  const job = queue.then(async () => {
    waiting.delete(id);
    try {
      const pack = await api<OfflinePack>(`/api/presentations/${id}/offline`);
      const entry: StoredPack = { id, pack, savedAt: Date.now(), complete: false };
      await store('readwrite', (s) => s.put(entry));
      await changed();
      let complete = true;
      for (const url of packImages(pack)) complete = (await keepImage(url)) && complete;
      // Inzwischen abgemeldet oder entfernt: nicht wieder anlegen
      if (!(await store<StoredPack | undefined>('readonly', (s) => s.get(id)))) return;
      await store('readwrite', (s) => s.put({ ...entry, complete }));
      const extra = (await allPacks()).sort((a, b) => b.savedAt - a.savedAt).slice(MAX_PACKS);
      for (const e of extra) await store('readwrite', (s) => s.delete(e.id));
      await pruneImages();
      await changed();
    } catch (err) {
      // Gelöscht oder nicht mehr geteilt
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) await dropPacks([id]);
      // sonst: kein Netz oder kein Speicher – beim nächsten Mal
    }
  });
  queue = job;
  return job;
}

async function dropPacks(ids: number[]) {
  try {
    for (const id of ids) await store('readwrite', (s) => s.delete(id));
    await pruneImages();
    await changed();
  } catch {
    /* kein Speicher */
  }
}

/** Liste geladen: Entferntes vergessen, die zuletzt geänderten auffrischen */
export async function syncPacks(items: { id: number; updatedAt: string; slides: number; archived: boolean }[]) {
  const stored = await allPacks();
  const gone = stored.filter((e) => !items.some((i) => i.id === e.id)).map((e) => e.id);
  if (gone.length > 0) await dropPacks(gone);
  const auto = sparingData() ? 0 : AUTO_PACKS;
  const latest = items
    .filter((i) => !i.archived && i.slides > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, auto);
  for (const item of items) {
    const entry = stored.find((e) => e.id === item.id);
    if (item.slides === 0 || (!entry && !latest.includes(item))) continue;
    // Unvollständig (Speicher voll, Bild nicht ladbar): nicht bei jedem Öffnen der Liste neu versuchen
    const fresh = entry && Date.now() - entry.savedAt < (entry.complete ? STALE_MS : RETRY_PACK_MS);
    if (fresh && entry.pack.updatedAt === item.updatedAt) continue;
    void savePack(item.id);
  }
}

/* ── Merkzettel je Durchführung ── */
const NOTE_PREFIX = 'takepart-offline-run:';
const NOTE_MS = 24 * 3_600_000;
type StoredNote = OfflineNote & { savedAt: number };

/** Ohne Netz gestartet: Kennung in der Adresse, solange es die Durchführung auf dem Server nicht gibt */
export const localParam = (presentationId: number, rehearsal: boolean) => `${rehearsal ? 'probe' : 'offline'}-${presentationId}`;
export function parseLocal(param: string): { presentationId: number; rehearsal: boolean } | null {
  const m = /^(offline|probe)-(\d+)$/.exec(param);
  return m ? { presentationId: Number(m[2]), rehearsal: m[1] === 'probe' } : null;
}

export function readNote(param: string): OfflineNote | null {
  try {
    const note = JSON.parse(localStorage.getItem(NOTE_PREFIX + param) ?? 'null') as StoredNote | null;
    if (note && Date.now() - note.savedAt < NOTE_MS) return note;
    if (note) dropNote(param);
  } catch {
    /* unlesbar */
  }
  return null;
}
export function writeNote(param: string, note: OfflineNote) {
  try {
    localStorage.setItem(NOTE_PREFIX + param, JSON.stringify({ ...note, savedAt: Date.now() } satisfies StoredNote));
  } catch {
    /* kein Speicher */
  }
}
export const dropNote = (param: string) => localStorage.removeItem(NOTE_PREFIX + param);

export function allNotes(): { param: string; note: OfflineNote }[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(NOTE_PREFIX))
    .flatMap((k) => {
      const param = k.slice(NOTE_PREFIX.length);
      const note = readNote(param);
      return note ? [{ param, note }] : [];
    });
}

/** Liste geladen: Merkzettel von Durchführungen vergessen, die inzwischen beendet oder gelöscht sind */
export function syncNotes(openRuns: ReadonlySet<number>) {
  for (const { param, note } of allNotes()) if (note.run && !openRuns.has(note.run.id)) dropNote(param);
}

/** Neuer Vortrag ohne Netz: Merkzettel anlegen, Adresse des Steuerpults zurückgeben; `null` = nicht gespeichert */
export async function startLocal(start: {
  presentationId: number;
  rehearsal: boolean;
  slideId?: number;
  key: string;
}): Promise<string | null> {
  const pack = await getPack(start.presentationId);
  if (!pack || pack.deck.slides.length === 0) return null;
  const param = localParam(start.presentationId, start.rehearsal);
  writeNote(param, newNote(pack, { ...start, now: Date.now() }));
  return `/admin/live/${param}`;
}

/** Steuerpult ohne Server: Vorrat und Merkzettel (`param` aus der Adresse) */
export async function openStored(param: string) {
  const local = parseLocal(param);
  let note = readNote(param);
  if (!note && !local) return null;
  const pack = await getPack(note?.presentationId ?? local!.presentationId);
  if (!pack) return null;
  note ??= newNote(pack, { key: crypto.randomUUID(), rehearsal: local!.rehearsal, now: Date.now() });
  return { pack, note, ...coldStart(pack, note, Date.now()) };
}

/* ── Programm (App-Hülle) ── */
const SHELL_PREFIX = 'takepart-shell-';
/** Schlüssel der Hülle in `public/sw.js` */
const SHELL_PAGE = '/__shell';

let shell: Promise<void> | null = null;
/** Seiten der Moderation: das Programm selbst speichern, damit es ohne Netz aufgeht (einmal je Seite) */
export function keepApp(): Promise<void> {
  if (!import.meta.env.PROD || !hasCaches) return Promise.resolve();
  return (shell ??= saveApp().catch(() => {
    shell = null;
  }));
}

async function saveApp() {
  // Safari und Chrome räumen gespeicherte Daten sonst irgendwann auf; Firefox würde nachfragen
  if (navigator.storage?.persist && !/firefox/i.test(navigator.userAgent)) void navigator.storage.persist().catch(() => false);
  const { build, files } = (await (await fetch('/offline.json', { cache: 'no-store' })).json()) as { build: string; files: string[] };
  const name = SHELL_PREFIX + build;
  if (!(await caches.has(name)) || !(await (await caches.open(name)).match(SHELL_PAGE))) {
    const cache = await caches.open(name);
    for (const file of files) {
      if (await cache.match(file)) continue;
      // Dateien mit Hash im Namen sind unverändert, wenn eine frühere Fassung sie schon hat
      const res = (await caches.match(file)) ?? (await fetch(file, { priority: 'low' }));
      if (!res.ok) throw new Error(file);
      await cache.put(file, res);
    }
    const page = await fetch('/admin', { ...authRequest(), cache: 'no-store' });
    const html = await page.clone().text();
    // Genau dazwischen wurde ausgeliefert: Seite und Dateien passen nicht zusammen – nächstes Mal
    if (!page.ok || ![...html.matchAll(/\/assets\/[^"]+/g)].every(([f]) => files.includes(f))) throw new Error('Fassung');
    // Die Seite kommt zuletzt: Mit ihr gilt diese Fassung als vollständig
    const headers = new Headers(page.headers);
    for (const h of ['content-encoding', 'content-length']) headers.delete(h);
    await cache.put(SHELL_PAGE, new Response(html, { headers }));
  }
  // Die vorige bleibt – ein noch offener Tab lädt daraus Seiten nach
  const shells = (await caches.keys()).filter((k) => k.startsWith(SHELL_PREFIX) && k !== name);
  for (const old of shells.slice(0, -1)) await caches.delete(old);
}

/** Abgemeldet oder anderes Konto: Präsentationen, Bilder und Merkzettel löschen (das Programm enthält nichts Privates) */
export async function purgeOffline() {
  localStorage.removeItem(ACCOUNT_KEY);
  for (const key of Object.keys(localStorage)) if (key.startsWith(NOTE_PREFIX)) localStorage.removeItem(key);
  await store('readwrite', (s) => s.clear()).catch(() => undefined);
  if (hasCaches) await caches.delete(IMAGE_CACHE).catch(() => false);
  await changed();
}
/** Anmeldeseite: war hier jemand angemeldet? */
export const hasOfflineData = () => rememberedAccount() !== null;
