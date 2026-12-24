import {
  anchorKey,
  anchorOf,
  usableSourceKey,
  planNotes,
  syncEntries,
  planSync,
  type BuildsConfig,
  type NotesPlan,
  type PptxSlideInfo,
  type RawBuildRegion,
  type Slide,
} from '@slides/shared';
import { api, ApiError, authRequest, NO_CONNECTION, statusMessage } from './api.ts';
import { extractPptxNotes, pageBuilds, pdfPageScan, pdfPageTitles, renderPdfPages } from './importDeck.ts';
import { uploadPage, uploadStartImage } from './uploadPage.ts';
import { counted } from './plural.ts';

/**
 * Abgleich mit einer verknüpften Quelle – im Browser, weil nur hier gerendert wird.
 * Google Slides: Der Server reicht PDF und PPTX von Google durch. PowerPoint: Die
 * Vortragenden wählen die PPTX und das daraus exportierte PDF aus.
 *
 * 1. PDF + PPTX holen (Prüfsumme des PDFs aus dem Header bzw. im Browser berechnet)
 * 2. Seiten ohne ausgeblendete Folien den Bildfolien zuordnen (`planSync`)
 * 3. Jede gebrauchte Seite rendern; unveränderte (gleiche Prüfsumme von Bild
 *    und Notizen wie beim letzten Abgleich) nicht erneut hochladen
 * 4. Alles in einem Schritt anwenden (`/source/apply`, bedingt auf `baseHash`)
 */

export interface SyncProgress {
  /** `download`: von Google laden, `read`: ausgewählte Dateien lesen */
  step: 'download' | 'read' | 'pages' | 'saving';
  done?: number;
  total?: number;
}

export interface SyncResult {
  replaced: number;
  inserted: number;
  removed: number;
  /** Reihenfolge der Quelle übernommen (Folien verschoben) */
  moved?: boolean;
  /** In Google gelöscht, aber wegen Ergebnissen behalten */
  kept: number;
  unchanged: number;
  /** Wie in der Quelle aus- bzw. eingeblendet (vorhandene Folien) */
  hidden?: number;
  shown?: number;
  /** PDF bytegleich zum letzten Abgleich – nichts getan */
  noChange?: boolean;
  /** Folien mit eigenen Animationen: behalten, aber auf neuem Bild – bitte prüfen */
  review?: number[];
  /** Folien, deren eigene Animationen die der Quelle ersetzt haben */
  overridden?: number[];
  /** Platzhalter ohne TakePart-Folie hier (kopiert, doppelt, gelöscht) – übergangen */
  orphans?: number;
}

async function download(presentationId: number, format: 'pdf' | 'pptx'): Promise<{ file: File; hash: string | null }> {
  let res: Response;
  try {
    // Mit Add-in-Token (Google-Seitenleiste) statt Cookie
    res = await fetch(`/api/presentations/${presentationId}/source/file/${format}`, authRequest());
  } catch {
    throw new ApiError(0, NO_CONNECTION);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, data?.error ?? statusMessage(res.status), data);
  }
  const blob = await res.blob();
  return { file: new File([blob], `google.${format}`, { type: blob.type }), hash: res.headers.get('X-Source-Hash') };
}

/**
 * Prüfsumme einer Seite für „unverändert seit dem letzten Abgleich“ (`slides.source_hash`): Aussehen
 * aus der PPTX (`contentHash`) plus Notizen. Früher aus dem gerenderten Bild – das fällt je Rechner
 * und Durchlauf anders aus, so dass fast jede Seite neu eingelesen wurde.
 */
export async function sourcePageHash(slide: PptxSlideInfo | null | undefined, notes: string): Promise<string | null> {
  return slide?.contentHash ? sha256(['pptx\u0000', slide.contentHash, '\u0000', notes]) : null;
}

async function sha256(parts: (Blob | string)[]): Promise<string> {
  const buffers = await Promise.all(parts.map((p) => (typeof p === 'string' ? new TextEncoder().encode(p) : p.arrayBuffer())));
  const total = new Uint8Array(buffers.reduce((n, b) => n + b.byteLength, 0));
  let offset = 0;
  for (const b of buffers) {
    total.set(new Uint8Array(b), offset);
    offset += b.byteLength;
  }
  const digest = await crypto.subtle.digest('SHA-256', total);
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
}

type Item = {
  asset: string;
  width: number;
  height: number;
  title: string;
  notes: string;
  builds?: BuildsConfig;
  sourceKey: string | null;
  pageHash: string;
};

export interface SyncOptions {
  presentationId: number;
  slides: Slide[];
  sources: Record<string, { key: string | null; hash: string | null }>;
  baseHash: string | null;
  onProgress: (p: SyncProgress) => void;
  /** Rückfrage, wenn ungewöhnlich viele Folien wegfallen; ohne (automatischer Abgleich) wird abgebrochen */
  confirmRemoval?: (count: number, total: number) => boolean | Promise<boolean>;
  /** Alles neu einlesen, auch Unverändertes (z. B. nach einer Verbesserung des Imports) */
  force?: boolean;
}

/** Abgleich mit Google Slides: PDF und PPTX holt der Server */
export async function syncFromGoogle(options: SyncOptions): Promise<SyncResult> {
  const { presentationId, slides, baseHash, onProgress, force } = options;
  onProgress({ step: 'download' });
  const pdf = await download(presentationId, 'pdf');
  if (!pdf.hash) throw new Error('Google hat keine Prüfsumme geliefert');
  const pptx = await download(presentationId, 'pptx');
  // PDF unverändert seit dem letzten Abgleich: nichts rendern. Das Google-PDF enthält auch
  // ausgeblendete Folien – Aus-/Einblenden ändert es nicht, nur die PPTX sagt es.
  if (pdf.hash === baseHash && !force) {
    const images = slides.filter((s) => s.type === 'image').length;
    const visibility = await syncVisibility(options, pptx.file, pdf.hash);
    if (visibility) {
      const { hidden, shown } = visibility;
      return { replaced: 0, inserted: 0, removed: 0, kept: 0, unchanged: images, hidden, shown, noChange: hidden + shown === 0 };
    }
    // Noch alte Positions-Kennungen gespeichert: einmal richtig abgleichen (Bilder bleiben, `samePdf`)
  }
  return syncDeck(options, { pdf: pdf.file, pptx: pptx.file, hash: pdf.hash, kind: 'google' });
}

/** Nur die Sichtbarkeit verknüpfter Folien aus der PPTX übernehmen (Google, PDF unverändert) */
async function syncVisibility(options: SyncOptions, pptx: File, hash: string): Promise<{ hidden: number; shown: number } | null> {
  const info = await extractPptxNotes(pptx);
  const pageKeys = info.map((s) => s.sourceKey ?? null);
  const stale = options.slides.some((s) => {
    const key = options.sources[s.id]?.key;
    return !!key && usableSourceKey(key, pageKeys) !== key;
  });
  if (stale) return null;
  const hiddenOf = new Map(info.flatMap((s) => (s.sourceKey && !s.placeholder ? [[s.sourceKey, s.hidden] as const] : [])));
  // Platzhalter (verknüpfte TakePart-Folien) über die ID der Folie
  const anchoredHidden = new Map(
    info.flatMap((s) => {
      const id = anchorOf(s.placeholder, options.presentationId);
      return id !== null && options.sources[id]?.key === anchorKey(id) ? [[id, s.hidden] as const] : [];
    }),
  );
  const skipped = options.slides.flatMap((s) => {
    const key = options.sources[s.id]?.key;
    const hidden = s.type === 'image' ? (key ? hiddenOf.get(key) : undefined) : anchoredHidden.get(s.id);
    return hidden === undefined ? [] : [{ slideId: s.id, skipped: hidden }];
  });
  // Einmalige Umstellung: Prüfsummen aus dem älteren Verfahren (aus dem Bild) durch die aus der PPTX
  // ersetzen – sonst liest der nächste echte Abgleich alles neu ein. Nur solange keine Folie schon eine
  // neue trägt: Danach hieße eine Abweichung bei gleichem PDF eine echte Änderung (Notizen,
  // Animationen), die nicht still als „unverändert“ gelten darf. Ohne Prüfsumme (`NULL` nach
  // „Folienbilder aktualisieren“) bleibt die Folie zum Neueinlesen markiert.
  const slideOfKey = new Map(info.flatMap((s) => (s.sourceKey ? [[s.sourceKey, s] as const] : [])));
  const candidates = (
    await Promise.all(
      options.slides.map(async (s) => {
        const key = options.sources[s.id]?.key;
        const slide = key ? slideOfKey.get(key) : undefined;
        const stored = options.sources[s.id]?.hash ?? null;
        const pageHash = slide && stored ? await sourcePageHash(slide, slide.notes) : null;
        return pageHash ? [{ slideId: s.id, pageHash, stored }] : [];
      }),
    )
  ).flat();
  const migrated = candidates.some((c) => c.pageHash === c.stored);
  const hashes = migrated ? [] : candidates.map(({ slideId, pageHash }) => ({ slideId, pageHash }));
  if (skipped.length === 0 && hashes.length === 0) return { hidden: 0, shown: 0 };
  try {
    const res = await api<{ hidden?: number; shown?: number }>(`/api/presentations/${options.presentationId}/source/apply`, {
      body: { baseHash: options.baseHash, hash, replace: [], keys: [], insert: [], remove: [], order: null, skipped, hashes },
    });
    return { hidden: res.hidden ?? 0, shown: res.shown ?? 0 };
  } catch (err) {
    // Während einer Durchführung oder gleichzeitig abgeglichen: Sichtbarkeit beim nächsten Mal
    if (err instanceof ApiError && err.status === 409) return { hidden: 0, shown: 0 };
    throw err;
  }
}

/**
 * Abgleich mit einer PowerPoint-Datei: PPTX und das daraus exportierte PDF. Die
 * Folien werden über die PowerPoint-Kennung (`pptKey`) zugeordnet, auch wenn die
 * Datei einst aus Google kam (die Google-Kennung nur, falls es keine gibt).
 */
export async function syncFromFiles(options: SyncOptions, pdf: File, pptx: File): Promise<SyncResult> {
  options.onProgress({ step: 'read' });
  // Dieselben Dateien wie beim letzten Abgleich: nichts zu tun (ein neuer PDF-Export ist nie bytegleich)
  const hash = await sha256([pdf, pptx]);
  if (hash === options.baseHash && !options.force) {
    const images = options.slides.filter((s) => s.type === 'image').length;
    return { replaced: 0, inserted: 0, removed: 0, kept: 0, unchanged: images, noChange: true };
  }
  return syncDeck(options, { pdf, pptx, hash, kind: 'file', name: pptx.name });
}

/** Was der Abgleich aus `GET /api/presentations/:id` braucht */
interface SyncData {
  slides: Slide[];
  sources: SyncOptions['sources'];
  source: { kind: 'google' | 'file'; syncedHash: string | null } | null;
  liveRun: unknown;
}

/**
 * Abgleich mit PowerPoint samt Verknüpfen beim ersten Mal (`PUT …/source/file`, vorher
 * `checkDeckFiles`) – vom Dialog im Editor und vom PowerPoint-Add-in genutzt. Lädt den
 * Stand der Präsentation selbst, damit Kennungen und Prüfsumme frisch sind.
 */
export async function syncWithPowerPoint(
  presentationId: number,
  pdf: File,
  pptx: File,
  options: Pick<SyncOptions, 'onProgress' | 'confirmRemoval'>,
): Promise<SyncResult> {
  options.onProgress({ step: 'read' });
  const load = () => api<SyncData>(`/api/presentations/${presentationId}`);
  let data = await load();
  // Sonst käme die Absage des Servers erst, nachdem alle Seiten gerendert und hochgeladen sind
  if (data.liveRun) throw new ApiError(409, 'Während einer Durchführung wird nicht abgeglichen – danach wieder.');
  if (data.source?.kind !== 'file') {
    await checkDeckFiles(pdf, pptx);
    await api(`/api/presentations/${presentationId}/source/file`, { method: 'PUT', body: { name: pptx.name } });
    // Wechsel der Quelle setzt Kennungen und Prüfsumme zurück
    data = await load();
  }
  return syncFromFiles(
    { presentationId, slides: data.slides, sources: data.sources, baseHash: data.source?.syncedHash ?? null, ...options },
    pdf,
    pptx,
  );
}

/**
 * Abgleich aus der Google-Slides-Seitenleiste: wie „Jetzt abgleichen“ im Editor, aber nur, wenn
 * die TakePart-Präsentation mit genau dieser Google-Präsentation verknüpft ist (`deckId`).
 * Verknüpfen selbst bleibt dem Editor vorbehalten (Freigabelink, Anmeldung).
 */
export async function syncWithGoogle(
  presentationId: number,
  deckId: string,
  options: Pick<SyncOptions, 'onProgress' | 'confirmRemoval'>,
): Promise<SyncResult> {
  options.onProgress({ step: 'download' });
  const data = await api<SyncData & { source: { kind: 'google' | 'file'; syncedHash: string | null; url: string | null } | null }>(
    `/api/presentations/${presentationId}`,
  );
  if (data.liveRun) throw new ApiError(409, 'Während einer Durchführung wird nicht abgeglichen – danach wieder.');
  if (data.source?.kind !== 'google') {
    throw new Error(
      'Diese TakePart-Präsentation ist noch nicht mit Google Slides verknüpft. Im TakePart-Editor unter „Importieren → Google Slides“ ' +
        'den Freigabelink dieser Präsentation eintragen.',
    );
  }
  if (!data.source.url?.includes(deckId)) {
    throw new Error('Die TakePart-Präsentation ist mit einer anderen Google-Präsentation verknüpft. Bitte im Editor prüfen.');
  }
  return syncFromGoogle({
    presentationId,
    slides: data.slides,
    sources: data.sources,
    baseHash: data.source.syncedHash,
    ...options,
  });
}

/**
 * Vor dem ersten Verknüpfen prüfen, ob PDF und PPTX zusammenpassen – sonst ginge beim
 * Wechsel von Google die alte Verknüpfung verloren, ohne dass abgeglichen wird.
 */
export async function checkDeckFiles(pdf: File, pptx: File): Promise<void> {
  const info = await extractPptxNotes(pptx);
  const titles = await pdfPageTitles(pdf);
  if (planNotes(info, titles.length, false).mode === 'mismatch') throw mismatchError(titles.length, info);
}

function mismatchError(pages: number, info: PptxSlideInfo[]): Error {
  return new Error(
    `Das PDF hat ${counted(pages, 'Seite', 'Seiten')}, die PowerPoint-Datei ${counted(info.length, 'Folie', 'Folien')} (${info.filter((s) => !s.hidden).length} sichtbar). ` +
      'Bitte das PDF aus genau dieser Datei exportieren (Datei → Exportieren → PDF) – es wurde nichts geändert.',
  );
}

const SOURCE_NAME = { google: 'Google', file: 'der PowerPoint-Datei' } as const;

async function syncDeck(
  { presentationId, slides, sources: storedSources, baseHash, onProgress, confirmRemoval, force = false }: SyncOptions,
  files: { pdf: File; pptx: File; hash: string; kind: 'google' | 'file'; name?: string },
): Promise<SyncResult> {
  const { pdf, pptx, kind } = files;
  const info = await extractPptxNotes(pptx);
  const { titles, placeholders: pdfPlaceholders } = await pdfPageScan(pdf);
  // Google-PDFs enthalten ausgeblendete Folien, PowerPoint-PDFs meist nicht – die PPTX sagt, welche
  const plan: NotesPlan = planNotes(info, titles.length, true);
  // PDF ohne Text (Folienbilder aus dem Add-in): Überschrift aus dem Titelplatzhalter der PPTX
  titles.forEach((t, i) => {
    if (!t) titles[i] = plan.pages[i]?.slide?.title ?? '';
  });
  // PowerPoint: immer die PowerPoint-Kennung – Google-Formnamen überleben in einst aus Google
  // geladenen Dateien und wären nach dem Duplizieren einer Folie doppelt
  const keyOf = (slide: PptxSlideInfo | null | undefined) =>
    (kind === 'google' ? slide?.sourceKey : (slide?.pptKey ?? slide?.sourceKey)) ?? null;
  const keyedSlides = slides.some((s) => storedSources[s.id]?.key);
  // Folien der Quelle in ihrer Reihenfolge; ausgeblendete ohne Seite im PDF (PowerPoint) nur,
  // wenn schon verknüpft ist – sie halten dann ihre Folie fest und blenden sie aus
  const entries = syncEntries(plan, info, keyedSlides);
  const syncPages = entries.map((e) => ({
    key: keyOf(e.slide),
    // Ohne Seite nur über die Kennung zuordnen – über den Titel träfe es womöglich eine fremde Folie
    title: e.pdfPage !== null ? (titles[e.pdfPage] ?? '') : '',
    // Platzhalter einer TakePart-Folie (aus dem Add-in): nie ein Bild
    // (aus der PPTX; sonst die Kennung im Seitentext – falls der Export Tag/Alternativtext verliert)
    anchor: anchorOf(e.slide?.placeholder ?? (e.pdfPage !== null ? pdfPlaceholders[e.pdfPage] : null), presentationId),
  }));

  // Google: alte Positions-Kennungen („p13“) gelten als noch nicht verknüpft (siehe `usableSourceKey`)
  const pageKeys = syncPages.map((p) => p.key);
  const sources: SyncOptions['sources'] =
    kind === 'google'
      ? Object.fromEntries(Object.entries(storedSources).map(([id, src]) => [id, { ...src, key: usableSourceKey(src.key, pageKeys) }]))
      : storedSources;

  if (kind === 'file' && plan.mode === 'mismatch') throw mismatchError(titles.length, info);
  // Ohne verlässliche Zuordnung von Seiten zu Folien lieber abbrechen, als gekennzeichnete
  // Folien zu löschen und alles neu anzuhängen
  if (keyedSlides && (plan.mode === 'mismatch' || syncPages.every((p) => !p.key))) {
    throw new Error(
      `Die Seiten aus ${SOURCE_NAME[kind]} ließen sich den Folien nicht sicher zuordnen (PDF und PowerPoint-Datei passen nicht zusammen). ` +
        'Bitte erneut abgleichen – es wurde nichts geändert.',
    );
  }

  const sync = planSync(
    slides.map((s) => ({
      id: s.id,
      type: s.type,
      title: s.type === 'image' ? s.config.title : '',
      sourceKey: sources[s.id]?.key ?? null,
    })),
    syncPages,
  );
  if (sync.foreign) {
    throw new Error(
      kind === 'file'
        ? 'Diese PowerPoint-Datei passt zu keiner der verknüpften Folien – vermutlich eine andere Präsentation. Es wurde nichts geändert. ' +
            'Soll sie die Folien trotzdem ersetzen, zuerst die Verknüpfung lösen.'
        : 'Keine Folie aus Google passt zu den verknüpften Folien. Es wurde nichts geändert – bitte den Link prüfen.',
    );
  }

  // Mehr als die Hälfte der verknüpften Folien weg? Eher ein Fehler beim Export als echte Löschungen
  const keyedCount = slides.filter((s) => sources[s.id]?.key).length;
  if (keyedCount >= 4 && sync.remove.length > keyedCount / 2 && !(await confirmRemoval?.(sync.remove.length, keyedCount))) {
    throw new Error(
      `Der Abgleich würde ${sync.remove.length} von ${keyedCount} verknüpften Folien entfernen. Das sieht nach einem unvollständigen Export aus – ` +
        'es wurde nichts geändert. Bitte die Quelle prüfen und erneut abgleichen.',
    );
  }

  /** PDF-Seite → wofür sie gebraucht wird (bildlose Einträge brauchen keine Seite) */
  const pdfPageOf = (entry: number) => entries[entry]?.pdfPage ?? null;
  const slideOfPage = new Map(sync.replace.flatMap((r) => (pdfPageOf(r.page) === null ? [] : [[pdfPageOf(r.page)!, r.slideId] as const])));
  // Neue Folien nur mit Bild – eine ausgeblendete Folie, die das PDF nicht enthält, lässt sich nicht anlegen
  const insertOfPage = new Map(sync.insert.flatMap((it) => (pdfPageOf(it.page) === null ? [] : [[pdfPageOf(it.page)!, it] as const])));
  const keyOfPdfPage = new Map(entries.flatMap((e, k) => (e.pdfPage === null ? [] : [[e.pdfPage, syncPages[k]!.key] as const])));
  const hiddenOfPdfPage = new Map(entries.flatMap((e) => (e.pdfPage === null ? [] : [[e.pdfPage, e.hidden] as const])));
  // Sichtbarkeit wie in der Quelle für jede zugeordnete Folie (auch unveränderte und solche ohne Seite)
  const skipped = [...sync.replace, ...sync.anchors].flatMap((r) => {
    const hidden = entries[r.page]?.hidden ?? null;
    return hidden === null ? [] : [{ slideId: r.slideId, skipped: hidden }];
  });
  // Platzhalter: merken, dass die Folie in der Quelle steht (fehlt er später, ist er gelöscht)
  const anchorKeys = sync.anchors.flatMap((a) =>
    sources[a.slideId]?.key === anchorKey(a.slideId) ? [] : [{ slideId: a.slideId, sourceKey: anchorKey(a.slideId) }],
  );
  // Bildlose Einträge: Kennung nachtragen wie bei unveränderten Seiten
  const pagelessKeys = sync.replace.flatMap((r) =>
    pdfPageOf(r.page) === null && (sources[r.slideId]?.key ?? null) !== syncPages[r.page]!.key
      ? [{ slideId: r.slideId, sourceKey: syncPages[r.page]!.key }]
      : [],
  );
  const regions = (i: number): RawBuildRegion[] => plan.pages[i]?.slide?.regions ?? [];

  const replace: (Item & { slideId: number })[] = [];
  const keys: { slideId: number; sourceKey: string | null }[] = [...pagelessKeys, ...anchorKeys];
  // Notizen eines Platzhalters gehören zu seiner TakePart-Folie (die Quelle bestimmt sie, sobald dort welche stehen)
  const anchorNotes = sync.anchors.flatMap((a) => {
    const text = entries[a.page]?.slide?.notes ?? '';
    return text ? [{ slideId: a.slideId, notes: text }] : [];
  });
  const insert: (Item & { before?: number; after?: number; skipped?: boolean })[] = [];
  let unchanged = 0;
  // Prüfsumme je Seite aus der PPTX – vor dem Rendern bekannt: Unveränderte Seiten werden gar nicht gerendert
  const sourceHashOf = new Map<number, string>();
  for (const i of new Set([...slideOfPage.keys(), ...insertOfPage.keys()])) {
    const hash = await sourcePageHash(plan.pages[i]?.slide, plan.pages[i]?.notes ?? '');
    if (hash) sourceHashOf.set(i, hash);
  }
  const unchangedPage = (i: number, pageHash: string | undefined) => {
    const slideId = slideOfPage.get(i);
    return slideId !== undefined && pageHash !== undefined && sources[slideId]?.hash === pageHash && !force;
  };
  for (const [i, slideId] of slideOfPage) {
    if (!unchangedPage(i, sourceHashOf.get(i))) continue;
    // Seite unverändert: nichts rendern, nichts hochladen, nur die Kennung nachtragen
    unchanged++;
    const sourceKey = keyOfPdfPage.get(i) ?? null;
    if ((sources[slideId]?.key ?? null) !== sourceKey) keys.push({ slideId, sourceKey });
  }
  const wanted = (i: number) => (slideOfPage.has(i) || insertOfPage.has(i)) && !unchangedPage(i, sourceHashOf.get(i));
  const total = [...new Set([...slideOfPage.keys(), ...insertOfPage.keys()])].filter(wanted).length;
  onProgress({ step: 'pages', done: 0, total });
  let done = 0;
  for await (const page of renderPdfPages(pdf, () => wanted, regions)) {
    const notes = plan.pages[page.index]?.notes ?? '';
    // Ohne PPTX-Prüfsumme (Folie nicht zuzuordnen) wie früher aus dem Bild – das ist nicht reproduzierbar
    const pageHash = sourceHashOf.get(page.index) ?? (await sha256([page.full, '\u0000', notes]));
    const sourceKey = keyOfPdfPage.get(page.index) ?? null;
    const slideId = slideOfPage.get(page.index);
    if (unchangedPage(page.index, pageHash)) {
      unchanged++;
      if ((sources[slideId!]?.key ?? null) !== sourceKey) keys.push({ slideId: slideId!, sourceKey });
    } else {
      const asset = await uploadPage(presentationId, page);
      const start = await uploadStartImage(presentationId, page);
      const { builds } = pageBuilds(page, regions(page.index), plan.pages[page.index]?.slide, start);
      const item: Item = {
        asset,
        width: page.width,
        height: page.height,
        title: page.title || titles[page.index] || '',
        notes,
        builds,
        sourceKey,
        pageHash,
      };
      if (slideId !== undefined) replace.push({ ...item, slideId });
      else {
        const it = insertOfPage.get(page.index)!;
        insert.push({
          ...item,
          ...('before' in it ? { before: it.before } : 'after' in it ? { after: it.after } : {}),
          ...(hiddenOfPdfPage.get(page.index) && { skipped: true }),
        });
      }
    }
    onProgress({ step: 'pages', done: ++done, total });
  }
  // `insert` muss in Seitenreihenfolge bleiben – renderPdfPages liefert aufsteigend
  onProgress({ step: 'saving' });
  const res = await api<{ kept: number[]; replaced: number; hidden?: number; shown?: number; review?: number[]; overridden?: number[] }>(
    `/api/presentations/${presentationId}/source/apply`,
    {
      body: {
        baseHash,
        hash: files.hash,
        replace,
        keys,
        insert,
        remove: sync.remove,
        order: sync.order,
        name: files.name,
        skipped,
        notes: anchorNotes,
      },
    },
  );
  return {
    // Neu eingelesene, aber bytegleiche Seiten lässt der Server unangetastet – sie zählen als unverändert
    replaced: res.replaced,
    inserted: insert.length,
    removed: sync.remove.length - res.kept.length,
    moved: !!sync.order,
    kept: res.kept.length,
    hidden: res.hidden ?? 0,
    shown: res.shown ?? 0,
    unchanged: unchanged + replace.length - res.replaced,
    review: res.review ?? [],
    overridden: res.overridden ?? [],
    orphans: sync.orphans.length,
  };
}
