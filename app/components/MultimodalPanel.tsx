'use client';

import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ALLOWED_MEDIA_TYPES,
  MAX_BYTES,
  validateFileMeta,
} from '../../src/multimodal/limits';

interface ApiSuccess {
  ok: true;
  text: string;
  modelId: string;
  audioBase64?: string;
  audioMediaType?: string;
}

interface ApiFailure {
  ok: false;
  detail?: string;
  error?: string;
}

export function MultimodalPanel() {
  const [file, setFile] = useState<File | null>(null);
  const [question, setQuestion] = useState('Який номер документа або ключове обмеження у файлі?');
  const [withSpeech, setWithSpeech] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    setAnswer(null);
    setAudioUrl(null);
    const picked = e.target.files?.[0] ?? null;
    setFile(picked);
    if (!picked) {
      setStatusMsg(null);
      return;
    }
    const check = validateFileMeta(picked.type, picked.size);
    if (!check.ok) {
      setStatusMsg(check.detail);
    } else {
      setStatusMsg(`Готово до надсилання: ${picked.name} (${picked.type}, ${picked.size} B)`);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setStatusMsg('Оберіть зображення або PDF-файл.');
      return;
    }
    // Перевірка у браузері ДО fetch — єдиний спосіб показати дружню відмову замість 413 Vercel
    const check = validateFileMeta(file.type, file.size);
    if (!check.ok) {
      setStatusMsg(check.detail);
      return;
    }

    setBusy(true);
    setStatusMsg('Аналіз файлу...');
    setAnswer(null);
    setAudioUrl(null);

    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i] ?? 0);
      }
      const dataBase64 = btoa(binary);

      const res = await fetch('/api/multimodal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          question,
          mediaType: file.type,
          filename: file.name,
          dataBase64,
          withSpeech,
        }),
      });
      const data = (await res.json()) as ApiSuccess | ApiFailure;
      if (!res.ok || !data.ok) {
        const msg = !data.ok ? (data.detail ?? data.error ?? `HTTP ${res.status}`) : `HTTP ${res.status}`;
        setStatusMsg(`Відмова (${res.status}): ${msg}`);
        return;
      }
      setAnswer(data.text);
      setStatusMsg(`Готово (${data.modelId})`);
      if (data.audioBase64 && data.audioMediaType) {
        setAudioUrl(`data:${data.audioMediaType};base64,${data.audioBase64}`);
      }
    } catch (err) {
      setStatusMsg(`Помилка запиту: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      style={{
        width: '100%',
        maxWidth: '34rem',
        marginTop: '1.5rem',
        padding: '1.25rem',
        border: '1px solid var(--border)',
        borderRadius: '0.75rem',
        background: 'var(--panel)',
        textAlign: 'left',
      }}
    >
      <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.15rem' }}>
        Мультимодальний аналіз файлу (PDF / зображення + TTS)
      </h2>
      <p style={{ margin: '0 0 0.75rem', fontSize: '0.85rem', color: 'var(--muted)' }}>
        Дозволені типи: {ALLOWED_MEDIA_TYPES.join(', ')} · ліміт клієнта:{' '}
        {(MAX_BYTES / 1_000_000).toFixed(1)} MB (до стелі Hobby 4.5 MB).
      </p>
      <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
        <input
          type="file"
          accept={ALLOWED_MEDIA_TYPES.join(',')}
          onChange={onFileChange}
          aria-label="Файл для аналізу"
        />
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Питання щодо файлу"
          style={{ padding: '0.45rem 0.6rem', borderRadius: '0.4rem', border: '1px solid var(--border)' }}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.9rem' }}>
          <input
            type="checkbox"
            checked={withSpeech}
            onChange={(e) => setWithSpeech(e.target.checked)}
          />
          Озвучити відповідь (gemini-3.8-flash-tts)
        </label>
        <button
          type="submit"
          disabled={busy}
          style={{ padding: '0.5rem 0.9rem', borderRadius: '0.45rem', cursor: 'pointer' }}
        >
          {busy ? 'Обробка...' : 'Запитати про файл'}
        </button>
      </form>
      {statusMsg && (
        <p role="status" style={{ margin: '0.75rem 0 0', fontSize: '0.9rem' }}>
          {statusMsg}
        </p>
      )}
      {answer && (
        <div style={{ marginTop: '0.75rem', padding: '0.75rem', borderRadius: '0.5rem', border: '1px solid var(--border)' }}>
          <strong>Відповідь:</strong>
          <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>{answer}</p>
        </div>
      )}
      {audioUrl && (
        <audio controls src={audioUrl} style={{ marginTop: '0.75rem', width: '100%' }} />
      )}
    </section>
  );
}
