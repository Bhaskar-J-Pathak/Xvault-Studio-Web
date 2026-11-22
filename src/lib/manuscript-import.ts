/** Plain-text chapter boundaries. A prose line mentioning a book is not a heading. */
export interface ParsedChapter {
  title: string;
  body: string;
  words: number;
}

const UNITS = "(?:one|two|three|four|five|six|seven|eight|nine)";
const TEENS = "(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)";
const TENS = "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)";
const WORD_NUMBER = `(?:${UNITS}|zero|${TEENS}|${TENS}(?:[ -]${UNITS})?|one hundred)`;
const ROMAN = "(?=[ivxlcdm]+(?:\\s|$|[:.\\-–—]))m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})";
const NUMBER = `(?:\\d+|${ROMAN}|${WORD_NUMBER})`;
// Titles need an explicit separator. "Chapter two was difficult" is a sentence.
const NUMBERED_HEADING = new RegExp(
  `^(?:chapter|part|book)\\s+${NUMBER}(?:\\s*[:.\\-–—](?:\\s*\\S.*)?)?$`, "i",
);
const NUMBERED_TITLE = new RegExp(`^(?:chapter|part|book)\\s+${NUMBER}\\s+(.+)$`, "i");
const TITLE_WORDS = /^(?:[\p{Lu}\d][\p{L}\p{N}'’]*(?:\s+(?:[\p{Lu}\d][\p{L}\p{N}'’]*|of|the|and|a|an|in|to|for|at|on|with))*)$/u;
const SPECIAL_HEADING = /^(?:prologue|epilogue|interlude|preface|foreword|afterword|appendix)(?:\s*[:.\-–—]\s*\S.*)?$/i;

export function detectChapters(text: string): ParsedChapter[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\f/g, "\n")
    .replace(/[\u200B\uFEFF]/g, "").split("\n");
  const results: ParsedChapter[] = [];
  let title = "";
  let bodyLines: string[] = [];
  const flush = () => {
    const body = bodyLines.join("\n").trim();
    if (body) results.push({
      title: title || `Chapter ${results.length + 1}`,
      body,
      words: body.split(/\s+/u).filter(Boolean).length,
    });
    bodyLines = [];
  };
  for (const [index, line] of lines.entries()) {
    const heading = line.trim().replace(/[\u200C\u200D]/g, "").replace(/\u00a0/g, " ");
    const titled = NUMBERED_TITLE.exec(heading);
    const standaloneTitle = titled && TITLE_WORDS.test(titled[1]) &&
      (index === 0 || !lines[index - 1].trim()) &&
      (index === lines.length - 1 || !lines[index + 1].trim());
    if (heading.length <= 120 && (NUMBERED_HEADING.test(heading) || SPECIAL_HEADING.test(heading) || standaloneTitle)) {
      flush();
      title = heading;
    } else {
      bodyLines.push(line);
    }
  }
  flush();
  return results;
}
