/**
 * Signaltöne für Übung und Pause: E-Piano (FM-Synthese) mit etwas Raumklang, komplett per
 * Web Audio erzeugt – keine Dateien, kein CDN. Übungen beginnen und enden mit derselben kleinen
 * Melodie; das Ende der Pause steigt an und ruft zurück in den Raum. „Noch 1 Minute“ ist
 * jeweils deutlich leiser als das Ende.
 */
export type Cue = 'start' | 'phase' | 'warning' | 'end' | 'pause-warning' | 'pause-end';

/** Noten: [Sekunden ab Beginn, Tonhöhe (MIDI), Anschlag 0…1] */
const SCORES: Record<Cue, [at: number, midi: number, velocity: number][]> = {
  start: [
    [0, 67, 0.7],
    [0.14, 71, 0.75],
    [0.28, 74, 0.9],
  ],
  phase: [
    [0, 74, 0.8],
    [0.18, 79, 0.9],
  ],
  warning: [
    [0, 74, 0.5],
    [0.26, 74, 0.42],
  ],
  end: [
    [0, 67, 0.8],
    [0.2, 74, 0.9],
    [0.4, 71, 0.85],
    [0.85, 67, 0.6],
    [0.85, 71, 0.55],
    [0.85, 74, 0.6],
    [0.85, 79, 0.6],
  ],
  'pause-warning': [
    [0, 67, 0.5],
    [0.34, 71, 0.5],
  ],
  'pause-end': [
    [0, 62, 0.7],
    [0.18, 67, 0.75],
    [0.36, 71, 0.8],
    [0.54, 74, 0.9],
    [1.15, 67, 0.65],
    [1.15, 74, 0.65],
    [1.15, 79, 0.75],
  ],
};

const LEVEL = 0.3;
const ROOM = 0.25;

let ctx: AudioContext | null = null;
export function audio(): AudioContext | null {
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  return ctx;
}

/** Signal abspielen – still, solange der Browser Ton sperrt. Ein noch klingendes wird ausgeblendet. */
let playing: GainNode | null = null;
export function playCue(cue: Cue) {
  const ac = audio();
  if (!ac || ac.state !== 'running') return;
  playing?.gain.setTargetAtTime(0, ac.currentTime, 0.04);
  const bus = ac.createGain();
  playing = bus;
  // Begrenzer: Der Schlussakkord darf auf der Saalanlage nicht übersteuern
  const limiter = ac.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.ratio.value = 8;
  const hall = ac.createConvolver();
  hall.buffer = room(ac);
  const wet = ac.createGain();
  wet.gain.value = ROOM;
  bus.connect(limiter).connect(ac.destination);
  bus.connect(hall).connect(wet).connect(limiter);
  const start = ac.currentTime + 0.05;
  for (const [at, midi, velocity] of SCORES[cue]) note(ac, bus, 440 * 2 ** ((midi - 69) / 12), start + at, velocity);
}

/** Ein Anschlag: Grundton, dessen Klangfarbe schnell weicher wird, plus leise Oktave */
function note(ac: AudioContext, out: AudioNode, freq: number, t: number, velocity: number) {
  const body = partial(ac, out, freq, t, 2.1, LEVEL * velocity);
  const depth = ac.createGain();
  depth.gain.setValueAtTime(freq * 1.5 * velocity, t);
  depth.gain.exponentialRampToValueAtTime(1, t + 0.7);
  const modulator = ac.createOscillator();
  modulator.frequency.value = freq;
  modulator.connect(depth).connect(body.frequency);
  modulator.start(t);
  modulator.stop(t + 2.2);
  partial(ac, out, freq * 2, t, 1.2, LEVEL * velocity * 0.12);
}

function partial(ac: AudioContext, out: AudioNode, freq: number, t: number, decay: number, volume: number): OscillatorNode {
  const osc = ac.createOscillator();
  const envelope = ac.createGain();
  osc.frequency.value = freq;
  envelope.gain.setValueAtTime(0, t);
  envelope.gain.linearRampToValueAtTime(volume, t + 0.004);
  envelope.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(envelope).connect(out);
  osc.start(t);
  osc.stop(t + decay + 0.05);
  return osc;
}

/** Nachhall eines kleinen Raums: abklingendes, gedämpftes Rauschen */
let roomBuffer: AudioBuffer | null = null;
function room(ac: AudioContext): AudioBuffer {
  if (roomBuffer) return roomBuffer;
  const length = Math.floor(ac.sampleRate * 1.6);
  const buffer = ac.createBuffer(2, length, ac.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let soft = 0;
    for (let i = 0; i < length; i++) {
      soft += 0.35 * (Math.random() * 2 - 1 - soft);
      data[i] = soft * (1 - i / length) ** 3;
    }
  }
  roomBuffer = buffer;
  return buffer;
}
