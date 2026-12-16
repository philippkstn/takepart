import { FileDown } from 'lucide-react';
import { useState } from 'react';
import { BusyIcon, useToast } from './ui.tsx';

/** Dateiname ohne Zeichen, die Dateisysteme stören: „Fotoprotokoll – Titel – 15.12.2026.pdf“ */
export function pdfFileName(kind: string, title: string, date: string | Date): string {
  const day = new Date(date).toLocaleDateString('de-DE');
  return `${kind} – ${title} – ${day}`.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 150) + '.pdf';
}

/**
 * PDF direkt herunterladen (ohne Druckdialog): rendert die Seiten unter `root` im Browser
 * (`lib/pagePdf.ts`, erst beim Klick geladen) – mit „3 von 12“ am Knopf. Scheitert der
 * Browser, verweist der Hinweis auf „Drucken“.
 */
export function PdfButton({
  root,
  sections,
  pack,
  title,
  fileName,
  className = 'btn btn-primary',
  failHint = 'Das PDF ließ sich in diesem Browser nicht erzeugen – bitte „Drucken“ und dort „Als PDF sichern“ wählen.',
}: {
  /** CSS-Selektor der Wurzel, z. B. `.protocol` */
  root: string;
  /** Seiten relativ zur Wurzel (Standard: direkte `section`-Kinder) */
  sections?: string;
  /** Kurze Seiten auf eine PDF-Seite packen, außer denen zu `alone` (Selektor) */
  pack?: { alone: string };
  /** Titel in den PDF-Eigenschaften */
  title: string;
  fileName: string;
  className?: string;
  /** Hinweis, wenn der Browser es nicht schafft (Standard: auf den Knopf „Drucken“ daneben) */
  failHint?: string;
}) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const toast = useToast();
  const download = async () => {
    const el = document.querySelector<HTMLElement>(root);
    if (!el || progress) return;
    setProgress({ done: 0, total: 0 });
    try {
      // Bilder fertig dekodieren, sonst fehlen Folien im PDF
      const images = [...el.querySelectorAll<HTMLImageElement>('img')];
      await Promise.race([Promise.all(images.map((img) => img.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 5000))]);
      const { pagesPdf, saveBlob } = await import('../lib/pagePdf.ts');
      const blob = await pagesPdf(el, { sections, title, pack }, (done, total) => setProgress({ done, total }));
      saveBlob(blob, fileName);
    } catch (err) {
      console.error(err);
      toast(failHint, 'error');
    } finally {
      setProgress(null);
    }
  };
  return (
    <button className={className} disabled={!!progress} onClick={() => void download()}>
      <BusyIcon busy={!!progress}>
        <FileDown />
      </BusyIcon>{' '}
      {progress ? (progress.total ? `Erzeuge PDF … ${progress.done} von ${progress.total}` : 'Erzeuge PDF …') : 'PDF herunterladen'}
    </button>
  );
}
