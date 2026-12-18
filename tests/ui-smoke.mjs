import assert from 'node:assert/strict';
import process from 'node:process';
import { chromium } from 'playwright';
import 'dotenv/config';

const token = process.env.NIGHTBROWSE_ACCESS_TOKEN;
const port = process.env.PORT || '3000';
const baseUrl = process.env.NIGHTBROWSE_TEST_URL || `http://127.0.0.1:${port}`;

if (!token || token.length < 32) {
  throw new Error('Set NIGHTBROWSE_ACCESS_TOKEN in .env before running the UI smoke test.');
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

try {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#accessToken').fill(token);
  await page.locator('#loginForm button[type="submit"]').click();
  await page.locator('#appView:not(.hidden)').waitFor({ timeout: 10000 });

  const tabsBefore = await page.locator('.browser-tab').count();
  await page.locator('#newTabButton').click();
  await page.waitForFunction((count) => document.querySelectorAll('.browser-tab').length === count + 1, tabsBefore);
  assert.equal(await page.locator('.browser-tab').count(), tabsBefore + 1);

  await page.locator('#securityButton').click();
  await page.locator('#securityPanel:not(.hidden)').waitFor();
  await page.locator('#observationForm').waitFor();

  console.log('NightBrowse UI smoke test passed: login, tabs, and Security Lab panel.');
} finally {
  await browser.close();
}
