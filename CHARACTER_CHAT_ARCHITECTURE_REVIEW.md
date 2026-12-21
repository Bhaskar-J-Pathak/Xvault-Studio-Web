# Character chat architecture review

Review date: December 21, 2026. Scope: repository implementation, release contents, and failures reproduced during this conversation. This is a design proposal, not an implemented migration or a production reliability certification. The reviewed implementation includes the recent fixes, with latest observed commit `55287b5`; this review does not change runtime behavior or verify deployment of that commit.

## Assessment

The main problem is coupling. A user message can become a full-manuscript memory build, several model reviews, revision comparison, dialogue generation, dialogue review, database commit, and HTTP delivery. One failure can invalidate all that work. The recent fixes improve particular validation failures but do not remove this structure.

The other major problem is the memory representation. A bounded summary of up to 100 facts is being used both as working conversational context and as the character's searchable knowledge. A model's global coverage judgment then decides whether any reply can be delivered. As a story grows, these requirements work against each other.

The earlier successful local model runs established that individual paths could succeed. They did not establish a dependable release process or repeated end-to-end reliability.

## Findings grounded in the code

| Priority | Finding | Consequence | Evidence |
| --- | --- | --- | --- |
| P0 | Memory preparation and reply generation share a 150-second request deadline. | An ordinary greeting can depend on rebuilding the entire story. Preparation consumes the time needed for the reply and commit. | `src/app/api/studio/characters/[characterId]/chat/route.ts`, `work()` and its deadline. |
| P0 | Prepared memory is saved by the same transaction that accepts a reply. | A failed reply, revision check, or expired lease can discard an otherwise successful memory build. The next send starts preparation again. | `finish_character_turn` in migration 0050; packet upsert follows reply acceptance. |
| P0 | The request has recovery GETs and `after(operation)`, but no persisted stage jobs or stage results. | A lost browser connection can recover a saved reply, but a process failure cannot resume extraction or review from a durable checkpoint. | Chat route and `src/lib/character-chat-transport.ts`. |
| P0 | Global memory coverage is an additional model decision, with bounded retries. | A schema-valid, grounded set of facts can still result in no chat. Review feedback itself has caused production validation failures. | `prepareCharacterPacket` in `src/lib/character-chat-ai.ts`; earlier PostHog failures and live reproductions. |
| P0 | Core chat test scripts and migrations 0049/0050 are currently untracked. No `.github` directory is present in this checkout. | Ordinary commits do not include those files. Local passing tests are not evidence of a reproducible release gate. Deployment checks configured outside this checkout were not inspected. | `git status --short` and `git ls-files`. |
| P1 | A changed story normally requires a full packet rebuild. | One small edit can cause long preparation and repeated full-story model input. | Cache selection in the chat route; full chapter input in preparation. |
| P1 | Project revision changes include chapter edits, ordering, titles, and entity name/type changes. | Invalidation is broad. Finish-time checks can also reject a reply after the author continues editing, including changes the prose fingerprint could otherwise tolerate. | Revision triggers in migration 0049; finish-time revision equality in 0050. |
| P1 | The actor receives a bounded list of approved fact texts, not an independently searchable evidence store. | An absent packet fact can be mistaken for an unwritten story fact. A summary cannot provide exhaustive novel-length recall. | `CharacterPacket`, `permittedContext`, and the answer-boundary call. |
| P1 | Fact text carries most temporal meaning. | Past injuries, current injuries, beliefs, testimony, and retroactive changes depend heavily on model interpretation rather than explicit state records. | `CharacterFact` and the revision comparison prompts. |
| P1 | Optional outreach can run the same expensive memory preparation. | It can spend model work on preparation that an explicit send then supersedes. Existing lease fencing protects publication but does not undo model cost. | Outreach route and `begin_character_turn` in migration 0050. |
| P1 | Most automated tests mock models; API tests also mock database RPCs. | They validate important control flow, but do not establish real provider compatibility, deployed database compatibility, or browser-to-database success. | `scripts/test-character-conversations.cjs` and `scripts/test-character-conversations-api.cjs`. |

The last successful diagnostic rebuilt Arthur's memory with 73 approved facts across four chapters and produced two independently verified replies. The memory build took about 106 seconds; the replies took about 7 and 24 seconds. These are individual observations, not latency percentiles or an availability measurement.

## Preserve the parts that already provide useful guarantees

- Ownership checks and owner-scoped request recovery.
- An immutable manuscript snapshot with a revision number.
- Stable request IDs, lease fencing, and transactional reply acceptance/allowance charging.
- Exact server-resolved evidence and independent personal-access review.
- Exclusion of raw manuscript passages from the dialogue actor.
- Separation of author testimony, story facts, and actual conversation history.
- Rechecking the story revision before publishing a reply.
- Character initiative only after an actual author exchange, with user preferences and cooldowns.

Source matching establishes evidence integrity. Whether a passage establishes this character's knowledge remains a semantic judgment; the architecture and evaluations must account for that uncertainty.

## Proposed flow

```mermaid
flowchart TD
    Save[Save story revision] --> Schedule[Durably record memory work]
    Schedule --> Worker[Worker resumes checkpointed stages]
    Worker --> Evidence[Verify evidence and personal access]
    Evidence --> Publish[Publish revision-specific ready memory]

    Send[Persist author message and request ID] --> Ready{Latest required revision ready?}
    Ready -->|No| Wait[Wait on the persisted memory job]
    Wait --> Ready
    Ready -->|Yes| Context[Resolve current state and relevant personal knowledge]
    Publish --> Context
    Context --> Draft[Generate character reply]
    Draft --> Check[Independently verify reply]
    Check --> Commit[Check revision and transactionally accept once]
    Commit --> Read[Client retrieves persisted result]
```

This does not let the writer choose a past or future character. Every new send targets the latest saved story. Background preparation reduces the chance that a send has to wait, without silently substituting old character state.

### 1. Make work resumable and independent of the connection

Persist a message request quickly and return its request ID. Workers perform memory and reply work independently of an open browser request. Polling or an event stream reports persisted progress and results; neither is the execution engine.

Give memory builds their own job and reservation, separate from the short transaction that charges an accepted chat turn. Persist completed stage outputs with their exact input revision and policy versions. A failed reviewer retries that stage; a failed reply does not erase approved memory.

Use durable job records and a separate worker execution environment. A job table alone is not a running worker. Provider selection and deployment limits require a separate infrastructure check before implementation; no new hosting service is assumed here.

Workers may execute a step more than once after a crash. The guarantees should be idempotent publication and allowance charging, not a promise that an external model call can never be repeated.

### 2. Separate stored knowledge from conversational context

Keep a small current-state profile for voice, important relationships, current physical/emotional circumstances, and unresolved concerns. Store broader approved personal knowledge in an indexed ledger with stable evidence references.

The ledger should retain character identity, original revision/source reference, fact or belief, attribution, personal-access basis, and temporal applicability. Rewrite awareness belongs in a separate verified change history. Author conversation memory remains separate from manuscript truth.

At reply time, retrieve only knowledge this character is allowed to have, then assemble a bounded context. Do not retrieve arbitrary manuscript paragraphs into the actor: an accurate paragraph can still contain someone else's secret.

Distinguish:

- Supported knowledge.
- Information confirmed absent from the appropriately reviewed source.
- Information not yet processed, not found by retrieval, or ambiguous.

A failed search or an omitted summary fact is not evidence that the writer never established something. An answer like "You never gave me a mother" needs more support than an empty retrieval result.

### 3. Move completeness work out of the message deadline

Track which chapter/source revisions have been processed, which facts passed personal-access review, and which coverage gaps remain. Persist and repair these results in the memory worker.

An explicit processing manifest makes progress and missing work recoverable. It does not prove semantic completeness. Keep semantic coverage evaluations and critical-current-state checks, but stop rebuilding the whole novel inside a greeting because a model has requested another memory detail.

The ready state must satisfy a defined current-revision contract. If required current-state processing has not completed, hold the message and show a small application-level sync status. Do not pretend the character is typing while performing a long memory migration, and do not make the character speak about that infrastructure.

### 4. Rebuild only what changed, with dependency checks

Hash canonical chapter prose and retain provenance for derived knowledge. Process changed chapters and reconcile affected current state and relationships. Do not determine relevance from character-name matching alone: aliases, pronouns, testimony, and flashbacks matter.

Earlier-chapter rewrites can invalidate later deductions. Keep a conservative full-rebuild path until incremental invalidation has been evaluated against full builds. Debounce ordinary editing and coalesce superseded jobs, rather than starting new full-story work after each autosave.

Each job reads an immutable snapshot. A completed old build may be retained for diagnosis, but cannot replace the ready pointer for a newer required revision. Recheck freshness at reply acceptance. If the author edits mid-reply, allow a bounded automatic restart against the latest revision, then give a clear status instead of an endless retry.

Do not interpret a change in extraction policy as an author rewriting a character's life. Revision awareness needs manuscript evidence on both sides.

### 5. Keep conversational behavior independently changeable

Separate memory format, access-policy version, extraction implementation, and dialogue prompt version. A tone adjustment should not force an evidence rebuild. A safety-policy change can require revalidation, with scheduled preparation rather than an accidental rebuild on every user's next hello.

Keep independent reply verification. Start by moving expensive preparation off the send path; do not remove checks to claim faster replies. Any later reduction in per-reply model calls needs separate quality and latency measurements.

Outreach should use the same ready-memory service and lower-priority work. Skip or defer an opening while memory is unavailable. Explicit author messages take priority. Superseded outreach should stop before further expensive stages when possible, with fencing still preventing an obsolete result from publishing.

## Proposed persistence boundaries

These are logical records, not an approved SQL migration.

| Record | Purpose |
| --- | --- |
| Memory build | Character, immutable story revision, policy versions, stage status, retries, lease/fencing token, safe failure reason. |
| Source index | Original source identity, canonical chapter revision, exact text/offsets and stable IDs; private verifier input. |
| Knowledge ledger | Approved character-specific facts/beliefs and evidence/access provenance. |
| Current state snapshot | Small verified present-state profile, linked to its source manifest and revision. |
| Revision awareness | Verified experienced-before/rewritten-after changes, independent of ordinary progression. |
| Message job | Author message, request ID, target revision, pinned ready-memory build, generation/review status. |
| Accepted turn | The single persisted user-visible result and allowance transaction. |

Memory readiness and chat allowance must not share one long-lived account-wide lock. Entitlement still needs to be checked at admission and at acceptance. All reads and worker writes remain owner-scoped.

## Release and evaluation changes

1. Version the existing test scripts, fixtures, and migrations in Git. Check the installed database contract before enabling code that needs it. Inspect deployment configuration outside this checkout before assuming CI is absent globally.
2. Add a required release check: deterministic tests, TypeScript/lint, provider response-contract tests, and integration tests against an isolated database. Unit mocks remain useful but are not the whole gate.
3. Maintain original synthetic fixtures for missing biography, private scenes, aliases, flashbacks, current injury, later chapters, contradictory testimony, and retroactive rewrites. Include ordinary conversation, invited teasing, and serious stop requests. Do not use customer manuscripts as test fixtures without the necessary authorization.
4. Run repeated real-provider evaluations on representative story sizes with the production model/configuration. Measure distributions and failure counts. One successful Arthur run is a smoke test, not a reliability claim.
5. Test worker interruption, duplicate delivery, disconnect/reload, deployment while work is running, simultaneous tabs, changes during generation, provider failures, and migration/version compatibility. Verify that completed preparation survives a failed reply and that one request cannot publish or charge twice.
6. Exercise the deployed browser/API/database path in staging, including reply persistence and recovery; the diagnostic calls to library functions did not cover that complete path.
7. Add a rollout flag and small canary, with a compatible rollback. A rollback must not revive memory rejected by the current access policy.

Record privacy-safe success and failure events, not failures alone: request/build IDs, stage duration, cache reuse, processed counts, retries, code release, policy/prompt/model versions, token usage when available, and terminal outcome. Do not put manuscript, user messages, source quotations, or model bodies in PostHog. Alert thresholds should be set from a measured baseline; this review does not invent an availability rate.

## Implementation order

1. Establish reproducible release contents, end-to-end staging checks, and success/failure visibility.
2. Move the existing verified preparation pipeline into durable jobs, save approved memory independently, and make message processing recoverable. Keep existing semantic behavior for this step.
3. Introduce chapter-level provenance and incremental preparation in shadow evaluation against complete builds. Keep a conservative rebuild path.
4. Introduce the personal-knowledge ledger and scoped retrieval, with explicit absence/uncertainty behavior and current-state validation.
5. Tune dialogue latency and outreach scheduling after measuring the new system.

The first architectural change should be separation of preparation from sending, not a simultaneous rewrite of memory extraction, character voice, transport, and billing. That provides a smaller migration to evaluate and a clearer rollback boundary.

## What this review has not done

No runtime changes, database changes, deployment, worker provisioning, or new model calls were performed for this review. The recent runtime fixes are present in commit `55287b5`. External deployment gates, hosting-plan limits, production queue availability, and worker costs have not been verified. The design above is a basis for an implementation discussion, not a guarantee of zero hallucinations or zero service failures.
