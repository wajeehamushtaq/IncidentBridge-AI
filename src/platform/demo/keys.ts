/** KVS keys shared by the demo service and the incident service (demo mode only). */
/** Marks an incident as created by an in-app simulated scenario run. Written only by DemoService.runScenario. */
export const DEMO_INCIDENT_KEY = (incidentId: string) => `demo:incident:${incidentId}`;
/** The incidents of the latest run of a scenario (duplicate-run guard). */
export const DEMO_RUN_KEY = (scenario: string) => `demo:run:${scenario}`;
