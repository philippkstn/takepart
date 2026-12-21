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
 * (`lib/pagePdf.ts`, erst beim Klick geladen) – währenddessen „PDF vorbereiten“ mit Ladeanzeige. Scheitert der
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
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const download = async () => {
    const el = document.querySelector<HTMLElement>(root);
    if (!el || busy) return;
    setBusy(true);
    try {
      // Bilder fertig dekodieren, sonst fehlen Folien im PDF
      const images = [...el.querySelectorAll<HTMLImageElement>('img')];
      await Promise.race([Promise.all(images.map((img) => img.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 5000))]);
      const { pagesPdf, saveBlob } = await import('../lib/pagePdf.ts');
      const blob = await pagesPdf(el, { sections, title, pack });
      saveBlob(blob, fileName);
    } catch (err) {
      console.error(err);
      toast(failHint, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className={className} disabled={busy} onClick={() => void download()}>
      <BusyIcon busy={busy}>
        <FileDown />
      </BusyIcon>{' '}
      {busy ? 'PDF vorbereiten' : 'PDF herunterladen'}
    </button>
  );
}
