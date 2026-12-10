/** Gelöschte Präsentationen liegen so lange im Papierkorb, bevor der Server sie endgültig löscht */
export const TRASH_DAYS = 30;

/** Für die Suche: klein, ohne Akzente/Umlaut-Punkte („Übung“ findet sich auch mit „ubung“) */
function fold(text: string): string {
  return text
    .toLocaleLowerCase('de')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/** Suche auf der Startseite: jedes Wort muss in Titel, Eigentümer oder Branding vorkommen */
export function matchesSearch(item: { title: string; ownerName?: string | null; brandName?: string | null }, search: string): boolean {
  const words = fold(search).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold([item.title, item.ownerName ?? '', item.brandName ?? ''].join(' '));
  return words.every((w) => haystack.includes(w));
}

/** Volle Tage, bis der Papierkorb die Präsentation endgültig löscht (angebrochene zählen ganz, nie negativ) */
export function daysUntilPurge(deletedAt: string, now: number): number {
  const purgeAt = new Date(deletedAt).getTime() + TRASH_DAYS * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.ceil((purgeAt - now) / (24 * 60 * 60 * 1000)));
}
