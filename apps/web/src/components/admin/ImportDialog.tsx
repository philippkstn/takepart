import { Download, FileText, Presentation as PptIcon, X } from 'lucide-react';
import { BusyIcon } from '../ui.tsx';
import { useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { planNotes, type BuildsConfig, type NotesPlan, type PptxSlideInfo, type RawBuildRegion } from '@slides/shared';
import { extractPptxNotes, pageBuilds, pdfPageScan, renderPdfPages } from '../../lib/importDeck.ts';
import { uploadPage, uploadStartImage } from '../../lib/uploadPage.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { counted } from '../../lib/plural.ts';

interface Props {
  presentationId: number;
  afterId: number | null;
  /** Hereingezogene Dateien (PDF, optional PPTX) – schon ausgewählt */
  initialFiles?: File[];
  onClose: () => void;
  /** `note`: Hinweis zur Zuordnung der Notizen (übersprungene/abweichende Folien) */
  onDone: (count: number, note: string | null) => void;
}

type Phase = { step: 'idle' } | { step: 'notes' } | { step: 'pages'; done: number; total: number } | { step: 'saving' };

const MAX_PDF_BYTES = 150 * 1024 * 1024;

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const isPptx = (f: File) => /\.pptx$/i.test(f.name);

/**
 * Folien importieren: PDF (Pflicht) plus optional die PPTX für Sprechernotizen.
 * Gerendert wird im Browser, Seite für Seite hochgeladen.
 */
export function ImportDialog({ presentationId, afterId, initialFiles, onClose, onDone }: Props) {
  const [pdf, setPdf] = useState<File | null>(() => initialFiles?.find(isPdf) ?? null);
  const [pptx, setPptx] = useState<File | null>(() => initialFiles?.find(isPptx) ?? null);
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const [error, setError] = useState<string | null>(null);
  // Ausgeblendete Folien kommen standardmäßig mit – ausgeblendet wie in der Quelle
  const [includeHidden, setIncludeHidden] = useState(true);
  const [withBuilds, setWithBuilds] = useState(true);
  const busy = phase.step !== 'idle';
  const dialog = useDialog(busy ? null : onClose);

  const start = async () => {
    if (!pdf) return;
    if (pdf.size > MAX_PDF_BYTES) return setError('Die PDF ist zu groß (höchstens 150 MB).');
    setError(null);
    try {
      let slides: PptxSlideInfo[] | null = null;
      if (pptx) {
        setPhase({ step: 'notes' });
        slides = await extractPptxNotes(pptx);
      }
      let plan: NotesPlan | null = null;
      const items: {
        asset: string;
        width: number;
        height: number;
        title: string;
        notes: string;
        builds?: BuildsConfig;
        skipped?: boolean;
      }[] = [];
      let animated = 0;
      let skippedRegions = 0;
      // Aufbau-Bereiche einer Seite – nur bei sicherer Zuordnung zur PPTX-Folie
      const raw = (i: number): RawBuildRegion[] => {
        const slide = withBuilds ? (plan as NotesPlan | null)?.pages[i]?.slide : null;
        return slide?.regions?.length ? slide.regions : [];
      };
      setPhase({ step: 'pages', done: 0, total: 0 });
      // TakePart-Platzhalter (aus dem Add-in) sind Live-Folien, keine Bilder: übergehen
      const { placeholders: pdfPlaceholders } = await pdfPageScan(pdf);
      const placeholderAt = (i: number) => pdfPlaceholders[i] ?? (plan as NotesPlan | null)?.pages[i]?.slide?.placeholder ?? null;
      const select = (total: number) => {
        plan = planNotes(slides, total, includeHidden);
        const p = plan;
        return (i: number) => (p.pages[i]?.include ?? true) && !placeholderAt(i);
      };
      for await (const page of renderPdfPages(pdf, select, raw)) {
        const wanted = plan!.pages.filter((p, i) => p.include && !placeholderAt(i)).length;
        setPhase({ step: 'pages', done: items.length, total: wanted });
        const asset = await uploadPage(presentationId, page);
        const start = await uploadStartImage(presentationId, page);
        const { builds, skipped } = pageBuilds(page, raw(page.index), plan!.pages[page.index]?.slide, start);
        skippedRegions += skipped;
        if (builds) animated++;
        items.push({
          asset,
          width: page.width,
          height: page.height,
          title: page.title,
          notes: plan!.pages[page.index]?.notes ?? '',
          builds,
          ...(plan!.pages[page.index]?.slide?.hidden && { skipped: true }),
        });
        setPhase({ step: 'pages', done: items.length, total: wanted });
      }
      const done = plan as NotesPlan | null;
      let note: string | null = null;
      if (done && slides) {
        const visible = slides.filter((x) => !x.hidden).length;
        if (done.mode === 'mismatch') {
          note = `Die PowerPoint hat ${counted(slides.length, 'Folie', 'Folien')} (${visible} sichtbar), das PDF ${counted(done.pages.length, 'Seite', 'Seiten')}. Die Notizen wurden der Reihe nach zugeordnet – bitte kurz prüfen.`;
        } else if (done.skippedHidden > 0) {
          note =
            done.skippedHidden === 1
              ? 'Eine ausgeblendete Folie wurde übersprungen.'
              : `${done.skippedHidden} ausgeblendete Folien wurden übersprungen.`;
        } else if (items.some((it) => it.skipped)) {
          const hidden = items.filter((it) => it.skipped).length;
          note = `${hidden === 1 ? 'Eine Folie ist' : `${hidden} Folien sind`} ausgeblendet wie in der Präsentation – „Weiter“ überspringt sie.`;
        }
      }
      const skippedPlaceholders = (plan as NotesPlan | null)?.pages.map((_, i) => placeholderAt(i)).filter((r) => r !== null) ?? [];
      if (skippedPlaceholders.length > 0) {
        const foreign = skippedPlaceholders.filter((r) => r.presentationId !== presentationId).length;
        note = [
          note,
          `${skippedPlaceholders.length} TakePart-Platzhalter übersprungen – die Live-Folien dazu ${
            foreign > 0
              ? 'gehören zu einer anderen TakePart-Präsentation. Am besten die Präsentation mit dem Add-in bzw. der Google-Seitenleiste verbinden und dort neu einfügen.'
              : 'gibt es hier schon; ein Abgleich rückt sie an ihre Stelle.'
          }`,
        ]
          .filter(Boolean)
          .join(' ');
      }
      if (animated > 0) note = [note, `${counted(animated, 'Folie', 'Folien')} mit Animationen übernommen.`].filter(Boolean).join(' ');
      if (skippedRegions > 0) {
        note = [
          note,
          `${skippedRegions === 1 ? 'Ein Element' : `${skippedRegions} Elemente`} auf Bild- oder Verlaufshintergrund ${skippedRegions === 1 ? 'ist' : 'sind'} ohne Animation sofort sichtbar.`,
        ].join(' ');
      }
      setPhase({ step: 'saving' });
      await api(`/api/presentations/${presentationId}/slides/import`, { body: { afterId, items } });
      setPhase({ step: 'idle' });
      onDone(items.length, note);
    } catch (err) {
      setPhase({ step: 'idle' });
      setError(errorMessage(err));
    }
  };

  const progress = phase.step === 'pages' && phase.total > 0 ? phase.done / phase.total : null;

  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="import-title">
      <div className="dialog card card-pad stack">
        <div className="row-between">
          <h2 id="import-title">Folien importieren</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Schließen">
            <X />
          </button>
        </div>
        <p className="muted small">
          Exportiere deine Präsentation in PowerPoint, Keynote oder Google Slides als <strong>PDF</strong> und lade sie hier hoch. Jede
          Seite wird eine Folie, zwischen die du interaktive Elemente setzen kannst. Lädst du zusätzlich die .pptx hoch, kommen
          Sprechernotizen und Animationen mit (Elemente, die nach und nach erscheinen oder verschwinden). Videos und Animationspfade werden
          nicht übernommen.
        </p>

        <label className={`file-drop ${pdf ? 'has-file' : ''}`}>
          <FileText />
          <span className="grow">
            <strong>{pdf ? pdf.name : 'PDF auswählen'}</strong>
            <span className="small faint" style={{ display: 'block' }}>
              {pdf ? `${(pdf.size / 1024 / 1024).toFixed(1)} MB` : 'Pflicht – die Folien selbst'}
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
              Für Notizen und Animationen – dieselbe Präsentation als .pptx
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

        {pptx && (
          <label className="switch small">
            <input type="checkbox" checked={includeHidden} disabled={busy} onChange={(e) => setIncludeHidden(e.target.checked)} />
            <span>
              Ausgeblendete Folien übernehmen
              <span className="faint" style={{ display: 'block' }}>
                Bleiben ausgeblendet – nur möglich, wenn das PDF sie enthält (z. B. Export aus Google Slides)
              </span>
            </span>
          </label>
        )}
        {pptx && (
          <label className="switch small">
            <input type="checkbox" checked={withBuilds} disabled={busy} onChange={(e) => setWithBuilds(e.target.checked)} />
            <span>
              Animationen übernehmen
              <span className="faint" style={{ display: 'block' }}>
                Elemente erscheinen wie in PowerPoint nach und nach – pro Folie im Editor abschaltbar
              </span>
            </span>
          </label>
        )}

        {phase.step !== 'idle' && (
          <div className="stack-s" aria-live="polite">
            <span className="small muted">
              {phase.step === 'notes' && 'Lese Sprechernotizen …'}
              {phase.step === 'pages' &&
                (phase.total ? `Folie ${Math.min(phase.done + 1, phase.total)} von ${phase.total} …` : 'Öffne PDF …')}
              {phase.step === 'saving' && 'Speichere Folien …'}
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
              <Download />
            </BusyIcon>{' '}
            {busy ? 'Importiere …' : 'Importieren'}
          </button>
        </div>
      </div>
    </div>
  );
}
