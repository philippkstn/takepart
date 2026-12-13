import { describe, expect, it } from 'vitest';
import { parsePlaceholderText, placeholderCode } from './index.ts';

/**
 * Platzhalter im PDF erkennen (PDF-Import und „Folienbilder aktualisieren“ haben oft keine PPTX):
 * Jeder Platzhalter trägt seine Kennung als kleinen Text, pdf.js liefert den Seitentext.
 *
 * Was schiefgehen kann:
 *  - pdf.js zerlegt die Kennung in mehrere Stücke (Leerzeichen, Zeilenumbruch) → nicht erkannt,
 *    der Platzhalter wird Bildfolie
 *  - eine gewöhnliche Folie, die „TakePart“ erwähnt, gilt als Platzhalter und fehlt dann
 *  - Groß-/Kleinschreibung (Office setzt Text teils in Großbuchstaben) → nicht erkannt
 *  - die Kennung, die der Platzhalter zeigt, und die, die gelesen wird, laufen auseinander
 */
describe('Platzhalter im Seitentext', () => {
  it('findet die Kennung zwischen anderem Text', () => {
    expect(parsePlaceholderText('TakePart · Abstimmung Wie geht es? takepart:7:500 Live-Folie')).toEqual({
      presentationId: 7,
      slideId: 500,
    });
  });

  it('findet sie auch, wenn pdf.js sie zerlegt oder umbricht', () => {
    expect(parsePlaceholderText('takepart: 7 : 500')).toEqual({ presentationId: 7, slideId: 500 });
    expect(parsePlaceholderText('takepart:7:\n500')).toEqual({ presentationId: 7, slideId: 500 });
    expect(parsePlaceholderText('TAKEPART:7:500')).toEqual({ presentationId: 7, slideId: 500 });
  });

  it('hält gewöhnliche Folien über TakePart nicht für Platzhalter', () => {
    expect(parsePlaceholderText('Mit TakePart: 3 Tipps für 20 Minuten')).toBeNull();
    expect(parsePlaceholderText('takepart.example.org/7')).toBeNull();
    expect(parsePlaceholderText('')).toBeNull();
  });

  it('liest genau die Kennung, die der Platzhalter zeigt', () => {
    const ref = { presentationId: 12, slideId: 3456 };
    expect(parsePlaceholderText(`Hinweis ${placeholderCode(ref)}`)).toEqual(ref);
  });
});
