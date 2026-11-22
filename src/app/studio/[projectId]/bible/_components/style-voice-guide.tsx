"use client";

export const STYLE_VOICE_PROMPTS = [
  "POV and tense:",
  "Sentence rhythm and detail:",
  "Tone:",
  "Dialogue:",
  "Conflict and consequences:",
  "Avoid:",
].join("\n");

export function appendStyleVoicePrompts(notes: string): string {
  if (notes.includes(STYLE_VOICE_PROMPTS)) return notes;
  const separator = !notes || notes.endsWith("\n\n") ? "" : notes.endsWith("\n") ? "\n" : "\n\n";
  return notes + separator + STYLE_VOICE_PROMPTS;
}

export default function StyleVoiceGuide({
  onAddPrompts,
  promptsAdded,
}: {
  onAddPrompts: () => void;
  promptsAdded: boolean;
}) {
  return (
    <aside
      id="style-voice-guide"
      aria-labelledby="style-voice-guide-title"
      className="bible-style-guide"
    >
      <h3 id="style-voice-guide-title" className="bible-guide-title">
        Tell your co-author how the story should read
      </h3>
      <p className="mt-1">
        Start with a few specific choices. You don&apos;t need to fill in every category.
        &ldquo;Short sentences and dry humor&rdquo; gives more direction than &ldquo;good prose.&rdquo;
      </p>

      <ul className="bible-guide-topics">
        <li><strong>POV and tense:</strong> Who tells the story? First person or close third? Past or present?</li>
        <li><strong>Rhythm and detail:</strong> Terse or flowing sentences? Spare description or rich sensory detail?</li>
        <li><strong>Tone:</strong> Warm, unsettling, playful, bleak? What should humor do to the mood?</li>
        <li><strong>Dialogue:</strong> Direct, hesitant, formal, full of subtext? What makes it sound like your story?</li>
        <li><strong>Conflict:</strong> How should arguments, distrust, apologies and consequences play out?</li>
        <li><strong>Avoid:</strong> Name habits you don&apos;t want, such as stock phrases or jokes that dissolve tension.</li>
      </ul>

      <div className="bible-guide-examples">
        <div className="bible-guide-example">
          <p className="bible-guide-example-title">Example: tense character drama</p>
          <p className="mt-1">
            Close third person, past tense. Terse narration and sharp dialogue.
            Let distrust and anger remain unresolved when the scene calls for it.
            Apologies don&apos;t automatically earn forgiveness.
            Avoid banter that makes a serious betrayal feel harmless.
          </p>
        </div>
        <div className="bible-guide-example">
          <p className="bible-guide-example-title">Example: a warm family story</p>
          <p className="mt-1">
            First person, past tense. Conversational narration, concrete details
            and affectionate humor. Let disagreements feel real without making
            people needlessly cruel. Reconciliation should fit what each person wants.
          </p>
        </div>
      </div>

      <p className="mt-3">
        <strong>Keep individual voices in character profiles.</strong> Put a character&apos;s
        temperament and motives under Personality and Motivations, and their speech
        patterns under Dialogue Style. Use this field for choices across the story;
        keep plot facts in your synopsis and chapter summaries.
      </p>
      <p className="mt-2">
        Add a short example of your own prose if it makes the voice clearer.
        Review suggestions against the scene and adjust notes when a pattern keeps recurring.
      </p>
      <div className="bible-guide-actions">
        <button
          type="button"
          onClick={onAddPrompts}
          disabled={promptsAdded}
          className="bible-guide-add"
        >
          {promptsAdded ? "Prompts already in your notes" : "Add starter prompts to my notes"}
        </button>
        <span className="bible-guide-hint">
          Adds blank prompts below your existing notes.
        </span>
      </div>
    </aside>
  );
}
