import type { CSSProperties, ReactNode } from 'react';

/**
 * Animierte Szenen des Welcome-Guides (`WelcomeGuide.tsx`): reine SVGs in den Farb-Tokens, Bewegung per CSS
 * (`guide.css`). Jede Szene läuft einmal ab und bleibt im fertigen Bild stehen. Gezeichnet ist immer dieses
 * Endbild, die Animationen führen nur dorthin (`backwards`). Bei reduzierter Bewegung steht es sofort da.
 */

type Motion = 'rise' | 'pop' | 'fade' | 'from-left' | 'from-right' | 'grow-x' | 'press' | 'leave';

/** Gruppe, die nach `at` Millisekunden einsetzt */
const M = ({ kind, at, children }: { kind: Motion; at: number; children: ReactNode }) => (
  <g className={`gd-${kind}`} style={{ '--at': `${at}ms` } as CSSProperties}>
    {children}
  </g>
);

const Box = ({
  x,
  y,
  w,
  h,
  r = 6,
  className = 'gd-card',
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  className?: string;
}) => <rect className={className} x={x} y={y} width={w} height={h} rx={r} />;
const Line = ({ x, y, w, h = 5 }: { x: number; y: number; w: number; h?: number }) => (
  <rect className="gd-line" x={x} y={y} width={w} height={h} rx={h / 2} />
);
const Label = ({
  x,
  y,
  children,
  size = 12,
  anchor = 'middle',
  className = 'gd-text',
}: {
  x: number;
  y: number;
  children: ReactNode;
  size?: number;
  anchor?: 'start' | 'middle';
  className?: string;
}) => (
  <text className={className} x={x} y={y} fontSize={size} textAnchor={anchor}>
    {children}
  </text>
);

/** Waagerechte Balken eines Abstimmungsergebnisses, wachsen nacheinander */
const Bars = ({ x, y, widths, at, h = 12, gap = 8 }: { x: number; y: number; widths: number[]; at: number; h?: number; gap?: number }) => (
  <>
    {widths.map((w, i) => (
      <M key={i} kind="grow-x" at={at + i * 140}>
        <Box x={x} y={y + i * (h + gap)} w={w} h={h} r={3} className="gd-chart" />
      </M>
    ))}
  </>
);

const Check = ({ x, y }: { x: number; y: number }) => (
  <>
    <circle className="gd-good" cx={x} cy={y} r={9} />
    <path className="gd-check" d={`M${x - 4} ${y} l3 3.2 l5.5 -6`} />
  </>
);

/** 1: Folien aus einer Datei landen in der Folienliste */
function BringSlides() {
  return (
    <>
      {['PowerPoint', 'Google Slides', 'PDF'].map((name, i) => (
        <M key={name} kind="rise" at={i * 130}>
          <Box x={24} y={45 + i * 54} w={104} h={42} r={8} />
          <Label x={76} y={70 + i * 54}>
            {name}
          </Label>
        </M>
      ))}
      <Box x={176} y={24} w={280} h={192} r={10} />
      <line className="gd-rule" x1={258} y1={24} x2={258} y2={216} />
      {[0, 1, 2, 3].map((i) => (
        <M key={i} kind="from-left" at={650 + i * 220}>
          <Box x={188} y={36 + i * 43} w={58} h={34} r={4} className={i === 0 ? 'gd-card gd-selected' : 'gd-card'} />
          <Line x={195} y={44 + i * 43} w={30} h={4} />
          <Line x={195} y={53 + i * 43} w={i % 2 ? 40 : 22} h={3} />
        </M>
      ))}
      <M kind="fade" at={1650}>
        <Box x={274} y={62} w={166} h={94} r={6} className="gd-soft" />
        <Line x={290} y={82} w={92} h={9} />
        <Line x={290} y={103} w={132} />
        <Line x={290} y={116} w={118} />
        <Line x={290} y={129} w={74} />
      </M>
    </>
  );
}

/** 2: Zwischen zwei Folien kommt eine Abstimmung */
function AddInteraction() {
  const slide = (x: number) => (
    <>
      <Box x={x} y={56} w={112} h={63} />
      <Line x={x + 14} y={70} w={52} h={7} />
      <Line x={x + 14} y={86} w={82} />
      <Line x={x + 14} y={98} w={60} />
    </>
  );
  return (
    <>
      <M kind="from-right" at={250}>
        {slide(20)}
      </M>
      <M kind="from-left" at={250}>
        {slide(348)}
      </M>
      <M kind="pop" at={650}>
        <Box x={148} y={28} w={184} h={118} r={8} className="gd-card gd-selected" />
        <Label x={166} y={52} size={13} anchor="start">
          Wie startet ihr heute?
        </Label>
      </M>
      <Bars x={166} y={66} widths={[142, 88, 50]} at={1050} h={16} />
      {['Abstimmung', 'Wortwolke', 'Quiz', 'Kartenwand'].map((name, i) => (
        <M key={name} kind="rise" at={1650 + i * 120}>
          <Box x={26 + i * 109} y={176} w={101} h={34} r={17} className={i === 0 ? 'gd-accent-soft' : 'gd-card'} />
          <Label x={76.5 + i * 109} y={197} className={i === 0 ? 'gd-text gd-text-accent' : 'gd-text'}>
            {name}
          </Label>
        </M>
      ))}
    </>
  );
}

/** Angedeuteter QR-Code: drei Ecken und ein festes Muster */
const QR_DOTS = [
  [4, 0], [5, 1], [4, 2], [4, 4], [6, 4], [8, 4], [0, 4], [2, 4], [5, 5], [7, 5], [1, 5],
  [4, 6], [6, 6], [8, 6], [5, 7], [7, 7], [4, 8], [6, 8], [8, 8],
] as const; // prettier-ignore

function Qr({ x, y, cell }: { x: number; y: number; cell: number }) {
  return (
    <>
      {[
        [0, 0],
        [6, 0],
        [0, 6],
      ].map(([cx, cy], i) => (
        <g key={i}>
          <rect className="gd-ink" x={x + cx! * cell} y={y + cy! * cell} width={cell * 3} height={cell * 3} rx={2} />
          <rect className="gd-paper" x={x + (cx! + 0.7) * cell} y={y + (cy! + 0.7) * cell} width={cell * 1.6} height={cell * 1.6} />
        </g>
      ))}
      {QR_DOTS.map(([cx, cy]) => (
        <rect key={`${cx}-${cy}`} className="gd-ink" x={x + cx * cell} y={y + cy * cell} width={cell} height={cell} />
      ))}
    </>
  );
}

/** 3: Code auf dem Beamer, Handys kommen dazu */
function GoLive() {
  return (
    <>
      <Box x={24} y={24} w={262} h={164} r={10} />
      <Line x={125} y={200} w={60} h={6} />
      <M kind="fade" at={150}>
        <Label x={44} y={64} size={14} anchor="start" className="gd-text gd-text-quiet">
          Mach mit
        </Label>
        <Label x={44} y={100} size={31} anchor="start">
          482 913
        </Label>
      </M>
      <M kind="pop" at={450}>
        <Qr x={190} y={48} cell={8.5} />
      </M>
      {['A', 'M', 'J', 'S'].map((initial, i) => (
        <M key={initial} kind="pop" at={1200 + i * 260}>
          <circle className="gd-accent-soft" cx={56 + i * 32} cy={156} r={13} />
          <Label x={56 + i * 32} y={160.5} className="gd-text gd-text-accent">
            {initial}
          </Label>
        </M>
      ))}
      {[0, 1, 2].map((i) => (
        <M key={i} kind="rise" at={800 + i * 260}>
          <Box x={308 + i * 52} y={i === 1 ? 62 : 80} w={44} h={82} r={8} />
          <Line x={316 + i * 52} y={(i === 1 ? 62 : 80) + 14} w={28} h={4} />
          <Line x={316 + i * 52} y={(i === 1 ? 62 : 80) + 24} w={18} h={3} />
          <M kind="pop" at={1200 + i * 260}>
            <Check x={330 + i * 52} y={(i === 1 ? 62 : 80) + 52} />
          </M>
        </M>
      ))}
    </>
  );
}

/** 4: „Weiter“ im Steuerpult, der Beamer wechselt zur Abstimmung */
function Control() {
  return (
    <>
      <Label x={24} y={36} anchor="start" className="gd-text gd-text-quiet">
        Dein Steuerpult
      </Label>
      <Box x={24} y={46} w={196} h={164} r={10} />
      <Box x={36} y={58} w={104} h={59} r={4} className="gd-soft" />
      <Line x={46} y={70} w={48} h={6} />
      <Line x={46} y={84} w={76} h={4} />
      <Line x={46} y={94} w={60} h={4} />
      <Box x={150} y={58} w={58} h={33} r={4} className="gd-soft" />
      <Line x={157} y={66} w={28} h={4} />
      <Line x={157} y={75} w={40} h={4} />
      <Label x={36} y={140} size={11} anchor="start" className="gd-text gd-text-quiet">
        Notizen
      </Label>
      <Line x={36} y={149} w={88} h={4} />
      <Line x={36} y={159} w={74} h={4} />
      <Line x={36} y={169} w={82} h={4} />
      <M kind="press" at={900}>
        <Box x={140} y={170} w={68} h={28} r={7} className="gd-primary" />
        <Label x={174} y={188.5} className="gd-text gd-text-primary">
          Weiter
        </Label>
      </M>
      <Label x={250} y={36} anchor="start" className="gd-text gd-text-quiet">
        Beamer
      </Label>
      <Box x={250} y={46} w={206} h={116} r={8} />
      <M kind="fade" at={1250}>
        <Label x={268} y={74} size={14} anchor="start">
          Was nehmt ihr mit?
        </Label>
      </M>
      <Bars x={268} y={88} widths={[156, 104, 60]} at={1500} h={14} />
      {/* Die Folie davor: nur bis zum Klick zu sehen */}
      <M kind="leave" at={1100}>
        <Line x={268} y={66} w={96} h={10} />
        <Line x={268} y={92} w={156} h={7} />
        <Line x={268} y={108} w={134} h={7} />
      </M>
      {[0, 1, 2, 3, 4].map((i) => (
        <M key={i} kind="rise" at={1700 + i * 110}>
          <Box x={272 + i * 36} y={176} w={20} h={34} r={4} />
          <circle className="gd-chart" cx={282 + i * 36} cy={193} r={4} />
        </M>
      ))}
    </>
  );
}

/** 5: Fotoprotokoll entsteht, der Link geht an die Teilnehmenden */
function ShareResults() {
  return (
    <>
      <M kind="rise" at={0}>
        <Box x={40} y={20} w={150} h={200} r={6} />
        <Label x={56} y={46} size={13} anchor="start">
          Fotoprotokoll
        </Label>
        <Line x={56} y={56} w={70} h={4} />
      </M>
      <Bars x={56} y={74} widths={[112, 72, 44]} at={350} h={10} gap={6} />
      {[0, 1, 2, 3].map((i) => (
        <M key={i} kind="pop" at={800 + i * 110}>
          <Box x={56 + (i % 2) * 61} y={132 + Math.floor(i / 2) * 38} w={55} h={31} r={4} className="gd-soft" />
          <Line x={63 + (i % 2) * 61} y={141 + Math.floor(i / 2) * 38} w={38} h={4} />
          <Line x={63 + (i % 2) * 61} y={150 + Math.floor(i / 2) * 38} w={24} h={4} />
        </M>
      ))}
      <M kind="from-left" at={1350}>
        <Box x={218} y={58} w={226} h={42} r={9} />
        <Label x={232} y={83.5} anchor="start" className="gd-text gd-text-quiet">
          Link zum Protokoll
        </Label>
        <M kind="press" at={1950}>
          <Box x={362} y={65} w={75} h={28} r={7} className="gd-primary" />
          <Label x={399.5} y={83.5} className="gd-text gd-text-primary">
            Kopieren
          </Label>
        </M>
      </M>
      {['A', 'M', 'J', 'S'].map((initial, i) => (
        <M key={initial} kind="pop" at={2300 + i * 130}>
          <circle className="gd-accent-soft" cx={250 + i * 54} cy={150} r={19} />
          <Label x={250 + i * 54} y={155.5} size={15} className="gd-text gd-text-accent">
            {initial}
          </Label>
          <Check x={264 + i * 54} y={166} />
        </M>
      ))}
    </>
  );
}

export const GUIDE_SCENES = { slides: BringSlides, interact: AddInteraction, live: GoLive, control: Control, share: ShareResults };
export type GuideSceneId = keyof typeof GUIDE_SCENES;

export function GuideScene({ id }: { id: GuideSceneId }) {
  const Scene = GUIDE_SCENES[id];
  return (
    // `key`: Beim Zurückblättern läuft die Szene erneut
    <svg key={id} className="guide-scene" viewBox="0 0 480 240" aria-hidden focusable="false">
      <Scene />
    </svg>
  );
}
