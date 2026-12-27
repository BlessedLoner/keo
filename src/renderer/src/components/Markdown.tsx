import { memo, useMemo, useState, type ReactNode } from 'react';
import { draftSpans, draftText, parseRich, type Block, type Inline } from '@shared/rich';
import { invoke } from '../lib/api';
import { Icon } from './Icon';

/**
 * Keo's replies, laid out to be read: headings, lists, tables, quotes, code, links, and messages to
 * send in their own card. React elements only (never raw HTML), so a reply cannot bring markup or
 * scripts; links open outside Keo, in the browser or mail app.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseRich(text), [text]);
  return (
    <div className="md">
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} />
      ))}
    </div>
  );
});

function BlockView({ b }: { b: Block }) {
  switch (b.kind) {
    case 'heading':
      return (
        <h3>
          <Spans spans={b.spans} />
        </h3>
      );
    case 'para':
      return (
        <p>
          <Spans spans={b.spans} />
        </p>
      );
    case 'quote':
      return (
        <blockquote>
          <Spans spans={b.spans} />
        </blockquote>
      );
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i}>
          <Spans spans={it} />
        </li>
      ));
      const style = b.depth ? { marginLeft: b.depth * 18 } : undefined;
      return b.ordered ? (
        <ol start={b.start ?? 1} style={style}>
          {items}
        </ol>
      ) : (
        <ul style={style}>{items}</ul>
      );
    }
    case 'table':
      return <Table b={b} />;
    case 'code':
      return (
        <Card title={b.lang || 'Code'} copy={b.text}>
          <pre>
            <code>{b.text}</code>
          </pre>
        </Card>
      );
    case 'draft':
      return (
        <Card title={b.subject ? 'Email' : 'Text to copy'} copy={draftText(b)}>
          <div className="md-draft">
            {b.subject && <strong className="md-subject">{b.subject}</strong>}
            {b.text.split(/\n{2,}/).map((p, i) => (
              <p key={i}>
                <Spans spans={draftSpans(p)} />
              </p>
            ))}
          </div>
        </Card>
      );
  }
}

function Table({ b }: { b: Extract<Block, { kind: 'table' }> }) {
  return (
    <div className="md-table" tabIndex={0} role="region" aria-label="Table">
      <table>
        <thead>
          <tr>
            {b.head.map((c, i) => (
              <th key={i} scope="col">
                <Spans spans={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {b.rows.map((row, r) => (
            <tr key={r}>
              {b.head.map((_, i) => (
                <td key={i}>
                  <Spans spans={row[i] ?? []} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Something to take away (code, a message): set apart, copied whole with one click. */
function Card({ title, copy, children }: { title: string; copy: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-card">
      <div className="md-card-head">
        <span>{title}</span>
        <button
          type="button"
          className="btn sm ghost"
          onClick={() =>
            void invoke('app:copyText', { text: copy })
              .then((r) => {
                if (!r.copied) return;
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              })
              .catch(() => undefined)
          }
        >
          <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {children}
    </div>
  );
}

function Spans({ spans }: { spans: Inline[] }) {
  return (
    <>
      {spans.map((s, i) => {
        let el: ReactNode = s.text;
        if (s.code) el = <code>{el}</code>;
        if (s.bold) el = <strong>{el}</strong>;
        if (s.italic) el = <em>{el}</em>;
        if (s.link && /^(https:\/\/|mailto:)/i.test(s.link))
          el = (
            <a href={s.link} target="_blank" rel="noreferrer noopener" title={s.link}>
              {el}
            </a>
          );
        return <span key={i}>{el}</span>;
      })}
    </>
  );
}
