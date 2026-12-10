import { BLANK_TEMPLATE_ID, DEFAULT_TEMPLATE_ID, templateMinutes, TEMPLATES } from '@slides/shared';
import { useMutation } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { BusyIcon } from '../ui.tsx';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage } from '../../lib/api.ts';
import { useEscape } from '../../lib/useEscape.ts';

/** Auswahl: leer oder eine Vorlage, je mit Dauer – ändert sich nicht, einmal berechnet */
const OPTIONS = [
  { id: BLANK_TEMPLATE_ID, name: 'Leer', description: 'Ohne Folien – z. B. um eine PowerPoint oder ein PDF zu importieren.', minutes: 0 },
  ...TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, minutes: templateMinutes(t) })),
];

/**
 * Neue Präsentation anlegen: Titel und Vorlage (`TEMPLATES` in shared) oder leer.
 * Schlichte Liste mit Radio-Knöpfen: Name, ein Satz, Dauer – keine Symbole.
 */
export function NewPresentationDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [templateId, setTemplateId] = useState(DEFAULT_TEMPLATE_ID);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  const chosen = TEMPLATES.find((t) => t.id === templateId);
  const fallbackTitle = chosen?.name ?? 'Neue Präsentation';
  const create = useMutation({
    mutationFn: () => api<{ id: number }>('/api/presentations', { body: { title: title.trim() || fallbackTitle, templateId } }),
    onSuccess: ({ id }) => navigate(`/admin/p/${id}`),
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!create.isPending) create.mutate();
  };

  return (
    <div className="dialog-backdrop is-top" role="dialog" aria-modal="true" aria-labelledby="new-pres-title" onClick={onClose}>
      <form className="dialog new-pres-dialog card card-pad stack" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row-between">
          <h2 id="new-pres-title">Neue Präsentation</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            <X />
          </button>
        </div>
        <label className="field">
          <span>Titel</span>
          <input
            className="input"
            autoFocus
            placeholder={fallbackTitle}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
          />
        </label>
        <fieldset className="template-list">
          <legend className="label">Vorlage</legend>
          <div className="template-options">
            {OPTIONS.map((t) => (
              <label key={t.id} className={`template-option${templateId === t.id ? ' is-selected' : ''}`}>
                <input type="radio" name="template" checked={templateId === t.id} onChange={() => setTemplateId(t.id)} />
                <span className="template-option-text">
                  <span className="template-name">{t.name}</span>
                  <span className="small muted">{t.description}</span>
                </span>
                <span className="small faint template-minutes">{t.minutes ? `${t.minutes} Min.` : ''}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="small faint">Jede Vorlage bringt Notizen und Zeitplan mit – alles lässt sich danach ändern.</p>
        {error && <div className="error-box">{error}</div>}
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button className="btn btn-primary" disabled={create.isPending}>
            <BusyIcon busy={create.isPending}>
              <Plus />
            </BusyIcon>{' '}
            {create.isPending ? 'Lege an …' : 'Anlegen'}
          </button>
        </div>
      </form>
    </div>
  );
}
