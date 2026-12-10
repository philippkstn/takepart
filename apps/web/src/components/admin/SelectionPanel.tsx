import { plannedTotal, slideHeadline, SLIDE_TYPE_LABELS, type Slide } from '@slides/shared';
import { Blocks, Copy, Eye, EyeOff, Heading, Trash2, X } from 'lucide-react';
import { SlideIcon } from '../slideIcons.tsx';
import { BusyIcon } from '../ui.tsx';

/** Statt des Formulars bei Mehrfachauswahl: Übersicht und gemeinsame Aktionen */
export function SelectionPanel({
  slides,
  numberOf,
  plannedOf,
  canEdit,
  modKey,
  onDuplicate,
  duplicating = false,
  onRemove,
  onSaveBlock,
  onStartSection,
  allSkipped,
  onToggleSkipped,
  onClear,
}: {
  /** Ausgewählte Folien in Listenreihenfolge */
  slides: Slide[];
  numberOf: (slideId: number) => number;
  plannedOf: (slideId: number) => number | null;
  canEdit: boolean;
  /** Anzeige der Befehlstaste (⌘ oder Strg) */
  modKey: string;
  onDuplicate: () => void;
  /** Kopien werden gerade angelegt (Bilder werden mitkopiert) */
  duplicating?: boolean;
  onRemove: () => void;
  onSaveBlock: () => void;
  /** Abschnitt an der ersten ausgewählten Folie beginnen – `null`, wenn dort schon einer beginnt */
  onStartSection: (() => void) | null;
  /** Alle ausgewählten Folien sind ausgeblendet (Knopf blendet dann ein) */
  allSkipped: boolean;
  onToggleSkipped: () => void;
  onClear: () => void;
}) {
  const minutes = plannedTotal(slides.map((s) => plannedOf(s.id)));
  return (
    <section className="card card-pad stack selection-panel" aria-live="polite">
      <div className="row-between">
        <h2>{slides.length} Folien ausgewählt</h2>
        <button className="btn btn-small btn-ghost" onClick={onClear} title="Escape">
          <X /> Auswahl aufheben
        </button>
      </div>
      {minutes > 0 && <p className="small muted tabular">geplant: {minutes} Min.</p>}
      <ol className="selection-list">
        {slides.map((s) => (
          <li key={s.id}>
            <span className="slide-num tabular">{numberOf(s.id)}</span>
            <SlideIcon type={s.type} size={16} />
            <span className="grow selection-title">{slideHeadline(s) || <em className="faint">{SLIDE_TYPE_LABELS[s.type]}</em>}</span>
          </li>
        ))}
      </ol>
      {canEdit && (
        <>
          <div className="selection-actions">
            <button className="btn" onClick={onDuplicate} disabled={duplicating}>
              <BusyIcon busy={duplicating}>
                <Copy />
              </BusyIcon>{' '}
              {duplicating ? 'Dupliziere …' : 'Duplizieren'} <kbd className="menu-hint">{modKey}+D</kbd>
            </button>
            <button className="btn" onClick={onSaveBlock}>
              <Blocks /> Als Baustein speichern …
            </button>
            {onStartSection && (
              <button className="btn" onClick={onStartSection}>
                <Heading /> Abschnitt hier beginnen
              </button>
            )}
            <button className="btn" onClick={onToggleSkipped}>
              {allSkipped ? <Eye /> : <EyeOff />} {allSkipped ? 'Einblenden' : 'Ausblenden'} <kbd className="menu-hint">H</kbd>
            </button>
            <button className="btn btn-danger" onClick={onRemove}>
              <Trash2 /> Löschen <kbd className="menu-hint">Entf</kbd>
            </button>
          </div>
          <p className="small faint">Ziehen oder Alt + ↑/↓ verschiebt alle ausgewählten Folien zusammen, in ihrer Reihenfolge.</p>
        </>
      )}
    </section>
  );
}
