import type { NotesPlan, PptxSlideInfo } from './deck.ts';

/** Eine Folie der Quelle im Abgleich – mit Seite im PDF oder (ausgeblendet, nicht im PDF) ohne */
export interface SyncEntry {
  /** Seite im PDF; `null` bei ausgeblendeten Folien, die das PDF nicht enthält (PowerPoint-Export) */
  pdfPage: number | null;
  /** Zugeordnete PPTX-Folie (Kennung, Notizen, Animationen) */
  slide: PptxSlideInfo | null;
  /** In der Quelle ausgeblendet; `null`: unbekannt (ohne sichere Zuordnung zur PPTX) – dann nichts ändern */
  hidden: boolean | null;
}

/**
 * Seitenliste für den Abgleich in der Reihenfolge der Quelle. Google-PDFs enthalten
 * ausgeblendete Folien (Seite mit Bild), PowerPoint-PDFs nicht – dann steht die Folie
 * ohne Seite an ihrer Stelle, damit die verknüpfte Folie bleibt und nur ausgeblendet wird.
 * `withPageless`: bildlose Einträge aufnehmen (nur sinnvoll, wenn schon verknüpft ist –
 * neu anlegen lässt sich eine Folie ohne Bild nicht). `plan` aus `planNotes(…, true)`.
 */
export function syncEntries(plan: NotesPlan, info: PptxSlideInfo[] | null, withPageless: boolean): SyncEntry[] {
  if (plan.mode === 'visible-slides' && info) {
    let page = 0;
    return info.flatMap((slide): SyncEntry[] => {
      if (!slide.hidden) return [{ pdfPage: page++, slide, hidden: false }];
      return withPageless ? [{ pdfPage: null, slide, hidden: true }] : [];
    });
  }
  if (plan.mode === 'all-slides') {
    return plan.pages.map((p, i) => ({ pdfPage: i, slide: p.slide, hidden: p.slide ? p.slide.hidden : null }));
  }
  return plan.pages.map((p, i) => ({ pdfPage: i, slide: p.slide, hidden: null }));
}
