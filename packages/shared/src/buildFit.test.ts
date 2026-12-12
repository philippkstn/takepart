import { describe, expect, it } from 'vitest';
import { fitBuildBox, rotatedBounds, shapeBounds, trimToKept, type Pixels } from './buildFit.ts';

/** Weißes Bild 1920×1080 mit schwarzen Rechtecken (Pixelkoordinaten, inklusive) */
function image(rects: [number, number, number, number][]): Pixels {
  const width = 1920;
  const height = 1080;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [l, t, r, b] of rects)
    for (let y = t; y <= b; y++)
      for (let x = l; x <= r; x++) {
        const i = (y * width + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
  return { width, height, data };
}

const px = (v: number, size: number) => Math.round(v * size);

describe('Abdeckung an das Folienbild anpassen', () => {
  it('wächst, wenn Text unten aus seinem Kasten läuft', () => {
    // Kasten 400–800 × 300–400, Text reicht bis y = 420
    const fit = fitBuildBox(image([[420, 320, 780, 420]]), { x: 400 / 1920, y: 300 / 1080, w: 400 / 1920, h: 100 / 1080 });
    expect(fit.fill).toBe('#ffffff');
    expect(px(fit.box.y + fit.box.h, 1080)).toBeGreaterThan(420);
    // links/rechts/oben nur der feste Zuschlag
    expect(px(fit.box.x, 1920)).toBe(396);
  });

  it('wächst nicht in einen großen Nachbarn hinein', () => {
    // Rechts schließt eine breite Fläche direkt an – die gehört nicht zum Element
    const fit = fitBuildBox(image([[800, 300, 1400, 399]]), { x: 400 / 1920, y: 300 / 1080, w: 400 / 1920, h: 100 / 1080 });
    expect(px(fit.box.x + fit.box.w, 1920)).toBe(804);
  });

  it('lässt saubere Kästen bis auf den Zuschlag unverändert', () => {
    const fit = fitBuildBox(image([[450, 330, 700, 360]]), { x: 400 / 1920, y: 300 / 1080, w: 400 / 1920, h: 100 / 1080 });
    expect([px(fit.box.x, 1920), px(fit.box.y, 1080), px(fit.box.w, 1920), px(fit.box.h, 1080)]).toEqual([396, 296, 408, 108]);
    expect(fit.spread).toBe(0);
  });
});

describe('Dicht stehende Nachbarn', () => {
  // Säule 400–599 × 300–699, 3 px daneben eine höhere dunkle Säule 603–802 × 200–699 (wie Diagramm-Säulen)
  const pixels = image([
    [400, 300, 599, 699],
    [603, 200, 802, 699],
  ]);
  const box = { x: 400 / 1920, y: 300 / 1080, w: 200 / 1920, h: 400 / 1080 };
  const neighbor = { x: 603 / 1920, y: 200 / 1080, w: 200 / 1920, h: 500 / 1080 };

  it('misst den Hintergrund nur außerhalb der Nachbarn', () => {
    const fit = fitBuildBox(pixels, box, [neighbor]);
    expect(fit.fill).toBe('#ffffff');
    expect(fit.spread).toBe(0);
  });

  it('nimmt den ganzen Ring, wenn außerhalb der Nachbarn kaum etwas bleibt', () => {
    const everywhere = { x: 0, y: 0, w: 1, h: 1 };
    expect(fitBuildBox(pixels, box, [everywhere]).spread).toBeGreaterThan(24);
  });
});

describe('Gedrehte Elemente', () => {
  it('nimmt das umschließende Rechteck', () => {
    const r = rotatedBounds(0, 0, 200, 100, 90);
    expect(r.w).toBeCloseTo(100);
    expect(r.h).toBeCloseTo(200);
    expect(r.x).toBeCloseTo(50);
    expect(r.y).toBeCloseTo(-50);
    expect(rotatedBounds(10, 20, 30, 40, 0)).toEqual({ x: 10, y: 20, w: 30, h: 40 });
  });
});

describe('shapeBounds – Verbinder wölben sich über ihren Rahmen hinaus', () => {
  const near = (r: { x: number; y: number; w: number; h: number }, e: { x: number; y: number; w: number; h: number }) => {
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(r[k]).toBeCloseTo(e[k], 3);
  };

  it('gewöhnliche Formen: wie rotatedBounds', () => {
    near(shapeBounds(10, 20, 30, 40, { rot: 0 }), { x: 10, y: 20, w: 30, h: 40 });
    near(shapeBounds(0, 0, 200, 100, { rot: 90, prst: 'rect' }), rotatedBounds(0, 0, 200, 100, 90));
  });

  it('gebogener Verbinder mit Standardwert (50 %) bleibt im Rahmen', () => {
    near(shapeBounds(0, 0, 100, 50, { prst: 'curvedConnector3' }), { x: 0, y: 0, w: 100, h: 50 });
  });

  it('adj1 außerhalb von 0…100 % zieht die Kurve seitlich aus dem Rahmen', () => {
    // Rahmen 10 breit, Wölbung bis x = -2 · 10 = -20
    near(shapeBounds(100, 0, 10, 50, { prst: 'curvedConnector3', adj: [-200000] }), { x: 80, y: 0, w: 30, h: 50 });
    near(shapeBounds(100, 0, 10, 50, { prst: 'bentConnector3', adj: [300000] }), { x: 100, y: 0, w: 30, h: 50 });
  });

  it('gespiegelt (flipH) wölbt zur anderen Seite', () => {
    near(shapeBounds(100, 0, 10, 50, { prst: 'curvedConnector3', adj: [-200000], flipH: true }), { x: 100, y: 0, w: 30, h: 50 });
  });

  it('gedreht: dreht um die Mitte des Rahmens, nicht der Wölbung (Google-Pfeil zwischen zwei Boxen)', () => {
    // Fast leerer Rahmen (600 breit, 1 967 400 hoch), um -90° gedreht, Wölbung 238 125 nach links → nach dem Drehen nach oben
    const r = shapeBounds(4571714, 1605225, 600, 1967400, { prst: 'curvedConnector3', adj: [-39687500], flipH: true, rot: -90 });
    // Mitte des Rahmens: (4 572 014, 2 588 925); nach -90° liegt die Strecke waagrecht auf y = 2 588 925 ± 300
    near(r, { x: 4572014 - 983700, y: 2588925 - 300 - 238125, w: 1967400, h: 238725 });
  });

  it('fünfteilige Verbinder: adj1/adj3 waagrecht, adj2 senkrecht', () => {
    near(shapeBounds(0, 0, 100, 100, { prst: 'bentConnector5', adj: [-50000, 150000, 120000] }), { x: -50, y: 0, w: 170, h: 150 });
  });
});

describe('trimToKept – Abdeckung eines Verbinders schneidet die verbundenen Formen nicht an', () => {
  const arc = { x: 0.39, y: 0.457, w: 0.22, h: 0.05 };
  const left = { x: 0.29, y: 0.503, w: 0.2, h: 0.15 };
  const right = { x: 0.51, y: 0.503, w: 0.2, h: 0.15 };

  it('Bogen über zwei Boxen: unten bis zur Oberkante der Boxen gekürzt', () => {
    const r = trimToKept(arc, [left, right]);
    expect(r.y).toBe(arc.y);
    expect(r.y + r.h).toBeCloseTo(0.503, 6);
    expect(r.x).toBe(arc.x);
    expect(r.w).toBe(arc.w);
  });

  it('schneidet an der Seite mit dem schmalsten Überlapp (Box links daneben)', () => {
    const r = trimToKept({ x: 0.5, y: 0.2, w: 0.2, h: 0.4 }, [{ x: 0.3, y: 0.1, w: 0.21, h: 0.6 }]);
    expect(r).toEqual({ x: 0.51, y: 0.2, w: expect.closeTo(0.19, 6), h: 0.4 });
  });

  it('ohne Überlapp oder bei Form ganz innerhalb: unverändert', () => {
    expect(trimToKept(arc, [{ x: 0, y: 0, w: 0.1, h: 0.1 }])).toEqual(arc);
    expect(trimToKept(arc, [{ x: 0.45, y: 0.46, w: 0.01, h: 0.01 }])).toEqual(arc);
  });

  it('nie auf nichts gekürzt (Form deckt die Abdeckung fast ganz)', () => {
    expect(trimToKept(arc, [{ x: 0, y: 0.458, w: 1, h: 1 }])).toEqual(arc);
  });
});
