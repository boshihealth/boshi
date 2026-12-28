// Uses a fresh Boshi like its first family would, in a real browser at phone size. Run by
// .github/workflows/clean-install.yml. Everything it types is made up.
//
//   node deploy/test/first-run.ts setup   sign in, make a household, log a weight, upload a photo
//   node deploy/test/first-run.ts check   sign in again and find all of it
//   node deploy/test/first-run.ts delete  delete a family member, and only their records
//   node deploy/test/first-run.ts second  make a second household, and switch back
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

  await uploadPhoto(page, 'Test photo');
}

/** For whoever the page is about. */
async function uploadPhoto(page: Page, title: string): Promise<void> {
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
  await dialog.getByLabel(/^Title/).fill(title);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: `Open ${title}` }).waitFor();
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

/** Asks Medplum itself, as the person signed in to the page. Returns the HTTP status and the body. */
const ask = (page: Page, path: string) =>
  page.evaluate(async (address) => {
    const { accessToken } = JSON.parse(localStorage.getItem('activeLogin') ?? '{}') as {
      accessToken?: string;
    };
    const response = await fetch(address, {
      headers: { authorization: `Bearer ${accessToken ?? ''}` },
      cache: 'no-store',
    });
    const text = await response.text();
    return { status: response.status, text };
  }, path);

function expectThat(ok: boolean, what: string): void {
  if (!ok) {
    throw new Error(`Not so: ${what}`);
  }
}

async function deleteJohn(page: Page): Promise<void> {
  await signIn(page);
  await page.getByText('Quick log').waitFor();
  await page.getByRole('link', { name: /John/ }).click();
  await page.waitForURL(/\/members\/[^/]+\/summary/);
  const john = /members\/([^/]+)/.exec(page.url())?.[1] ?? '';
  await uploadPhoto(page, 'John photo');

  const search = await ask(page, `/fhir/R4/DocumentReference?patient=Patient/${john}`);
  const documents = JSON.parse(search.text) as {
    entry?: { resource: { id: string; content: { attachment: { url: string } }[] } }[];
  };
  const document = documents.entry?.[0]?.resource;
  // Medplum gives a signed link; the file's ID is the part after /storage/ or Binary/.
  const file = /(?:storage|Binary)\/([0-9a-f-]{36})/.exec(
    document?.content[0]?.attachment.url ?? '',
  )?.[1];
  expectThat(!!document && !!file, 'John has a document with a file');
  const johns = [
    `/fhir/R4/Patient/${john}`,
    `/fhir/R4/DocumentReference/${document?.id ?? ''}`,
    `/fhir/R4/Binary/${file ?? ''}`,
  ];
  for (const path of johns) {
    const { status } = await ask(page, path);
    expectThat(status === 200, `${path.split('/')[3] ?? ''} is there before (${String(status)})`);
  }

  await page.goto(`${url}/settings`);
  await page.getByRole('button', { name: /^Delete John/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Type John to confirm').fill('John');
  await dialog.getByRole('button', { name: 'Delete for good' }).click();
  await page.getByRole('button', { name: /^Delete John/ }).waitFor({ state: 'detached' });

  for (const path of johns) {
    const { status } = await ask(page, path);
    expectThat(
      status === 404 || status === 410,
      `${path.split('/')[3] ?? ''} is gone (${String(status)})`,
    );
  }
  const history = await ask(page, `${johns[1] ?? ''}/_history`);
  expectThat(!history.text.includes('John photo'), 'no earlier version is left');
  console.log('deleted John and everything about John');
}

async function secondHousehold(page: Page): Promise<void> {
  await signIn(page);
  await page.getByText('Quick log').waitFor();
  await page.goto(`${url}/settings`);
  await page.getByRole('button', { name: 'Create another household' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Household name').fill('Lee Family');
  await dialog.getByLabel('Your password').fill(need('BOSHI_TEST_PASSWORD'));
  await dialog.getByRole('button', { name: 'Create and open' }).click();
  await page.getByText('Lee Family').first().waitFor();
  await page.getByText('Quick log').waitFor();
  console.log('made a second household');

  await openTab(page, 'Labs & Logs');
  await page.getByText(/No weight logged yet/).waitFor();
  const seen = JSON.parse((await ask(page, '/fhir/R4/Patient')).text) as { entry?: unknown[] };
  expectThat(seen.entry?.length === 1, 'only Jane is in the second household');
  console.log('found nothing from the first household in it');

  await page.getByRole('button', { name: /Settings and sign out/ }).click();
  await page.getByRole('menuitem', { name: 'Switch household' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Doe Family/ })
    .click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByText('Doe Family').first().waitFor();
  await openTab(page, 'Labs & Logs');
  await page.getByText('140.0 lb').first().waitFor();
  console.log('switched back, without a password');
}

const modes = { setup: setUp, check, delete: deleteJohn, second: secondHousehold };
if (mode !== 'setup' && mode !== 'check' && mode !== 'delete' && mode !== 'second') {
  throw new Error('Say "setup", "check", "delete" or "second".');
}
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
page.setDefaultTimeout(60_000);
try {
  await modes[mode](page);
} catch (err) {
  const folder = process.env.BOSHI_TEST_SHOTS;
  if (folder) {
    await page.screenshot({ path: join(folder, `${mode}.png`), fullPage: true });
  }
  throw err;
} finally {
  await browser.close();
}
