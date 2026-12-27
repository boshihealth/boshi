// Uses a fresh Boshi like its first family would, in a real browser at phone size. Run by
// .github/workflows/clean-install.yml. Everything it types is made up.
//
//   node deploy/test/first-run.ts setup   sign in, make a household, log a weight, upload a photo
//   node deploy/test/first-run.ts check   sign in again and find all of it
//
// Needs BOSHI_TEST_URL, BOSHI_TEST_EMAIL and BOSHI_TEST_PASSWORD, and Google Chrome. If something
// goes wrong, a screenshot is left in the folder BOSHI_TEST_SHOTS names.
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Set ${name}.`);
  }
  return value;
};

const url = need('BOSHI_TEST_URL');
const mode = process.argv[2];

// A red dot, as a PNG file.
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==',
  'base64',
);

async function signIn(page: Page): Promise<void> {
  await page.goto(url);
  await page.getByLabel('Email').fill(need('BOSHI_TEST_EMAIL'));
  await page.getByLabel('Password').fill(need('BOSHI_TEST_PASSWORD'));
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const openTab = (page: Page, name: string) => page.getByRole('link', { name }).last().click();

async function setUp(page: Page): Promise<void> {
  await signIn(page);
  const next = () => page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('What should we call your household?').fill('Doe Family');
  await next();
  await page.getByLabel('First name').first().fill('Jane');
  await page.getByLabel('Last name').first().fill('Doe');
  await page.getByRole('button', { name: 'Add a family member' }).click();
  await page.getByLabel('First name').last().fill('John');
  await next();
  await page
    .getByText(/anonymous usage data/)
    .first()
    .waitFor();
  await next();
  await page.getByRole('button', { name: 'Create household' }).click();
  await page.getByText('Quick log').waitFor();
  console.log('made a household');

  await openTab(page, 'Labs & Logs');
  await page.getByRole('button', { name: 'Log data' }).click();
  await page.getByRole('menuitem', { name: 'Weight' }).click();
  await page.getByRole('dialog').getByLabel('Weight').fill('140');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('All entries').waitFor();
  console.log('logged a weight');

  await openTab(page, 'Documents');
  await page
    .getByRole('button', { name: /Upload/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PHOTO });
  await dialog.getByLabel('What kind of document is it?').selectOption({ index: 1 });
  await dialog.getByLabel(/^Title/).fill('Test photo');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Open Test photo' }).waitFor();
  console.log('uploaded a photo');
}

async function check(page: Page): Promise<void> {
  await signIn(page);
  await page.getByText('Quick log').waitFor();
  await page.getByText('Doe Family').first().waitFor();

  await openTab(page, 'Labs & Logs');
  await page.getByText('140.0 lb').first().waitFor();
  console.log('found the weight');

  await openTab(page, 'Documents');
  await page.getByRole('button', { name: 'Open Test photo' }).click();
  const image = page.getByRole('dialog').locator('img');
  await image.waitFor();
  // Loaded, not just there: the link to the file has to work through Boshi's own address.
  await page.waitForFunction(() => {
    const img = document.querySelector<HTMLImageElement>('[role=dialog] img');
    return img !== null && img.complete && img.naturalWidth > 0;
  });
  console.log('opened the photo');
}

if (mode !== 'setup' && mode !== 'check') {
  throw new Error('Say "setup" or "check".');
}
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
page.setDefaultTimeout(60_000);
try {
  await (mode === 'setup' ? setUp(page) : check(page));
} catch (err) {
  const folder = process.env.BOSHI_TEST_SHOTS;
  if (folder) {
    await page.screenshot({ path: join(folder, `${mode}.png`), fullPage: true });
  }
  throw err;
} finally {
  await browser.close();
}
