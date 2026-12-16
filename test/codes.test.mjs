import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newShortCode, parseShortCode, formatShortCode, shortCodeSecrets, SHORT_ALPHABET } from '../js/crypto.js';

test('short recovery codes: 10 unambiguous characters, evenly spread', () => {
  const counts = {};
  for (let i = 0; i < 3000; i++) {
    const c = newShortCode();
    assert.match(c, /^[2-9A-HJKMNP-Z]{10}$/);
    for (const ch of c) counts[ch] = (counts[ch] || 0) + 1;
  }
  assert.equal(Object.keys(counts).length, SHORT_ALPHABET.length);
  for (const n of Object.values(counts)) assert.ok(n > 700 && n < 1250, `count ${n}`);
});

test('short codes are read forgivingly but strictly', () => {
  assert.equal(parseShortCode('k7qm4-xpr2t'), 'K7QM4XPR2T');
  assert.equal(parseShortCode(' K7QM4 XPR2T '), 'K7QM4XPR2T');
  assert.equal(parseShortCode(formatShortCode('K7QM4XPR2T')), 'K7QM4XPR2T');
  assert.equal(parseShortCode('K7QM4-XPR2'), null); // too short
  assert.equal(parseShortCode('K7QM0-XPR2T'), null); // 0 is never used
  assert.equal(parseShortCode('BR1.eyJ1Ijoi'), null);
});

test('a code always maps to the same record and key; different codes do not', async () => {
  const a = await shortCodeSecrets('K7QM4XPR2T');
  const b = await shortCodeSecrets('K7QM4XPR2T');
  const c = await shortCodeSecrets('K7QM4XPR2U');
  assert.deepEqual(a, b);
  assert.notEqual(a.docId, c.docId);
  assert.notEqual(a.key, c.key);
  assert.notEqual(a.docId, a.key);
  assert.ok(a.docId.length >= 40);
});
