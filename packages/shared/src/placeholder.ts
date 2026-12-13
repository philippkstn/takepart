/**
 * Platzhalter-Folien: Das Add-in (PowerPoint, Google Slides) fügt für jede TakePart-Folie
 * (Abstimmung, Wand, Quiz …) eine Folie in die Präsentation ein. Sie steht dort, wo die
 * TakePart-Folie im Vortrag kommt, lässt sich verschieben, aus-/einblenden und löschen –
 * der Abgleich übernimmt das (`SyncPage.anchor` in `sync.ts`).
 *
 * Kennzeichnung (gelesen aus der PPTX, `extractPptxNotes`):
 *  - überall: die Kennung als kleiner Text `takepart:<Präsentation>:<Folie>` (`placeholderCode`) –
 *    steht im PDF, für PDF-Import und „Folienbilder aktualisieren“ ohne PPTX
 *  - PowerPoint: Folien-Tag `TAKEPART_SLIDE` = `<Präsentation>:<Folie>` (Office.js `slide.tags`)
 *  - Google Slides (kennt keine Tags): Alternativtext einer Form `takepart:<Präsentation>:<Folie>`
 *    und ein Link `…/admin/p/<Präsentation>?folie=<Folie>&platzhalter=1` (öffnet den Editor);
 *    beides überlebt den PPTX-Export.
 * Platzhalter einer anderen Präsentation (kopierte Folie) gelten als Platzhalter ohne Folie.
 */

import { slideHeadline, SLIDE_TYPE_LABELS, type SlideType } from './slides.ts';

export const PLACEHOLDER_TAG = 'TAKEPART_SLIDE';

export interface PlaceholderRef {
  presentationId: number;
  slideId: number;
}

const ID = /^\d{1,10}$/;

/** Wert des Tags bzw. Alternativtexts */
export const placeholderValue = (ref: PlaceholderRef) => `${ref.presentationId}:${ref.slideId}`;
export const placeholderDescription = (ref: PlaceholderRef) => `takepart:${placeholderValue(ref)}`;
export const placeholderLink = (origin: string, ref: PlaceholderRef) =>
  `${origin}/admin/p/${ref.presentationId}?folie=${ref.slideId}&platzhalter=1`;

const ref = (p: string | undefined, s: string | undefined): PlaceholderRef | null =>
  p && s && ID.test(p) && ID.test(s) ? { presentationId: Number(p), slideId: Number(s) } : null;

/** Tag-Wert `12:345` */
export function parsePlaceholderValue(value: string | null | undefined): PlaceholderRef | null {
  const m = /^\s*(\d+):(\d+)\s*$/.exec(value ?? '');
  return ref(m?.[1], m?.[2]);
}

/** Alternativtext `takepart:12:345` */
export function parsePlaceholderDescription(value: string | null | undefined): PlaceholderRef | null {
  const m = /^\s*takepart:(\d+):(\d+)\s*$/i.exec(value ?? '');
  return ref(m?.[1], m?.[2]);
}

/**
 * Kennung als sichtbarer Text auf dem Platzhalter (klein, unten rechts) – landet im PDF-Text.
 * So erkennen auch PDF-Import und „Folienbilder aktualisieren“ ohne PPTX einen Platzhalter.
 */
export const placeholderCode = (ref: PlaceholderRef) => `takepart:${placeholderValue(ref)}`;

/** Kennung im Seitentext (pdf.js zerlegt Text gern: Leerzeichen und Umbrüche zwischen den Teilen erlaubt) */
export function parsePlaceholderText(text: string | null | undefined): PlaceholderRef | null {
  const m = /takepart\s*:\s*(\d+)\s*:\s*(\d+)/i.exec(text ?? '');
  return ref(m?.[1], m?.[2]);
}

/** Link aus dem Platzhalter (beliebiger Host – die Adresse der Installation kann sich ändern) */
export function parsePlaceholderLink(url: string | null | undefined): PlaceholderRef | null {
  const m = /\/admin\/p\/(\d+)\?folie=(\d+)&platzhalter=1(?:$|[&#])/.exec(url ?? '');
  return ref(m?.[1], m?.[2]);
}

/**
 * ID für `SyncPage.anchor`: die Folie, wenn der Platzhalter zu dieser Präsentation gehört,
 * sonst -1 (Platzhalter, aber keine Folie hier – wird übergangen, nie ein Bild). `null` = kein Platzhalter.
 */
export function anchorOf(ref: PlaceholderRef | null | undefined, presentationId: number): number | null {
  if (!ref) return null;
  return ref.presentationId === presentationId ? ref.slideId : -1;
}

/** Was auf dem Platzhalter steht: Art der Folie und ihre Überschrift */
export function placeholderText(slide: { type: SlideType; config: unknown }): { kind: string; title: string } {
  const title = slideHeadline(slide as never) || SLIDE_TYPE_LABELS[slide.type];
  return { kind: `TakePart · ${SLIDE_TYPE_LABELS[slide.type]}`, title: title.slice(0, 300) };
}

/** Hinweis unten auf dem Platzhalter */
export const PLACEHOLDER_HINT =
  'Live-Folie: Im Vortrag zeigt TakePart hier die Folie mit den Antworten. Einstellungen im TakePart-Seitenbereich.';
