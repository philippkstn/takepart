/**
 * Schmale Hülle um office.js (vom Microsoft-CDN, nur auf den Add-in-Seiten geladen).
 * Nur was der Abgleich braucht: Datei als PPTX und PDF lesen, Dokumenteinstellungen.
 * Eigene Typen statt @types/office-js – es sind nur eine Handvoll Aufrufe.
 */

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
  context: {
    diagnostics?: { platform?: string; version?: string };
    document: {
      url?: string | null;
      getFileAsync(type: string, options: { sliceSize: number }, callback: (result: AsyncResult<OfficeFile>) => void): void;
      settings: {
        get(name: string): unknown;
        set(name: string, value: unknown): void;
        remove(name: string): void;
        saveAsync(callback?: (result: AsyncResult<void>) => void): void;
      };
    };
  };
}

declare global {
  interface Window {
    Office?: OfficeApi;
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
async function readFile(format: 'pptx' | 'pdf'): Promise<Blob> {
  const api = office();
  const type = format === 'pdf' ? api.FileType.Pdf : api.FileType.Compressed;
  const fail = (detail?: string) =>
    new OfficeFileError(
      format,
      format === 'pdf'
        ? 'PowerPoint konnte die Präsentation hier nicht als PDF exportieren.'
        : `PowerPoint gibt die Präsentation nicht heraus${detail ? ` (${detail})` : ''}.`,
    );
  const file = await new Promise<OfficeFile>((resolve, reject) => {
    try {
      api.context.document.getFileAsync(type, { sliceSize: SLICE }, (result) =>
        result.status === 'succeeded' ? resolve(result.value) : reject(fail(result.error?.message)),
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
        file.getSliceAsync(i, (result) => (result.status === 'succeeded' ? resolve(result.value.data) : reject(fail(result.error?.message)))),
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

/** PPTX und PDF der geöffneten Präsentation (erst PPTX, dann PDF – nie zwei Dateien zugleich offen) */
export async function readPresentation(): Promise<{ pptx: File; pdf: File }> {
  const name = documentName(office().context.document.url);
  const pptx = await readFile('pptx');
  const pdf = await readFile('pdf');
  return {
    pptx: new File([pptx], name, { type: PPTX_TYPE }),
    pdf: new File([pdf], name.replace(/\.pptx$/i, '.pdf'), { type: 'application/pdf' }),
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
