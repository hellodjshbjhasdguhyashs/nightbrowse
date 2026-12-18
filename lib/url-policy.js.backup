'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function ipv4ToNumber(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

const IPV4_NON_PUBLIC = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].map(([network, prefix]) => ({ base: ipv4ToNumber(network), mask: (0xffffffff << (32 - prefix)) >>> 0 }));

function expandIPv6(address) {
  let input = address.toLowerCase().split('%')[0];
  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    const ipv4 = ipv4ToNumber(input.slice(lastColon + 1));
    if (ipv4 === null) return null;
    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = input.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => parseInt(group, 16));
}

function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const numeric = ipv4ToNumber(address);
    if (numeric === null) return false;
    return !IPV4_NON_PUBLIC.some(({ base, mask }) => ((numeric & mask) >>> 0) === ((base & mask) >>> 0));
  }
  if (version === 6) {
    const groups = expandIPv6(address);
    if (!groups) return false;
    if (groups.slice(0, 5).every((value) => value === 0) && groups[5] === 0xffff) {
      const embedded = `${groups[6] >>> 8}.${groups[6] & 255}.${groups[7] >>> 8}.${groups[7] & 255}`;
      return isPublicAddress(embedded);
    }
    const value = groups.reduce((result, group) => (result << 16n) | BigInt(group), 0n);
    const globalUnicast = (value >> 125n) === 1n;
    const documentation = (value >> 96n) === BigInt('0x20010db8');
    return globalUnicast && !documentation;
  }
  return false;
}

function normaliseBrowserInput(value) {
  const input = String(value || '').trim();
  if (!input) throw new Error('Enter a website address or search phrase.');
  if (/^https?:\/\//i.test(input)) return new URL(input).toString();
  if (/^[a-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/i.test(input) && input.includes('.')) {
    return new URL(`https://${input}`).toString();
  }
  return null;
}

function hostIsAllowed(hostname, allowedHosts = []) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return allowedHosts.some((entry) => {
    const approved = String(entry || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return approved && (host === approved || host.endsWith(`.${approved}`));
  });
}

async function inspectPublicHttpUrl(rawUrl, options = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL.' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return { ok: false, reason: 'Only HTTP and HTTPS websites are supported.' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'URLs containing embedded usernames or passwords are not allowed.' };
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || INTERNAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { ok: false, reason: 'Local and internal destinations are blocked by the NightBrowse safety guard.' };
  }

  // Public Internet Mode removes the fixed hostname list, not the public-address checks.
  // It is opt-in and separately gated by the isolated-test-environment setting in server.js.
  if (options.allowAnyPublic !== true && !hostIsAllowed(hostname, options.allowedHosts || [])) {
    return { ok: false, reason: 'This hostname is not on the teacher-approved NightBrowse allowlist.' };
  }

  if (net.isIP(hostname)) {
    if (!isPublicAddress(hostname)) {
      return { ok: false, reason: 'Private or reserved IP destinations are blocked by the NightBrowse safety guard.' };
    }
    return { ok: true, url: url.toString() };
  }

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return { ok: false, reason: 'The website hostname could not be resolved.' };
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    return { ok: false, reason: 'The website resolves to a private or reserved address and was blocked by the NightBrowse safety guard.' };
  }
  return { ok: true, url: url.toString() };
}

module.exports = { inspectPublicHttpUrl, normaliseBrowserInput, isPublicAddress, hostIsAllowed };
