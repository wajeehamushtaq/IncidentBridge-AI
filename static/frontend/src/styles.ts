import type { CSSProperties } from 'react';

/** Small set of layout styles built on Atlassian design tokens (with fallbacks). */
export const card: CSSProperties = {
  border: '1px solid var(--ds-border, #DFE1E6)',
  borderRadius: 8,
  padding: 16,
  background: 'var(--ds-surface, #FFFFFF)',
};
export const table: CSSProperties = { width: '100%', borderCollapse: 'collapse' };
export const th: CSSProperties = {
  textAlign: 'left',
  padding: '8px 8px',
  borderBottom: '2px solid var(--ds-border, #DFE1E6)',
  fontWeight: 600,
  color: 'var(--ds-text-subtle, #44546F)',
};
export const td: CSSProperties = {
  padding: '8px 8px',
  borderBottom: '1px solid var(--ds-border, #DFE1E6)',
  verticalAlign: 'top',
};
export const muted: CSSProperties = { color: 'var(--ds-text-subtlest, #626F86)', fontSize: 12 };
export const row: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };
export const grid2: CSSProperties = {
  display: 'grid',
  gap: 16,
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
};
export const select: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 4,
  border: '2px solid var(--ds-border-input, #8590A2)',
  background: 'var(--ds-background-input, #FFFFFF)',
  color: 'var(--ds-text, #172B4D)',
  minHeight: 36,
};
export const linkButton: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: 'var(--ds-link, #0C66E4)',
  cursor: 'pointer',
  textAlign: 'left',
  font: 'inherit',
};
