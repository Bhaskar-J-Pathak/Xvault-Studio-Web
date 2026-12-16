import { classifyAnalyticsError, type ServerAnalyticsProperties } from "./posthog-server";

/** Extract only bounded technical codes. Never return raw error messages or payloads. */
export function characterFailureDetails(error: unknown): ServerAnalyticsProperties {
  const message = error instanceof Error ? error.message : "";
  const providerStatus = /^Vertex generate \[[a-zA-Z0-9._-]+\] failed \(([45]\d{2})\):/.exec(message);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  // Postgres SQLSTATE and PostgREST codes contain no user content.
  const databaseCode = typeof code === "string" && /^(?:[0-9][A-Z0-9]{4}|P[0-9A-Z]{4}|PGRST\d{3})$/.test(code) ? code : undefined;
  return {
    category: databaseCode ? "database" : providerStatus ? (providerStatus[1] === "429" ? "quota" : "ai_provider") : classifyAnalyticsError(error),
    ...(providerStatus ? { provider_status: Number(providerStatus[1]) } : {}),
    ...(databaseCode ? { database_code: databaseCode } : {}),
  };
}
