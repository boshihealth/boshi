// Uses a fresh Boshi like its first family would, in a real browser at phone size. Run by
// .github/workflows/clean-install.yml. Everything it types is made up.
//
//   node deploy/test/first-run.ts setup   sign in, make a household, log a weight, upload a photo
//   node deploy/test/first-run.ts check   sign in again and find all of it
//   node deploy/test/first-run.ts delete  delete a family member, and only their records
//   node deploy/test/first-run.ts second  make a second household, and switch back
//   node deploy/test/first-run.ts manage  make one for someone else, delete it, hand over the second
//   node deploy/test/first-run.ts login   change the email and password, then delete the last household
//
// Needs BOSHI_TEST_URL, BOSHI_TEST_EMAIL and BOSHI_TEST_PASSWORD, and Google Chrome. If something
// goes wrong, a screenshot is left in the folder BOSHI_TEST_SHOTS names.
import { randomBytes } from 'node:crypto';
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

async function signIn(
  page: Page,
  login = { email: need('BOSHI_TEST_EMAIL'), password: need('BOSHI_TEST_PASSWORD') },
): Promise<void> {
  await page.goto(url);
  await page.getByLabel('Email').fill(login.email);
  await page.getByLabel('Password').fill(login.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const openTab = (page: Page, name: string) => page.getByRole('link', { name }).last().click();

/** Signing in opens the person's own record; Home is one tap from there. */
async function fromOwnRecordToHome(page: Page): Promise<void> {
  await page.waitForURL(/\/members\/[^/]+\/summary/);
  await openTab(page, 'Home');
  await page.getByText('Quick log').waitFor();
}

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
  await fromOwnRecordToHome(page);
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
  await fromOwnRecordToHome(page);
  await page.getByRole('button', { name: /Change who you're looking at/ }).click();
  await page.getByRole('menuitem', { name: /John/ }).click();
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
  await fromOwnRecordToHome(page);
  await page.goto(`${url}/settings`);
  await page.getByRole('button', { name: 'Add new household' }).click();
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
  // Boshi stays on Jane's Labs & Logs. Only the first household has a weight there.
  await page.getByText('140.0 lb').first().waitFor();
  console.log('switched back, without a password');
}

/** Medplum allows five sign-ins a minute from one address. */
const letSignInsRest = (page: Page) => page.waitForTimeout(61_000);

/** Someone invited with a typo in their address: the admin puts it right, and sends a new link. */
async function fixInvite(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Invite someone' }).click();
  await dialog
    .getByLabel(/Who are you inviting/)
    .selectOption({ label: 'Someone new (add them to the family)' });
  await dialog.getByLabel(/first name/i).fill('Sam');
  await dialog.getByLabel(/last name/i).fill('Doe');
  await dialog.getByLabel(/Their email/).fill('sma.doe@example.org');
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  const link = dialog.getByLabel('Link', { exact: true });
  const first = await link.inputValue();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: 'Manage' }).click();
  await dialog.getByRole('button', { name: 'Change email' }).click();
  await dialog.getByLabel('New email').fill('sam.doe@example.org');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const second = await link.inputValue();
  expectThat(first.includes('sma.doe') && second.includes('sam.doe'), 'the new link has it right');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('sam.doe@example.org', { exact: true }).waitFor();
  console.log('changed the email of someone invited');
}

const openSettings = (page: Page) => page.goto(`${url}/settings`);

async function deleteHousehold(page: Page, name: string): Promise<void> {
  await openSettings(page);
  await page.getByRole('button', { name: 'Delete household' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(`Type ${name} to confirm`).fill(name);
  await dialog.getByRole('button', { name: 'Delete for good' }).click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
}

/** Someone else, on their own device, opening the link they were sent. */
async function openLink(link: string, password: string): Promise<Page> {
  const theirs = await newPage();
  await theirs.goto(link);
  await theirs.getByLabel('New password').fill(password);
  await theirs.getByLabel('Type it again').fill(password);
  await theirs.getByRole('button', { name: 'Save and sign in' }).click();
  await fromOwnRecordToHome(theirs);
  return theirs;
}

async function manageHouseholds(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  const link = dialog.getByLabel('Link', { exact: true });
  const mei = { email: 'mei.kim@example.org', password: randomBytes(18).toString('base64url') };
  const closeDialog = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  };

  await letSignInsRest(page);
  await signIn(page);
  await page.getByRole('button', { name: /Lee Family/ }).click();
  await fromOwnRecordToHome(page);
  await openSettings(page);
  await page.getByRole('button', { name: 'Add new household' }).click();
  await dialog.getByText('For someone else').click();
  await dialog.getByLabel('Household name').fill('Kim Family');
  await dialog.getByLabel('Their first name').fill('Mei');
  await dialog.getByLabel('Their last name').fill('Kim');
  await dialog.getByLabel('Their email').fill(mei.email);
  await dialog.getByRole('button', { name: 'Create' }).click();
  const meis = await openLink(await link.inputValue(), mei.password);
  await closeDialog();
  const seen = JSON.parse((await ask(meis, '/fhir/R4/Patient')).text) as { entry?: unknown[] };
  expectThat(seen.entry?.length === 1, 'only Mei is in Mei’s household');
  await openSettings(meis);
  await meis.getByRole('button', { name: 'Hand over household' }).waitFor();
  console.log('made a household for someone else, who runs it');

  await deleteHousehold(meis, 'Kim Family');
  await signIn(meis, mei);
  await meis.getByText(/invalid|not found/i).waitFor();
  await meis.context().close();
  console.log('deleted it, with the login used only there');

  await letSignInsRest(page);
  await page.getByRole('button', { name: 'Hand over household' }).click();
  await dialog.getByLabel('Who takes over?').selectOption({ label: 'Jane Doe' });
  await dialog.getByLabel('Their email').fill('jane.lee@example.org');
  await dialog.getByRole('button', { name: 'Hand over', exact: true }).click();
  const handOver = await link.inputValue();
  await closeDialog();
  await page.getByText('Being handed over to Jane Doe').waitFor();
  expectThat((await ask(page, '/fhir/R4/Patient')).status === 200, 'nothing has changed yet');

  const janes = await openLink(handOver, randomBytes(18).toString('base64url'));
  await openSettings(janes);
  await janes.getByRole('button', { name: 'Hand over household' }).waitFor();
  expectThat((await ask(page, '/fhir/R4/Patient')).status === 401, 'the earlier admin is out');
  await janes.context().close();
  // Only the first household is left, so Boshi doesn't ask which.
  const again = await newPage();
  await signIn(again);
  await fromOwnRecordToHome(again);
  await again.getByText('Doe Family').first().waitFor();
  await again.context().close();
  console.log('handed over the second household');
}

async function changeLogin(page: Page): Promise<void> {
  const old = { email: need('BOSHI_TEST_EMAIL'), password: need('BOSHI_TEST_PASSWORD') };
  const email = 'jane.doe+new@example.org';
  // Medplum turns down passwords known from data leaks.
  const password = randomBytes(18).toString('base64url');
  const dialog = page.getByRole('dialog');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click();
  };

  await letSignInsRest(page);
  await signIn(page);
  await fromOwnRecordToHome(page);
  await page.goto(`${url}/settings`);
  await fixInvite(page);

  await page.getByRole('button', { name: 'Change password' }).click();
  await dialog.getByLabel('Current password').fill('not the password');
  await dialog.getByLabel('New password').fill(password);
  await dialog.getByLabel('Type it again').fill(password);
  await save();
  await dialog.getByText(/current password isn’t right/).waitFor();
  await dialog.getByLabel('Current password').fill(old.password);
  await save();
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('Your password was changed.').waitFor();
  console.log('changed the password');

  await letSignInsRest(page);
  await page.getByRole('button', { name: 'Change email' }).click();
  await dialog.getByLabel('New email').fill(email);
  await dialog.getByLabel('Your password').fill(old.password);
  await save();
  await dialog.getByText(/password isn’t right/).waitFor();
  await dialog.getByLabel('Your password').fill(password);
  await save();
  await dialog.waitFor({ state: 'detached' });
  await page.getByText(`You now sign in with ${email}.`).waitFor();
  // Still signed in: this needs a working session.
  expectThat((await ask(page, '/auth/me')).status === 200, 'still signed in after the change');
  console.log('changed the email, and stayed signed in');

  await letSignInsRest(page);
  await page.getByRole('button', { name: /Settings and sign out/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await signIn(page, old);
  await page.getByText('Email or password is invalid').waitFor();
  await signIn(page, { email, password });
  await fromOwnRecordToHome(page);
  console.log('the old login stopped working, and the new one works');

  await deleteHousehold(page, 'Doe Family');
  await letSignInsRest(page);
  // Jane set up the server, so Jane can start again. Someone else's household is still there.
  await signIn(page, { email, password });
  await page.getByText('Welcome to Boshi Health').waitFor();
  console.log('deleted the last household of whoever runs the server, and setup is back');
}

const modes = {
  setup: setUp,
  check,
  delete: deleteJohn,
  second: secondHousehold,
  manage: manageHouseholds,
  login: changeLogin,
};
const isMode = (name: string | undefined): name is keyof typeof modes =>
  name !== undefined && Object.hasOwn(modes, name);
if (!isMode(mode)) {
  throw new Error(`Say one of: ${Object.keys(modes).join(', ')}.`);
}
const browser = await chromium.launch({ channel: 'chrome' });
/** A separate device: its own sign-in. */
async function newPage(): Promise<Page> {
  const opened = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  opened.setDefaultTimeout(60_000);
  return opened;
}
const page = await newPage();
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
