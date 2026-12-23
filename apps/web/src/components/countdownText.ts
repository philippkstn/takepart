import type { CountdownMoment } from '../lib/countdownSound.ts';
import { formatMinutes } from './Countdown.tsx';

/** Texte für die Countdown-Hinweise auf Beamer und Handy */
export function momentText(moment: CountdownMoment): { title: string; detail: string } {
  const phase = moment.phase;
  switch (moment.kind) {
    case 'phase':
      return {
        title: `Jetzt: ${moment.phase.label}`,
        detail: [
          moment.phase.count > 1 && `Phase ${moment.phase.index + 1} von ${moment.phase.count}`,
          moment.phase.open ? 'ohne feste Zeit' : formatMinutes(moment.phase.seconds),
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'warning':
      return phase?.next
        ? { title: 'Noch 1 Minute', detail: `Danach: ${phase.next.label}` }
        : { title: 'Noch 1 Minute', detail: 'Langsam zum Ende kommen.' };
    case 'end':
      return { title: 'Die Zeit ist um', detail: phase && phase.count > 1 ? 'Alle Phasen sind vorbei.' : 'Bitte zum Abschluss kommen.' };
  }
}
