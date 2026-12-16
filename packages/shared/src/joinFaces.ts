/**
 * Beitritts-Folie „Willkommen“: Für jede verbundene Person ein Kreis mit ihrem
 * Anfangsbuchstaben – in Beitrittsreihenfolge (Teilnehmer-ID), ohne Namen ein leerer
 * Kreis. Auf den Beamer geht nur dieses eine Zeichen, nie der Name.
 */
export interface JoinFaces {
  /** Anfangsbuchstabe je Person ('' = noch ohne Namen) */
  faces: string[];
  /** Weitere Verbundene, die nicht mehr in die Reihe passen */
  more: number;
}

export const MAX_JOIN_FACES = 60;

/** Erstes sichtbares Zeichen (Graphem, z. B. „É“ oder ein Emoji), groß geschrieben */
function initial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const first =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? (new Intl.Segmenter('de', { granularity: 'grapheme' }).segment(trimmed)[Symbol.iterator]().next().value?.segment ?? '')
      : (Array.from(trimmed)[0] ?? '');
  return first.toLocaleUpperCase('de');
}

export function joinFaces(connected: Iterable<number>, names: ReadonlyMap<number, string>, max = MAX_JOIN_FACES): JoinFaces {
  const ids = [...new Set(connected)].sort((a, b) => a - b);
  return {
    faces: ids.slice(0, max).map((id) => initial(names.get(id) ?? '')),
    more: Math.max(0, ids.length - max),
  };
}
