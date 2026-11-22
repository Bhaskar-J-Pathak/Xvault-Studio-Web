/* eslint-disable no-console */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "growth", "video-examples");
const SOURCE = path.join(ROOT, "public", "landing", "story-pulse-example.png");
const LOGO = path.join(ROOT, "public", "XVault.svg");
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 24;
const DURATION = 20;
const SILENT = path.join(OUT, "xvault-story-pulse-short-silent.mp4");
const AUDIO = path.join(OUT, "xvault-story-pulse-short.wav");
const FINAL = path.join(OUT, "xvault-story-pulse-short.mp4");
const POSTER = path.join(OUT, "xvault-story-pulse-poster.png");
const SHEET = path.join(OUT, "xvault-story-pulse-storyboard.png");

fs.mkdirSync(OUT, { recursive: true });

const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
}[char]));
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth = (value) => { const t = clamp(value); return t * t * (3 - 2 * t); };

function textBlock({ x, y, lines, size = 58, weight = 700, fill = "#17131f", anchor = "start", lineHeight = 1.12, opacity = 1, family = "DejaVu Sans" }) {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" opacity="${opacity}">${lines.map((line, index) => `<tspan x="${x}" dy="${index ? size * lineHeight : 0}">${esc(line)}</tspan>`).join("")}</text>`;
}

function shell(body) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop stop-color="#fcfbff"/><stop offset=".55" stop-color="#f7f3ff"/><stop offset="1" stop-color="#eee7ff"/>
      </linearGradient>
      <radialGradient id="glow"><stop stop-color="#7c3aed" stop-opacity=".22"/><stop offset="1" stop-color="#7c3aed" stop-opacity="0"/></radialGradient>
      <filter id="shadow" x="-30%" y="-30%" width="160%" height="180%"><feDropShadow dx="0" dy="24" stdDeviation="28" flood-color="#2b1d4b" flood-opacity=".18"/></filter>
    </defs>
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <circle cx="920" cy="160" r="420" fill="url(#glow)"/>
    <circle cx="80" cy="1760" r="460" fill="url(#glow)" opacity=".55"/>
    ${body}
  </svg>`);
}

function chrome(label) {
  return `<rect x="70" y="70" width="260" height="52" rx="26" fill="#eee7ff" stroke="#d8c7ff"/><circle cx="101" cy="96" r="7" fill="#7c3aed"/>${textBlock({ x: 122, y: 105, lines: [label], size: 19, weight: 800, fill: "#5b21b6" })}`;
}

async function crop(left, top, width, height, targetWidth) {
  return sharp(SOURCE).extract({ left, top, width, height }).resize({ width: targetWidth }).png().toBuffer();
}

async function assets() {
  return {
    betrayal: await crop(355, 548, 728, 315, 940),
    trust: await crop(355, 870, 728, 327, 940),
    warning: await crop(385, 1068, 670, 116, 900),
    logo: await sharp(LOGO).resize(122, 122).png().toBuffer(),
  };
}

async function renderFrame(time, media) {
  let body = chrome("STORY PULSE");
  const comps = [];

  if (time < 3.4) {
    const p = smooth(time / 1.1);
    body += textBlock({ x: 70, y: 370, lines: ["Your character", "forgave him."], size: 86, opacity: p, lineHeight: 1.08 });
    body += textBlock({ x: 70, y: 610, lines: ["But the story never", "showed us why."], size: 67, weight: 600, fill: "#6d28d9", opacity: smooth((time - .7) / 1.1) });
    body += `<rect x="70" y="805" width="${780 * smooth((time - 1.45) / .9)}" height="8" rx="4" fill="#7c3aed"/>`;
    body += textBlock({ x: 70, y: 1725, lines: ["This is the kind of mistake", "that survives five rereads."], size: 37, weight: 500, fill: "#51495f", opacity: smooth((time - 1.5) / 1) });
  } else if (time < 7.4) {
    const p = smooth((time - 3.4) / .7);
    body += textBlock({ x: 70, y: 245, lines: ["Chapter 2"], size: 34, weight: 800, fill: "#7c3aed", opacity: p });
    body += textBlock({ x: 70, y: 340, lines: ["She feels betrayed", "and pulls away."], size: 68, opacity: p });
    body += `<rect x="50" y="520" width="980" height="520" rx="34" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    comps.push({ input: media.betrayal, left: 70, top: 555, blend: "over" });
    body += textBlock({ x: 70, y: 1190, lines: ["The emotional break is clear."], size: 42, weight: 600, fill: "#51495f", opacity: smooth((time - 4.4) / .8) });
  } else if (time < 12) {
    const p = smooth((time - 7.4) / .7);
    body += textBlock({ x: 70, y: 245, lines: ["Chapter 3"], size: 34, weight: 800, fill: "#7c3aed", opacity: p });
    body += textBlock({ x: 70, y: 340, lines: ["Suddenly, she trusts", "him again."], size: 68, opacity: p });
    body += `<rect x="50" y="520" width="980" height="545" rx="34" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    comps.push({ input: media.trust, left: 70, top: 555, blend: "over" });
    body += textBlock({ x: 70, y: 1210, lines: ["What earned that change?"], size: 48, weight: 700, fill: "#6d28d9", opacity: smooth((time - 8.8) / .8) });
  } else if (time < 16.4) {
    const p = smooth((time - 12) / .7);
    body += textBlock({ x: 70, y: 275, lines: ["Xvault catches the", "missing emotional beat."], size: 68, opacity: p });
    body += `<rect x="50" y="590" width="980" height="370" rx="34" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    comps.push({ input: media.warning, left: 90, top: 690, blend: "over" });
    body += textBlock({ x: 70, y: 1130, lines: ["Not a grammar check.", "A story check."], size: 56, weight: 700, fill: "#6d28d9", opacity: smooth((time - 13.2) / .9) });
  } else {
    const p = smooth((time - 16.4) / .8);
    body += `<rect x="439" y="250" width="202" height="202" rx="55" fill="#ffffff" filter="url(#shadow)" opacity="${p}"/>`;
    comps.push({ input: media.logo, left: 479, top: 290, blend: "over" });
    body += textBlock({ x: 540, y: 655, lines: ["Your story.", "Remembered."], size: 82, anchor: "middle", opacity: p, lineHeight: 1.08 });
    body += textBlock({ x: 540, y: 920, lines: ["See what changed.", "See what the draft skipped."], size: 40, weight: 500, fill: "#51495f", anchor: "middle", opacity: smooth((time - 17.2) / .8) });
    body += `<rect x="270" y="1110" width="540" height="100" rx="50" fill="#19151f" opacity="${smooth((time - 17.5) / .7)}"/>`;
    body += textBlock({ x: 540, y: 1174, lines: ["Try Xvault Studio"], size: 31, weight: 800, fill: "#ffffff", anchor: "middle", opacity: smooth((time - 17.5) / .7) });
    body += textBlock({ x: 540, y: 1340, lines: ["xvault.dev"], size: 38, weight: 800, fill: "#6d28d9", anchor: "middle", opacity: smooth((time - 17.8) / .7) });
    body += textBlock({ x: 540, y: 1420, lines: ["No card required"], size: 23, weight: 600, fill: "#746b80", anchor: "middle", opacity: smooth((time - 18.1) / .7) });
  }

  const raw = await sharp(shell(body)).composite(comps).ensureAlpha().raw().toBuffer();
  return raw;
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
  const sampleRate = 48000;
  const total = DURATION * sampleRate;
  const pcm = Buffer.alloc(total * 4);
  const chordSets = [[146.83, 174.61, 220], [130.81, 164.81, 196], [116.54, 146.83, 174.61], [123.47, 155.56, 196]];
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    const chord = chordSets[Math.floor(t / 5) % chordSets.length];
    const fade = Math.min(1, t / 1.2, (DURATION - t) / 1.4);
    let sample = 0;
    for (const frequency of chord) sample += Math.sin(2 * Math.PI * frequency * t) * .045;
    const pulsePhase = t % 2.5;
    if (pulsePhase < .12) sample += Math.sin(2 * Math.PI * 72 * pulsePhase) * Math.exp(-pulsePhase * 24) * .08;
    sample *= fade;
    const value = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
    pcm.writeInt16LE(value, i * 4);
    pcm.writeInt16LE(value, i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(AUDIO, Buffer.concat([header, pcm]));
}

async function main() {
  const media = await assets();
  console.log(`Rendering ${FPS * DURATION} portrait frames`);
  await run("gst-launch-1.0", ["-q", "fdsrc", "!", "rawvideoparse", "format=rgba", `width=${WIDTH}`, `height=${HEIGHT}`, `framerate=${FPS}/1`, "!", "videoconvert", "!", "video/x-raw,format=I420", "!", "x264enc", "bitrate=4800", "speed-preset=veryfast", "key-int-max=48", "!", "h264parse", "!", "mp4mux", "faststart=true", "!", "filesink", `location=${SILENT}`], async (stream) => {
    for (let frame = 0; frame < FPS * DURATION; frame += 1) {
      const raw = await renderFrame(frame / FPS, media);
      if (!stream.write(raw)) await new Promise((resolve) => stream.once("drain", resolve));
      if (frame % 120 === 0) console.log(`${Math.round(frame / (FPS * DURATION) * 100)}%`);
    }
    stream.end();
  });
  writeAudio();
  await run("gst-launch-1.0", ["-q", "filesrc", `location=${SILENT}`, "!", "qtdemux", "name=video", "video.video_0", "!", "queue", "!", "h264parse", "!", "mux.", "filesrc", `location=${AUDIO}`, "!", "wavparse", "!", "audioconvert", "!", "audioresample", "!", "voaacenc", "bitrate=128000", "!", "aacparse", "!", "queue", "!", "mux.", "mp4mux", "name=mux", "faststart=true", "!", "filesink", `location=${FINAL}`]);

  const posterRaw = await renderFrame(13.8, media);
  await sharp(posterRaw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).png().toFile(POSTER);
  const times = [1.8, 5.3, 9.3, 13.8, 18.1];
  const thumbs = [];
  for (const time of times) {
    const raw = await renderFrame(time, media);
    thumbs.push(await sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } }).resize(270, 480).png().toBuffer());
  }
  await sharp({ create: { width: 1350, height: 480, channels: 4, background: "#f7f3ff" } })
    .composite(thumbs.map((input, index) => ({ input, left: index * 270, top: 0 })))
    .png().toFile(SHEET);
  console.log(`Finished ${FINAL}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
