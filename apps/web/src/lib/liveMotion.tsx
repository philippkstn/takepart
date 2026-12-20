import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { useEffect, useState } from 'react';

/** Gleiche Kurve wie `--ease` in index.css */
export const EASE = [0.2, 0.8, 0.2, 1] as const;

/**
 * Umordnen auf dem Beamer (Namen in Gruppen, Karten in Felder): ruhig gleiten, weich abbremsen,
 * kein Überschwingen. Nur die Lage (`layout="position"`), die Größe springt – Text verzerrt nie.
 * `delay` staffelt viele gleichzeitige Bewegungen leicht, damit sich die Ordnung sichtbar aufbaut.
 */
export const moveTransition = (delay = 0) => ({ layout: { type: 'tween' as const, duration: 0.45, ease: EASE, delay } });

/**
 * Einteilen in Gruppen: Statt dass viele Namen gleichzeitig kreuz und quer fliegen, erscheinen sie
 * in ihrer Gruppe – zeilenweise über alle Gruppen als ruhige Welle (`delay`), jeder sanft
 * einblendend mit kleinem Anstieg. Einzelne Verschiebungen gleiten weiter (`moveTransition`).
 */
export const DEAL_EASE = [0.25, 0.1, 0.25, 1] as const;
export const dealIn = (delay = 0) => ({
  initial: { opacity: 0, y: '0.35em' },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.5, ease: DEAL_EASE, delay, layout: { type: 'tween' as const, duration: 0.6, ease: EASE } },
});
/** Gesamte Dauer der Welle (s) – bei vielen Personen rücken die Einsätze dichter zusammen */
export const DEAL_SPREAD = 1.2;

/**
 * Zahl, die bei neuen Antworten vom alten zum neuen Wert zählt, statt zu springen.
 * Ohne Bewegung (prefers-reduced-motion) steht sofort der neue Wert da.
 */
export function AnimatedNumber({ value, decimals = 0, className }: { value: number; decimals?: number; className?: string }) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const text = useTransform(mv, (v) => v.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: decimals }));
  useEffect(() => {
    if (reduce) {
      mv.set(value);
      return;
    }
    const controls = animate(mv, value, { duration: 0.5, ease: EASE });
    return () => controls.stop();
  }, [value, reduce, mv]);
  return <motion.span className={className}>{text}</motion.span>;
}

/**
 * Solange ein Ergebnis gerade erscheint (Klasse `is-entering`): Nur dann läuft das Einwachsen
 * aus der Grundlinie. Danach steht keine Animation mehr am Element – sonst startete sie bei
 * jeder Stilumstellung (z. B. Nachmessen der Säulen auf der Bühne) neu und der Balken wüchse
 * bei jeder Stimme wieder von null. Länger als Dauer + größte Staffelung (700 + 8 × 60 ms).
 */
export function useEntering(ms = 1400): boolean {
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setEntering(false), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return entering;
}

/**
 * Klassenname für einen kurzen Puls, sobald ein Wert steigt (neue Stimme). Zwei
 * abwechselnde Klassen mit gleicher Animation, damit sie bei jeder Stimme neu startet,
 * ohne das Element neu aufzubauen (sonst ginge die Breiten-Überblendung verloren).
 * Beim ersten Anzeigen pulst nichts. Nach `ms` fällt die Klasse wieder weg – so gilt
 * z. B. die Feder der Balken nur für den, der gerade eine Stimme bekommen hat, nicht
 * für spätere Änderungen durch andere Stimmen (neuer Höchstwert).
 */
export function useBump(value: number, ms = BUMP_MS): string {
  // Im Rendern abgeleitet (nicht im Effekt): Die Klasse muss im selben Commit stehen wie der
  // neue Wert, sonst startet der Übergang der Länge noch ohne die Feder.
  const [bump, setBump] = useState({ prev: value, count: 0, active: false });
  if (value !== bump.prev) {
    const up = value > bump.prev;
    setBump({ prev: value, count: up ? bump.count + 1 : bump.count, active: up || bump.active });
  }
  useEffect(() => {
    if (!bump.active) return;
    const timer = window.setTimeout(() => setBump((b) => ({ ...b, active: false })), ms);
    return () => clearTimeout(timer);
  }, [bump.active, bump.count, ms]);
  return !bump.active ? '' : bump.count % 2 ? 'is-bump-a' : 'is-bump-b';
}

/** Länger als jede Bump-Animation (Feder der Balken: --pull-duration 900 ms) */
const BUMP_MS = 1000;
