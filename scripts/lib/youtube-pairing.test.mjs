// node --test scripts/lib/youtube-pairing.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pairShorts} from './youtube-pairing.mjs';

test('a title on one Short and one upload pairs them', () => {
  const got = pairShorts([{postId: 'p1', title: 'Export SRT'}], [{videoId: 'v1', title: 'Export SRT'}, {videoId: 'v2', title: 'Other'}]);
  assert.deepEqual(got, {paired: [{postId: 'p1', videoId: 'v1'}], ambiguous: [], unmatched: []});
});

test('two Shorts with one title pair with nothing, so neither gets the other\'s cover', () => {
  const got = pairShorts([{postId: 'p1', title: 'Same'}, {postId: 'p2', title: 'Same'}], [{videoId: 'v1', title: 'Same'}, {videoId: 'v2', title: 'Same'}]);
  assert.deepEqual(got, {paired: [], ambiguous: ['p1', 'p2'], unmatched: []});
});

test('one Short whose title two uploads share is ambiguous', () => {
  const got = pairShorts([{postId: 'p1', title: 'Same'}], [{videoId: 'v1', title: 'Same'}, {videoId: 'v2', title: 'Same'}]);
  assert.deepEqual(got, {paired: [], ambiguous: ['p1'], unmatched: []});
});

test('a Short with no upload of its title is unmatched', () => {
  const got = pairShorts([{postId: 'p1', title: 'Gone'}], [{videoId: 'v1', title: 'Other'}]);
  assert.deepEqual(got, {paired: [], ambiguous: [], unmatched: ['p1']});
});
