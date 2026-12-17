/**
 * Beitritts-Folie „Willkommen“: Für jede verbundene Person ein Kreis mit ihrem
 * Anfangsbuchstaben – in Beitrittsreihenfolge (Teilnehmer-ID), ohne Namen ein leerer
 * Kreis. Der (gekürzte) Name erscheint kurz als Pille, wenn jemand dazukommt, und
 * zwischendurch zufällig – wie bei Reihum und Zufallsauswahl stehen Namen auf dem Beamer.
 */
export interface JoinFace {
  /** Anfangsbuchstabe ('' = noch ohne Namen) */
  initial: string;
  /** Name für die Pille, höchstens `MAX_FACE_NAME` Zeichen */
  name: string;
}

export interface JoinFaces {
  faces: JoinFace[];
  /** Weitere Verbundene, die nicht mehr in die Reihe passen */
  more: number;
}

export const MAX_JOIN_FACES = 60;
export const MAX_FACE_NAME = 20;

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
    faces: ids.slice(0, max).map((id) => {
      const name = (names.get(id) ?? '').trim();
      const chars = [...name];
      return {
        initial: initial(name),
        name: chars.length > MAX_FACE_NAME ? `${chars.slice(0, MAX_FACE_NAME - 1).join('').trimEnd()}…` : name,
      };
    }),
    more: Math.max(0, ids.length - max),
  };
}
