// End-to-end flow at 600x800 with JavaScript disabled, as on the Kindle browser.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const pin = () => fs.readFileSync(path.join(process.env.E2E_DATA_DIR!, 'e2e-pin.txt'), 'utf8').trim();

test('pair, read, ask AI, back to book, revise, daily', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/pair$/);
  await page.fill('#pin', pin());
  await page.click('button[type=submit]');
  await expect(page.locator('.masthead')).toHaveText('AVIATO');

  // Library -> book -> reader
  await page.click('text=My library');
  await page.click('text=The Salt Clockmaker');
  await page.click('text=Start reading');
  await expect(page.locator('.reader')).toBeVisible();
  await page.screenshot({ path: 'test-results/reader.png' });

  // Next page, then back
  await page.click('a:has-text("Next")');
  await page.click('a:has-text("Previous")');

  // Tap a passage -> actions -> Explain simply (demo mode answers without a model)
  await page.locator('.reader a.p').first().click();
  await expect(page.locator('text=Explain simply')).toBeVisible();
  await page.screenshot({ path: 'test-results/actions.png' });
  await page.click('button:has-text("Explain simply")');
  await expect(page.locator('.answer')).toBeVisible();
  await expect(page.locator('text=Demo')).toBeVisible();
  await page.screenshot({ path: 'test-results/answer.png' });
  await page.click('text=Back to book');
  await expect(page.locator('.reader')).toBeVisible();

  // Nothing on the page may overflow horizontally at 600px
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(overflow).toBeLessThanOrEqual(600);

  await page.goto('/revise');
  await expect(page.locator('body')).toContainText(/revision|cards|done/i);
  await page.goto('/daily');
  await expect(page.locator('body')).toContainText(/Aviato Daily|edition/i);
});
