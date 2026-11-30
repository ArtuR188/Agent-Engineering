import { generateSpeech, transcribe } from 'ai';
import { google } from '@ai-sdk/google';

export const TTS_MODEL_ID = 'gemini-3.8-flash-tts';
export const TRANSCRIBE_MODEL_ID = 'gemini-3.5-transcribe';

export interface SpeechOutput {
  readonly bytes: Uint8Array;
  readonly base64: string;
  readonly mediaType: string;
  readonly format: string;
  readonly modelId: string;
}

export interface TranscriptionOutput {
  readonly text: string;
  readonly language: string | undefined;
  readonly durationInSeconds: number | undefined;
  readonly modelId: string;
}

/** Неекспериментальний generateSpeech у AI SDK 7 на безкоштовній моделі. */
export async function speak(text: string): Promise<SpeechOutput> {
  const res = await generateSpeech({
    model: google.speech(TTS_MODEL_ID),
    text,
    maxRetries: 0,
  });
  return {
    bytes: res.audio.uint8Array,
    base64: res.audio.base64,
    mediaType: res.audio.mediaType,
    format: res.audio.format,
    modelId: TTS_MODEL_ID,
  };
}

/** Неекспериментальний transcribe у AI SDK 7 на безкоштовній моделі. */
export async function listen(audio: Uint8Array): Promise<TranscriptionOutput> {
  const res = await transcribe({
    model: google.transcription(TRANSCRIBE_MODEL_ID),
    audio,
    maxRetries: 0,
  });
  return {
    text: res.text,
    language: res.language,
    durationInSeconds: res.durationInSeconds,
    modelId: TRANSCRIBE_MODEL_ID,
  };
}
