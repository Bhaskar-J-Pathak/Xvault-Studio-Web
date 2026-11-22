/* eslint-disable no-console */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "growth", "video-examples");
const PULSE = path.join(ROOT, "public", "landing", "story-pulse-example.png");
const SCAN = path.join(ROOT, "public", "landing", "story-scan-example.png");
const LOGO = path.join(ROOT, "public", "XVault.svg");
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 24;
const DURATION = 19;
const SILENT = path.join(OUT, "xvault-episode-zero-silent.mp4");
const AUDIO = path.join(OUT, "xvault-episode-zero.wav");
const FINAL = path.join(OUT, "xvault-episode-zero.mp4");
const POSTER = path.join(OUT, "xvault-episode-zero-poster.png");
const SHEET = path.join(OUT, "xvault-episode-zero-storyboard.png");

fs.mkdirSync(OUT, { recursive: true });

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth = (value) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
}[char]));

function text({ x, y, lines, size = 70, weight = 800, fill = "#17131f", anchor = "start", lineHeight = 1.08, opacity = 1, family = "DejaVu Sans" }) {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" opacity="${opacity}">${lines.map((line, index) => `<tspan x="${x}" dy="${index ? size * lineHeight : 0}">${esc(line)}</tspan>`).join("")}</text>`;
}

function base(body) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fcfbff"/><stop offset=".58" stop-color="#f6f1ff"/><stop offset="1" stop-color="#ece3ff"/></linearGradient>
      <radialGradient id="glow"><stop stop-color="#7c3aed" stop-opacity=".24"/><stop offset="1" stop-color="#7c3aed" stop-opacity="0"/></radialGradient>
      <filter id="shadow" x="-30%" y="-30%" width="160%" height="180%"><feDropShadow dx="0" dy="22" stdDeviation="24" flood-color="#2b1d4b" flood-opacity=".18"/></filter>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <circle cx="920" cy="180" r="430" fill="url(#glow)"/>
    <circle cx="80" cy="1740" r="470" fill="url(#glow)" opacity=".5"/>
    ${body}
  </svg>`);
}

function seriesPill(opacity = 1) {
  return `<g opacity="${opacity}"><rect x="70" y="190" width="350" height="52" rx="26" fill="#eee7ff" stroke="#d7c6ff"/><circle cx="101" cy="216" r="7" fill="#7c3aed"/>${text({ x: 122, y: 225, lines: ["MANUSCRIPT MEMORY TEST"], size: 18, fill: "#5b21b6" })}</g>`;
}

function manuscriptCard({ y, chapter, copy, accent = "#7c3aed", opacity = 1 }) {
  return `<g opacity="${opacity}" filter="url(#shadow)">
    <rect x="70" y="${y}" width="880" height="295" rx="30" fill="#ffffff"/>
    <rect x="70" y="${y}" width="10" height="295" rx="5" fill="${accent}"/>
    ${text({ x: 120, y: y + 68, lines: [chapter.toUpperCase()], size: 19, fill: accent })}
    ${text({ x: 120, y: y + 142, lines: copy, size: 39, weight: 600, fill: "#2a2431", lineHeight: 1.28 })}
  </g>`;
}

async function media() {
  return {
    pulse: await sharp(PULSE).extract({ left: 355, top: 870, width: 728, height: 327 }).resize({ width: 900 }).png().toBuffer(),
    scan: await sharp(SCAN).extract({ left: 230, top: 615, width: 930, height: 250 }).resize({ width: 900 }).png().toBuffer(),
    logo: await sharp(LOGO).resize(126, 126).png().toBuffer(),
  };
}

async function renderFrame(time, assets) {
  let body = "";
  const composites = [];

  if (time < 2.8) {
    const p = smooth(time / .55);
    body += seriesPill(p);
    body += text({ x: 70, y: 450, lines: ["Your character", "just used a key"], size: 83, opacity: p });
    body += text({ x: 70, y: 670, lines: ["you buried", "12 chapters ago."], size: 83, fill: "#6d28d9", opacity: smooth((time - .35) / .65) });
    body += manuscriptCard({ y: 980, chapter: "Chapter 3", copy: ["Mara placed the silver key", "inside Daniel's coffin."], opacity: smooth((time - .8) / .55) });
    body += manuscriptCard({ y: 1305, chapter: "Chapter 15", copy: ["Mara pulled the silver key", "from her coat."], accent: "#dc2626", opacity: smooth((time - 1.25) / .55) });
  } else if (time < 5.1) {
    const p = smooth((time - 2.8) / .45);
    body += seriesPill(p);
    body += text({ x: 70, y: 510, lines: ["That is how", "long novels break."], size: 91, opacity: p });
    body += text({ x: 70, y: 820, lines: ["Not loudly."], size: 62, weight: 600, fill: "#5f5769", opacity: smooth((time - 3.35) / .5) });
    body += text({ x: 70, y: 930, lines: ["Quietly."], size: 72, fill: "#6d28d9", opacity: smooth((time - 3.75) / .5) });
  } else if (time < 6.9) {
    const p = smooth((time - 5.1) / .35);
    body += seriesPill(p);
    body += text({ x: 70, y: 520, lines: ["She knows a secret", "nobody told her."], size: 83, opacity: p });
    body += `<text x="70" y="910" font-family="DejaVu Sans" font-size="210" font-weight="800" fill="#7c3aed" opacity="${p}">?</text>`;
  } else if (time < 8.7) {
    const p = smooth((time - 6.9) / .35);
    body += seriesPill(p);
    body += text({ x: 70, y: 500, lines: ["The destroyed object", "returns six chapters", "later."], size: 70, opacity: p });
    body += `<path d="M90 930 C260 780 410 1040 590 865 C710 750 810 800 925 700" fill="none" stroke="#7c3aed" stroke-width="18" stroke-linecap="round" stroke-dasharray="28 34" opacity="${p}"/><path d="M865 670 L935 695 L905 760" fill="none" stroke="#7c3aed" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" opacity="${p}"/>`;
  } else if (time < 10.8) {
    const p = smooth((time - 8.7) / .35);
    body += seriesPill(p);
    body += text({ x: 70, y: 495, lines: ["She forgives him", "between chapters."], size: 87, opacity: p });
    body += text({ x: 70, y: 780, lines: ["The emotional bridge", "is missing."], size: 58, weight: 600, fill: "#6d28d9", opacity: smooth((time - 9.15) / .5) });
  } else if (time < 14.2) {
    const p = smooth((time - 10.8) / .5);
    body += seriesPill(p);
    body += text({ x: 70, y: 380, lines: ["So I am testing what", "manuscripts forget."], size: 69, opacity: p });
    body += `<rect x="50" y="610" width="980" height="385" rx="32" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    composites.push({ input: assets.scan, left: 90, top: 665, blend: "over" });
    body += `<rect x="50" y="1070" width="980" height="480" rx="32" fill="#ffffff" filter="url(#shadow)" opacity="${smooth((time - 11.5) / .55)}"/>`;
    composites.push({ input: assets.pulse, left: 90, top: 1125, blend: "over" });
  } else if (time < 16.6) {
    const p = smooth((time - 14.2) / .45);
    body += seriesPill(p);
    body += text({ x: 70, y: 540, lines: ["One mistake."], size: 96, opacity: p });
    body += text({ x: 70, y: 705, lines: ["Two passages."], size: 96, fill: "#6d28d9", opacity: smooth((time - 14.55) / .45) });
    body += text({ x: 70, y: 870, lines: ["Under 30 seconds."], size: 79, opacity: smooth((time - 14.9) / .45) });
  } else {
    const p = smooth((time - 16.6) / .55);
    body += `<rect x="439" y="300" width="202" height="202" rx="55" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    composites.push({ input: assets.logo, left: 477, top: 338, blend: "over" });
    body += text({ x: 540, y: 720, lines: ["What Your", "Manuscript Forgot"], size: 79, anchor: "middle", opacity: p, lineHeight: 1.08 });
    body += text({ x: 540, y: 970, lines: ["New story mistakes, decoded."], size: 34, weight: 600, fill: "#5f5769", anchor: "middle", opacity: smooth((time - 17.2) / .55) });
    body += `<rect x="345" y="1100" width="390" height="70" rx="35" fill="#eee7ff" stroke="#d8c7ff" opacity="${smooth((time - 17.45) / .5)}"/>`;
    body += text({ x: 540, y: 1145, lines: ["by Xvault Studio"], size: 24, fill: "#5b21b6", anchor: "middle", opacity: smooth((time - 17.45) / .5) });
  }

  return sharp(base(body)).composite(composites).ensureAlpha().raw().toBuffer();
}

function run(command, args, stdinWriter) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: stdinWriter ? ["pipe", "inherit", "inherit"] : "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
    if (stdinWriter) stdinWriter(child.stdin).catch(reject);
  });
}

function writeAudio() {
  const rate = 48000;
  const total = DURATION * rate;
  const pcm = Buffer.alloc(total * 4);
  const chords = [[146.83, 174.61, 220], [130.81, 164.81, 196], [116.54, 146.83, 174.61], [123.47, 155.56, 196]];
  const cueTimes = [0, 2.8, 5.1, 6.9, 8.7, 10.8, 14.2, 16.6];
  for (let i = 0; i < total; i += 1) {
    const t = i / rate;
    const chord = chords[Math.floor(t / 4.75) % chords.length];
    const fade = Math.min(1, t / .7, (DURATION - t) / 1.1);
    let sample = 0;
    for (const frequency of chord) sample += Math.sin(2 * Math.PI * frequency * t) * .035;
    for (const cue of cueTimes) {
      const dt = t - cue;
      if (dt >= 0 && dt < .16) sample += Math.sin(2 * Math.PI * (92 - dt * 120) * dt) * Math.exp(-dt * 23) * .10;
    }
    sample *= fade;
    const value = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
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
  const assets = await media();
  console.log(`Rendering ${FPS * DURATION} Episode Zero frames`);
  await run("gst-launch-1.0", ["-q", "fdsrc", "!", "rawvideoparse", "format=rgba", `width=${WIDTH}`, `height=${HEIGHT}`, `framerate=${FPS}/1`, "!", "videoconvert", "!", "video/x-raw,format=I420", "!", "x264enc", "bitrate=5000", "speed-preset=veryfast", "key-int-max=48", "!", "h264parse", "!", "mp4mux", "faststart=true", "!", "filesink", `location=${SILENT}`], async (stream) => {
    for (let frame = 0; frame < FPS * DURATION; frame += 1) {
      const raw = await renderFrame(frame / FPS, assets);
      if (!stream.write(raw)) await new Promise((resolve) => stream.once("drain", resolve));
      if (frame % 120 === 0) console.log(`${Math.round(frame / (FPS * DURATION) * 100)}%`);
    }
    stream.end();
  });
  writeAudio();
  await run("gst-launch-1.0", ["-q", "filesrc", `location=${SILENT}`, "!", "qtdemux", "name=video", "video.video_0", "!", "queue", "!", "h264parse", "!", "mux.", "filesrc", `location=${AUDIO}`, "!", "wavparse", "!", "audioconvert", "!", "audioresample", "!", "voaacenc", "bitrate=128000", "!", "aacparse", "!", "queue", "!", "mux.", "mp4mux", "name=mux", "faststart=true", "!", "filesink", `location=${FINAL}`]);

  const posterRaw = await renderFrame(1.8, assets);
  await sharp(posterRaw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).png().toFile(POSTER);
  const times = [1.8, 3.8, 5.8, 7.6, 9.5, 12.3, 15.1, 17.8];
  const thumbs = [];
  for (const time of times) {
    const raw = await renderFrame(time, assets);
    thumbs.push(await sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).resize(216, 384).png().toBuffer());
  }
  await sharp({ create: { width: 864, height: 768, channels: 4, background: "#f7f3ff" } })
    .composite(thumbs.map((input, index) => ({ input, left: (index % 4) * 216, top: Math.floor(index / 4) * 384 })))
    .png().toFile(SHEET);
  console.log(`Finished ${FINAL}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
