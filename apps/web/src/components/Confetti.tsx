import { useMemo, type CSSProperties } from 'react';
import './confetti.css';

/** Farben der Schnipsel: Akzent und Diagrammfarbe der Marke, dazu zwei feste Töne */
const COLORS = ['var(--accent)', 'var(--chart)', '#f2c14e', 'var(--ink-2)', '#4fb39a'];

/**
 * Konfetti über der Bühne – reines CSS, kein Canvas, keine Bibliothek. Jeder Schnipsel
 * fällt mit eigener Verzögerung, Drift und Drehung (Werte als CSS-Variablen); nach
 * gut vier Sekunden ist alles unten. Bei reduzierter Bewegung blendet CSS es aus.
 * `burst` wechselt je Auslösung, damit ein neuer Schauer neu startet.
 */
export function Confetti({ burst, count = 140 }: { burst: number; count?: number }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        // Pseudo-Zufall aus Index und Auslösung: gleiche Darstellung bei jedem Rendern
        const r = (n: number) => {
          const x = Math.sin((i + 1) * 9301 + burst * 49297 + n * 233) * 10000;
          return x - Math.floor(x);
        };
        return {
          left: `${r(1) * 100}%`,
          '--delay': `${r(2) * 0.9}s`,
          '--fall': `${2.6 + r(3) * 1.6}s`,
          '--drift': `${(r(4) - 0.5) * 18}em`,
          '--spin': `${(r(5) - 0.5) * 1440}deg`,
          '--w': `${0.18 + r(6) * 0.16}em`,
          '--h': `${0.3 + r(7) * 0.25}em`,
          background: COLORS[i % COLORS.length],
          borderRadius: r(8) > 0.7 ? '50%' : '0.08em',
        } as CSSProperties;
      }),
    [burst, count],
  );
  return (
    <div className="confetti" aria-hidden key={burst}>
      {pieces.map((style, i) => (
        <span key={i} style={style} />
      ))}
    </div>
  );
}
