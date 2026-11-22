export const STORY_BIBLE_GUIDE_SECTIONS = [
  {
    title: "1. Set the direction: Braindump and Genre",
    target: "bible-intent",
    link: "Go to Braindump",
    paragraphs: [
      "Use Braindump for the premise, themes, emotional stakes and reading experience you want. A short, specific paragraph is enough to start; it does not need to be a polished pitch.",
      "Choose a specific genre in Genre. Dark portal fantasy and cozy family fantasy can share a setting but call for very different tone, danger and humor. Add any important exception to your intent.",
    ],
    example: "A family drama about loyalty after betrayal. Keep the consequences personal. Characters can love each other and still refuse to forgive. Humor comes from their voices, not from making the betrayal harmless.",
  },
  {
    title: "2. Describe how it reads: Style & Voice",
    target: "bible-style",
    link: "Go to Style & Voice",
    paragraphs: [
      "Record choices that apply across the story: POV, tense, sentence rhythm, descriptive detail, dialogue, tone and habits to avoid. Use the Writing guide beside the field for starter prompts and contrasting examples.",
      "Be concrete about conflict. Say what should happen to anger, distrust and apologies rather than only asking for mature or emotional writing. Include a short passage of your own prose if it makes the voice clearer.",
    ],
    example: "Close third person, past tense. Spare description and blunt dialogue. Let arguments remain unresolved when motives clash. An apology alone does not restore trust. Keep warm scenes warm; do not manufacture hostility.",
  },
  {
    title: "3. Make people distinct: Characters & World",
    target: "bible-characters",
    link: "Go to Characters & World",
    paragraphs: [
      "Open a character's profile to edit Personality, Motivations, Character Arc and Dialogue Style. Analyze can provide a starting draft; check it against your manuscript and your intent.",
      "Replace a label like short-tempered with observable behavior. Explain what triggers them, what they want, what they refuse, how they speak under pressure, and who brings out a different side. Give important characters distinct patterns.",
      "Use World Board to review locations, factions, items and established rules. For magic or technology, record limits, costs and exceptions as they become known. Distinguish not yet revealed from impossible; a newly introduced ability is not automatically a broken rule.",
      "Keep current behavior separate from planned growth in Character Arc. Label a future reconciliation or acquired ability with when it should happen, instead of describing it as their present state. Check duplicate names and world facts in World Board.",
    ],
    example: "Personality: Mara snaps when someone dodges responsibility, but is patient with her niece. Motivation, Ch 3: get a public admission, not compensation. Dialogue: brief questions; no teasing when angry. Planned arc, after Ch 10: she may rebuild trust after sustained accountability.",
  },
  {
    title: "4. Record what happened: Chapter Summaries",
    target: "bible-summaries",
    link: "Go to Chapter Summaries",
    paragraphs: [
      "Generate summaries once a chapter has enough text, then read them. Keep the important events, decisions, discoveries and consequences, not a line-by-line retelling or a review of the writing.",
      "Include who knows a secret, what changed in a relationship, when an ability was acquired, and what remains unresolved. Distinguish a memory, flashback, rumor or character's belief from a fact in the present scene.",
      "After revising an earlier chapter, refresh and check its summary again. An accurate short summary is more useful than a long one that keeps an obsolete version of events.",
    ],
    example: "Ch 3, two weeks before Niko's eleventh birthday: he tells his mother he is still ten. He recalls first producing fire at ten. Only his mother knows about the incident; the teacher has not learned of it.",
  },
  {
    title: "5. Keep the bigger picture: Synopsis",
    target: "bible-synopsis",
    link: "Go to Synopsis",
    paragraphs: [
      "Use Synopsis for the broad arc and the connections between major events. Generate from summaries after you have checked those summaries, then edit the result for important omissions or mistaken causes.",
      "Label future plans explicitly, for example Planned ending, not yet written. A plan is different from something already established in the manuscript. The synopsis is orientation; dated chapter events and the current scene provide the detail.",
    ],
    example: "Written so far, Ch 1–6: Mara discovers the betrayal and seeks accountability. Planned, after Ch 10: Ivo's actions may earn a chance to repair the relationship. That trust has not returned in the current chapter.",
  },
  {
    title: "6. Track promises: What the Story Still Owes the Reader",
    target: "bible-threads",
    link: "Go to open plot threads",
    paragraphs: [
      "Keep questions, setups and promises that still need a payoff here. Use one clear thread per unresolved question. Resolve a thread when the manuscript pays it off; consolidate duplicates rather than recording each rewording.",
      "A thread can remain open for several chapters. It is not automatically a continuity error, and the next generated scene does not have to solve it. If timing matters, say when you intend to return to it.",
    ],
    example: "Who sent the sealed letter, and why did they choose Mara? Still open after Ch 6; reveal the sender in Ch 9. The letter can remain unanswered during an unrelated family scene.",
  },
  {
    title: "7. Keep memory current: Refresh Story Bible",
    target: "bible-memory",
    link: "Go to Memory coverage",
    paragraphs: [
      "Before confirming an import, check the preview's chapter titles and word counts. Investigate unexpected tiny chapters or prose sentences appearing as headings before building memory from them.",
      "After importing chapters or making substantial revisions, use Refresh Story Bible. It updates searchable manuscript passages and checks chapter summaries. Review the refreshed material for mistaken names, timing or interpretations.",
      "Memory coverage shows indexing and summary status. Indexed means the text is available for retrieval; it does not mean every detail will be included in every generation. Relevant earlier passages and the live scene still matter.",
      "Check the credit information shown beside Refresh before running it. Review the synopsis and character profiles separately when the story changes; refreshing memory is not a substitute for checking those fields.",
    ],
  },
  {
    title: "8. Get better suggestions in a long manuscript",
    target: "bible-style",
    link: "Review your writing guidance",
    paragraphs: [
      "Place the cursor at the actual insertion point. Give the immediate scene goal, the people present, their current motives and any important constraint. You do not need to paste the entire novel into each request.",
      "If a suggestion drifts, name the specific mismatch and the relevant stage of the story. Update a recurring voice problem in Style & Voice or the character profile; correct a mistaken event in its chapter summary. Check that the underlying chapter text is current too.",
      "Judge the result against the manuscript. Notes provide direction, not a guarantee that every suggestion will be right. Keep the parts that work and revise or discard the rest.",
    ],
    example: "Continue Mara and Ivo's confrontation in Ch 3. Mara wants a public admission; Ivo wants the letter. She has not forgiven him. Keep her terse, let him evade, and leave the betrayal unresolved. No new arrival or scene change.",
  },
  {
    title: "9. A practical maintenance routine",
    target: "bible-memory",
    link: "Check your Story Bible",
    paragraphs: [
      "Before a writing session: check the profiles and style notes relevant to the scene, then identify what each person wants right now.",
      "After a major edit or import: refresh memory, review affected summaries, and update the synopsis if the larger arc changed. Resolve threads only when their payoff has actually been written.",
      "Keep entries concise and consistent. Remove obsolete directions, mark future plans clearly, and fix duplicate entities in World Board. Use Save to commit your edits and check the saved state before leaving.",
    ],
  },
];

export default function StoryBibleGuide() {
  return (
    <details className="bible-handbook">
      <summary className="bible-handbook-summary">
        <span className="bible-handbook-title">How to get the most from your Story Bible</span>
        <span className="bible-handbook-subtitle">A guide to setup, character voice, story facts and ongoing upkeep</span>
      </summary>
      <div className="bible-handbook-content">
        <p>
          Think of your Story Bible as a working reference for your co-author.
          It separates what happens, who the characters are, and how you want the story to read.
          Start small and refine it as the manuscript grows.
        </p>
        <section className="bible-handbook-start" aria-labelledby="bible-handbook-start-title">
          <h2 id="bible-handbook-start-title">A useful first pass</h2>
          <ol>
            <li>Write the premise and emotional intent in Braindump; set a specific Genre.</li>
            <li>Add a few Style &amp; Voice notes and profiles for the characters you are writing now.</li>
            <li>After importing or revising chapters, refresh memory and check the summaries.</li>
            <li>Review the Synopsis and open threads; label plans separately from written events.</li>
            <li>Save your edits, then give generation a concrete goal at the cursor.</li>
          </ol>
        </section>
        <p className="bible-handbook-intro">Open a topic for guidance and a filled example.</p>
        <div className="bible-handbook-topics">
          {STORY_BIBLE_GUIDE_SECTIONS.map((section) => (
            <details className="bible-handbook-topic" key={section.title}>
              <summary>{section.title}</summary>
              <div className="bible-handbook-topic-body">
                {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                {section.example && (
                  <div className="bible-guide-example">
                    <p className="bible-guide-example-title">Example</p>
                    <p>{section.example}</p>
                  </div>
                )}
                <a className="bible-handbook-link" href={"#" + section.target}>{section.link} <span aria-hidden="true">→</span></a>
              </div>
            </details>
          ))}
        </div>
      </div>
    </details>
  );
}
