import { useState, type KeyboardEvent } from 'react';
import { useDialog } from '../../lib/useDialog.ts';
import { GuideScene, type GuideSceneId } from './guideScenes.tsx';
import './guide.css';

const STEPS: { id: GuideSceneId; title: string; text: string }[] = [
  {
    id: 'slides',
    title: 'Bring deine Folien mit',
    text: 'Importiere sie aus PowerPoint, Google Slides oder als PDF. Oder fang mit einer Vorlage an und passe sie an.',
  },
  {
    id: 'interact',
    title: 'Lass alle mitmachen',
    text: 'Füge zwischen deinen Folien Abstimmungen, Wortwolken, Quizfragen oder Kartenwände ein. „Folie hinzufügen“ schlägt dir Passendes für dein Ziel vor.',
  },
  {
    id: 'live',
    title: 'Starte live',
    text: 'Dein Publikum scannt den QR-Code oder tippt den Code ein und ist im Browser dabei, ohne App und ohne Konto.',
  },
  {
    id: 'control',
    title: 'Führe vom Steuerpult aus',
    text: '„Weiter“ bringt dich durch den Vortrag, deine Notizen siehst nur du. Zum Üben gibt es den Probelauf mit simuliertem Publikum.',
  },
  {
    id: 'share',
    title: 'Teile die Ergebnisse',
    text: 'Nach dem Ende steht das Fotoprotokoll bereit: als Link für deine Teilnehmenden oder als PDF. Du findest es über das Teilen-Symbol neben der Präsentation.',
  },
];

/**
 * Welcome-Guide: die wichtigsten Funktionen in fünf Schritten, je mit einer kleinen Animation. Erscheint neuen
 * Konten von selbst (`PresentationsPage`), später über „Einführung“ in der oberen Leiste.
 */
export function WelcomeGuide({ onClose }: { onClose: () => void }) {
  const [at, setAt] = useState(0);
  const dialog = useDialog(onClose);
  const step = STEPS[at]!;
  const last = at === STEPS.length - 1;
  const go = (to: number) => setAt(Math.max(0, Math.min(STEPS.length - 1, to)));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    go(at + (e.key === 'ArrowRight' ? 1 : -1));
  };

  return (
    // Klick daneben schließt bewusst nicht: Der Guide erscheint von selbst nur einmal
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Einführung in TakePart" onKeyDown={onKeyDown}>
      <div className="dialog card guide">
        <GuideScene id={step.id} />
        <div className="guide-body">
          <div className="guide-text" aria-live="polite">
            <h2>{step.title}</h2>
            <p>{step.text}</p>
          </div>
          <div className="guide-dots">
            {STEPS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Schritt ${i + 1} von ${STEPS.length}: ${s.title}`}
                aria-current={i === at ? 'step' : undefined}
                onClick={() => go(i)}
              />
            ))}
          </div>
          <div className="actions">
            {!last && (
              <button type="button" className="btn btn-ghost actions-start" onClick={onClose}>
                Überspringen
              </button>
            )}
            {at > 0 && (
              <button type="button" className="btn btn-ghost" onClick={() => go(at - 1)}>
                Zurück
              </button>
            )}
            <button type="button" className="btn btn-primary" autoFocus onClick={() => (last ? onClose() : go(at + 1))}>
              {last ? 'Los geht’s' : 'Weiter'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
