/** Shared, deterministic character-chat contracts. No provider or browser dependencies. */
export const CHARACTER_TRIAL_LIMIT = 50;
export const CHARACTER_MESSAGE_LIMIT = 4000;
export const CHARACTER_MANUSCRIPT_LIMIT = 1_500_000;
// Version 3 requires separate recent/history selection and independent coverage review.
export const CHARACTER_PACKET_VERSION = 3;

export interface CharacterFact {
  id: string;
  kind: "experience" | "belief" | "voice";
  text: string;
  chapter_id: string;
  quote: string;
  access: string;
}
export interface CharacterChange {
  text: string;
  before_ids: string[];
  after_ids: string[];
}
export interface CharacterPacket {
  version: number;
  name: string;
  facts: CharacterFact[];
  changes: CharacterChange[];
  previous_facts: CharacterFact[];
  /** Exact story-input digest; formatting-only edits need no new knowledge. */
  source_digest?: string;
  current_fact_ids?: string[];
  knowledge_scope?: "indexed";
  /** Compiled from approved current-state evidence, never author chat claims. */
  reply_availability?: "available" | "unconscious" | "unknown";
}
export interface CharacterTurn {
  id: string;
  user_text: string | null;
  reply: string;
  story_revision: number;
  created_at: string;
  accepted_at?: string;
  reported?: boolean;
  initiated_by_character?: boolean;
  read_at?: string | null;
}
export interface CharacterAccess {
  paid: boolean;
  trialUsed: number;
  trialLimit: number;
  remaining: number | null;
}

export function characterTrialLimit(value?: string): number {
  if (!value || !/^\d+$/.test(value)) return CHARACTER_TRIAL_LIMIT;
  return Math.min(500, Math.max(0, Number(value)));
}

export function hasCharacterSubscription(profile: {
  plan?: string | null;
  is_lifetime?: boolean | null;
  subscription_status?: string | null;
}): boolean {
  return Boolean(profile.is_lifetime || (
    (profile.plan === "hobbyist" || profile.plan === "founder_circle") &&
    (!profile.subscription_status || profile.subscription_status === "active")
  ));
}

export function characterAccess(paid: boolean, trialUsed: number, trialLimit: number): CharacterAccess {
  return { paid, trialUsed, trialLimit, remaining: paid ? null : Math.max(0, trialLimit - trialUsed) };
}

export function parseCharacterJSON(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid character response format");
  return parsed as Record<string, unknown>;
}

/** Narrator statements about NOT receiving information are access metadata,
 * not evidence that the character knows the named people, objects, or secrets.
 * These high-precision checks supplement semantic access review. They do not
 * reject ordinary negative experiences such as an injury or an unread book. */
export function hasCharacterAccessWarning(value: string): boolean {
  const text = value.replace(/[’‘]/g, "'").replace(/\bcan't\b/gi, "can not").replace(/\bcannot\b/gi, "can not")
    .replace(/n't\b/gi, " not").replace(/\s+/g, " ");
  const epistemic = "(?:know(?:n)?|knew|learn(?:ed)?|hear(?:d)?|realiz(?:e|ed)|realis(?:e|ed)|discover(?:ed)?|underst(?:and|ood)|find out|found out|be aware|been aware|witness(?:ed)?|overhear(?:d)?)";
  const modifiers = "(?:(?:yet|ever|even|really|actually|personally|directly|fully|previously) )*";
  return [
    new RegExp(`\\b(?:did|does|do|had|has|have|could|can|would|will)(?: not|n't) ${modifiers}${epistemic}\\b`, "i"),
    /\b(?:never|without|not)\s+(?:(?:having|ever|even|personally|directly|previously|yet)\s+)*(?:knowing|known|knew|learn(?:ed|ing)?|hear(?:d|ing)?|discover(?:ed|ing)?|realiz(?:ed|ing)|realis(?:ed|ing)|understanding|overhear(?:d|ing)?|witness(?:ed|ing)?)\b/i,
    /\b(?:knows?|knew|learn(?:ed|s)?|heard)\s+(?:nothing|little|almost nothing|very little)\s+(?:about|of|regarding)\b/i,
    /\b(?:was|were|is|are)(?: not|n't| never)\s+(?:(?:ever|even|directly|personally|actually)\s+)*(?:told|informed|notified|aware|present)\b/i,
    /\b(?:not|never)\s+(?:(?:ever|even|directly|personally)\s+)*(?:been|being)\s+(?:told|informed|notified|made aware)\b/i,
    /\b(?:no one|nobody|neither)\b[^.!?;]{0,100}\b(?:told|informed|mentioned|explained|disclosed|revealed|reported|spoken|spoke|talked)\b/i,
    /\b(?:has|have|had)\s+yet\s+to\s+(?:learn|hear|discover|realize|realise|find out)\b/i,
    /\b(?:unaware|unbeknownst|unbeknown)\b|\b(?:unknown|undisclosed|unrevealed)\s+to\b|\bignorant\s+of\b/i,
    /\b(?:no|without|lacks?|lacked|lacking)\s+(?:any\s+)?(?:knowledge|awareness|information|idea|inkling|clue)\b/i,
    /\b(?:received|learned|heard|given)\s+no\s+(?:new\s+)?(?:information|news|details|word)\b/i,
    /\b(?:not|never)\s+(?:yet\s+)?receiv(?:e|ed|ing)\s+(?:any\s+)?(?:new\s+)?(?:information|news|details|word)\b/i,
    /\b(?:kept|left)\s+(?:\w+\s+){0,3}in the dark\b|\babsent from\b/i,
  ].some((pattern) => pattern.test(text));
}

/** Remove whole warning sentences, preserving exact safe source substrings.
 * A mixed paragraph must not lose all its legitimate experiences or transmit
 * its hidden concepts to the extractor. Never paraphrase or fuzzy-match prose. */
export function characterVisiblePassages(value: string): string[] {
  const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(value);
  const safe: string[] = [];
  let contiguous = "";
  for (const { segment } of sentences) {
    if (hasCharacterAccessWarning(segment)) {
      if (contiguous.trim()) safe.push(contiguous.trim());
      contiguous = "";
    } else contiguous += segment;
  }
  if (contiguous.trim()) safe.push(contiguous.trim());
  return safe;
}

/** A selector sometimes omits a sentence but incorrectly joins the rest into
 * one quote. Salvage only independently exact, ordered source sentences; never
 * accept a paraphrase, invented bridge, fuzzy match, or stitched evidence quote. */
export function characterAnchoredPassages(quote: string, source: string): string[] {
  if (source.includes(quote)) return characterVisiblePassages(quote);
  const safe: string[] = [];
  let cursor = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(quote)) {
    const sentence = segment.trim();
    const offset = source.indexOf(sentence, cursor);
    if (sentence.length < 8 || offset < 0) continue;
    cursor = offset + sentence.length;
    if (!hasCharacterAccessWarning(sentence)) safe.push(sentence);
  }
  return safe;
}

function factHasAccessWarning(fact: CharacterFact): boolean {
  return [fact.text, fact.quote, fact.access].some(hasCharacterAccessWarning);
}

/** Exact source matching deliberately fails closed; fuzzy quotations aren't evidence. */
export function validateCharacterFacts(raw: unknown, chapters: { id: string; text: string }[]): CharacterFact[] {
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Invalid character evidence");
  const sources = new Map(chapters.map((chapter) => [chapter.id, chapter.text]));
  const facts: CharacterFact[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") throw new Error("Invalid character fact");
    const { kind, text, chapter_id, quote, access } = row;
    if (!["experience", "belief", "voice"].includes(kind) || typeof text !== "string" || !text.trim() || text.length > 1200 ||
      typeof chapter_id !== "string" || typeof quote !== "string" || quote.length < 8 || quote.length > 2400 ||
      typeof access !== "string" || !access.trim() || access.length > 1200 || !sources.get(chapter_id)?.includes(quote) ||
      [text, quote, access].some(hasCharacterAccessWarning)) {
      throw new Error("Character evidence did not match the manuscript");
    }
    facts.push({ id: `f${facts.length + 1}`, kind, text, chapter_id, quote, access });
  }
  return facts;
}

export function selectApprovedFacts(facts: CharacterFact[], raw: unknown): CharacterFact[] {
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string" || !facts.some((fact) => fact.id === id))) {
    throw new Error("Invalid knowledge check");
  }
  const approved = new Set(raw);
  // Model approval cannot override the deterministic access boundary.
  return facts.filter((fact) => approved.has(fact.id) && !factHasAccessWarning(fact));
}

export function validateChanges(raw: unknown, before: CharacterFact[], after: CharacterFact[]): CharacterChange[] {
  if (!Array.isArray(raw) || raw.length > 12) throw new Error("Invalid revision check");
  return raw.map((change) => {
    if (!change || typeof change !== "object" || typeof change.text !== "string" || !change.text.trim() || change.text.length > 1400 ||
      !Array.isArray(change.before_ids) || !change.before_ids.length || !Array.isArray(change.after_ids) || !change.after_ids.length ||
      !change.before_ids.every((id: unknown) => typeof id === "string" && before.some((fact) => fact.id === id)) ||
      !change.after_ids.every((id: unknown) => typeof id === "string" && after.some((fact) => fact.id === id))) {
      throw new Error("Unsupported revision memory");
    }
    return { text: change.text, before_ids: change.before_ids, after_ids: change.after_ids };
  });
}

function hasCharacterPacketShape(value: unknown): value is CharacterPacket {
  if (!value || typeof value !== "object") return false;
  const packet = value as CharacterPacket;
  const fact = (row: CharacterFact) => row && ["experience", "belief", "voice"].includes(row.kind) &&
    [row.id, row.text, row.chapter_id, row.quote, row.access].every((item) => typeof item === "string");
  return ([1, 2, CHARACTER_PACKET_VERSION].includes(packet.version)) && typeof packet.name === "string" &&
    Array.isArray(packet.facts) && packet.facts.every(fact) &&
    Array.isArray(packet.previous_facts) && packet.previous_facts.every(fact) &&
    Array.isArray(packet.changes) && packet.changes.every((change) => change && typeof change.text === "string" &&
      Array.isArray(change.before_ids) && change.before_ids.every((id) => typeof id === "string") &&
      Array.isArray(change.after_ids) && change.after_ids.every((id) => typeof id === "string"));
}

/** Legacy state may contribute clean rewrite memories during a full refresh,
 * but its old version must never qualify for a ready-cache hit. No DB mutation. */
export function characterPacketForRefresh(value: unknown): CharacterPacket | undefined {
  if (!hasCharacterPacketShape(value)) return undefined;
  return {
    ...value,
    facts: value.facts.filter((fact) => !factHasAccessWarning(fact)),
    previous_facts: value.previous_facts.filter((fact) => !factHasAccessWarning(fact)),
    changes: value.changes.filter((change) => !hasCharacterAccessWarning(change.text)),
  };
}

export function isCharacterPacket(value: unknown): value is CharacterPacket {
  return hasCharacterPacketShape(value) && value.version === CHARACTER_PACKET_VERSION &&
    !value.facts.some(factHasAccessWarning) && !value.previous_facts.some(factHasAccessWarning) &&
    !value.changes.some((change) => hasCharacterAccessWarning(change.text));
}

/** High precision checks for recurring invented scene/memory embellishments.
 * These supplement semantic review; they are not a general fact verifier. */
export function characterSpecificityIssues(reply: string, evidence: Iterable<string>): string[] {
  const corpus = [...evidence].join("\n").toLowerCase();
  const issues: string[] = [];
  const places = reply.match(/\b(?:upstairs|downstairs|attic|basement|bedroom|bathroom|balcony|cellar|rooftop|bedside|infirmary|graveyard|cemetery)\b/gi) ?? [];
  for (const place of new Set(places.map((word) => word.toLowerCase()))) {
    if (!new RegExp(`\\b${place}\\b`, "i").test(corpus)) issues.push(`Unestablished location detail: ${place}`);
  }
  const memoryDetails = reply.match(/\b(?:remember|recall)\b[^.!?]{0,240}\b(?:cold|smell|scent|perfume|blood|scream|rain|snow|heartbeat|weight of (?:him|her|the body))\b/gi) ?? [];
  for (const detail of memoryDetails) {
    const term = detail.match(/\b(cold|smell|scent|perfume|blood|scream|rain|snow|heartbeat|weight)\b/i)?.[0].toLowerCase();
    if (term && !new RegExp(`\\b${term}\\b`, "i").test(corpus)) issues.push(`Unestablished remembered sensory detail: ${term}`);
  }
  return [...new Set(issues)];
}

/** Chat is plain dialogue: render Markdown emphasis as quoted speech emphasis. */
export function formatCharacterDialogue(text: string): string {
  return text.replace(
    /(?<![\p{L}\p{N}*])(\*{1,3})([^\s*](?:[^*\r\n]*[^\s*])?)\1(?![\p{L}\p{N}*])/gu,
    (_match, _marker: string, emphasis: string) => `“${emphasis}”`,
  );
}

/** All referenced claims must use only currently permitted evidence identifiers. */
export function validateReplyDraft(raw: Record<string, unknown>, allowedIds: Set<string>): string {
  if (typeof raw.reply !== "string" || !raw.reply.trim() || raw.reply.length > 6000 || !Array.isArray(raw.claims) || raw.claims.length > 40) {
    throw new Error("Invalid character reply");
  }
  for (const claim of raw.claims) {
    if (!claim || typeof claim !== "object" || typeof claim.text !== "string" || !claim.text.trim() ||
      !Array.isArray(claim.evidence_ids) || !claim.evidence_ids.length ||
      !claim.evidence_ids.every((id: unknown) => typeof id === "string" && allowedIds.has(id))) {
      throw new Error("Character reply cited unavailable evidence");
    }
  }
  return raw.reply.trim();
}

/** Independent audit must supply exact supporting evidence, not just a yes/no. */
export function validateReplyAudit(raw: Record<string, unknown>, evidence: Map<string, string>): boolean {
  if (raw.valid !== true || raw.complete !== true || !Array.isArray(raw.issues) || raw.issues.length ||
    !Array.isArray(raw.assertions) || raw.assertions.length > 60) return false;
  return raw.assertions.every((assertion) => {
    if (!assertion || typeof assertion !== "object" || typeof assertion.text !== "string" || !assertion.text.trim() ||
      typeof assertion.evidence_id !== "string" || typeof assertion.support_quote !== "string" || assertion.support_quote.trim().length < 4) return false;
    const source = evidence.get(assertion.evidence_id);
    if (!source) return false;
    if (source.includes(assertion.support_quote)) return true;
    // The auditor sometimes abbreviates a long revision memory with ellipses.
    // Accept only when EVERY literal span exists, in order, in the SAME evidence
    // record. No fuzzy matching, substituted words, or cross-record stitching.
    const spans = assertion.support_quote.split(/\.{3}|…/).map((part: string) => part.trim()).filter(Boolean);
    if (spans.length < 2 || !spans.some((span: string) => span.length >= 12)) return false;
    let cursor = 0;
    return spans.every((span: string) => {
      const index = source.indexOf(span, cursor);
      if (index < 0) return false;
      cursor = index + span.length;
      return true;
    });
  });
}
