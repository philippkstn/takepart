import { assetTextUrl, cleanTextRuns } from '@slides/shared';
import { useQuery } from '@tanstack/react-query';
import './slideText.css';

/**
 * Unsichtbare Textebene über einem Folienbild (beim Import aus dem PDF gelesen): Der
 * Folientext lässt sich markieren, kopieren und durchsuchen – im Fotoprotokoll (auch im
 * gespeicherten PDF) und auf den Handys. Liegt absolut über dem Bild im selben Rahmen.
 */
export function SlideTextLayer({ asset, width, height }: { asset: string; width: number; height: number }) {
  const text = useQuery({
    queryKey: ['slide-text', asset],
    queryFn: async () => {
      const res = await fetch(assetTextUrl(asset));
      return res.ok ? cleanTextRuns(await res.json()) : [];
    },
    staleTime: Infinity,
  });
  if (!text.data?.length) return null;
  return (
    <svg className="slide-text" viewBox={`0 0 ${width} ${height}`} aria-hidden>
      {text.data.map(([t, x, y, w, size], i) => (
        <text
          key={i}
          x={x * width}
          y={y * height}
          fontSize={size * height}
          textLength={w * width}
          lengthAdjust="spacingAndGlyphs"
          xmlSpace="preserve"
        >
          {t}
        </text>
      ))}
    </svg>
  );
}
