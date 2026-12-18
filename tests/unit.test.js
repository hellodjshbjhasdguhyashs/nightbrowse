'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normaliseBrowserInput, isPublicAddress, hostIsAllowed } = require('../lib/url-policy');
const { validateObservation } = require('../lib/security-lab');

 test('normaliseBrowserInput adds HTTPS to a plain domain', () => {
  assert.equal(normaliseBrowserInput('example.com'), 'https://example.com/');
});

test('normaliseBrowserInput treats ordinary words as search queries', () => {
  assert.equal(normaliseBrowserInput('space exploration'), null);
});

test('normaliseBrowserInput preserves an explicit HTTPS URL', () => {
  assert.equal(normaliseBrowserInput('https://example.com/path'), 'https://example.com/path');
});

test('loopback and private IPv4 addresses are not public', () => {
  assert.equal(isPublicAddress('127.0.0.1'), false);
  assert.equal(isPublicAddress('192.168.1.20'), false);
  assert.equal(isPublicAddress('10.0.0.4'), false);
});

test('a public IPv4 address is recognised as public', () => {
  assert.equal(isPublicAddress('1.1.1.1'), true);
});

test('security observation stores a manual match with approval reference', () => {
  const observation = validateObservation({
    website: 'https://example.com/',
    category: 'General',
    expected: 'allowed',
    observed: 'allowed',
    approvalReference: 'TEACHER-APPROVED-TEST-01',
    notes: 'Baseline site loaded.'
  });
  assert.equal(observation.result, 'match');
  assert.equal(observation.method, 'manual-observation');
  assert.equal(observation.hostname, 'example.com');
});

test('security observation reports mismatches accurately', () => {
  const observation = validateObservation({
    website: 'https://example.com/',
    expected: 'blocked',
    observed: 'allowed',
    approvalReference: 'TEACHER-APPROVED-TEST-02'
  });
  assert.equal(observation.result, 'mismatch');
});

test('security observation rejects missing approval reference', () => {
  assert.throws(() => validateObservation({
    website: 'https://example.com/', expected: 'blocked', observed: 'blocked'
  }), /approval reference/);
});

test('security observation rejects unsupported URL schemes', () => {
  assert.throws(() => validateObservation({
    website: 'javascript:alert(1)', expected: 'blocked', observed: 'blocked', approvalReference: 'TEST-1'
  }), /HTTP or HTTPS/);
});


test('host allowlist accepts an approved hostname and its subdomains', () => {
  assert.equal(hostIsAllowed('example.com', ['example.com']), true);
  assert.equal(hostIsAllowed('www.example.com', ['example.com']), true);
});

test('host allowlist does not accept lookalike suffixes or arbitrary hosts', () => {
  assert.equal(hostIsAllowed('notexample.com', ['example.com']), false);
  assert.equal(hostIsAllowed('example.org', ['example.com']), false);
  assert.equal(hostIsAllowed('example.com.attacker.test', ['example.com']), false);
});
