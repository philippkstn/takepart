import { parsePlaceholderValue, PLACEHOLDER_TAG, placeholderValue } from '@slides/shared';
import type { DeckHost, PlaceholderContent, SelectedSlide } from './deckHost.ts';
import { onDocumentActivity } from './office.ts';

/**
 * Platzhalter in PowerPoint (Office.js): eine leere Folie mit gestricheltem Rahmen, Art und
 * Überschrift der TakePart-Folie und einem Hinweis; gekennzeichnet über das Folien-Tag
 * `TAKEPART_SLIDE` (überlebt Speichern, Kopieren, Verschieben, steht in der PPTX).
 *
 * Gebraucht: PowerPointApi 1.5 (Folien anlegen, Tags, Formen, Auswahl), 1.8 zum Verschieben an
 * die Stelle hinter der Auswahl. Eigene schmale Typen statt @types/office-js.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- Office.js ohne Typpaket */
type Ctx = any;

const ppt = () => (window as unknown as { PowerPoint?: { run<T>(batch: (context: Ctx) => Promise<T>): Promise<T> } }).PowerPoint;
const supports = (version: string) => !!(window as any).Office?.context?.requirements?.isSetSupported?.('PowerPointApi', version);

/** Namen der Formen – zum Wiederfinden beim Aktualisieren */
const KIND_SHAPE = 'TakePart Art';
const TITLE_SHAPE = 'TakePart Titel';
/** TakePart-Orange mit genug Kontrast (wie `.takepart-scope`) */
const ORANGE = '#CC4521';

/** Folienmaße in Punkt: 16:9 wie die TakePart-Bühne, sonst aus der Präsentation (ab PowerPointApi 1.10) */
async function slideSize(context: Ctx): Promise<{ w: number; h: number }> {
  if (supports('1.10')) {
    try {
      const setup = context.presentation.pageSetup;
      setup.load('slideWidth,slideHeight');
      await context.sync();
      if (setup.slideWidth > 0 && setup.slideHeight > 0) return { w: setup.slideWidth, h: setup.slideHeight };
    } catch {
      /* ältere Fassung */
    }
  }
  return { w: 960, h: 540 };
}

/** Leeres Layout des ersten Masters (sonst das erste) – Platzhalter des Layouts stören nur */
async function blankLayout(context: Ctx): Promise<{ masterId: string; layoutId: string } | null> {
  const masters = context.presentation.slideMasters;
  masters.load('items/id');
  await context.sync();
  const master = masters.items[0];
  if (!master) return null;
  master.layouts.load('items/id,items/name');
  await context.sync();
  const layouts: { id: string; name: string }[] = master.layouts.items;
  const blank = layouts.find((l) => /^(blank|leer)$/i.test(l.name.trim())) ?? layouts.find((l) => /blank|leer/i.test(l.name));
  const layout = blank ?? layouts[0];
  return layout ? { masterId: master.id, layoutId: layout.id } : null;
}

/** Fehlertext aus Office.js (Code und, falls vorhanden, die Stelle) */
function officeError(err: unknown): string {
  const e = err as { code?: string; message?: string; debugInfo?: { errorLocation?: string } };
  const what = [e?.code, e?.message && e.message !== e.code ? e.message : null].filter(Boolean).join(': ') || String(err);
  return [what, e?.debugInfo?.errorLocation].filter(Boolean).join(' bei ');
}

/**
 * Ein Schritt mit eigenem `sync`: PowerPoint bricht sonst den ganzen Stapel mit einer
 * „GeneralException“ ab, und man weiß nicht, woran es lag. Gestaltung ist Kür – scheitert sie
 * (je nach Fassung fehlt z. B. Strichart oder Ausrichtung), bleibt die Folie trotzdem.
 */
async function step(context: Ctx, apply: () => void): Promise<boolean> {
  try {
    apply();
    await context.sync();
    return true;
  } catch {
    return false;
  }
}

type Run = <T>(batch: (context: Ctx) => Promise<T>) => Promise<T>;

/**
 * Rahmen und Texte zeichnen. Zwei Durchgänge: Neue Formen tragen in PowerPoint im Web zunächst
 * vorläufige IDs – im selben Durchgang angelegt und gestaltet, scheitert die Gestaltung still.
 * Darum erst anlegen, dann die Formen frisch laden (die neuen stehen am Ende) und gestalten.
 */
async function drawPlaceholder(run: Run, slideOf: (context: Ctx) => Ctx, item: PlaceholderContent, size: { w: number; h: number }) {
  const pad = size.w * 0.06;
  const inner = pad * 2;
  const width = size.w - 2 * inner;

  type Part = { add: (slide: Ctx) => void; name: string; style: ((shape: Ctx) => void)[] };
  const parts: Part[] = [
    {
      add: (slide) =>
        slide.shapes.addGeometricShape('RoundRectangle', { left: pad, top: pad, width: size.w - 2 * pad, height: size.h - 2 * pad }),
      name: 'TakePart Rahmen',
      style: [
        (shape) => shape.fill.clear(),
        (shape) => {
          shape.lineFormat.color = ORANGE;
          shape.lineFormat.weight = 2;
        },
        (shape) => {
          shape.lineFormat.dashStyle = 'Dash';
        },
      ],
    },
    {
      add: (slide) => slide.shapes.addTextBox(item.kind, { left: inner, top: size.h * 0.22, width, height: 32 }),
      name: KIND_SHAPE,
      style: [
        (shape) => {
          shape.textFrame.textRange.font.size = 18;
          shape.textFrame.textRange.font.bold = true;
          shape.textFrame.textRange.font.color = ORANGE;
        },
      ],
    },
    {
      add: (slide) => slide.shapes.addTextBox(item.title, { left: inner, top: size.h * 0.22 + 44, width, height: size.h * 0.3 }),
      name: TITLE_SHAPE,
      style: [
        (shape) => {
          shape.textFrame.textRange.font.size = item.title.length > 90 ? 24 : 32;
          shape.textFrame.textRange.font.bold = true;
        },
      ],
    },
    {
      add: (slide) => slide.shapes.addTextBox(item.hint, { left: inner, top: size.h - pad - 70, width, height: 44 }),
      name: 'TakePart Hinweis',
      style: [
        (shape) => {
          shape.textFrame.textRange.font.size = 12;
          shape.textFrame.textRange.font.color = '#6B6B6B';
        },
      ],
    },
    {
      // Kennung als Text: steht im PDF (PDF-Import, „Folienbilder aktualisieren“ ohne PPTX)
      add: (slide) => slide.shapes.addTextBox(item.code, { left: size.w - inner - 190, top: size.h - pad - 28, width: 190, height: 20 }),
      name: 'TakePart Kennung',
      style: [
        (shape) => {
          shape.textFrame.textRange.font.size = 9;
          shape.textFrame.textRange.font.color = '#8A8A8A';
        },
      ],
    },
  ];

  const added = await run(async (context: Ctx) => {
    const slide = slideOf(context);
    const done: Part[] = [];
    for (const part of parts) if (await step(context, () => part.add(slide))) done.push(part);
    return done;
  });
  if (added.length === 0) return;
  // Gestalten; was scheitert (PowerPoint im Web übernimmt die letzte Form teils verzögert), einmal wiederholen
  let pending = added.flatMap((part, k) => [
    { k, apply: (shape: Ctx) => (shape.name = part.name) },
    ...part.style.map((apply) => ({ k, apply })),
  ]);
  for (let attempt = 0; attempt < 2 && pending.length > 0; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 600));
    pending = await run(async (context: Ctx) => {
      const shapes = slideOf(context).shapes;
      shapes.load('items/id');
      await context.sync();
      const fresh = shapes.items.slice(-added.length);
      const failed: typeof pending = [];
      for (const task of pending) {
        const shape = fresh[task.k];
        if (!shape || !(await step(context, () => task.apply(shape)))) failed.push(task);
      }
      return failed;
    }).catch(() => pending);
  }
}

export const powerpointHost: DeckHost = {
  name: 'PowerPoint',

  async insertSupport() {
    if (!ppt() || !supports('1.5')) {
      return 'Diese PowerPoint-Fassung kann keine Folien einfügen. Bitte PowerPoint aktualisieren (oder PowerPoint im Web nutzen).';
    }
    return null;
  },

  async insertPlaceholders(items) {
    const api = ppt();
    if (!api) throw new Error('PowerPoint ist nicht verfügbar');
    const run = api.run.bind(api);
    let moved = supports('1.8');
    // Je Schritt ein eigenes `PowerPoint.run`: PowerPoint im Web kann eine eben angelegte Folie im
    // selben Durchgang nicht ansprechen („GeneralException bei SlideCollection.getItem“)
    const prep = await run(async (context: Ctx) => {
      const size = await slideSize(context);
      const layout = await blankLayout(context);
      const selected = context.presentation.getSelectedSlides();
      selected.load('items/id');
      const slides = context.presentation.slides;
      slides.load('items/id');
      await context.sync();
      const ids: string[] = slides.items.map((s: { id: string }) => s.id);
      const last = selected.items.at(-1)?.id as string | undefined;
      const index = last ? ids.indexOf(last) + 1 : ids.length;
      return { size, layout, ids, at: index <= 0 ? ids.length : index };
    });
    let { at } = prep;
    const atEnd = at === prep.ids.length;
    let known = prep.ids;
    const placed: string[] = [];
    for (const item of items) {
      // 1. Folie anlegen (mit leerem Layout, sonst ohne). PowerPoint hängt sie ans Ende; im Web
      // trägt sie zunächst eine vorläufige ID, die danach ersetzt wird – deshalb merken wir uns die
      // Position und lesen die echte ID erst im nächsten Durchgang
      const before = known;
      const index = await run(async (context: Ctx) => {
        const slides = context.presentation.slides;
        try {
          slides.add(prep.layout ? { slideMasterId: prep.layout.masterId, layoutId: prep.layout.layoutId } : undefined);
          await context.sync();
        } catch {
          try {
            slides.add();
            await context.sync();
          } catch (err) {
            throw new Error(`Folie anlegen: ${officeError(err)}`);
          }
        }
        slides.load('items/id');
        await context.sync();
        if (slides.items.length <= before.length) throw new Error('Folie anlegen: PowerPoint hat keine neue Folie angelegt');
        return slides.items.length - 1;
      });
      const slideRef = (context: Ctx) => context.presentation.slides.getItemAt(index);
      // 2. Kennzeichnen – Pflicht
      let id = '';
      let tagged: unknown = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
        try {
          id = await run(async (context: Ctx) => {
            const slide = slideRef(context);
            slide.load('id');
            await context.sync();
            if (before.includes(slide.id)) throw new Error(`Folie ${index + 1} ist nicht die neue`);
            slide.tags.add(PLACEHOLDER_TAG, placeholderValue(item.ref));
            await context.sync();
            return slide.id as string;
          });
          tagged = true;
          break;
        } catch (err) {
          tagged = err;
        }
      }
      if (tagged !== true) {
        // Ohne Kennzeichnung wäre es nur eine leere Folie – wieder weg damit
        await run(async (context: Ctx) => {
          const slide = slideRef(context);
          slide.load('id');
          await context.sync();
          if (!before.includes(slide.id)) await step(context, () => slide.delete());
        }).catch(() => undefined);
        throw new Error(`Folie kennzeichnen: ${officeError(tagged)}`);
      }
      // 3. Gestalten und an die Stelle hinter der Auswahl schieben – beides darf scheitern
      await drawPlaceholder(run, slideRef, item, prep.size).catch(() => undefined);
      if (moved) {
        moved = await run(async (context: Ctx) => step(context, () => slideRef(context).moveTo(at))).catch(() => false);
      }
      if (moved) at++;
      placed.push(id);
      known = await run(async (context: Ctx) => {
        const slides = context.presentation.slides;
        slides.load('items/id');
        await context.sync();
        return slides.items.map((s: { id: string }) => s.id) as string[];
      });
    }
    if (placed[0]) {
      await run(async (context: Ctx) => step(context, () => context.presentation.setSelectedSlides([placed[0]]))).catch(() => undefined);
    }
    return { placed: moved || atEnd };
  },

  async selectedSlide(): Promise<SelectedSlide | null> {
    const api = ppt();
    if (!api || !supports('1.5')) return null;
    return api.run(async (context: Ctx) => {
      const selected = context.presentation.getSelectedSlides();
      selected.load('items/id');
      await context.sync();
      const slide = selected.items[0];
      if (!slide) return null;
      const tag = slide.tags.getItemOrNullObject(PLACEHOLDER_TAG);
      tag.load('value');
      await context.sync();
      return { hostId: slide.id as string, ref: tag.isNullObject ? null : parsePlaceholderValue(tag.value as string) };
    });
  },

  onSelectionChanged(handler) {
    return onDocumentActivity(handler);
  },

  async updatePlaceholder(hostId, item) {
    const api = ppt();
    if (!api || !supports('1.5')) return;
    await api.run(async (context: Ctx) => {
      const slide = context.presentation.slides.getItemOrNullObject(hostId);
      await context.sync();
      if (slide.isNullObject) return;
      slide.shapes.load('items/name');
      await context.sync();
      for (const shape of slide.shapes.items as { name: string; textFrame: any }[]) {
        if (shape.name === TITLE_SHAPE) shape.textFrame.textRange.text = item.title;
        if (shape.name === KIND_SHAPE) shape.textFrame.textRange.text = item.kind;
      }
      await context.sync();
    });
  },
};
