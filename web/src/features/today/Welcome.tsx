import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { Card } from '../../ui/cards';

// The personal welcome: greeted by name, what is new since the last visit, and three suggestions from today's numbers (different on each visit).
interface Tip { key: string; kind: string; text: string; suggest: { agent: string; text: string } | null }
interface WelcomeData { name: string; greeting: string; since: string; tips: Tip[] }

export function Welcome({ businessId, onUse }: { businessId: string; onUse: (s: { agent: string; text: string }) => void }) {
  const [w, setW] = useState<WelcomeData | null>(null);
  useEffect(() => {
    if (!businessId) return;
    apiRequest<WelcomeData>('/welcome', { query: { businessId } }).then(setW).catch(() => setW(null));
  }, [businessId]);
  if (!w) return null;
  return (
    <Card title={`${w.greeting}, ${w.name}`}>
      <p className="cd-text">{w.since}</p>
      {w.tips.map((t) => (
        <div className="cd-note" key={t.key}>
          {t.text}
          {t.suggest && (
            <div>
              <small>Suggestion: {t.suggest.text}</small>{' '}
              <button type="button" className="cd-cta" onClick={() => onUse(t.suggest!)}>Use this</button>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}
