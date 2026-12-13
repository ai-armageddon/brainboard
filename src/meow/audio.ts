// Original room tunes. Each bar has a bass note, chord and two passes of an
// eighth-note melody. Notes use MIDI pitch numbers, and zero is a rest.
type Bar = [number, number[], number[], number[]];
interface Song {
  title: string;
  bpm: number;
  beats: number;
  swing: number;
  bars: Bar[];
}

const scores: Song[] = [
  {
    title: 'Biscuit Beats', bpm: 84, beats: 4, swing: .08,
    bars: [
      [46, [57, 62, 65, 72], [0, 74, 72, 0, 69, 0, 65, 0], [77, 0, 76, 74, 72, 0, 0, 69]],
      [45, [55, 60, 64, 67], [67, 69, 0, 72, 0, 0, 0, 0], [0, 72, 0, 76, 0, 0, 72, 0]],
      [43, [53, 58, 62, 69], [0, 74, 72, 0, 70, 0, 69, 0], [70, 0, 0, 69, 65, 0, 62, 0]],
      [36, [52, 58, 62, 69], [67, 64, 0, 0, 0, 67, 69, 0], [64, 0, 0, 67, 69, 0, 70, 0]],
      [41, [52, 57, 60, 67], [0, 72, 0, 76, 0, 74, 72, 0], [69, 0, 0, 72, 76, 77, 0, 0]],
      [38, [53, 57, 60, 64], [69, 0, 0, 65, 0, 0, 0, 0], [0, 76, 0, 74, 0, 0, 69, 0]],
      [43, [53, 58, 62, 69], [0, 65, 69, 70, 0, 74, 0, 0], [70, 0, 74, 0, 77, 0, 81, 0]],
      [36, [52, 58, 62, 67], [72, 0, 0, 67, 0, 0, 69, 72], [79, 0, 0, 76, 0, 72, 0, 0]],
    ],
  },
  {
    title: 'Zoomies', bpm: 124, beats: 4, swing: 0,
    bars: [
      [41, [57, 60, 64], [69, 72, 0, 69, 0, 72, 77, 0], [81, 0, 77, 76, 0, 72, 77, 0]],
      [43, [55, 59, 62], [0, 79, 0, 74, 0, 71, 0, 67], [79, 0, 74, 0, 71, 0, 74, 0]],
      [45, [57, 60, 64], [69, 72, 0, 69, 0, 72, 76, 0], [76, 0, 72, 69, 0, 72, 76, 0]],
      [40, [55, 59, 64], [0, 71, 0, 67, 0, 0, 0, 0], [79, 0, 76, 0, 0, 71, 72, 76]],
      [41, [57, 60, 64], [69, 72, 0, 69, 0, 72, 77, 0], [81, 0, 77, 76, 0, 72, 77, 0]],
      [43, [55, 59, 62], [0, 79, 0, 74, 0, 71, 0, 74], [79, 0, 74, 0, 71, 0, 74, 0]],
      [38, [57, 62, 65], [77, 0, 76, 74, 0, 72, 0, 69], [77, 76, 74, 0, 69, 0, 74, 0]],
      [40, [56, 59, 64], [0, 71, 0, 76, 0, 0, 74, 71], [76, 0, 0, 71, 68, 0, 0, 0]],
    ],
  },
  {
    title: 'Moonlit Paws', bpm: 96, beats: 3, swing: .12,
    bars: [
      [38, [54, 57, 61], [78, 0, 76, 0, 74, 0], [81, 0, 0, 78, 76, 74]],
      [35, [54, 57, 62], [73, 74, 0, 0, 0, 0], [73, 0, 74, 0, 78, 0]],
      [40, [55, 59, 62], [79, 0, 78, 0, 76, 0], [83, 0, 0, 79, 78, 76]],
      [33, [55, 59, 61], [73, 0, 0, 0, 0, 69], [73, 0, 0, 0, 0, 76]],
      [42, [57, 61, 64], [73, 0, 0, 76, 78, 0], [81, 0, 80, 0, 78, 0]],
      [35, [57, 62, 66], [81, 0, 0, 0, 78, 0], [76, 0, 0, 74, 0, 0]],
      [40, [55, 59, 62], [79, 0, 0, 76, 71, 0], [71, 0, 76, 0, 79, 0]],
      [33, [55, 59, 61], [73, 0, 0, 0, 69, 0], [81, 0, 0, 0, 0, 76]],
    ],
  },
];
export const SONGS: readonly string[] = scores.map(s => s.title);

const hz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

function note(out: AudioNode, at: number, frequency: number, duration: number, level: number,
  wave: OscillatorType | PeriodicWave = 'sine', attack = .008) {
  const ctx = out.context;
  const osc = ctx.createOscillator();
  if (wave instanceof PeriodicWave) osc.setPeriodicWave(wave);
  else osc.type = wave;
  osc.frequency.setValueAtTime(frequency, at);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(level, at + attack);
  env.gain.exponentialRampToValueAtTime(.0001, at + duration);
  osc.connect(env).connect(out);
  osc.start(at);
  osc.stop(at + duration);
  return osc.frequency;
}

// Render once per track, so drawing stalls and background-tab timers can't skip beats.
// An extra pickup bar gives the last notes a tail that repeats across the loop point.
async function renderTrack(index: number) {
  const song = scores[index];
  const beat = 60 / song.bpm;
  const bar = song.beats * beat;
  const length = song.bars.length * 2;
  const rate = 24000;
  const ctx = new OfflineAudioContext(2, Math.ceil((length + 1) * bar * rate), rate);
  const disco = index === 1, waltz = index === 2;
  const bus = (pan: number) => {
    const node = ctx.createStereoPanner();
    node.pan.value = pan;
    node.connect(ctx.destination);
    return node;
  };
  const left = bus(-.28), right = bus(.28), center = ctx.destination;
  const wave = (...partials: number[]) =>
    ctx.createPeriodicWave(new Float32Array(partials.length + 1), new Float32Array([0, ...partials]));
  const keys = disco ? wave(1, .4, .15, .23) : wave(1, .22, .06, .09);
  const lead = disco ? wave(1, .16, .29, 0, .13) : waltz ? wave(1, .05, 0, .25) : wave(1, .08, .13);
  const bass = disco ? wave(1, .4, .23) : wave(1, .29, .08);
  const noise = ctx.createBuffer(1, rate / 4, rate);
  const samples = noise.getChannelData(0);
  let seed = 71;
  for (let i = 0; i < samples.length; i++) {
    seed = seed * 16807 % 2147483647;
    samples[i] = seed / 1073741824 - 1;
  }
  function percussion(t: number, snare: boolean) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = snare ? 'bandpass' : 'highpass';
    filter.frequency.value = snare ? 1850 : 6800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(snare ? .17 : .06, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + (snare ? .21 : .09));
    src.connect(filter).connect(g).connect(snare ? center : right);
    src.start(t);
  }

  for (let i = 0; i <= length; i++) {
    const n = (i - 1 + length) % length;
    const [root, chord, a, b] = song.bars[n % song.bars.length];
    const start = i * bar;
    const time = (step: number) => start + (step / 2 + (step % 2) * song.swing) * beat;
    const line = n < song.bars.length ? a : b;
    line.forEach((pitch, j) => {
      if (!pitch) return;
      const t = time(j);
      const duration = disco ? .39 : waltz ? 1.3 : .95;
      note(center, t, hz(pitch), duration, .12, lead, waltz ? .022 : .009);
      note(right, t + beat * .75, hz(pitch), duration * .72, .026, lead);
    });
    for (const step of disco ? [1, 3, 5, 7] : waltz ? [2, 4] : [0, 5]) {
      chord.forEach((pitch, j) => {
        const t = time(step) + j * (disco ? .004 : .02);
        note(j % 2 ? right : left, t, hz(pitch), disco ? .32 : waltz ? .94 : 1.65, .056, keys);
      });
    }
    for (const step of disco ? [0, 2, 3, 4, 6, 7] : waltz ? [0, 4] : [0, 3, 6]) {
      const pitch = root + (disco ? (step % 2) * 12 : step === 0 ? 0 : step === 3 ? 12 : 7);
      note(center, time(step), hz(pitch), disco ? .44 : step ? .8 : 1.65, .18, bass);
    }
    if (!waltz) {
      for (const j of disco ? [0, 2, 4, 6] : [0, 3, 5]) {
        const t = time(j);
        note(center, t, 164, .34, .32, 'sine', .002).exponentialRampToValueAtTime(46, t + .078);
      }
      for (const j of [2, 6]) percussion(time(j), true);
      for (const j of [1, 3, 5, 7]) percussion(time(j), false);
    }
  }
  return { buffer: await ctx.startRendering(), bar, duration: length * bar };
}

type Effect = 'meow' | 'pop' | 'win' | 'draw' | 'join' | 'catch';

export function makeAudio() {
  let ctx: AudioContext | undefined;
  let music: GainNode | undefined;
  let level = .55;
  let disposed = false;
  const tracks = new Map<number, ReturnType<typeof renderTrack>>();
  const lastEffect = new Map<Effect, number>();
  let current: { index: number; start: number; source?: AudioBufferSourceNode; fade?: GainNode } | undefined;

  async function unlock() {
    if (disposed || typeof AudioContext === 'undefined') return;
    if (!ctx) {
      ctx = new AudioContext();
      music = ctx.createGain();
      music.gain.value = level;
      music.connect(ctx.destination);
    }
    if (ctx.state !== 'running') await ctx.resume();
  }

  function stop() {
    if (ctx && current?.source && current.fade) {
      const t = ctx.currentTime;
      current.fade.gain.cancelScheduledValues(t);
      current.fade.gain.setTargetAtTime(0, t, .017);
      current.source.stop(t + .10);
    }
    current = undefined;
  }

  function play(index: number, elapsedSeconds: number) {
    if (!ctx || !music || !scores[index] || !Number.isFinite(elapsedSeconds)) return;
    const start = ctx.currentTime - Math.max(0, elapsedSeconds);
    if (current?.index === index && Math.abs(start - current.start) < .25) return;
    stop();
    const target = current = { index, start };
    if (!tracks.has(index)) tracks.set(index, renderTrack(index));
    void tracks.get(index)!.then(({ buffer, bar, duration }) => {
      if (!ctx || !music || current !== target) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loopStart = bar;
      source.loopEnd = bar + duration;
      source.loop = true;
      const fade = ctx.createGain();
      fade.gain.setValueAtTime(0, ctx.currentTime);
      fade.gain.linearRampToValueAtTime(1, ctx.currentTime + .08);
      source.connect(fade).connect(music);
      source.start(0, bar + (ctx.currentTime - start) % duration);
      current.source = source;
      current.fade = fade;
    }).catch(() => {
      tracks.delete(index);
      if (current === target) current = undefined;
    });
  }

  function volume(value: number) {
    if (!Number.isFinite(value)) return;
    level = Math.max(0, Math.min(1, value));
    if (ctx && music) music.gain.setTargetAtTime(level, ctx.currentTime, .015);
  }

  function effect(sound: Effect) {
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    if (t - (lastEffect.get(sound) ?? -1) < (sound === 'win' ? .7 : sound === 'meow' ? .25 : .08)) return;
    lastEffect.set(sound, t);
    const out = ctx.destination;
    if (sound === 'meow') {
      const pitch = 390 + Math.random() * 105;
      const sweep = note(out, t, pitch, .54, .165, 'triangle', .13);
      sweep.exponentialRampToValueAtTime(pitch * 1.72, t + .115);
      sweep.exponentialRampToValueAtTime(pitch * 1.43, t + .27);
      sweep.exponentialRampToValueAtTime(pitch * .82, t + .51);
    } else if (sound === 'pop' || sound === 'draw') {
      const f = sound === 'pop' ? 420 : 620;
      note(out, t, f, .105, sound === 'pop' ? .15 : .055).exponentialRampToValueAtTime(f * 2.1, t + .065);
    } else {
      const tones = sound === 'win' ? [72, 76, 79, 84, 88] : sound === 'join' ? [64, 71, 76] : [79, 86];
      tones.forEach((pitch, i) => note(out, t + i * .071, hz(pitch), .36, .125));
    }
  }

  function dispose() {
    disposed = true;
    stop();
    tracks.clear();
    if (ctx) void ctx.close().catch(() => {});
    ctx = music = undefined;
  }

  return { unlock, play, stop, volume, effect, dispose };
}
