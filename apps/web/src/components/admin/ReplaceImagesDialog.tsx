import { alignPages, planNotes, type BuildsConfig, type PptxSlideInfo, type RawBuildRegion } from '@slides/shared';
import { BusyIcon } from '../ui.tsx';
import { FileText, Presentation as PptIcon, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { extractPptxNotes, pageBuilds, pdfPageScan, renderPdfPages } from '../../lib/importDeck.ts';
import { uploadPage, uploadStartImage } from '../../lib/uploadPage.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { counted } from '../../lib/plural.ts';

interface Props {
  presentationId: number;
  /** Bildfolien in Folienreihenfolge (Titel = Überschrift beim Import) */
  /** Bildfolien in Reihenfolge; `skipped`: ausgeblendet (fehlt in PowerPoint-PDFs) */
  imageSlides: { id: number; title: string; skipped: boolean }[];
  onClose: () => void;
  onDone: (count: number) => void;
}

type Phase = { step: 'idle' } | { step: 'pages'; done: number; total: number } | { step: 'saving' };

/**
 * Folienbilder aktualisieren: dieselbe Präsentation erneut als PDF hochladen.
 * Jede Seite ersetzt der Reihe nach das Bild einer vorhandenen Bildfolie – Folien,
 * Animationen, Notizen und Ergebnisse bleiben. Dabei entstehen auch Druckbild und
 * Textebene (ältere Importe haben beides nicht).
 */
export function ReplaceImagesDialog({ presentationId, imageSlides, onClose, onDone }: Props) {
  const [pdf, setPdf] = useState<File | null>(null);
  const [pptx, setPptx] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const busy = phase.step !== 'idle';
  const dialog = useDialog(busy ? null : onClose);

  const start = async () => {
    if (!pdf) return;
    setError(null);
    try {
      const info: PptxSlideInfo[] | null = pptx ? await extractPptxNotes(pptx) : null;
      setPhase({ step: 'pages', done: 0, total: imageSlides.length });
      const { titles, placeholders } = await pdfPageScan(pdf);
      const plan = planNotes(info, titles.length, true);
      // TakePart-Platzhalter (aus dem Add-in) sind keine Bildfolien – nie zuordnen
      const allPages = titles.map((_, i) => i).filter((i) => !placeholders[i] && !plan.pages[i]?.slide?.placeholder);
      // Ohne ausgeblendete Seiten (laut PPTX) – PowerPoint-PDFs enthalten sie ohnehin nicht
      const visiblePages = allPages.filter((i) => !plan.pages[i]?.slide?.hidden);
      const visibleSlides = imageSlides.filter((s) => !s.skipped);
      // Erst alle Seiten zu allen Bildfolien, dann nur die sichtbaren zueinander (ausgeblendete Folien behalten ihr Bild)
      const attempts: [typeof imageSlides, number[]][] = [
        [imageSlides, allPages],
        [visibleSlides, visiblePages],
        [imageSlides, visiblePages],
      ];
      let targets = imageSlides;
      let pages = allPages;
      let match: number[] | null = null;
      for (const [slides, candidate] of attempts) {
        if (slides.length === 0) continue;
        match = alignPages(
          slides.map((s) => s.title),
          candidate.map((i) => titles[i]!),
        );
        if (match) {
          targets = slides;
          pages = candidate;
          break;
        }
      }
      if (!match) {
        throw new Error(
          `Das PDF hat ${counted(pages.length, 'Seite', 'Seiten')}, die Präsentation ${counted(imageSlides.length, 'Bildfolie', 'Bildfolien')}, und nicht jede Folie hat eine Seite mit ` +
            'derselben Überschrift. Bitte denselben Foliensatz exportieren – sonst ließen sich die Bilder nicht sicher zuordnen.',
        );
      }
      // PDF-Seite → Bildfolie
      const slideOf = new Map(match.map((p, k) => [pages[p]!, targets[k]!.id]));
      // Mit PowerPoint: Animationen neu einlesen (z. B. nach einer Verbesserung des Imports)
      const regions = (i: number): RawBuildRegion[] => (info ? (plan.pages[i]?.slide?.regions ?? []) : []);
      const items: { slideId: number; asset: string; width: number; height: number; title: string; builds?: BuildsConfig | null }[] = [];
      for await (const page of renderPdfPages(pdf, () => (i) => slideOf.has(i), regions)) {
        const asset = await uploadPage(presentationId, page);
        const start = info ? await uploadStartImage(presentationId, page) : null;
        const builds = info ? (pageBuilds(page, regions(page.index), plan.pages[page.index]?.slide, start).builds ?? null) : undefined;
        items.push({ slideId: slideOf.get(page.index)!, asset, width: page.width, height: page.height, title: page.title, builds });
        setPhase({ step: 'pages', done: items.length, total: imageSlides.length });
      }
      setPhase({ step: 'saving' });
      await api(`/api/presentations/${presentationId}/slides/replace-images`, { body: { items } });
      setPhase({ step: 'idle' });
      onDone(items.length);
    } catch (err) {
      setPhase({ step: 'idle' });
      setError(errorMessage(err));
    }
  };

  const progress = phase.step === 'pages' && phase.total > 0 ? phase.done / phase.total : null;

  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="replace-title">
      <div className="dialog card card-pad stack">
        <div className="row-between">
          <h2 id="replace-title">Folienbilder aktualisieren</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Schließen">
            <X />
          </button>
        </div>
        <p className="muted small">
          Lade dieselbe Präsentation erneut als PDF hoch. Die {imageSlides.length} importierten Folien bekommen der Reihe nach das neue Bild
          – in hoher Auflösung und mit kopierbarem Text fürs Fotoprotokoll. Folien, Notizen und alle Ergebnisse bleiben erhalten; mit der
          PowerPoint-Datei werden auch die Animationen neu eingelesen. Enthält das PDF zusätzliche Seiten, wird über die Überschriften
          zugeordnet.
        </p>

        <label className={`file-drop ${pdf ? 'has-file' : ''}`}>
          <FileText />
          <span className="grow">
            <strong>{pdf ? pdf.name : 'PDF auswählen'}</strong>
            <span className="small faint" style={{ display: 'block' }}>
              {pdf ? `${(pdf.size / 1024 / 1024).toFixed(1)} MB` : 'Pflicht'}
            </span>
          </span>
          <input
            type="file"
            autoFocus
            accept="application/pdf,.pdf"
            className="visually-hidden"
            disabled={busy}
            onChange={(e) => setPdf(e.target.files?.[0] ?? null)}
          />
        </label>
        <label className={`file-drop ${pptx ? 'has-file' : ''}`}>
          <PptIcon />
          <span className="grow">
            <strong>{pptx ? pptx.name : 'PowerPoint (optional)'}</strong>
            <span className="small faint" style={{ display: 'block' }}>
              Liest die Animationen neu ein – und nötig, wenn das PDF ausgeblendete Folien enthält (z. B. Export aus Google Slides)
            </span>
          </span>
          <input
            type="file"
            accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            className="visually-hidden"
            disabled={busy}
            onChange={(e) => setPptx(e.target.files?.[0] ?? null)}
          />
        </label>

        {phase.step !== 'idle' && (
          <div className="stack-s" aria-live="polite">
            <span className="small muted">
              {phase.step === 'pages' && `Folie ${Math.min(phase.done + 1, phase.total)} von ${phase.total} …`}
              {phase.step === 'saving' && 'Speichere …'}
            </span>
            <div className="progress">
              <div style={{ width: `${(progress ?? (phase.step === 'saving' ? 1 : 0.05)) * 100}%` }} />
            </div>
          </div>
        )}
        {error && <div className="error-box">{error}</div>}

        <div className="actions">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button className="btn btn-primary" onClick={start} disabled={!pdf || busy}>
            <BusyIcon busy={busy}>
              <RefreshCw />
            </BusyIcon>{' '}
            {busy ? 'Aktualisiere …' : 'Bilder aktualisieren'}
          </button>
        </div>
      </div>
    </div>
  );
}
