import { describe, expect, it } from 'vitest';
import { participantName, uniqueName } from './index.ts';

/**
 * Gibt es einen Namen schon und lässt sich der Eintrag nicht übernehmen, bekommt die neue Person
 * automatisch „Anna 2“, „Anna 3“ … statt einer Rückfrage.
 *
 * Was schiefgehen kann:
 *  - ein freier Name wird trotzdem verändert
 *  - Groß-/Kleinschreibung oder Leerraum („anna“, „Anna “) gelten nicht als vergeben → zwei gleiche Namen
 *  - eine Lücke („Anna 2“ vergeben, „Anna 3“ frei) oder ein schon vergebenes „Anna 2“ wird übersehen
 *  - ein schon nummerierter Name („Anna 2“ tritt erneut neu bei) wird zu „Anna 2 2“ statt „Anna 3“
 *  - lange Namen überschreiten mit Zusatz die 40 Zeichen
 */
describe('uniqueName', () => {
  it('lässt freie Namen unverändert', () => {
    expect(uniqueName('Anna', ['Ben', 'Annabell'])).toBe('Anna');
  });

  it('hängt die nächste freie Zahl an, auch bei anderer Schreibweise', () => {
    expect(uniqueName('Anna', ['anna '])).toBe('Anna 2');
    expect(uniqueName('anna', ['Anna', 'Anna 2'])).toBe('anna 3');
    expect(uniqueName('Anna', ['Anna', 'Anna 3'])).toBe('Anna 2');
  });

  it('zählt einen schon nummerierten Namen weiter', () => {
    expect(uniqueName('Anna 2', ['Anna', 'Anna 2'])).toBe('Anna 3');
    expect(uniqueName('Raum 2', ['Raum 2'])).toBe('Raum 3');
  });

  it('bleibt mit Zusatz innerhalb von 40 Zeichen', () => {
    const long = 'A'.repeat(40);
    const result = uniqueName(long, [long]);
    expect(result.length).toBeLessThanOrEqual(40);
    expect(result.endsWith(' 2')).toBe(true);
    expect(participantName.safeParse(result).success).toBe(true);
  });
});
