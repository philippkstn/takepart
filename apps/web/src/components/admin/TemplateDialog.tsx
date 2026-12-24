import { templateMinutes, TEMPLATES, type PresentationTemplate } from '@slides/shared';
import { X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useDialog } from '../../lib/useDialog.ts';

/**
 * „Vorlage auswählen“ in der Startansicht einer leeren Präsentation: Vorlagen nach
 * Zweck gruppiert, je Vorlage zuerst „Passt für …“, dann ein Satz und die Dauer.
 * Übernommen wird über `onApply` (Editor fügt die Folien per Batch ein).
 */

const GROUPS: { title: string; ids: string[] }[] = [
  { title: 'Workshop & Zusammenarbeit', ids: ['workshop', 'retro', 'kickoff', 'ideas', 'priorities'] },
  { title: 'Wissen vermitteln & Vortragen', ids: ['talk', 'training', 'onboarding'] },
];

/** Gruppen mit ihren Vorlagen; was in keiner Gruppe steht, landet unter „Weitere“ */
const GROUPED = (() => {
  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const byId = new Map(TEMPLATES.map((t) => [t.id, t]));
  const groups = GROUPS.map((g) => ({
    title: g.title,
    templates: g.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
  }));
  const rest = TEMPLATES.filter((t) => !known.has(t.id));
  if (rest.length > 0) groups.push({ title: 'Weitere', templates: rest });
  return groups
    .filter((g) => g.templates.length > 0)
    .map((g) => ({ ...g, templates: g.templates.map((t) => ({ template: t, minutes: templateMinutes(t) })) }));
})();

export function TemplateDialog({
  onClose,
  onApply,
  busy,
}: {
  onClose: () => void;
  onApply: (template: PresentationTemplate) => void;
  busy: boolean;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const dialog = useDialog(busy ? null : onClose);
  const template = TEMPLATES.find((t) => t.id === chosen);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (template && !busy) onApply(template);
  };

  return (
    <div
      ref={dialog}
      className="dialog-backdrop is-top"
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-title"
      onClick={() => !busy && onClose()}
    >
      <form className="dialog template-dialog card card-pad stack" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row-between">
          <h2 id="template-title">Vorlage auswählen</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Schließen">
            <X />
          </button>
        </div>
        <p className="small muted">Ein fertiger Ablauf mit Notizen und Zeitplan – danach lässt sich alles ändern.</p>
        {GROUPED.map((group, g) => (
          <fieldset key={group.title} className="template-list">
            <legend className="label">{group.title}</legend>
            <div className="template-options">
              {group.templates.map(({ template: t, minutes }, i) => (
                <label key={t.id} className={`template-option${chosen === t.id ? ' is-selected' : ''}`}>
                  <input
                    type="radio"
                    name="template"
                    autoFocus={g === 0 && i === 0}
                    checked={chosen === t.id}
                    onChange={() => setChosen(t.id)}
                  />
                  <span className="template-option-text">
                    <span className="template-name">{t.name}</span>
                    <span className="small">Passt für {t.audience}</span>
                    <span className="small muted">{t.description}</span>
                  </span>
                  <span className="small faint template-minutes">{minutes} Min.</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <div className="row template-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button className="btn btn-primary" disabled={!template || busy}>
            {busy ? 'Übernehme …' : template ? `„${template.name}“ übernehmen` : 'Vorlage übernehmen'}
          </button>
        </div>
      </form>
    </div>
  );
}
