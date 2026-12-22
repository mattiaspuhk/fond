/**
 * Writes down what is said in a sound file: node speechProcess.ts <wav> <models folder>. Runs as a program
 * of its own, because the models need about 3 GB, can't be interrupted, and take the whole process with
 * them when they crash.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { shorterThan, talkingIn, type Scores } from './talking.ts';

const RATE = 16_000;
/** Whisper hears 30 seconds at a time. */
const MAX_SECONDS = 28;
/** About how much the classifier judges at a time. It crashes on more than 10 seconds, and says little about less than 2. */
const WINDOW_SECONDS = 5;
const THREADS = 2;

const [wav, models] = process.argv.slice(2) as [string, string];
const model = (name: string) => join(models, name);
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
const { samples } = sherpa.readWave(wav, false) as { samples: Float32Array };

const voices: Float32Array[] = [];
const vad = new sherpa.Vad({ sampleRate: RATE, numThreads: 1, sileroVad: { model: model('silero_vad_v5.onnx'), threshold: 0.5, minSpeechDuration: 0.25, minSilenceDuration: 0.5, maxSpeechDuration: MAX_SECONDS, windowSize: 512 } }, samples.length / RATE + 1);
for (let i = 0; i + 512 <= samples.length; i += 512) vad.acceptWaveform(samples.subarray(i, i + 512));
vad.flush();
for (; !vad.isEmpty(); vad.pop()) voices.push(vad.front(false).samples as Float32Array);

let tagger: { createStream(): Stream; compute(s: Stream): { name: string; prob: number }[] } | undefined;
interface Stream { acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void }
function scores(voice: Float32Array): Scores[] {
  tagger ??= new sherpa.AudioTagging({ model: { ced: model('model.int8.onnx'), numThreads: THREADS, provider: 'cpu' }, labels: model('class_labels_indices.csv'), topK: 527 });
  const count = Math.max(1, Math.round(voice.length / (WINDOW_SECONDS * RATE)));
  return Array.from({ length: count }, (_, i) => {
    const stream = tagger!.createStream();
    stream.acceptWaveform({ samples: voice.subarray(Math.floor((i * voice.length) / count), Math.floor(((i + 1) * voice.length) / count)), sampleRate: RATE });
    const found = new Map(tagger!.compute(stream).map((t) => [t.name, t.prob]));
    return { talking: found.get('Speech') ?? 0, singing: Math.max(...['Singing', 'Song', 'Vocal music', 'Rapping', 'Choir', 'A capella'].map((name) => found.get(name) ?? 0)) };
  });
}

const spoken = voices.flatMap((voice) => talkingIn(voice, scores(voice), RATE)).flatMap((voice) => shorterThan(voice, MAX_SECONDS * RATE, RATE));
const lines: string[] = [];
if (spoken.length) {
  const whisper = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { whisper: { encoder: model('turbo-encoder.int8.onnx'), decoder: model('turbo-decoder.int8.onnx'), language: '', task: 'transcribe', tailPaddings: -1 }, tokens: model('turbo-tokens.txt'), numThreads: THREADS, provider: 'cpu' },
  });
  for (const voice of spoken) {
    const stream = whisper.createStream();
    stream.acceptWaveform({ samples: voice, sampleRate: RATE });
    whisper.decode(stream);
    lines.push((whisper.getResult(stream).text as string).trim());
  }
}
const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
process.stdout.write(JSON.stringify({ lines: lines.filter(Boolean), seconds: process.uptime(), cpuSeconds: (userCPUTime + systemCPUTime) / 1e6, memoryGb: maxRSS / 1024 ** 2 }));
