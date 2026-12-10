import React, { useRef, useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { TextAreaField } from '../entities/components/FormField';
import { ApiRequestError } from '../entities/api/http';
import { draftJob } from './api/jobs';
import type { ApiFieldError } from '../entities/types';
import type { JobInput } from './types';

// The Web Speech API has no official TS lib types; feature-detected at
// runtime, so `any` here is the transcription boundary, not a type escape
// hatch for the rest of the file.
function getSpeechRecognitionCtor(): any {
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * "Describe with AI" — speak or type what you want in plain language; an LLM
 * (whichever provider is already configured under Settings → LLM Provider)
 * turns it into a Job draft, handed up via `onDrafted` for the caller to open
 * in the normal JobForm for review — this panel never saves anything itself.
 */
export function DescribeJobPanel({
  onDrafted,
  onClose,
}: {
  onDrafted: (draft: JobInput, fieldErrors?: ApiFieldError[]) => void;
  onClose: () => void;
}) {
  const [description, setDescription] = useState('');
  const [listening, setListening] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<any>(null);

  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const voiceSupported = !!SpeechRecognitionCtor;

  const toggleListening = () => {
    if (!voiceSupported) return;
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const recognition = new SpeechRecognitionCtor();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event: any) => {
      const transcript = Array.from(event.results as any)
        .map((r: any) => r[0].transcript)
        .join(' ');
      setDescription((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const handleGenerate = async () => {
    if (!description.trim()) return;
    setGenerating(true);
    setError(null);
    try {
      const { draft, field_errors } = await draftJob(description.trim());
      onDrafted(draft, field_errors);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'provider_not_configured') {
        setError('Connect an LLM provider under Settings → LLM Provider first (or select "Offline · deterministic" for a basic no-setup draft).');
      } else {
        setError(err instanceof ApiRequestError ? err.message : 'Failed to draft a Job from that description.');
      }
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Drawer
      title="Describe with AI"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="efd-btn efd-primary" disabled={generating || !description.trim()} onClick={handleGenerate}>
            {generating ? 'Drafting…' : 'Generate draft'}
          </button>
        </>
      }
    >
      <p className="efd-hint" style={{ marginBottom: 12 }}>
        Say or type what you want, in plain language — e.g. "If a goal is inactive for more than 7 days, email the
        RM." You'll review the drafted Job before it's created.
      </p>
      {error && (
        <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginBottom: 12 }}>
          {error}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <TextAreaField
          style={{ flex: 1 }}
          rows={5}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe the Job you want…"
        />
        <button
          type="button"
          className={`efd-btn efd-sm ${listening ? 'efd-primary' : ''}`}
          disabled={!voiceSupported}
          title={voiceSupported ? (listening ? 'Stop listening' : 'Speak instead of typing') : 'Voice input not supported in this browser — type instead'}
          onClick={toggleListening}
        >
          {listening ? '⏹ Stop' : '🎤 Speak'}
        </button>
      </div>
    </Drawer>
  );
}
