import { classifyAnalyticsError, type ServerAnalyticsProperties } from "./posthog-server";

// Exact application-owned messages only: never turn arbitrary model output into telemetry.
const validationCodes = new Map([
  ["Invalid character visibility map", "invalid_visibility_map"],
  ["Invalid character evidence", "invalid_evidence"],
  ["Invalid character fact", "invalid_fact"],
  ["Character evidence did not match the manuscript", "unanchored_evidence"],
  ["Invalid knowledge check", "invalid_knowledge_check"],
  ["Invalid character coverage check", "invalid_coverage_check"],
  ["Character memory could not be refreshed completely. Please try again; your allowance has not been used.", "incomplete_memory"],
  ["Invalid revision check", "invalid_revision_check"],
  ["Unsupported revision memory", "unsupported_revision_memory"],
  ["Invalid character response format", "invalid_response_format"],
  ["Invalid character response JSON", "invalid_response_json"],
  ["Generation reached its output limit before finishing", "output_limit"],
]);

/** Extract only bounded technical codes. Never return raw error messages or payloads. */
export function characterFailureDetails(error: unknown): ServerAnalyticsProperties {
  const message = error instanceof Error ? error.message : "";
  const validationCode = validationCodes.get(message);
  const step = error && typeof error === "object" && "character_step" in error ? error.character_step : undefined;
  const safeStep = typeof step === "string" && ["visibility", "extraction", "knowledge_audit", "revision_diff", "revision_audit", "answer_boundary", "reply_audit", "reply_draft"].includes(step) ? step : undefined;
  const coverageReason = error && typeof error === "object" && "coverage_reason" in error ? error.coverage_reason : undefined;
  const safeCoverageReason = validationCode === "invalid_coverage_check" && typeof coverageReason === "string" && [
    "invalid_flag", "invalid_chapter_list", "invalid_gap_list", "contradictory_coverage", "invalid_gap_format",
    "invalid_gap_chapter", "invalid_gap_quote", "unanchored_gap_quote", "invalid_gap_source", "invalid_gap_information", "missing_gap_feedback",
  ].includes(coverageReason) ? coverageReason : undefined;
  const providerStatus = /^Vertex generate \[[a-zA-Z0-9._-]+\] failed \(([45]\d{2})\):/.exec(message);
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  // Postgres SQLSTATE and PostgREST codes contain no user content.
  const databaseCode = typeof code === "string" && /^(?:[0-9][A-Z0-9]{4}|P[0-9A-Z]{4}|PGRST\d{3})$/.test(code) ? code : undefined;
  return {
    category: databaseCode ? "database" : providerStatus ? (providerStatus[1] === "429" ? "quota" : "ai_provider") : validationCode ? "invalid_response" : classifyAnalyticsError(error),
    ...(validationCode ? { error_code: validationCode } : {}),
    ...(safeCoverageReason ? { coverage_reason: safeCoverageReason } : {}),
    ...(safeStep ? { character_step: safeStep } : {}),
    ...(providerStatus ? { provider_status: Number(providerStatus[1]) } : {}),
    ...(databaseCode ? { database_code: databaseCode } : {}),
  };
}
