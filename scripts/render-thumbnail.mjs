#!/usr/bin/env node
/**
 * render-thumbnail.mjs — render a Reel/Short cover or its 16:9 YouTube variant.
 *
 * Usage:
 *   node scripts/render-thumbnail.mjs --title "<hook>" --language he|en|ar --image <file> --out <abs.jpg>
 *
 * Options:
 *   --title <text>      The hook shown on the cover (required)
 *   --language <code>   he, en or ar (required)
 *   --image <file>      The video's picture: a still (.png/.jpg/.jpeg/.webp) or the video itself
 *                       (.mp4/.mov/.webm), from which the frame at 40% of its length is taken (required)
 *   --format <f>        portrait (1080×1920, default) or landscape (1280×720)
 *   --brand <id>        Brand id (default: smartcaptions)
 *   --out <path>        Output .jpg (or .png); at most 2 MB, YouTube's thumbnail limit (required)
 *
 * Exit 0 on success, exit 1 with one sentence to stderr on failure; a failure leaves no output file.
 */
import {execFileSync, execSync} from 'node:child_process';
import {accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO_DIR = `${ROOT}/studio`;
const MAX_BYTES = 2 * 1024 * 1024;
const STILL_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp'};
const VIDEO_TYPES = ['.mp4', '.mov', '.webm'];
const COMPOSITIONS = {portrait: 'ThumbnailPortrait', landscape: 'Thumbnail'};

const args = process.argv.slice(2);
const get = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : null;
};
const fail = (sentence) => {
  console.error(`render-thumbnail: ${sentence}`);
  process.exit(1);
};

const title = get('--title')?.trim();
const language = get('--language');
const image = get('--image');
const format = get('--format') ?? 'portrait';
const brandId = get('--brand') ?? 'smartcaptions';
const outPath = get('--out');

if (!title) fail('--title is required and may not be empty.');
if (!['he', 'en', 'ar'].includes(language)) fail('--language must be one of he, en, ar.');
if (!COMPOSITIONS[format]) fail('--format must be portrait or landscape.');
if (!outPath) fail('--out is required (absolute path to .jpg or .png).');
if (!image) fail('--image is required (a still or the video).');
const imageAbs = resolve(image);
const kind = extname(imageAbs).toLowerCase();
if (!STILL_TYPES[kind] && !VIDEO_TYPES.includes(kind)) fail(`--image must be a still (${Object.keys(STILL_TYPES).join(', ')}) or a video (${VIDEO_TYPES.join(', ')}).`);
try {
  accessSync(imageAbs, constants.R_OK);
} catch {
  fail(`cannot read the image ${imageAbs}.`);
}

const outAbs = resolve(outPath);
try {
  mkdirSync(dirname(outAbs), {recursive: true});
} catch (err) {
  fail(`cannot create the output directory: ${err.message}`);
}

const work = mkdtempSync(`${tmpdir()}/render-thumbnail-`);
let failure = null;
try {
  // A video gives the frame at 40% of its length: past the title card, into the work itself
  let picture = imageAbs;
  let type = STILL_TYPES[kind];
  if (!type) {
    picture = `${work}/frame.jpg`;
    type = 'image/jpeg';
    try {
      const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', imageAbs], {stdio: ['ignore', 'pipe', 'pipe']}).toString());
      if (!(seconds > 0)) throw new Error('no duration');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(seconds * 0.4), '-i', imageAbs, '-frames:v', '1', '-q:v', '2', picture], {stdio: ['ignore', 'ignore', 'pipe']});
      statSync(picture);
    } catch {
      throw new Error(`could not take a frame from the video ${imageAbs}.`);
    }
  }
  const propsPath = `${work}/thumbnail-props.json`;
  writeFileSync(propsPath, JSON.stringify({brandId, title, language, image: `data:${type};base64,${readFileSync(picture).toString('base64')}`}));

  // stderr is captured so a failure can name its cause, not just the command that ran.
  try {
    execSync(`npx remotion still ${COMPOSITIONS[format]} "${outAbs}" --props="${propsPath}" --jpeg-quality=88`, {
      cwd: STUDIO_DIR,
      stdio: ['ignore', 'inherit', 'pipe'],
      timeout: 180_000,
    });
  } catch (err) {
    const lines = String(err.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const cause = lines.at(-1) ?? err.message.split('\n')[0];
    throw new Error(`Remotion still render failed: ${cause.slice(0, 200)}`);
  }
  const size = statSync(outAbs).size;
  if (size > MAX_BYTES) throw new Error(`the cover is ${size} bytes, over YouTube's 2 MB limit; write a .jpg instead.`);
} catch (err) {
  failure = err.message;
  rmSync(outAbs, {force: true});
} finally {
  rmSync(work, {recursive: true, force: true});
}
if (failure) fail(failure);

console.log(`render-thumbnail: written ${outAbs}`);
