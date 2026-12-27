'use client';

import { useState, type ReactNode } from 'react';

export type Competitor = {
  agent: string;
  model: string;
  time: string;
  cost: string;
  site: string;
  verdict: string;
  icon: ReactNode;
};

/** A real Agent Arena run, played the way the app plays it: names stay hidden until you choose. */
export default function BlindMatch({ prompt, competitors }: { prompt: string; competitors: Competitor[] }) {
  const [pick, setPick] = useState<number | null>(null);
  const revealed = pick !== null;

  return (
    <div className="match">
      <div className="match-bar">
        <p className="match-prompt"><span>The prompt</span>{prompt}</p>
        <p className="match-status" role="status">
          {revealed ? competitors[pick].verdict : 'Three models built these. Which one would you ship?'}
        </p>
      </div>
      <ol className="match-lanes">
        {competitors.map((c, i) => (
          <li key={c.model} className={pick === i ? 'is-pick' : revealed ? 'is-out' : undefined}>
            <button type="button" aria-pressed={pick === i} onClick={() => setPick(i)}>
              <img
                src={`/screens/match-${i + 1}.webp`}
                width={484}
                height={662}
                alt={`Entry ${i + 1}: car detailing website headlined “${c.site}”`}
              />
              <span className="match-card">
                {revealed ? (
                  <>
                    <span className="match-who">{c.icon}<span><b>{c.agent}</b> {c.model}</span></span>
                    <span className="match-score">{c.time} · about {c.cost}</span>
                  </>
                ) : (
                  <>
                    <span className="match-who"><b>Agent {i + 1}</b></span>
                    <span className="match-choose">Ship this one</span>
                  </>
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
