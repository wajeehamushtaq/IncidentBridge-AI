import axe from 'axe-core';
import { expect } from 'vitest';

/** WCAG 2.1 A/AA checks that jsdom can evaluate (colour contrast needs real rendering, so it is checked manually). */
export async function expectNoA11yViolations(container: Element) {
  const result = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    rules: { 'color-contrast': { enabled: false } },
  });
  const summary = result.violations.map(
    (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
  );
  expect(summary).toEqual([]);
}
