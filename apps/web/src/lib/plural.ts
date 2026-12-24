/** Anzahl mit passendem Wort: „1 Karte“, „3 Karten“ */
export const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Zahl der Teilnehmenden – einzeln „1 Person“, weil „1 Teilnehmende“ falsch klingt */
export const attendees = (n: number) => counted(n, 'Person', 'Teilnehmende');
