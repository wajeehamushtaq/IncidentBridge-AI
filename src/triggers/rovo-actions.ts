/**
 * Forge function entry points for the Rovo "Reliability Commander" actions (one export per action).
 * Identity comes only from the platform invocation context, never from action inputs (rovo:action guidance).
 */
import { AGENT_ACTIONS, runAgentAction, type AgentActionKey } from '../agents/actions';
import { createAppServices } from '../integrations/forge/composition';
import { log } from '../integrations/forge/log';

type Ctx = { accountId?: string; principal?: { accountId?: string } } | undefined;

/** The platform passes the caller in the invocation context; payload.context is also set by the platform. */
function accountIdFrom(payload: Record<string, unknown> | undefined, context: Ctx): string | undefined {
  const fromPayload = (payload?.context as Ctx)?.accountId;
  return context?.accountId ?? context?.principal?.accountId ?? fromPayload;
}

/** Strips the platform context so only declared inputs reach validation. */
function inputsFrom(
  key: AgentActionKey,
  payload: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const declared = Object.keys(AGENT_ACTIONS[key].inputs);
  return Object.fromEntries(declared.filter((k) => payload && k in payload).map((k) => [k, payload?.[k]]));
}

const make =
  (key: AgentActionKey) =>
  async (payload: Record<string, unknown> | undefined, context: Ctx): Promise<unknown> => {
    const started = Date.now();
    const accountId = accountIdFrom(payload, context);
    const result = await runAgentAction(key, inputsFrom(key, payload), accountId, createAppServices());
    log('rovo action', {
      action: key,
      outcome: 'error' in (result as object) ? String((result as { error: string }).error) : 'ok',
      // Shape only (never values), used to verify the platform contract on the site.
      code: `payloadKeys=${Object.keys(payload ?? {}).join(',')};contextKeys=${Object.keys(context ?? {}).join(',')}`,
      durationMs: Date.now() - started,
    });
    return result;
  };

export const getIncidentContext = make('get-incident-context');
export const getRankedEvidence = make('get-ranked-evidence');
export const findSimilarIncidents = make('find-similar-incidents');
export const getTeamBlockers = make('get-team-blockers');
export const getMitigationAndRecovery = make('get-mitigation-and-recovery');
export const getIncidentTimeline = make('get-incident-timeline');
export const getReleaseRisk = make('get-release-risk');
export const getOutstandingPrevention = make('get-outstanding-prevention');
export const explainRootCause = make('explain-root-cause');
export const generateResponsePlan = make('generate-response-plan');
export const explainReleaseGate = make('explain-release-gate');
export const summarizePostmortem = make('summarize-postmortem');
