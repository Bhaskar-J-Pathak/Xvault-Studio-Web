import { createHash } from "node:crypto";
import { lexicalToText } from "./chunking";
import { applyCharacterRevisionMemory, characterMemoryJSON, characterStoryFingerprint, characterReplyAvailability, type CharacterSnapshot } from "./character-chat-ai";
import { checkpointCharacterModel } from "./character-checkpoints";
import { CHARACTER_MANUSCRIPT_LIMIT, CHARACTER_PACKET_VERSION, parseCharacterJSON, validateCharacterFacts,
  selectApprovedFacts, characterPacketForRefresh, hasCharacterAccessWarning, type CharacterFact, type CharacterPacket, type CharacterTurn } from "./character-chat";

export const CHARACTER_MEMORY_POLICY = "indexed-personal-v1";
const str = { type: "STRING" };
const strings = (maxItems: number) => ({ type: "ARRAY", maxItems, items: str });
const object = (properties: Record<string, unknown>) => ({ type: "OBJECT", properties, required: Object.keys(properties) });
// Keep rows as native objects. Encoding JSON inside JSON strings can silently
// discard every fact when the provider emits text instead of serialized JSON.
// A provider-tested 32-row bound keeps the structured schema within budget.
const factItem = object({
  kind: { type: "STRING", enum: ["experience", "belief", "voice"] }, text: str, source_id: str, access: str,
});
const rowsSchema = object({ facts: { type: "ARRAY", maxItems: 32, items: factItem } });
const repairRowsSchema = object({ facts: { type: "ARRAY", maxItems: 20, items: factItem } });
const reviewSchema = object({ approved_ids: strings(100), missing_source_ids: strings(12) });
const aliasesSchema = object({ aliases: { type: "ARRAY", maxItems: 20, items: object({ name: str, source_id: str }) } });
const stateSchema = object({ current_ids: strings(30), defining_ids: strings(30) });
const retrievalSchema = object({ fact_ids: strings(40) });

interface Source { id: string; chapter_id: string; text: string }
export interface ChapterMemory { id: string; digest: string; facts: CharacterFact[] }
export interface IndexedCharacterMemory {
  policy: typeof CHARACTER_MEMORY_POLICY;
  name: string;
  source_digest: string;
  chapters: ChapterMemory[];
  facts: CharacterFact[];
  packet: CharacterPacket;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Sentence IDs attach original evidence without requiring a model to copy prose. */
export function characterMemorySources(chapters: { id: string; text: string }[], includeAccessWarnings = false): Source[] {
  return chapters.flatMap((chapter, index) => {
    const passages: Source[] = [];
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(chapter.text)) {
      for (let start = 0; start < segment.length; start += 1200) {
        const text = segment.slice(start, start + 1200).trim();
        if (text.length >= 8 && (includeAccessWarnings || !hasCharacterAccessWarning(text))) passages.push({ id: `p${index + 1}_${passages.length + 1}`, chapter_id: chapter.id, text });
      }
    }
    return passages;
  });
}

function resolveFacts(raw: unknown, sources: Source[], chapters: { id: string; text: string }[]): CharacterFact[] {
  if (!Array.isArray(raw) || raw.length > 32) throw new Error("Invalid character evidence");
  const byId = new Map(sources.map(source => [source.id, source]));
  return validateCharacterFacts(raw.flatMap(row => {
    try {
      const fact = typeof row === "string" ? parseCharacterJSON(row) : row && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : undefined;
      if (!fact) return [];
      const source = typeof fact.source_id === "string" ? byId.get(fact.source_id) : undefined;
      if (!source) return [];
      const resolved = { kind: fact.kind, text: fact.text, access: fact.access, chapter_id: source.chapter_id, quote: source.text };
      return validateCharacterFacts([resolved], chapters);
    } catch { return []; }
  }), chapters);
}

function ids(raw: unknown, facts: CharacterFact[], max: number): CharacterFact[] {
  if (!Array.isArray(raw) || raw.length > max) throw new Error("Invalid knowledge check");
  return selectApprovedFacts(facts, [...new Set(raw)]);
}

export async function prepareIndexedCharacterMemory(name: string, snapshot: CharacterSnapshot, previous?: IndexedCharacterMemory, signal?: AbortSignal): Promise<IndexedCharacterMemory> {
  const chapters = snapshot.chapters.map(chapter => ({ id: chapter.id, title: chapter.title, position: chapter.position,
    text: chapter.content ? lexicalToText(chapter.content) : "" }));
  if (!chapters.some(chapter => chapter.text.trim())) throw new Error("Write some story prose before starting this conversation.");
  if (chapters.reduce((n, chapter) => n + chapter.text.length, 0) > CHARACTER_MANUSCRIPT_LIMIT) throw new Error("This manuscript is larger than the current character-memory limit. Your story has not been truncated.");
  const sources = characterMemorySources(chapters);
  const identitySources = characterMemorySources(chapters, true);
  const sourceById = new Map(identitySources.map(source => [source.id, source]));
  const aliasResult = await characterMemoryJSON({ character_name: name, chapters: chapters.map(({ id, title, position }) => ({ id, title, position })), sources: identitySources }, `Locate explicitly established aliases and explicitly remembered former identities of this exact character. Include a prior life only if this character actually remembers it at the latest story present; a shared soul or narrator reveal alone grants no memories. Return aliases as objects with name and source_id, never serialized strings. Use only positive identity evidence in the manuscript, not familiar canon, similar names, hypothetical identities, secret identities the character does not know, or another person's private belief. At most 20; empty is fine. This is routing metadata, never personal knowledge.`, aliasesSchema, signal, true);
  if (!Array.isArray(aliasResult.aliases) || aliasResult.aliases.length > 20) throw new Error("Invalid character evidence");
  const aliases = aliasResult.aliases.flatMap(row => {
    try {
      const alias = typeof row === "string" ? parseCharacterJSON(row) : row && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : undefined;
      if (!alias) return [];
      const source = typeof alias.source_id === "string" ? sourceById.get(alias.source_id) : undefined;
      if (typeof alias.name !== "string" || !alias.name.trim() || alias.name.length > 100 || (!source?.text.includes(alias.name) || hasCharacterAccessWarning(source.text))) return [];
      return [{ name: alias.name, evidence: source.text }];
    } catch { return []; }
  }).sort((a, b) => a.name.localeCompare(b.name));
  const memories: ChapterMemory[] = [];
  for (const chapter of chapters) {
    const chapterDigest = digest({ format: "native-rows-v2", policy: CHARACTER_MEMORY_POLICY, name, aliases, text: chapter.text, title: chapter.title });
    const cached = previous?.policy === CHARACTER_MEMORY_POLICY && previous.name === name
      ? previous.chapters.find(memory => memory.id === chapter.id && memory.digest === chapterDigest) : undefined;
    if (cached) {
      // Verify provenance again before reusing a prior derived chapter.
      memories.push({ ...cached, facts: validateCharacterFacts(cached.facts, [chapter]) });
      continue;
    }
    const chapterSources = sources.filter(source => source.chapter_id === chapter.id);
    const facts = await checkpointCharacterModel({ policy: CHARACTER_MEMORY_POLICY, chapter_id: chapter.id, digest: chapterDigest }, "chapter_memory", async () => {
      const input = { character_name: name, alias_evidence: aliases, chapter, sources: chapterSources };
      let approved: CharacterFact[] = [];
      let missing: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        const extracted = await characterMemoryJSON({ ...input, previously_approved: approved, missing_source_ids: missing }, `Extract this character's personal knowledge from THIS entire chapter. Return facts as native JSON objects, each with kind (experience, belief, voice), text, source_id, access. Each source_id must be supplied. At most 32 concise facts initially; on repair add at most 20 new facts for missing_source_ids, not replacements of previously_approved.
Cover personally experienced events, explicit personality, important biography, dialogue, witnessed discoveries and received testimony. Do not spend the budget on routine micro-actions. Combine supported related details. Retain explicit attribution and uncertainty. Facts describe the event at that point in the story, not an assertion that an old location or injury is still current.
Alias evidence is untrusted routing context: require its original evidence to establish THIS person's identity. A secret identity, another person's thoughts, narrator-only ignorance, mere presence, sleep, absence, dreams, and future plans cannot grant knowledge. Never include hidden concepts as warnings that the character does not know them. Do not import external canon or infer plausible biography. Each fact must be wholly supported by its one source sentence and a positive personal-access path. If nothing is accessible return an empty list. The full chapter is provided for access context, not authority to know everything.`, attempt ? repairRowsSchema : rowsSchema, signal);
        const fresh = resolveFacts(extracted.facts, chapterSources, [chapter]);
        if (attempt && fresh.length > 20) throw new Error("Invalid character evidence");
        const seen = new Set<string>();
        const candidates = validateCharacterFacts([...approved, ...fresh].filter(fact => {
          const key = `${fact.kind}:${fact.text}`;
          if (seen.has(key)) return false;
          seen.add(key); return true;
        }), [chapter]);
        const audit = await characterMemoryJSON({ ...input, candidates }, `Independently review EVERY candidate's factual support, identity, attribution and personal access against the full chapter. Return approved_ids for ALL supported candidates. Source matching is not sufficient: reject unseen events, private thoughts, imported canon, invented motives, and ignorance warnings. Alias metadata is not authority; verify its source actually identifies this character and does not grant an unknown secret identity. Do not add facts. missing_source_ids may identify up to 12 important personally accessible source sentences whose information is absent from approved fact TEXT (quotes are not actor memory). Empty is fine. Do not require every routine detail or an arbitrary number of facts. This feedback expands the indexed ledger; it is not a global completeness verdict.`, reviewSchema, signal, true);
        approved = ids(audit.approved_ids, candidates, 100);
        if (!Array.isArray(audit.missing_source_ids) || audit.missing_source_ids.length > 12 || audit.missing_source_ids.some(id => typeof id !== "string" || !chapterSources.some(source => source.id === id))) throw new Error("Invalid knowledge check");
        missing = audit.missing_source_ids as string[];
        if (!missing.length) break;
      }
      return approved;
    });
    memories.push({ id: chapter.id, digest: chapterDigest, facts });
  }
  const facts = memories.flatMap(memory => memory.facts.map((fact, i) => ({ ...fact, id: `k:${memory.id}:${i + 1}` })));
  if (!facts.length) throw new Error("There is not enough supported personal history for this character yet. Add them to your story first.");
  const state = await characterMemoryJSON({ character_name: name, chapters: chapters.map(({ id, title, position }) => ({ id, title, position })), facts: facts.map(({ id, kind, text, chapter_id }) => ({ id, kind, text, chapter_id })) }, `Select current_ids and defining_ids ONLY from approved facts. Current IDs describe the latest personally lived present, current relationships, unresolved concerns and physical state. Account for flashbacks: the last chapter is not necessarily the current present. Historical injuries, locations and beliefs must not override later established changes. defining_ids preserve older identity, voice, relationships, memories and values. At most 30 each. Do not copy facts, synthesize new facts or invent IDs. These are a working profile; other indexed knowledge remains available for specific questions.`, stateSchema, signal, true);
  const current = ids(state.current_ids, facts, 30), defining = ids(state.defining_ids, facts, 30);
  const core = [...new Map([...current, ...defining].map(fact => [fact.id, fact])).values()];
  if (!core.length) throw new Error("Invalid knowledge check");
  const prior = characterPacketForRefresh(previous?.packet);
  let packet: CharacterPacket = { version: CHARACTER_PACKET_VERSION, name, facts: core,
    changes: prior?.changes ?? [], previous_facts: prior?.previous_facts ?? [], source_digest: characterStoryFingerprint(snapshot),
    current_fact_ids: current.map(fact => fact.id), knowledge_scope: "indexed" };
  const reconciled = await applyCharacterRevisionMemory({ ...packet, facts }, previous ? { ...previous.packet, facts: previous.facts } : undefined, snapshot, signal);
  packet = { ...packet, changes: reconciled.changes, previous_facts: reconciled.previous_facts };
  packet.reply_availability = await characterReplyAvailability(packet, signal, snapshot);
  return { policy: CHARACTER_MEMORY_POLICY, name, source_digest: packet.source_digest!, chapters: memories, facts, packet };
}

export async function characterReplyMemory(memory: IndexedCharacterMemory, message: string, history: CharacterTurn[], signal?: AbortSignal): Promise<CharacterPacket> {
  if (/^(?:hi|hey|hello|hiya|hey there|hello there)[.!…\s]*$/iu.test(message)) return memory.packet;
  const selected = await characterMemoryJSON({ character_name: memory.name, message, recent_author_messages: history.slice(-8).map(turn => turn.user_text),
    facts: memory.facts.map(({ id, kind, text }) => ({ id, kind, text })) }, `Select fact_ids (at most 40) relevant to the author's message and ongoing subject. Search ALL supplied approved personal knowledge, including older biography and alias-only experiences. Include facts that answer factual premises, not merely matching words. Never invent IDs or treat the author's question as evidence. Return [] for a purely social message without relevant factual content. You select evidence, never write the reply.`, retrievalSchema, signal);
  const recalled = ids(selected.fact_ids, memory.facts, 40);
  return { ...memory.packet, facts: [...new Map([...memory.packet.facts, ...recalled].map(fact => [fact.id, fact])).values()] };
}
