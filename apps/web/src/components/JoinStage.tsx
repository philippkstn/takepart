import type { JoinFaces, PublicSlide } from '@slides/shared';
import { JoinCarousel } from './JoinCarousel.tsx';
import { StageText } from './stageEdit.tsx';
import { formatCode, joinHost, joinUrl, QrCode } from './ui.tsx';
import './join-stage.css';

/** Im Editor (niemand verbunden, keine Daten): ein paar Beispiel-Kreise, damit man sieht, was kommt */
const EXAMPLE: JoinFaces = {
  faces: ['Anna', 'Ben', 'Mira', '', 'Sven', 'Lea'].map((name) => ({ initial: name.slice(0, 1), name })),
  more: 0,
};
/**
 * Beitritts-Folie, Gestaltung „Willkommen“: Titel, zwei Schritte, der Code groß, der
 * QR-Code rechts und unten eine schlanke Zeile mit den Personen – als ruhige Reihe mit
 * Namen, solange sie passen, sonst als Drehscheibe (`JoinCarousel`, `DisplayView.joinFaces`).
 * Im Editor ein paar Beispiele.
 */
export function JoinWelcomeStage({
  slide,
  code,
  participants,
  faces,
  anonymous = false,
}: {
  slide: Extract<PublicSlide, { type: 'join' }>;
  code: string;
  participants: number;
  faces: JoinFaces | null | undefined;
  /** Anonymer Beamer: keine Personen, kein Hinweis auf die Zahl */
  anonymous?: boolean;
}) {
  const all = faces ?? (participants === 0 ? EXAMPLE : { faces: [], more: participants });
  return (
    <div className="join-stage">
      <div className="join-stage-intro">
        <StageText as="h1" className="stage-title join-stage-title" field="title" value={slide.config.title} placeholder="Mach mit!" />
        <StageText as="p" className="stage-body join-stage-body" field="body" value={slide.config.body} multiline placeholder="Untertitel (optional)" />
        <ol className="join-stage-steps">
          <li>
            <span className="join-stage-num" aria-hidden>
              1
            </span>
            <span>
              QR-Code scannen oder <strong>{joinHost()}</strong> öffnen
            </span>
          </li>
          <li>
            <span className="join-stage-num" aria-hidden>
              2
            </span>
            <span>Code eingeben</span>
          </li>
        </ol>
        <div className="join-stage-code tabular" aria-label={`Code ${code}`}>
          {formatCode(code)}
        </div>
      </div>
      <div className="join-stage-qr">
        <QrCode text={joinUrl(code)} className="join-stage-qr-svg" />
      </div>
      {/* Die Zahl steht schon oben rechts – hier nur die Personen (vor dem Ersten ein kurzer Hinweis) */}
      {!anonymous && (
        <div className="join-stage-crowd">
          {participants === 0 && <span className="join-stage-count">Wir warten auf die Ersten</span>}
          <JoinCarousel faces={all.faces} />
        </div>
      )}
    </div>
  );
}
