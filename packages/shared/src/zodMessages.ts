import type { z } from 'zod';

/** Einheit für Grenzen von Texten und Listen; Zahlen haben keine */
function amount(origin: string, n: number | bigint): string {
  if (origin === 'string') return `${n} Zeichen`;
  if (origin === 'array' || origin === 'set' || origin === 'map') return `${n} ${Number(n) === 1 ? 'Eintrag' : 'Einträge'}`;
  return String(n);
}

/**
 * Validierungsmeldungen in Alltagssprache – sie erscheinen direkt in der Oberfläche. Die deutsche
 * Fassung von Zod nennt Datentypen („erwartet, dass string >=1 Zeichen hat“). Eigene Meldungen
 * an den Schemas (`.min(1, 'Bitte einen Namen angeben')`) gehen immer vor.
 */
export const zodMessage: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'too_small':
      if (issue.origin === 'string' && Number(issue.minimum) === 1) return 'Bitte nichts leer lassen';
      return `${issue.inclusive === false ? 'Mehr als' : 'Mindestens'} ${amount(issue.origin, issue.minimum)}`;
    case 'too_big':
      return `${issue.inclusive === false ? 'Weniger als' : 'Höchstens'} ${amount(issue.origin, issue.maximum)}`;
    case 'invalid_type':
      if (issue.input === undefined) return 'Es fehlt eine Angabe';
      return issue.expected === 'int' ? 'Bitte eine ganze Zahl angeben' : 'Ungültige Eingabe';
    case 'invalid_format':
      if (issue.format === 'url') return 'Ungültige Adresse';
      if (issue.format === 'email') return 'Ungültige E-Mail-Adresse';
      return 'Ungültige Eingabe';
    default:
      return 'Ungültige Eingabe';
  }
};
