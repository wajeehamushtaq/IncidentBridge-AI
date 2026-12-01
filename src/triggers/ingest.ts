/** Forge web trigger for signed ingestion. All logic lives in platform/ingestion/handler.ts (tested). */
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { createAppServices } from '../integrations/forge/composition';
import { log } from '../integrations/forge/log';
import { handleIngest } from '../platform/ingestion/handler';

export async function handler(request: WebTriggerRequest): Promise<WebTriggerResponse> {
  const svc = createAppServices();
  const res = await handleIngest(
    { method: request.method, headers: request.headers, body: request.body ?? '' },
    {
      secret: process.env.INGEST_HMAC_SECRET,
      kv: svc.kv,
      store: svc.store,
      clock: svc.clock,
      ids: svc.ids,
      ingest: (e) => svc.incidents.ingest(e),
      log,
    },
  );
  return {
    statusCode: res.statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(res.body),
  };
}
