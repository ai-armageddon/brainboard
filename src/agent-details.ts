import './agent-details.css';
import type { AgentChange } from './agent-types';

/** Render a review using plain text for every agent-supplied value. */
export function agentDetails(change: AgentChange) {
  const pending = change.status === 'pending';
  const details = document.createElement('div');
  details.className = 'agent-diff';
  for (const item of change.details) {
    const article = document.createElement('article');
    const heading = document.createElement('b');
    heading.textContent = item.action + ' ' + item.kind;
    heading.title = 'Item ' + item.id;
    article.append(heading);
    const text = (caption: string, value?: string) => {
      if (value === undefined) return;
      if (caption) {
        const label = document.createElement('small');
        label.textContent = caption;
        article.append(label);
      }
      const block = document.createElement('p');
      block.textContent = value || '(empty)';
      article.append(block);
    };
    const both = item.before !== undefined && item.after !== undefined;
    text(both ? 'Before' : '', item.before);
    text(both ? (pending ? 'Proposed' : 'After') : '', item.after);
    if (item.properties.length) {
      const meta = document.createElement('p');
      meta.className = 'agent-properties';
      meta.textContent = item.properties.join(' · ');
      article.append(meta);
    }
    details.append(article);
  }
  return details;
}
