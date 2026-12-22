/**
 * The models that turn sound into words, run on our own server: nothing is sent anywhere. pnpm models
 * downloads them. The worker checks they are there before it starts reading videos.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

/** Archives to fetch, the files to keep from each, and what the archive must hash to. */
export const DOWNLOADS = [
  // Whisper large-v3-turbo. On the test reels, smaller ones misheard the names of restaurants.
  { url: `${RELEASES}/asr-models/sherpa-onnx-whisper-turbo.tar.bz2`, sha256: 'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22', keep: ['turbo-encoder.int8.onnx', 'turbo-decoder.int8.onnx', 'turbo-tokens.txt'] },
  // Tells talking from singing.
  { url: `${RELEASES}/audio-tagging-models/sherpa-onnx-ced-mini-audio-tagging-2024-04-19.tar.bz2`, sha256: 'bec8bfa0af2c20ec3a9e7c6dd6c92d0fb6e96d6b25370ebe7a48e7283a60a02c', keep: ['model.int8.onnx', 'class_labels_indices.csv'] },
  // Finds where someone's voice is.
  { url: `${RELEASES}/asr-models/silero_vad_v5.onnx`, sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396', keep: ['silero_vad_v5.onnx'] },
];

export const modelsFolder = (): string => process.env.SPEECH_MODELS_DIR || fileURLToPath(new URL('../../models', import.meta.url));

export const missingModels = (folder = modelsFolder()): string[] => DOWNLOADS.flatMap((d) => d.keep).filter((file) => !existsSync(join(folder, file)));
