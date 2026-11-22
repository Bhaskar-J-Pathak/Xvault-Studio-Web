"use client";

import { useId, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

type Variant = "bible" | "conflict" | "continuity";
interface Example {
  label: string;
  beforeLabel: string;
  before: string;
  afterLabel: string;
  after: string;
  takeaway: string;
}
export const WRITING_GUIDE_DEMOS: Record<Variant, { title: string; instruction: string; examples: Example[] }> = {
  bible: {
    title: "Give each note a job",
    instruction: "Choose a kind of note to see where it belongs.",
    examples: [
      { label: "Voice", beforeLabel: "Too broad", before: "Make the writing emotional and the dialogue good.", afterLabel: "Style & Voice", after: "Close third person, past tense. Spare description. Characters avoid naming what hurts. Let pauses and unfinished answers carry tension.", takeaway: "Describe choices a reader could actually notice on the page." },
      { label: "Character", beforeLabel: "A label", before: "Mara is short-tempered.", afterLabel: "Character profile", after: "Mara cuts off evasive answers. When angry, she asks shorter questions. She is patient with her niece, but an apology does not settle a betrayal.", takeaway: "Behavior, pressure and exceptions make a profile useful." },
      { label: "Future plan", beforeLabel: "Time is missing", before: "Mara trusts Ivo again.", afterLabel: "Planned arc", after: "Planned, after Chapter 10: Mara may rebuild trust if Ivo takes responsibility. Current state, Chapter 3: she still wants a public admission.", takeaway: "A future destination must not overwrite the character's present state." },
    ],
  },
  conflict: {
    title: "A quieter scene can still hold conflict",
    instruction: "Change the circumstances and watch what happens to trust.",
    examples: [
      { label: "An apology", beforeLabel: "What happened", before: "Ivo sold the safehouse address. Mara's sister was injured. He says he is sorry.", afterLabel: "A response with consequences", after: "“Then tell her what you did.” Mara kept the letter beneath her hand. “You don't get to apologize only to me.”", takeaway: "The apology changes the conversation, but does not erase the harm." },
      { label: "Shared danger", beforeLabel: "What changed", before: "Smoke fills the room. Ivo knows the escape route. Mara must get a child out.", afterLabel: "Cooperation without forgiveness", after: "“Tunnels first,” Mara said, lifting the child. “We settle the rest outside.”", takeaway: "Their immediate goal aligns. Their relationship is still damaged." },
      { label: "Accountability", beforeLabel: "What changed", before: "For six months, Ivo has kept his promises, paid for treatment, and accepted the consequences.", afterLabel: "Room for earned repair", after: "Mara read the final receipt. This time she moved the other chair toward him. “Sit down. Tell me how she's doing.”", takeaway: "A softer response has a cause. The scene can move toward trust without pretending nothing happened." },
    ],
  },
  continuity: {
    title: "Compare the time, not only the values",
    instruction: "Choose a case before deciding whether the facts clash.",
    examples: [
      { label: "A memory", beforeLabel: "Present scene", before: "Niko is eleven today.", afterLabel: "Earlier event", after: "He remembered the first flame he had made, a year ago, when he was ten.", takeaway: "Compatible: the two ages belong to different times." },
      { label: "A new ability", beforeLabel: "Chapter 1", before: "Niko cannot fly. His dormant power has not awakened.", afterLabel: "Chapter 6", after: "After the awakening and weeks of practice, Niko clears the wall in flight.", takeaway: "Development: the manuscript supplies the change between the two states." },
      { label: "A contradiction", beforeLabel: "Same morning", before: "The narrator establishes that today is Niko's eleventh birthday.", afterLabel: "Same morning, no time shift", after: "The narrator then says his eleventh birthday is still two weeks away.", takeaway: "Investigate: both reliable claims concern the same birthday at the same story time." },
    ],
  },
};

export function WritingGuideDemo({ variant }: { variant: Variant }) {
  const [selected, setSelected] = useState(0);
  const reducedMotion = useReducedMotion();
  const panelId = useId();
  const demo = WRITING_GUIDE_DEMOS[variant];
  const example = demo.examples[selected];
  return (
    <figure className="not-prose my-10 min-w-0 rounded-2xl border border-[#191714]/15 bg-[#FBF9F4] p-4 text-[#191714] sm:p-6"
      style={{ fontFamily: "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif" }}>
      <figcaption className="text-base font-semibold">{demo.title}</figcaption>
      <p className="mt-2 text-sm leading-relaxed text-[#675C50]">{demo.instruction}</p>
      <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label={demo.title}>
        {demo.examples.map((item, index) => (
          <button key={item.label} type="button" aria-pressed={index === selected} aria-controls={panelId}
            onClick={() => setSelected(index)}
            className={`min-h-11 min-w-0 rounded-lg border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A6402D] focus-visible:ring-offset-2 ${index === selected ? "border-[#A6402D] bg-[#A6402D] text-white" : "border-[#191714]/20 bg-white text-[#191714] hover:bg-[#EEE7DA]"}`}>
            {item.label}
          </button>
        ))}
      </div>
      <div id={panelId} className="mt-5" aria-live="polite" aria-atomic="true">
        <AnimatePresence initial={false} mode="wait">
          <motion.div key={selected}
            initial={reducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
            transition={{ duration: reducedMotion ? 0 : 0.2 }}>
            <div className="grid min-w-0 gap-3 md:grid-cols-2">
              <div className="min-w-0 rounded-xl border border-[#191714]/15 bg-white p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#675C50]">{example.beforeLabel}</p>
                <p className="mt-3 break-words text-sm leading-7">{example.before}</p>
              </div>
              <div className="min-w-0 rounded-xl border border-[#A6402D]/25 bg-[#F3E6DD] p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#873523]">{example.afterLabel}</p>
                <p className="mt-3 break-words text-sm leading-7">{example.after}</p>
              </div>
            </div>
            <p className="mt-4 border-l-2 border-[#A6402D] pl-3 text-sm leading-relaxed">{example.takeaway}</p>
          </motion.div>
        </AnimatePresence>
      </div>
      <p className="mt-4 text-xs leading-relaxed text-[#675C50]">Illustrative examples. These controls do not run an AI scan or use credits.</p>
    </figure>
  );
}
