#!/usr/bin/env node
/**
 * thumbnails.mjs — the thumbnail-owner agent's one script: covers for every published
 * SmartCaptions Instagram Reel and YouTube Short, put live and checked live. The cover rules
 * (picture, format, hook) and the BrAInd columns read here are the contract in MarketingContentCreation
 * docs/content-factory/contracts.md §7.
 *
 * Usage: node scripts/thumbnails.mjs <step> --posts <postiz-posts.json> [options]
 *
 * Steps:
 *   status          List every published Reel/Short with its cover and live state (default)
 *   render          Write the new covers into the output folder (skips covers already there)
 *   auth            One-time YouTube sign-in: prints a Google consent link for the owner, stores the token
 *   apply-youtube   Set each Short's thumbnail through the YouTube Data API (keeps a copy of the old one)
 *   verify          Compare each Short's live public thumbnail with its new cover
 *   ig-pack         Copy the Reels' covers and a checklist into the pack folder for the owner's phone
 *   compare <a> <b> Print whether two pictures match (perceptual hash), for live Instagram checks
 *
 * Options:
 *   --posts <file>  Postiz's post list as JSON: the public API's GET /posts answer ({posts: [...]})
 *                   or the Postiz MCP postsListTool output ({output: {posts: [...]}}). Every step
 *                   except auth and compare needs one; without --posts, the last list given is used
 *                   (and its age printed). Only PUBLISHED Instagram/YouTube posts count.
 *   --db <file>     BrAInd's database (default ~/.local/share/braind/braind.db)
 *   --out <dir>     Covers and state (default ~/.local/share/smartcaptions-thumbnails)
 *   --pack <dir>    Instagram pack folder (default: OneDrive "SmartCaptions covers/instagram")
 *   --dry-run       apply-youtube: show what would change, change nothing
 *
 * YouTube credentials live in ~/.config/smartcaptions-thumbnails/ (client_secret.json from the owner,
 * token.json written by `auth`, both mode 600). They are never printed.
 */
import {execFileSync} from 'node:child_process';
import {chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pairShorts} from './lib/youtube-pairing.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = homedir();
const CRED_DIR = join(HOME, '.config', 'smartcaptions-thumbnails');
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
/** Covers: Reels get the 9:16 cover, Shorts the 16:9 one YouTube's search and home pages show */
const FORMAT = {instagram: 'portrait', youtube: 'landscape'};
/** Two pictures whose 64-bit difference hashes differ in at most this many bits are the same picture */
const SAME = 10;

const argv = process.argv.slice(2);
const step = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'status';
const opt = (flag, fallback = null) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : fallback;
};
const OUT = resolve(opt('--out', join(HOME, '.local', 'share', 'smartcaptions-thumbnails')));
const DB = resolve(opt('--db', join(HOME, '.local', 'share', 'braind', 'braind.db')));
const PACK = resolve(opt('--pack', '/mnt/c/Users/Moc/OneDrive/SmartCaptions covers/instagram'));
const fail = (sentence) => {
  console.error(`thumbnails: ${sentence}`);
  process.exit(1);
};

// ─── the posts ───────────────────────────────────────────────────────────────

const stripMarks = (text) => (text ?? '').replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
const isVideo = (file) => /\.(mp4|mov|webm)$/i.test(file ?? '');

/** Every published Instagram Reel and YouTube Short that BrAInd made, newest first */
async function publishedVideos() {
  // The last list given is kept, so a later run without --posts still works and says how old it is
  const saved = join(OUT, 'posts.json');
  const file = opt('--posts') ?? (existsSync(saved) ? saved : null);
  if (!file) fail('--posts <file> is required: save Postiz\'s post list (postsListTool, or GET /posts) as JSON first.');
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`cannot read the Postiz post list ${file}: ${err.message}`);
  }
  const posts = parsed.posts ?? parsed.output?.posts;
  if (!Array.isArray(posts)) fail(`${file} holds no "posts" list.`);
  if (file === saved) {
    const hours = Math.round((Date.now() - statSync(saved).mtimeMs) / 3_600_000);
    console.log(`thumbnails: using the post list saved ${hours} hours ago; pass --posts with a fresh one to include newer posts.`);
  } else {
    mkdirSync(OUT, {recursive: true});
    copyFileSync(file, saved);
  }
  // node:sqlite prints an "experimental" warning on load; it says nothing about this run
  const emit = process.emitWarning;
  process.emitWarning = (warning, ...rest) => (String(warning).includes('SQLite') ? undefined : emit.call(process, warning, ...rest));
  const {DatabaseSync} = await import('node:sqlite');
  if (!existsSync(DB)) fail(`BrAInd's database ${DB} does not exist.`);
  const db = new DatabaseSync(DB, {readOnly: true});
  const idea = db.prepare('select id, channel, language, hook, title, media, stills from Idea where postizPostId = ?');
  const items = [];
  for (const post of posts) {
    const channel = post.platform ?? post.integration?.providerIdentifier;
    if (post.state !== 'PUBLISHED' || !['instagram', 'youtube'].includes(channel)) continue;
    const row = idea.get(post.id);
    if (!row) continue; // not made by BrAInd
    const media = JSON.parse(row.media || '[]');
    if (!isVideo(media[0])) continue; // a carousel: pictures, no video
    const stills = JSON.parse(row.stills || '[]').map((s) => s.path);
    const picture = stills.find((p) => existsSync(p)) ?? media[0];
    items.push({
      postId: post.id,
      channel,
      date: post.publishDate,
      ideaId: row.id,
      language: row.language,
      hook: stripMarks(row.hook),
      title: stripMarks(post.settings?.title ?? row.title ?? ''),
      caption: stripMarks((post.content ?? '').replace(/<[^>]+>/g, ' ')),
      picture,
      cover: join(OUT, 'covers', `${channel}-${post.id}.jpg`),
    });
  }
  db.close();
  return items.sort((a, b) => b.date.localeCompare(a.date));
}

// ─── state ───────────────────────────────────────────────────────────────────

const STATE = join(OUT, 'state.json');
const loadState = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {youtube: {}});
const saveState = (state) => {
  mkdirSync(OUT, {recursive: true});
  writeFileSync(STATE, JSON.stringify(state, null, 2));
};

// ─── pictures ────────────────────────────────────────────────────────────────

/** 64-bit difference hash of a picture (optionally cropped first), as a bit string */
function dhash(file, crop = null) {
  const filters = [crop, 'scale=9:8', 'format=gray'].filter(Boolean).join(',');
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', filters, '-f', 'rawvideo', '-'], {stdio: ['ignore', 'pipe', 'pipe']});
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += raw[y * 9 + x] > raw[y * 9 + x + 1] ? '1' : '0';
  return bits;
}
const distance = (a, b) => [...a].filter((bit, i) => bit !== b[i]).length;
/** YouTube's hqdefault.jpg is 480×360 with the 16:9 picture between black bars */
const HQ_CROP = 'crop=480:270:0:45';

async function download(url, file) {
  const res = await fetch(url, {signal: AbortSignal.timeout(60_000)});
  if (!res.ok) return false;
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return true;
}

// ─── YouTube ─────────────────────────────────────────────────────────────────

function clientSecret() {
  const file = join(CRED_DIR, 'client_secret.json');
  if (!existsSync(file)) {
    fail(`no YouTube client: the owner saves the Desktop OAuth client's JSON as ${file} (see the agent's setup steps).`);
  }
  const json = JSON.parse(readFileSync(file, 'utf8'));
  return json.installed ?? json.web;
}

async function accessToken() {
  const tokenFile = join(CRED_DIR, 'token.json');
  if (!existsSync(tokenFile)) fail('not signed in to YouTube: run `node scripts/thumbnails.mjs auth` and have the owner approve it.');
  const {refresh_token} = JSON.parse(readFileSync(tokenFile, 'utf8'));
  const client = clientSecret();
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({client_id: client.client_id, client_secret: client.client_secret, refresh_token, grant_type: 'refresh_token'}),
  });
  const body = await res.json();
  if (!res.ok) fail(`Google refused the stored YouTube sign-in (${body.error ?? res.status}); run auth again.`);
  return body.access_token;
}

async function youtube(token, pathAndQuery) {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${pathAndQuery}`, {headers: {Authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(60_000)});
  const body = await res.json();
  if (!res.ok) fail(`YouTube answered ${res.status} to ${pathAndQuery.split('?')[0]}: ${body.error?.message ?? 'no reason given'}`);
  return body;
}

/** Every upload on the signed-in channel, with its title (marks stripped) */
async function channelUploads(token) {
  const channel = await youtube(token, 'channels?part=contentDetails&mine=true');
  const uploads = channel.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) fail('the signed-in Google account has no YouTube channel.');
  const list = [];
  let page = '';
  do {
    const answer = await youtube(token, `playlistItems?part=snippet&maxResults=50&playlistId=${uploads}${page ? `&pageToken=${page}` : ''}`);
    for (const item of answer.items ?? []) list.push({videoId: item.snippet.resourceId.videoId, title: stripMarks(item.snippet.title)});
    page = answer.nextPageToken ?? '';
  } while (page);
  return list;
}

async function auth() {
  const client = clientSecret();
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
  })}`;
  console.log(`Open this link in the browser signed in to the SmartCaptions YouTube channel and approve:\n${url}`);
  const code = await new Promise((done) => {
    const timer = setTimeout(() => done({error: 'no answer within 15 minutes'}), 15 * 60_000);
    server.on('request', (req, res) => {
      const params = new URL(req.url, redirect).searchParams;
      const got = params.get('code');
      const refused = params.get('error');
      if (!got && !refused) return res.end('Waiting for Google\'s answer.');
      res.end(got ? 'Signed in. You can close this tab.' : 'Sign-in was not approved. You can close this tab.');
      clearTimeout(timer);
      done(got ?? {error: refused});
    });
  });
  server.close();
  if (typeof code !== 'string') fail(`YouTube sign-in did not finish (${code.error}); run auth again.`);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({code, client_id: client.client_id, client_secret: client.client_secret, redirect_uri: redirect, grant_type: 'authorization_code'}),
  });
  const body = await res.json();
  if (!res.ok || !body.refresh_token) fail(`Google did not give a lasting sign-in (${body.error ?? res.status}).`);
  const tokenFile = join(CRED_DIR, 'token.json');
  writeFileSync(tokenFile, JSON.stringify({refresh_token: body.refresh_token, scope: body.scope}), {mode: 0o600});
  chmodSync(tokenFile, 0o600);
  console.log(`thumbnails: signed in; the token is in ${tokenFile}.`);
}

// ─── steps ───────────────────────────────────────────────────────────────────

function render(items) {
  let made = 0;
  for (const item of items) {
    if (existsSync(item.cover)) continue;
    try {
      execFileSync(process.execPath, [
        join(ROOT, 'scripts', 'render-thumbnail.mjs'),
        '--title', item.hook,
        '--language', item.language,
        '--image', item.picture,
        '--format', FORMAT[item.channel],
        '--out', item.cover,
      ], {stdio: ['ignore', 'ignore', 'pipe']});
      made++;
    } catch (err) {
      console.error(`thumbnails: no cover for ${item.channel} ${item.postId}: ${String(err.stderr ?? err.message).trim().split('\n').at(-1)}`);
    }
  }
  console.log(`thumbnails: ${made} covers made, ${items.filter((i) => existsSync(i.cover)).length} of ${items.length} in ${join(OUT, 'covers')}.`);
}

async function applyYoutube(items) {
  const shorts = items.filter((i) => i.channel === 'youtube');
  const missing = shorts.filter((i) => !existsSync(i.cover));
  if (missing.length) fail(`${missing.length} Shorts have no cover yet; run render first.`);
  const token = await accessToken();
  const {paired, ambiguous, unmatched} = pairShorts(shorts, await channelUploads(token));
  const state = loadState();
  const dry = argv.includes('--dry-run');
  mkdirSync(join(OUT, 'replaced'), {recursive: true});
  for (const postId of ambiguous) console.log(`ambiguous  ${postId}  another Short or upload has the same title; set this one by hand`);
  for (const postId of unmatched) console.log(`unmatched  ${postId}  no upload on the channel has this title`);
  for (const {postId, videoId} of paired) {
    const item = shorts.find((s) => s.postId === postId);
    const done = state.youtube[item.postId];
    if (done?.videoId === videoId && done.coverHash === dhash(item.cover)) {
      console.log(`unchanged  ${videoId}  already carries this cover`);
      continue;
    }
    if (dry) {
      console.log(`would set  ${videoId}  ${item.cover}`);
      continue;
    }
    // Keep the thumbnail it replaces, so the change can be undone by hand
    const backup = join(OUT, 'replaced', `${videoId}.jpg`);
    const kept = existsSync(backup) || (await download(`https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`, backup)) || (await download(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, backup));
    if (!kept) {
      console.log(`skipped    ${videoId}  its current thumbnail could not be saved first; try again later`);
      continue;
    }
    const res = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}&uploadType=media`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg'},
      body: readFileSync(item.cover),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      console.log(`failed     ${videoId}  YouTube answered ${res.status}: ${body.error?.message ?? 'no reason given'}`);
      continue;
    }
    state.youtube[item.postId] = {videoId, coverHash: dhash(item.cover), setAt: new Date().toISOString()};
    saveState(state);
    console.log(`set        ${videoId}  "${item.title}"`);
  }
}

async function verify(items) {
  const state = loadState();
  const tmp = join(OUT, 'live');
  mkdirSync(tmp, {recursive: true});
  let matched = 0;
  const shorts = items.filter((i) => i.channel === 'youtube');
  for (const item of shorts) {
    const videoId = state.youtube[item.postId]?.videoId;
    if (!videoId) {
      console.log(`not set    ${item.postId}  "${item.title}"`);
      continue;
    }
    const live = join(tmp, `${videoId}.jpg`);
    if (!(await download(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg?t=${Date.now()}`, live))) {
      console.log(`no image   ${videoId}`);
      continue;
    }
    const bits = distance(dhash(live, HQ_CROP), dhash(item.cover));
    const same = bits <= SAME;
    if (same) matched++;
    console.log(`${same ? 'live      ' : 'MISMATCH  '} ${videoId}  ${bits} bits apart  https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
  }
  rmSync(tmp, {recursive: true, force: true});
  console.log(`thumbnails: ${matched} of ${shorts.length} Shorts show their new cover live.`);
  if (matched !== shorts.length) process.exitCode = 2;
}

function igPack(items) {
  const reels = items.filter((i) => i.channel === 'instagram');
  const missing = reels.filter((i) => !existsSync(i.cover));
  if (missing.length) fail(`${missing.length} Reels have no cover yet; run render first.`);
  mkdirSync(PACK, {recursive: true});
  for (const old of readdirSync(PACK)) if (/^\d{2}_.*\.jpg$/.test(old)) rmSync(join(PACK, old));
  const rows = reels.map((item, n) => {
    const words = item.caption.split(' ').slice(0, 6).join(' ');
    const safe = words.replace(/[\\/:*?"<>|]/g, '').slice(0, 40).trim();
    const name = `${String(n + 1).padStart(2, '0')}_${item.date.slice(0, 10)}_${safe}.jpg`;
    copyFileSync(item.cover, join(PACK, name));
    return `| ${n + 1} | ${item.date.slice(0, 10)} | ${words} | ${name} | [ ] |`;
  });
  writeFileSync(
    join(PACK, 'CHECKLIST.md'),
    [
      '# Instagram Reel covers',
      '',
      `${reels.length} Reels, newest first. Picture posts (carousels) sit between them on the grid and are not`,
      'listed, so find each Reel by its date and first words. For each one: open the Reel on your profile',
      '→ ⋯ → Edit → Edit cover → Add from camera roll → pick the file below → Done → Done.',
      'The covers are 9:16; the grid shows their middle 4:5, where the hook and the logo sit.',
      '',
      '| # | Posted | Caption starts | File | Done |',
      '|---|--------|----------------|------|------|',
      ...rows,
      '',
    ].join('\n'),
  );
  console.log(`thumbnails: ${reels.length} covers and CHECKLIST.md in ${PACK}`);
}

function status(items) {
  const state = loadState();
  for (const item of items) {
    const cover = existsSync(item.cover) ? 'cover ' : 'none  ';
    const live = item.channel === 'youtube'
      ? (state.youtube[item.postId] ? `set on ${state.youtube[item.postId].videoId}` : 'new cover not set yet')
      : 'live state unknown: the owner sets it in the app';
    console.log(`${item.channel.padEnd(9)} ${item.date.slice(0, 10)}  ${item.postId}  ${cover} ${live}  ${item.hook.slice(0, 50)}`);
  }
  const count = (channel) => items.filter((i) => i.channel === channel).length;
  const set = items.filter((i) => i.channel === 'youtube' && state.youtube[i.postId]).length;
  console.log(`thumbnails: ${count('instagram')} Reels and ${count('youtube')} Shorts published; ${items.filter((i) => existsSync(i.cover)).length} covers made; ${set} Shorts set through the API (run verify to see them live). Reels: the owner sets their covers by hand from ig-pack; nothing here can read them live.`);
}

// ─── main ────────────────────────────────────────────────────────────────────

if (step === 'auth') await auth();
else if (step === 'compare') {
  const [a, b] = argv.slice(1, 3);
  if (!a || !b) fail('compare needs two picture files.');
  const bits = distance(dhash(a), dhash(b));
  console.log(`${bits <= SAME ? 'same' : 'different'} (${bits} of 64 bits apart)`);
  if (bits > SAME) process.exitCode = 2;
} else {
  const steps = {status, render, 'apply-youtube': applyYoutube, verify, 'ig-pack': igPack};
  if (!steps[step]) fail(`unknown step "${step}"; use ${[...Object.keys(steps), 'auth', 'compare'].join(', ')}.`);
  await steps[step](await publishedVideos());
}
