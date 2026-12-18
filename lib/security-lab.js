'use strict';

const crypto = require('node:crypto');

const EXPECTED = new Set(['allowed', 'blocked', 'warning']);
const OBSERVED = new Set(['allowed', 'blocked', 'warning', 'inconclusive']);

function clean(value, max = 500) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

function validateObservation(input) {
  const website = clean(input?.website, 2048);
  const category = clean(input?.category, 100);
  const expected = clean(input?.expected, 20).toLowerCase();
  const observed = clean(input?.observed, 20).toLowerCase();
  const approvalReference = clean(input?.approvalReference, 120);
  const notes = clean(input?.notes, 2000);
  const evidenceFile = clean(input?.evidenceFile, 180);

  let parsed;
  try { parsed = new URL(website); } catch { throw new Error('Enter a valid website URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Use an HTTP or HTTPS website URL without embedded credentials.');
  }
  if (!EXPECTED.has(expected)) throw new Error('Expected result must be allowed, blocked or warning.');
  if (!OBSERVED.has(observed)) throw new Error('Observed result must be allowed, blocked, warning or inconclusive.');
  if (!approvalReference) throw new Error('Enter the teacher-provided approval reference for this test.');
  if (evidenceFile && !/^\/api\/security\/evidence\/[a-f0-9-]+\.(png|jpg|webp)$/i.test(evidenceFile)) {
    throw new Error('Evidence image reference is invalid.');
  }

  const result = expected === observed ? 'match' : (observed === 'inconclusive' ? 'inconclusive' : 'mismatch');
  return {
    id: crypto.randomUUID(),
    recordedAt: new Date().toISOString(),
    website: parsed.toString(),
    hostname: parsed.hostname.toLowerCase(),
    category,
    expected,
    observed,
    result,
    approvalReference,
    notes,
    evidenceFile,
    method: 'manual-observation'
  };
}

module.exports = { validateObservation };
