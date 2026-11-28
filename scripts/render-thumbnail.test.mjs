// node --test scripts/render-thumbnail.test.mjs — the CLI's inputs, failures and temp-directory hygiene
import {describe, test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'render-thumbnail.mjs');
// A 1×1 PNG: enough for the script, which only reads and encodes the still
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/**
 * Run the real script with a fake `npx` first on PATH and a private TMPDIR, so the test needs no
 * Remotion and does not look at the shared /tmp. The fake gets
 * `remotion still <composition> <out> --props=<file> ...`; it records its arguments and the props
 * it was given, then runs `npxBody` (which may write "$4", the output).
 */
const run = ({npxBody = 'printf x > "$4"', args, files = {}} = {}) => {
  const base = mkdtempSync(join(tmpdir(), 'render-thumbnail-test-'));
  try {
    const bin = join(base, 'bin');
    const scratch = join(base, 'tmp');
    mkdirSync(bin);
    mkdirSync(scratch);
    for (const [name, content] of Object.entries(files)) writeFileSync(join(base, name), content);
    writeFileSync(
      join(bin, 'npx'),
      `#!/bin/sh\necho "$3" > "${join(base, 'composition')}"\necho "$@" > "${join(base, 'argv')}"\ncp "\${5#--props=}" "${join(base, 'seen.json')}"\n${npxBody}\n`,
    );
    chmodSync(join(bin, 'npx'), 0o755);
    const out = join(base, 'out', 'cover.jpg');
    const fill = (a) => a.map((x) => x.replace('$BASE', base).replace('$OUT', out));
    const result = spawnSync(process.execPath, [SCRIPT, ...fill(args)], {
      encoding: 'utf8',
      env: {...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: scratch},
    });
    const read = (name) => (existsSync(join(base, name)) ? readFileSync(join(base, name), 'utf8') : null);
    return {
      result,
      outExists: existsSync(out),
      composition: read('composition')?.trim() ?? null,
      argv: read('argv')?.trim() ?? null,
      seenProps: read('seen.json') ? JSON.parse(read('seen.json')) : null,
      leftovers: readdirSync(scratch).filter((name) => name.startsWith('render-thumbnail-')),
    };
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
};

const withStill = (...extra) => ({
  files: {'still.png': PNG},
  args: ['--title', 'Hello', '--language', 'en', '--image', '$BASE/still.png', '--out', '$OUT', ...extra],
});

describe('render-thumbnail.mjs', () => {
  test('a still renders the 9:16 cover by default, with the still as a data URI', () => {
    const {result, outExists, composition, argv, seenProps, leftovers} = run(withStill());
    assert.equal(result.status, 0, result.stderr);
    assert.match(argv, / --image-format=jpeg --jpeg-quality=88$/);
    assert.match(result.stdout, /render-thumbnail: written .*cover\.jpg/);
    assert.equal(outExists, true);
    assert.equal(composition, 'ThumbnailPortrait');
    assert.deepEqual(seenProps, {brandId: 'smartcaptions', title: 'Hello', language: 'en', image: `data:image/png;base64,${PNG.toString('base64')}`});
    assert.deepEqual(leftovers, []);
  });

  test('--format landscape renders the 16:9 composition', () => {
    const {result, composition} = run(withStill('--format', 'landscape'));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(composition, 'Thumbnail');
  });

  test('a failed render exits 1 with one sentence, leaves no output and no temp directory', () => {
    const {result, outExists, leftovers} = run({...withStill(), npxBody: 'printf x > "$4"\necho "Error: no composition" >&2\nexit 1'});
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'render-thumbnail: Remotion still render failed: Error: no composition\n');
    assert.equal(outExists, false);
    assert.deepEqual(leftovers, []);
  });

  test('a cover over 2 MB is refused and removed', () => {
    const {result, outExists} = run({...withStill(), npxBody: 'head -c 2097153 /dev/zero > "$4"'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^render-thumbnail: the cover is 2097153 bytes, over YouTube's 2 MB limit/);
    assert.equal(outExists, false);
  });

  const refusals = [
    ['an empty title', ['--title', '  ', '--language', 'en', '--image', '$BASE/still.png', '--out', '$OUT'], /--title is required/],
    ['an unknown language', ['--title', 'Hi', '--language', 'fr', '--image', '$BASE/still.png', '--out', '$OUT'], /--language must be one of he, en, ar/],
    ['no image', ['--title', 'Hi', '--language', 'en', '--out', '$OUT'], /--image is required/],
    ['a missing image', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/none.png', '--out', '$OUT'], /cannot read the image/],
    ['an unsupported image type', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/still.gif', '--out', '$OUT'], /--image must be a still/],
    ['a video with no frames', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/broken.mp4', '--out', '$OUT'], /could not take a frame from the video/],
    ['an unknown format', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/still.png', '--format', 'square', '--out', '$OUT'], /--format must be portrait or landscape/],
    ['a format named like an object property', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/still.png', '--format', 'constructor', '--out', '$OUT'], /--format must be portrait or landscape/],
    ['an output that is not .jpg or .png', ['--title', 'Hi', '--language', 'en', '--image', '$BASE/still.png', '--out', '$BASE/out/cover.gif'], /--out must end in \.jpg or \.png/],
  ];
  for (const [what, args, message] of refusals) {
    test(`${what} exits 1 with one sentence and writes nothing`, () => {
      const {result, outExists, composition} = run({files: {'still.png': PNG, 'still.gif': PNG, 'broken.mp4': 'not a video'}, args});
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.equal(result.stderr.trim().split('\n').length, 1);
      assert.equal(outExists, false);
      assert.equal(composition, null);
    });
  }
});
