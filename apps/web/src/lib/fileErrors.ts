/**
 * Fehler beim Lesen von PDF- und PowerPoint-Dateien verständlich melden: pdf.js, JSZip und der
 * Browser liefern englische, technische Texte. Der ursprüngliche Fehler steht in der Konsole.
 */

/** Fehler mit fertiger Meldung für die Oberfläche – wird nicht weiter übersetzt */
export class FileError extends Error {}

function translated(err: unknown, message: string): FileError {
  if (err instanceof FileError) return err;
  console.error(err);
  return new FileError(message);
}

export function pdfError(err: unknown): FileError {
  const name = err instanceof Error ? err.name : '';
  if (name === 'PasswordException') return translated(err, 'Die PDF ist mit einem Passwort geschützt – bitte ohne Schutz speichern.');
  if (name === 'InvalidPDFException') return translated(err, 'Die Datei ist beschädigt oder keine gültige PDF.');
  return translated(err, 'Die PDF ließ sich nicht verarbeiten.');
}

export const pptxError = (err: unknown) =>
  translated(err, 'Die PowerPoint-Datei lässt sich nicht lesen – sie ist beschädigt, mit einem Passwort geschützt oder keine .pptx.');

/** Inhalt einer ausgewählten Datei – scheitert z. B., wenn sie inzwischen verschoben oder geändert wurde */
export async function readFile(file: File): Promise<ArrayBuffer> {
  try {
    return await file.arrayBuffer();
  } catch (err) {
    throw translated(err, `„${file.name}“ lässt sich nicht öffnen – bitte die Datei neu auswählen.`);
  }
}

/** Nachgeladene Bibliothek (pdf.js, JSZip) – scheitert ohne Netz oder nach einem Update der Seite */
export async function loadLibrary<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (err) {
    throw translated(err, 'Der Import ließ sich nicht laden – bitte die Verbindung prüfen und die Seite neu laden.');
  }
}
