/* eslint-disable no-console */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "growth", "video-examples");
const PULSE = path.join(ROOT, "public", "landing", "story-pulse-example.png");
const LOGO = path.join(ROOT, "public", "XVault.svg");
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 24;
const DURATION = 12.8;
const SILENT = path.join(OUT, "xvault-episode-zero-final-silent.mp4");
const AUDIO = path.join(OUT, "xvault-episode-zero-final.wav");
const FINAL = path.join(OUT, "xvault-episode-zero-final.mp4");
const POSTER = path.join(OUT, "xvault-episode-zero-final-poster.png");
const SHEET = path.join(OUT, "xvault-episode-zero-final-storyboard.png");

fs.mkdirSync(OUT, { recursive: true });

const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const out = (v) => 1 - Math.pow(1 - clamp(v), 3);
const inOut = (v) => { const t = clamp(v); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
}[char]));

function words({ x, y, lines, size, family = "DejaVu Sans", weight = 700, fill = "#18151d", anchor = "start", lineHeight = 1.08, opacity = 1, tracking = 0 }) {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" opacity="${opacity}" letter-spacing="${tracking}">${lines.map((line, index) => `<tspan x="${x}" dy="${index ? size * lineHeight : 0}">${esc(line)}</tspan>`).join("")}</text>`;
}

function documentBase(body, progress = 0) {
  const line = 70 + 940 * progress;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
    <defs>
      <filter id="shadow" x="-30%" y="-30%" width="160%" height="180%"><feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#312641" flood-opacity=".14"/></filter>
      <filter id="soft"><feGaussianBlur stdDeviation="12"/></filter>
      <pattern id="grain" width="160" height="160" patternUnits="userSpaceOnUse"><filter id="noise"><feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="2" stitchTiles="stitch"/></filter><rect width="160" height="160" filter="url(#noise)" opacity=".025"/></pattern>
      <clipPath id="page"><rect x="70" y="340" width="940" height="1240" rx="8"/></clipPath>
    </defs>
    <rect width="1080" height="1920" fill="#f7f4ee"/>
    <rect width="1080" height="1920" fill="url(#grain)"/>
    <line x1="70" y1="150" x2="1010" y2="150" stroke="#d9d2c7" stroke-width="2"/>
    <line x1="70" y1="150" x2="${line}" y2="150" stroke="#6d28d9" stroke-width="5"/>
    ${body}
  </svg>`);
}

function folio(label, number) {
  return `${words({ x: 70, y: 105, lines: [label], size: 17, weight: 800, fill: "#6d28d9", tracking: 2.6 })}${words({ x: 1010, y: 105, lines: [number], size: 17, weight: 700, fill: "#77706a", anchor: "end", tracking: 1.5 })}`;
}

function quoteCard({ y, chapter, lines, accent = "#6d28d9", opacity = 1, translate = 0, reveal = 1 }) {
  const width = 860 * clamp(reveal);
  return `<g opacity="${opacity}" transform="translate(0 ${translate})">
    <rect x="110" y="${y}" width="860" height="300" rx="12" fill="#fffdfa" stroke="#d8d1c8" stroke-width="2" filter="url(#shadow)"/>
    <rect x="110" y="${y}" width="8" height="300" rx="4" fill="${accent}"/>
    ${words({ x: 160, y: y + 65, lines: [chapter.toUpperCase()], size: 17, weight: 800, fill: accent, tracking: 2.2 })}
    ${words({ x: 160, y: y + 146, lines, size: 38, family: "DejaVu Serif", weight: 500, fill: "#2b2630", lineHeight: 1.32 })}
    <rect x="150" y="${y + 240}" width="${width}" height="4" rx="2" fill="${accent}" opacity=".58"/>
  </g>`;
}

async function assets() {
  return {
    emotionalHeadline: await sharp(PULSE).extract({ left: 385, top: 885, width: 665, height: 80 }).resize({ width: 880 }).png().toBuffer(),
    warning: await sharp(PULSE).extract({ left: 380, top: 1060, width: 690, height: 132 }).resize({ width: 880 }).png().toBuffer(),
    logo: await sharp(LOGO).resize(92, 92).png().toBuffer(),
  };
}

function fadeWindow(time, start, end, fade = .22) {
  return Math.min(out((time - start) / fade), out((end - time) / fade));
}

async function frame(time, media) {
  let body = "";
  const comps = [];
  const totalProgress = clamp(time / DURATION);

  if (time < 4.35) {
    const op = fadeWindow(time, 0, 4.35, .25);
    const headline = out(time / .42);
    const cardOne = out((time - .35) / .5);
    const cardTwo = out((time - 1.55) / .5);
    body += `<g opacity="${op}">${folio("CONTINUITY CASE", "01")}`;
    body += words({ x: 70, y: 275 + 25 * (1 - headline), lines: ["You buried the key."], size: 76, weight: 800, opacity: headline });
    body += quoteCard({ y: 390, chapter: "Chapter 3", lines: ["Mara placed the silver key", "inside Daniel's coffin."], opacity: cardOne, translate: 34 * (1 - cardOne), reveal: out((time - .72) / .65) });
    body += words({ x: 70, y: 890, lines: ["Twelve chapters later..."], size: 43, weight: 650, fill: "#6e6762", opacity: out((time - 1.25) / .45) });
    body += quoteCard({ y: 970, chapter: "Chapter 15", lines: ["Mara pulled the silver key", "from her coat."], accent: "#b4232c", opacity: cardTwo, translate: 34 * (1 - cardTwo), reveal: out((time - 1.95) / .65) });
    body += words({ x: 70, y: 1430, lines: ["The story contradicted itself."], size: 48, weight: 750, fill: "#18151d", opacity: out((time - 2.55) / .5) });
    body += `<rect x="70" y="1470" width="${670 * out((time - 2.8) / .7)}" height="8" rx="4" fill="#6d28d9"/>`;
    body += `</g>`;
  } else if (time < 8.55) {
    const op = fadeWindow(time, 4.35, 8.55, .2);
    const p = out((time - 4.35) / .45);
    const headlineIn = out((time - 4.85) / .5);
    const warningIn = out((time - 5.65) / .55);
    body += `<g opacity="${op}">${folio("EMOTIONAL CONTINUITY", "02")}`;
    body += words({ x: 70, y: 315, lines: ["She forgives him", "between chapters."], size: 78, weight: 800, opacity: p, lineHeight: 1.04 });
    body += `<rect x="55" y="585" width="970" height="260" rx="16" fill="#fffdfa" stroke="#d8d1c8" stroke-width="2" filter="url(#shadow)" opacity="${headlineIn}"/>`;
    if (headlineIn > 0) {
      const revealWidth = Math.max(1, Math.round(880 * headlineIn));
      comps.push({ input: await sharp(media.emotionalHeadline).extract({ left: 0, top: 0, width: revealWidth, height: 106 }).png().toBuffer(), left: 100, top: 670, blend: "over" });
    }
    body += words({ x: 70, y: 970, lines: ["No scene earned the change."], size: 44, family: "DejaVu Serif", weight: 500, fill: "#6d28d9", opacity: out((time - 5.2) / .5) });
    body += `<rect x="55" y="1080" width="970" height="330" rx="16" fill="#fffdfa" stroke="#d8d1c8" stroke-width="2" filter="url(#shadow)" opacity="${warningIn}"/>`;
    if (warningIn > 0) {
      const revealWidth = Math.max(1, Math.round(880 * warningIn));
      comps.push({ input: await sharp(media.warning).extract({ left: 0, top: 0, width: revealWidth, height: 168 }).png().toBuffer(), left: 100, top: 1180, blend: "over" });
    }
    const bracket = out((time - 6.15) / .55);
    body += `<path d="M85 1135 H${85 + 55 * bracket} M85 1135 V${1135 + 245 * bracket} M85 1380 H${85 + 55 * bracket}" fill="none" stroke="#6d28d9" stroke-width="7" stroke-linecap="round"/>`;
    body += words({ x: 70, y: 1560, lines: ["Xvault found the missing beat."], size: 45, weight: 750, fill: "#18151d", opacity: out((time - 6.65) / .5) });
    body += `</g>`;
  } else {
    const op = fadeWindow(time, 8.55, 12.8, .22);
    const p = out((time - 8.55) / .5);
    body += `<g opacity="${op}">${folio("WHAT YOUR MANUSCRIPT FORGOT", "00")}`;
    body += words({ x: 70, y: 530 + 30 * (1 - p), lines: ["What your", "manuscript forgot."], size: 90, family: "DejaVu Serif", weight: 600, opacity: p, lineHeight: 1.05 });
    body += `<line x1="70" y1="790" x2="${70 + 820 * out((time - 9.15) / .7)}" y2="790" stroke="#6d28d9" stroke-width="8"/>`;
    body += words({ x: 70, y: 970, lines: ["Free continuity check."], size: 54, weight: 800, fill: "#18151d", opacity: out((time - 9.5) / .5) });
    body += words({ x: 70, y: 1070, lines: ["Upload a draft."], size: 39, weight: 600, fill: "#6e6762", opacity: out((time - 9.8) / .5) });
    body += words({ x: 70, y: 1170, lines: ["LINK IN BIO"], size: 48, weight: 850, fill: "#6d28d9", tracking: 1.2, opacity: out((time - 10.05) / .5) });
    body += words({ x: 70, y: 1530, lines: ["A SERIES BY"], size: 17, weight: 800, fill: "#77706a", tracking: 2.6, opacity: out((time - 10.35) / .45) });
    comps.push({ input: media.logo, left: 70, top: 1570, blend: "over" });
    body += words({ x: 185, y: 1630, lines: ["Xvault Studio"], size: 34, weight: 800, fill: "#18151d", opacity: out((time - 10.45) / .45) });
    body += `</g>`;
  }

  return sharp(documentBase(body, totalProgress)).composite(comps).ensureAlpha().raw().toBuffer();
}

function run(command, args, stdinWriter) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: stdinWriter ? ["pipe", "inherit", "inherit"] : "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
    if (stdinWriter) stdinWriter(child.stdin).catch(reject);
  });
}

function audio() {
  const rate = 48000;
  const total = Math.ceil(DURATION * rate);
  const pcm = Buffer.alloc(total * 4);
  const cuts = [0, 4.35, 8.55];
  let seed = 314159265;
  for (let i = 0; i < total; i += 1) {
    const t = i / rate;
    const fade = Math.min(1, t / .35, (DURATION - t) / .6);
    const baseTone = Math.sin(2 * Math.PI * 73.42 * t) * .032 + Math.sin(2 * Math.PI * 110 * t) * .018;
    let cue = 0;
    for (const cut of cuts) {
      const d = t - cut;
      if (d >= 0 && d < .22) cue += Math.sin(2 * Math.PI * (118 - d * 210) * d) * Math.exp(-d * 22) * .11;
      if (d >= 0 && d < .08) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        cue += ((seed / 0xffffffff) * 2 - 1) * Math.exp(-d * 45) * .035;
      }
    }
    const value = Math.round(Math.max(-1, Math.min(1, (baseTone + cue) * fade)) * 32767);
    pcm.writeInt16LE(value, i * 4);
    pcm.writeInt16LE(value, i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(AUDIO, Buffer.concat([header, pcm]));
}

async function main() {
  const media = await assets();
  console.log(`Rendering ${Math.ceil(FPS * DURATION)} editorial frames`);
  await run("gst-launch-1.0", ["-q", "fdsrc", "!", "rawvideoparse", "format=rgba", `width=${WIDTH}`, `height=${HEIGHT}`, `framerate=${FPS}/1`, "!", "videoconvert", "!", "video/x-raw,format=I420", "!", "x264enc", "bitrate=5400", "speed-preset=veryfast", "key-int-max=48", "!", "h264parse", "!", "mp4mux", "faststart=true", "!", "filesink", `location=${SILENT}`], async (stream) => {
    for (let index = 0; index < Math.ceil(FPS * DURATION); index += 1) {
      const raw = await frame(index / FPS, media);
      if (!stream.write(raw)) await new Promise((resolve) => stream.once("drain", resolve));
      if (index % 96 === 0) console.log(`${Math.round(index / (FPS * DURATION) * 100)}%`);
    }
    stream.end();
  });
  audio();
  await run("gst-launch-1.0", ["-q", "filesrc", `location=${SILENT}`, "!", "qtdemux", "name=video", "video.video_0", "!", "queue", "!", "h264parse", "!", "mux.", "filesrc", `location=${AUDIO}`, "!", "wavparse", "!", "audioconvert", "!", "audioresample", "!", "voaacenc", "bitrate=128000", "!", "aacparse", "!", "queue", "!", "mux.", "mp4mux", "name=mux", "faststart=true", "!", "filesink", `location=${FINAL}`]);

  const posterRaw = await frame(1.9, media);
  await sharp(posterRaw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).png().toFile(POSTER);
  const times = [1.5, 3.25, 4.8, 5.8, 6.8, 8.05, 9.65, 11.4];
  const thumbs = [];
  for (const time of times) {
    const raw = await frame(time, media);
    thumbs.push(await sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).resize(216, 384).png().toBuffer());
  }
  await sharp({ create: { width: 864, height: 768, channels: 4, background: "#f7f4ee" } })
    .composite(thumbs.map((input, index) => ({ input, left: (index % 4) * 216, top: Math.floor(index / 4) * 384 })))
    .png().toFile(SHEET);
  console.log(`Finished ${FINAL}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
