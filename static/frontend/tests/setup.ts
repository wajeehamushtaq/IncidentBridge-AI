import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetUserNames } from '../src/components/UserName';
import { resetBridge } from './bridge-mock';

vi.mock('@forge/bridge', async () => (await import('./bridge-mock')).bridge);
afterEach(() => {
  cleanup();
  resetBridge();
  resetUserNames();
});

// jsdom lacks matchMedia (used by Atlaskit theming).
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
