import Button from '@atlaskit/button/new';
import { rovo } from '@forge/bridge';
import { useEffect, useState } from 'react';
import { muted, row } from '../styles';

/** Must match the rovo:agent module in manifest.yml. */
const AGENT = {
  type: 'forge',
  agentKey: 'reliability-commander',
  agentName: 'Reliability Commander',
} as const;

/**
 * Opens the Rovo Reliability Commander in the Rovo chat side panel with a prepared question.
 * Only ids go into the prompt, never user-entered text (titles etc. could carry injected instructions).
 * Hidden when Rovo is not enabled on the site.
 */
export function AskCommander({ prompt, label }: { prompt: string; label: string }) {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    rovo
      .isEnabled()
      .then((on) => live && setEnabled(on))
      .catch(() => live && setEnabled(false));
    return () => {
      live = false;
    };
  }, []);
  if (!enabled) return null;
  return (
    <div style={row}>
      <Button
        appearance="discovery"
        onClick={() => {
          setFailed(false);
          rovo.open({ ...AGENT, prompt }).catch(() => setFailed(true));
        }}
      >
        {label}
      </Button>
      <span style={muted}>AI advice only. It cannot approve or change anything.</span>
      {failed && <span role="alert">Rovo chat could not be opened.</span>}
    </div>
  );
}
