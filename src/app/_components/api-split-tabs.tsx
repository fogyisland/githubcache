'use client';

import { useState, type ReactElement } from 'react';

interface Props {
  baseUrl: string;
  requestLabel: string;
  responseLabel: string;
  responseJson: string;
}

type LangTab = 'curl' | 'fetch' | 'python';

export function ApiSplitTabs({
  baseUrl,
  requestLabel,
  responseLabel,
  responseJson,
}: Props): ReactElement {
  const [tab, setTab] = useState<LangTab>('curl');
  const [copied, setCopied] = useState(false);

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const endpoint = `${cleanBase}/api/v1/repos/facebook/react`;

  const snippets: Record<LangTab, string> = {
    curl: `curl ${endpoint} \\\n  -H "X-API-Key: <your-key>"`,
    fetch: `const res = await fetch('${endpoint}', {\n  headers: { 'X-API-Key': '<your-key>' }\n});\nconst data = await res.json();`,
    python: `import requests\n\nr = requests.get(\n  '${endpoint}',\n  headers={'X-API-Key': '<your-key>'}\n)\nprint(r.json())`,
  };

  const activeSnippet = snippets[tab];

  function handleCopy(): void {
    void navigator.clipboard.writeText(activeSnippet).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="ghc-api-split-grid">
      <div className="ghc-code-block">
        <div className="ghc-code-block-label flex items-center justify-between gap-2">
          <span>{requestLabel}</span>
          <div className="flex items-center gap-1">
            {(['curl', 'fetch', 'python'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                  tab === t
                    ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                    : 'text-[color:var(--color-ink-muted)] hover:text-[color:var(--color-ink)]'
                }`}
              >
                {t}
              </button>
            ))}
            <button
              type="button"
              onClick={handleCopy}
              className="ml-1 rounded border border-[color:var(--color-rule)] px-2 py-0.5 font-mono text-[11px] text-[color:var(--color-ink-muted)] transition-colors hover:text-[color:var(--color-ink)]"
            >
              {copied ? '✓' : 'Copy'}
            </button>
          </div>
        </div>
        <pre className="ghc-code-block-content">
          <code>{activeSnippet}</code>
        </pre>
      </div>
      <div className="ghc-code-block">
        <div className="ghc-code-block-label">{responseLabel}</div>
        <pre className="ghc-code-block-content">
          <code>{responseJson}</code>
        </pre>
      </div>
    </div>
  );
}
