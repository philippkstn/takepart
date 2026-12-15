/**
 * Schmale Hülle um office.js (vom Microsoft-CDN, nur auf den Add-in-Seiten geladen).
 * Nur was der Abgleich braucht: Datei als PPTX und PDF lesen, Dokumenteinstellungen.
 * Eigene Typen statt @types/office-js – es sind nur eine Handvoll Aufrufe.
 */

import { extractPptxNotes } from '../lib/importDeck.ts';
import { imagesToPdf, type ImagePage } from '../lib/imagePdf.ts';
import { slideHashes } from './slideHashes.ts';

interface AsyncResult<T> {
  status: 'succeeded' | 'failed';
  value: T;
  error?: { code?: number; name?: string; message?: string };
}

interface OfficeFile {
  size: number;
  sliceCount: number;
  getSliceAsync(index: number, callback: (result: AsyncResult<{ data: ArrayLike<number> | ArrayBuffer }>) => void): void;
  closeAsync(callback?: (result: AsyncResult<void>) => void): void;
}

interface OfficeApi {
  onReady(): Promise<{ host: string | null; platform: string | null }>;
  FileType: { Compressed: string; Pdf: string };
  EventType: { DocumentSelectionChanged: string };
  context: {
    diagnostics?: { platform?: string; version?: string };
    document: {
      url?: string | null;
      getFileAsync(type: string, options: { sliceSize: number }, callback: (result: AsyncResult<OfficeFile>) => void): void;
      addHandlerAsync(eventType: string, handler: () => void, callback?: (result: AsyncResult<void>) => void): void;
      removeHandlerAsync(eventType: string, options: { handler: () => void }, callback?: (result: AsyncResult<void>) => void): void;
      settings: {
        get(name: string): unknown;
        set(name: string, value: unknown): void;
        remove(name: string): void;
        saveAsync(callback?: (result: AsyncResult<void>) => void): void;
      };
    };
  };
}

/** PowerPoint-JavaScript-API (nur Folienbilder, PowerPointApi 1.8) */
interface PowerPointApi {
  run<T>(batch: (context: PowerPointContext) => Promise<T>): Promise<T>;
}
interface PowerPointContext {
  presentation: { slides: { items: PowerPointSlide[]; load(props: string): void; getItemAt(index: number): PowerPointSlide } };
  sync(): Promise<void>;
}
interface PowerPointSlide {
  getImageAsBase64(options: { width?: number; height?: number }): { value: string };
}

declare global {
  interface Window {
    Office?: OfficeApi;
    PowerPoint?: PowerPointApi;
  }
}

/** Fehler beim Lesen der Datei aus PowerPoint – `pdf`: Export als PDF nicht möglich */
export class OfficeFileError extends Error {
  format: 'pptx' | 'pdf';
  constructor(format: 'pptx' | 'pdf', message: string) {
    super(message);
    this.format = format;
  }
}

/** Läuft die Seite in PowerPoint? (office.js geladen und Host bekannt) */
export async function officeHost(): Promise<{ host: string; platform: string | null } | null> {
  const office = window.Office;
  if (!office) return null;
  // Außerhalb von Office meldet onReady keinen Host; nicht ewig warten
  const info = await Promise.race([office.onReady(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000))]);
  return info?.host ? { host: info.host, platform: info.platform } : null;
}

const office = () => {
  if (!window.Office) throw new Error('PowerPoint ist nicht verfügbar');
  return window.Office;
};

/** 4 MB: die größte Scheibe, die Office erlaubt */
const SLICE = 4 * 1024 * 1024;

/**
 * Die geöffnete Präsentation als Datei holen – nacheinander alle Scheiben lesen und
 * die Datei immer schließen (Office erlaubt nur wenige offene Dateien).
 */
async function readFile(format: 'pptx' | 'pdf', sliceSize = SLICE): Promise<Blob> {
  const api = office();
  const type = format === 'pdf' ? api.FileType.Pdf : api.FileType.Compressed;
  const fail = (detail?: string) =>
    new OfficeFileError(
      format,
      format === 'pdf'
        ? `PowerPoint konnte die Präsentation hier nicht als PDF exportieren${detail ? ` (${detail})` : ''}.`
        : `PowerPoint gibt die Präsentation nicht heraus${detail ? ` (${detail})` : ''}.`,
    );
  const file = await new Promise<OfficeFile>((resolve, reject) => {
    try {
      api.context.document.getFileAsync(type, { sliceSize }, (result) =>
        result.status === 'succeeded' ? resolve(result.value) : reject(fail(officeErrorText(result.error))),
      );
    } catch (err) {
      // Manche Plattformen kennen den Dateityp gar nicht und werfen sofort
      reject(fail(err instanceof Error ? err.message : undefined));
    }
  });
  try {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < file.sliceCount; i++) {
      const data = await new Promise<ArrayLike<number> | ArrayBuffer>((resolve, reject) =>
        file.getSliceAsync(i, (result) =>
          result.status === 'succeeded' ? resolve(result.value.data) : reject(fail(officeErrorText(result.error))),
        ),
      );
      parts.push(data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data));
    }
    return new Blob(parts, { type: format === 'pdf' ? 'application/pdf' : PPTX_TYPE });
  } finally {
    await new Promise<void>((resolve) => {
      try {
        file.closeAsync(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

/** Fehler von Office.js lesbar: Meldung und Code, z. B. „Interner Fehler · 5001“ */
function officeErrorText(error: { message?: string; code?: number } | undefined): string | undefined {
  if (!error) return undefined;
  return [error.message, error.code].filter((part) => part !== undefined && part !== '').join(' · ') || undefined;
}

const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** Dateiname aus der Adresse des Dokuments (lokaler Pfad oder OneDrive/SharePoint-Link) */
export function documentName(url: string | null | undefined): string {
  const last = (url ?? '').split(/[?#]/, 1)[0]!.split(/[\\/]/).pop() ?? '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    /* Name bleibt kodiert */
  }
  name = name.trim();
  if (!name) return 'Präsentation.pptx';
  return /\.pptx$/i.test(name) ? name : `${name.replace(/\.(pptm|ppt|potx|ppsx)$/i, '')}.pptx`;
}

/** Merker je Gerät: PowerPoint gibt hier kein PDF heraus, die Folienbilder klappen */
const PDF_BROKEN = 'takepart-pdf-broken';

/**
 * Breiten der Folienbilder, groß zuerst: 3840 wie das Druckbild beim PDF-Import. PowerPoint im Web
 * reicht große Bilder (Base64, bei Fotos 15–20 MB) teils nicht durch – dann je Folie kleiner.
 */
const IMAGE_WIDTHS = [3840, 2560, 1920, 1280];
/** Merker je Gerät: größte Breite, die zuletzt geklappt hat */
const IMAGE_WIDTH_KEY = 'takepart-image-width';

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  // Kein fetch auf eine data:-URL – die CSP der Add-in-Seite erlaubt in connect-src nur die eigene Adresse
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * PNG aus PowerPoint → Bild für das PDF. Bis 1920 px verlustfrei (RGB, zlib) – sonst käme zur
 * Kompression beim Hochladen eine zweite hinzu; größere als JPEG 0,95, damit das PDF nicht
 * Hunderte MB groß wird.
 */
async function toPdfImage(base64: string): Promise<ImagePage> {
  const bitmap = await createImageBitmap(new Blob([decodeBase64(base64)], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { width, height } = canvas;
  if (width > 1920 || typeof CompressionStream === 'undefined') {
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!jpeg) throw new Error('Folienbild ließ sich nicht umwandeln');
    return { data: new Uint8Array(await jpeg.arrayBuffer()), width, height, format: 'jpeg' };
  }
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let p = 0, q = 0; p < rgba.length; p += 4, q += 3) {
    rgb[q] = rgba[p]!;
    rgb[q + 1] = rgba[p + 1]!;
    rgb[q + 2] = rgba[p + 2]!;
  }
  // 'deflate' = zlib-Format, genau das erwartet FlateDecode
  const zipped = await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
  return { data: new Uint8Array(zipped), width, height, format: 'flate' };
}

/** Wie lange eine Folie in dieser Breite höchstens dauern darf, bevor es kleiner versucht wird */
const slideTimeout = (width: number) => (width > 1920 ? 25_000 : 60_000);

function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Ersatz für den PDF-Export: jede sichtbare Folie über die PowerPoint-API als Bild rendern
 * (`getImageAsBase64`, PowerPointApi 1.8) und daraus ein PDF bauen. Ausgeblendete Folien
 * fehlen wie in einem echten PDF-Export – die PPTX sagt, welche es sind. Je Folie ein eigener
 * Durchlauf mit Zeitgrenze; klappt eine Breite nicht, geht es mit der nächstkleineren weiter
 * (auch für die folgenden Folien). Die zuletzt erfolgreiche Breite merkt sich das Gerät, versucht
 * wird aber immer wieder die größte, die einmal ging.
 */
/**
 * Folienbilder des letzten Durchlaufs je Prüfsumme der Folie (`slideHashes`): Beim nächsten Schicken
 * rendert PowerPoint nur geänderte Folien neu. Nur im Speicher, nur für die aktuelle Präsentation.
 */
let imageCache = new Map<string, ImagePage>();

async function renderSlidesAsPdf(pptx: Blob, hashes: string[], onSlide?: (done: number, total: number) => void): Promise<Blob> {
  const ppt = window.PowerPoint;
  if (!ppt) throw new Error('Folienbilder gibt es in dieser PowerPoint-Fassung nicht');
  const info = await extractPptxNotes(new File([pptx], 'deck.pptx'));
  const count = await ppt.run(async (context) => {
    const slides = context.presentation.slides;
    slides.load('items');
    await context.sync();
    return slides.items.length;
  });
  // Passt die Folienzahl nicht zur PPTX, lieber alle nehmen – der Abgleich prüft die Anzahl
  const wanted = Array.from({ length: count }, (_, i) => i).filter((i) => count !== info.length || !info[i]?.hidden);
  const remembered = IMAGE_WIDTHS.indexOf(Number(localStorage.getItem(IMAGE_WIDTH_KEY)));
  let level = remembered >= 0 ? remembered : 0;
  const pages: ImagePage[] = [];
  const cache = new Map<string, ImagePage>();
  // Nur zuordnen, wenn PowerPoint und PPTX gleich viele Folien haben
  const hashOf = (index: number) => (count === hashes.length ? hashes[index] : undefined);
  for (const index of wanted) {
    onSlide?.(pages.length, wanted.length);
    const hash = hashOf(index);
    const cached = hash ? imageCache.get(hash) : undefined;
    if (cached) {
      pages.push(cached);
      cache.set(hash!, cached);
      continue;
    }
    for (;;) {
      const width = IMAGE_WIDTHS[level]!;
      try {
        const base64 = await within(
          ppt.run(async (context) => {
            const image = context.presentation.slides.getItemAt(index).getImageAsBase64({ width });
            await context.sync();
            return image.value;
          }),
          slideTimeout(width),
          `Folie ${pages.length + 1} kam nicht (${width} px)`,
        );
        const page = await toPdfImage(base64);
        pages.push(page);
        if (hash) cache.set(hash, page);
        break;
      } catch (err) {
        if (level >= IMAGE_WIDTHS.length - 1) throw err;
        console.warn(`Folienbild in ${width} px fehlgeschlagen, versuche kleiner`, err);
        level++;
      }
    }
  }
  localStorage.setItem(IMAGE_WIDTH_KEY, String(IMAGE_WIDTHS[level]));
  imageCache = cache;
  return imagesToPdf(pages);
}

/** PPTX und PDF der geöffneten Präsentation (erst PPTX, dann PDF – nie zwei Dateien zugleich offen) */
export async function readPresentation(
  onSlide?: (done: number, total: number) => void,
  /** Schon gelesene PPTX samt Prüfsummen (automatisches Schicken) – sonst neu lesen */
  given?: { pptx: Blob; hashes: string[] },
): Promise<{ pptx: File; pdf: File; hashes: string[] }> {
  const name = documentName(office().context.document.url);
  const pptx = given?.pptx ?? (await readFile('pptx'));
  const hashes = given?.hashes ?? (await slideHashes(pptx));
  // PowerPoint für Mac und im Web scheitern oft am PDF (z. B. „interner Fehler · 5001“) – dann der Reihe
  // nach: Folienbilder, kleinere Folienbilder, PDF in kleineren Scheiben. Scheitert alles, nennt die
  // Meldung jeden Grund.
  const reasons: string[] = [];
  const attempt = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      console.warn(label, err);
      reasons.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  // Ist das PDF hier schon einmal gescheitert (PowerPoint im Web: nach rund einer Minute „5001“),
  // gleich mit den Folienbildern anfangen
  const pdfBroken = localStorage.getItem(PDF_BROKEN) === '1';
  const pdf =
    (pdfBroken ? null : await attempt('PDF', () => readFile('pdf'))) ??
    (await attempt('Folienbilder', () => renderSlidesAsPdf(pptx, hashes, onSlide)).then((images) => {
      if (images && !pdfBroken) localStorage.setItem(PDF_BROKEN, '1');
      return images;
    })) ??
    (await attempt('PDF in kleinen Teilen', () => readFile('pdf', 1024 * 1024)));
  if (!pdf) {
    // Nächstes Mal wieder mit dem PDF anfangen
    localStorage.removeItem(PDF_BROKEN);
    throw new OfficeFileError(
      'pdf',
      `PowerPoint gibt die Folien hier nicht heraus (${reasons.map((r) => r.replace(/^PDF: PowerPoint konnte die Präsentation hier nicht als PDF exportieren ?/, 'PDF: ').replace(/\.$/, '')).join('; ')}).`,
    );
  }
  return {
    pptx: new File([pptx], name, { type: PPTX_TYPE }),
    pdf: new File([pdf], name.replace(/\.pptx$/i, '.pdf'), { type: 'application/pdf' }),
    hashes,
  };
}

/** Die geöffnete Präsentation als PPTX samt Prüfsumme je Folie – zum Erkennen von Änderungen */
export async function readSlides(): Promise<{ pptx: Blob; hashes: string[] }> {
  const pptx = await readFile('pptx');
  return { pptx, hashes: await slideHashes(pptx) };
}

/**
 * Meldet, dass in PowerPoint gearbeitet wird (Auswahlwechsel – ein Ereignis für geänderte Inhalte
 * gibt es nicht). Liefert die Abmeldung.
 */
export function onDocumentActivity(handler: () => void): () => void {
  const api = window.Office;
  if (!api?.EventType?.DocumentSelectionChanged) return () => undefined;
  const type = api.EventType.DocumentSelectionChanged;
  try {
    api.context.document.addHandlerAsync(type, handler);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      api.context.document.removeHandlerAsync(type, { handler });
    } catch {
      /* Seitenbereich wird ohnehin geschlossen */
    }
  };
}

/** Gerät für die Liste im Editor, z. B. „PowerPoint für Mac“ */
export function deviceLabel(): string {
  const platform = window.Office?.context.diagnostics?.platform;
  const names: Record<string, string> = {
    PC: 'PowerPoint für Windows',
    Mac: 'PowerPoint für Mac',
    OfficeOnline: 'PowerPoint im Web',
    iOS: 'PowerPoint für iPad',
    Universal: 'PowerPoint',
  };
  return (platform && names[platform]) || 'PowerPoint';
}

/**
 * In der Präsentation steht nur, mit welcher TakePart-Präsentation sie verbunden ist
 * (Adresse + ID) – nie das Token: Die PPTX wird weitergegeben.
 */
const SETTING = 'takepart';

export function linkedPresentation(): number | null {
  const value = window.Office?.context.document.settings.get(SETTING) as { origin?: string; id?: number } | null | undefined;
  return value && value.origin === location.origin && Number.isInteger(value.id) ? value.id! : null;
}

export function rememberPresentation(id: number | null): Promise<void> {
  const settings = office().context.document.settings;
  if (id === null) settings.remove(SETTING);
  else settings.set(SETTING, { origin: location.origin, id });
  // Gespeichert wird es mit der Präsentation; scheitert das, verbindet man beim nächsten Mal neu
  return new Promise((resolve) => settings.saveAsync(() => resolve()));
}

/** Token je Präsentation – nur im Speicher dieses Geräts (localStorage des Add-ins) */
const TOKENS = 'takepart-addin-tokens';

function tokens(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(TOKENS) ?? '{}') as unknown;
    return value && typeof value === 'object' ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const storedToken = (presentationId: number): string | null => tokens()[presentationId] ?? null;

export function storeToken(presentationId: number, token: string | null) {
  const all = tokens();
  if (token) all[presentationId] = token;
  else delete all[presentationId];
  try {
    localStorage.setItem(TOKENS, JSON.stringify(all));
  } catch {
    /* ohne Speicher gilt die Verbindung nur, solange der Seitenbereich offen ist */
  }
}
