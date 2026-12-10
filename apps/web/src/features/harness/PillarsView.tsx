import React, { useState } from 'react';

export interface PillarItem {
  key: string; name: string; what: string; where: string;
  status: 'live' | 'partial' | 'not_yet';
  live: Array<{ label: string; value: string }>;
}
export interface Pillar {
  key: 'see' | 'may' | 'stops' | 'remembers'; title: string; question: string; blurb: string;
  items: PillarItem[]; tally: { live: number; partial: number; not_yet: number };
}

const ICON: Record<string, string> = { see: '👁️', may: '🧭', stops: '🛡️', remembers: '🗄️' };
const STATUS: Record<PillarItem['status'], { label: string; hint: string }> = {
  live: { label: 'Live', hint: 'Built and running' },
  partial: { label: 'Partly', hint: 'Built, with something missing' },
  not_yet: { label: 'Not yet', hint: 'Not there yet' },
};

/**
 * The harness in four questions: what TARA can see, what it may do, what stops a wrong action, and what it remembers. Pick a question to see the real parts of TARA
 * that answer it, with live numbers and an honest status on each part.
 */
export function PillarsView({ pillars }: { pillars: Pillar[] }) {
  const [active, setActive] = useState<Pillar['key']>('see');
  const cur = pillars.find((p) => p.key === active) ?? pillars[0];
  if (!cur) return null;
  return (
    <section className="hp" data-testid="harness-pillars" aria-label="What TARA is built from">
      <div className="hp-head">
        <h2>What TARA is built from</h2>
        <p>The harness is everything around an agent that is not its reasoning: what it can see, what it may do, what stops a wrong action, and what it remembers. Each part below is a real part of TARA, with its live numbers.</p>
      </div>

      <div className="hp-tabs" role="tablist" aria-label="The four parts of the harness">
        {pillars.map((p, i) => {
          const total = p.items.length || 1;
          return (
            <button key={p.key} role="tab" type="button" id={`hp-tab-${p.key}`} aria-selected={p.key === active} aria-controls="hp-panel" className={`hp-tab${p.key === active ? ' on' : ''}`} onClick={() => setActive(p.key)} data-testid={`pillar-tab-${p.key}`}>
              <span className="hp-tab-top"><span className="hp-icon" aria-hidden="true">{ICON[p.key]}</span><span className="hp-step">{i + 1}</span></span>
              <b>{p.title}</b>
              <span className="hp-q">{p.question}</span>
              <span className="hp-bar" aria-hidden="true">
                <i className="live" style={{ width: `${(p.tally.live / total) * 100}%` }} />
                <i className="partial" style={{ width: `${(p.tally.partial / total) * 100}%` }} />
                <i className="not_yet" style={{ width: `${(p.tally.not_yet / total) * 100}%` }} />
              </span>
              <span className="hp-count">{p.tally.live} live{p.tally.partial ? ` · ${p.tally.partial} partly` : ''}{p.tally.not_yet ? ` · ${p.tally.not_yet} not yet` : ''}</span>
            </button>
          );
        })}
      </div>

      <div id="hp-panel" role="tabpanel" aria-labelledby={`hp-tab-${cur.key}`} className="hp-panel" data-testid={`pillar-panel-${cur.key}`}>
        <div className="hp-panel-head">
          <h3><span aria-hidden="true">{ICON[cur.key]}</span> {cur.title}</h3>
          <p>{cur.blurb}</p>
        </div>
        <div className="hp-grid">
          {cur.items.map((it) => (
            <article key={it.key} className={`hp-card ${it.status}`} data-testid={`pillar-item-${it.key}`}>
              <div className="hp-card-top">
                <span className={`hp-status ${it.status}`} title={STATUS[it.status].hint}>{STATUS[it.status].label}</span>
              </div>
              <h4>{it.name}</h4>
              <p className="hp-what">{it.what}</p>
              {it.live.length > 0 && (
                <dl className="hp-live">
                  {it.live.map((l) => (<div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>))}
                </dl>
              )}
              <div className="hp-where"><span aria-hidden="true">📍</span> {it.where}</div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
