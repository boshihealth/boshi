import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle, type MedplumClient } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, DocumentReference, Patient, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SAMPLE_CCD } from '../../member/sample-ccd.ts';
import { fileResponse, renderMemberPage } from '../../test-utils.tsx';
import { DocumentsPage } from './DocumentsPage.tsx';

// PDF.js draws on a canvas, which jsdom lacks; stand in for it and check what it is given.
vi.mock('../member/PdfPages.tsx', () => ({
  PdfPages: ({ data, title }: { data: Blob; title: string }) => (
    <div data-testid="pdf-pages" data-type={data.type}>
      {title}
    </div>
  ),
}));

beforeAll(() => {
  // MockClient knows few search parameters; load them all so searches by patient work.
  for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
    indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
  }
});

const doc = (
  patient: Patient,
  description: string,
  code: string,
  extra: Partial<DocumentReference> = {},
): DocumentReference => ({
  resourceType: 'DocumentReference',
  status: 'current',
  subject: { reference: `Patient/${patient.id ?? ''}` },
  description,
  type: { coding: [{ system: 'http://loinc.org', code }] },
  date: '2026-01-01T10:00:00Z',
  content: [{ attachment: { url: 'Binary/x', contentType: 'application/pdf', title: 'a.pdf' } }],
  meta: { source: sourceUri('manual') },
  ...extra,
});

async function setup(
  add?: (medplum: MedplumClient, hana: Patient, kenji: Patient) => Promise<unknown>,
) {
  const medplum = new MockClient();
  const make = (given: string) =>
    medplum.createResource<Patient>({
      resourceType: 'Patient',
      name: [{ given: [given], family: 'Sato' }],
    });
  const hana = await make('Hana');
  const kenji = await make('Kenji');
  await add?.(medplum, hana, kenji);
  renderMemberPage(<DocumentsPage />, { medplum, memberId: hana.id });
  await screen.findByRole('heading', { name: 'Documents' });
  return { medplum, hana, user: userEvent.setup() };
}

describe('DocumentsPage', () => {
  it('shows a friendly empty state with a way to upload', async () => {
    await setup();
    expect(await screen.findByText('No documents for Hana yet')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Upload a document' })).toBeDefined();
  }, 20_000);

  it("lists only this member's documents, newest first, and filters them", async () => {
    const { user } = await setup(async (medplum, hana, kenji) => {
      await medplum.createResource(
        doc(hana, 'Asthma action plan', '11506-3', {
          author: [{ display: 'Dr. Elena Lin' }],
          context: { period: { start: '2026-10-12' } },
        }),
      );
      await medplum.createResource(
        doc(hana, 'Metabolic panel', '11502-2', {
          custodian: { display: 'Quest Diagnostics' },
          context: { period: { start: '2026-12-01' } },
        }),
      );
      await medplum.createResource(doc(hana, 'Old plan', '11506-3', { status: 'superseded' }));
      await medplum.createResource(doc(kenji, 'Knee MRI', '18748-4'));
    });
    const list = await screen.findByRole('list', { name: 'Documents, newest first' });
    const titles = () =>
      within(screen.getByRole('list', { name: 'Documents, newest first' }))
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label'));
    expect(titles()).toEqual(['Open Metabolic panel', 'Open Asthma action plan']);
    expect(screen.queryByText('Knee MRI')).toBeNull();
    expect(within(list).getByText(/Dr\. Elena Lin/)).toBeDefined();
    expect(within(list).getByText(/Oct 12, 2026/)).toBeDefined();

    // Types: only the ones Hana has, and any number of them at once.
    await user.click(screen.getByRole('button', { name: 'Filter by type: All types' }));
    const types = await screen.findByRole('listbox', { name: 'Types' });
    expect(within(types).queryByText('Imaging report')).toBeNull();
    await user.click(within(types).getByRole('option', { name: 'Lab report' }));
    expect(titles()).toEqual(['Open Metabolic panel']);
    expect(screen.getByRole('button', { name: 'Filter by type: Lab report' })).toBeDefined();
    const other = within(types)
      .getAllByRole('option')
      .find((o) => !['All types', 'Lab report'].includes(o.textContent));
    if (other) {
      await user.click(other);
    }
    expect(titles()).toEqual(['Open Metabolic panel', 'Open Asthma action plan']);
    expect(screen.getByRole('button', { name: 'Filter by type: 2 types' })).toBeDefined();
    await user.click(within(types).getByRole('option', { name: 'All types' }));

    await user.type(screen.getByRole('textbox', { name: 'Search documents' }), 'lin');
    expect(titles()).toEqual(['Open Asthma action plan']);
    await user.type(screen.getByRole('textbox', { name: 'Search documents' }), 'zzz');
    expect(screen.getByText(/No documents match/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Show all documents' }));

    await user.click(screen.getByRole('button', { name: 'Show 1 older version' }));
    expect(titles()).toContain('Open Old plan');
    expect(screen.getByText('Older version')).toBeDefined();
  }, 20_000);

  it('uploads a document with who it is from', async () => {
    const { medplum, hana, user } = await setup();
    await user.click(await screen.findByRole('button', { name: 'Upload' }));
    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('no file input');
    }
    await user.upload(input, new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' }));
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: /What kind of document is it/ }),
      '11506-3',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Doctor or clinic (optional)' }),
      'Dr. Elena Lin',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Open plan.pdf' })).toBeDefined();
    const saved = await medplum.searchResources('DocumentReference', {
      patient: `Patient/${hana.id}`,
    });
    expect(saved[0]?.author).toEqual([{ display: 'Dr. Elena Lin' }]);
  }, 20_000);
  it('recognises a CCD and fills in its type, title and date', async () => {
    const { medplum, user } = await setup();
    await user.click(await screen.findByRole('button', { name: 'Upload' }));
    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('no file input');
    }
    await user.upload(input, new File([SAMPLE_CCD], 'summary.xml', { type: 'text/xml' }));
    await within(dialog).findByText(/This is a Continuity of Care Document/);
    const select = within(dialog).getByLabelText<HTMLSelectElement>(/What kind of document is it/);
    expect(select.value).toBe('34133-9');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Title (optional)').value).toBe(
      'Jane Doe Health Summary',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Open Jane Doe Health Summary' });
    const [saved] = await medplum.searchResources('DocumentReference', {}, { cache: 'no-cache' });
    expect(saved?.content[0]?.format?.code).toBe('urn:hl7-org:sdwg:ccda-structuredBody:2.1');
    expect(saved?.content[0]?.attachment.contentType).toBe('application/cda+xml');
    expect(saved?.context?.period?.start).toBe('2025-11-04');
  }, 20_000);

  it('shows a CCD as readable sections, without running anything in it', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(
        doc(hana, 'Health summary', '34133-9', {
          content: [
            {
              attachment: { url: 'Binary/ccd', contentType: 'application/cda+xml', title: 'c.xml' },
            },
          ],
        }),
      );
    });
    const download = vi
      .spyOn(medplum, 'downloadResponse')
      .mockResolvedValue(fileResponse(new Blob([SAMPLE_CCD], { type: 'application/cda+xml' })));
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Health summary' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', { name: 'Allergies' });
    expect(download).toHaveBeenCalledWith('Binary/ccd');
    expect(within(dialog).getByRole('cell', { name: 'Peanut' }).getAttribute('onclick')).toBeNull();
    expect(dialog.querySelector('script')).toBeNull();
  }, 20_000);

  it('never fetches a file from another website, which would send it the login', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(
        doc(hana, 'Elsewhere', '11506-3', {
          content: [
            { attachment: { url: 'https://other.test/storage/x', contentType: 'application/pdf' } },
          ],
        }),
      );
    });
    const download = vi.spyOn(medplum, 'downloadResponse');
    await user.click(await screen.findByRole('button', { name: 'Open Elsewhere' }));
    expect(await screen.findByText(/kept on another website/)).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  });

  it('shows a PDF inside the viewer, not in a new tab', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(doc(hana, 'Scan', '11506-3'));
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Scan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Scan' });
    const pages = await within(dialog).findByTestId('pdf-pages');
    expect(pages.getAttribute('data-type')).toBe('application/pdf');
    expect(dialog.querySelector('a[target="_blank"]')).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Download a copy' })).toBeDefined();
  }, 20_000);

  it('never shows a web page in place of the file', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(doc(hana, 'Scan', '11506-3'));
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['<html><body>Settings</body></html>'], { type: 'text/html' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Scan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Scan' });
    expect(await within(dialog).findByText(/could not open this file/)).toBeDefined();
    expect(within(dialog).queryByTestId('pdf-pages')).toBeNull();
    expect(within(dialog).queryByRole('link', { name: 'Download a copy' })).toBeNull();
  }, 20_000);

  it('shows a portal’s web page note as it was made, in a frame where nothing can run', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(
        doc(hana, 'Progress note', '11506-3', {
          meta: { source: sourceUri('epic', 'https://portal.test/R4') },
          author: [{ display: 'Dr. Lin' }],
          custodian: { display: 'Test: Clinic' },
          context: { period: { start: '2026-10-12' } },
          content: [
            { attachment: { url: 'Binary/rtf', contentType: 'text/rtf' } },
            { attachment: { url: 'Binary/page', contentType: 'text/html' } },
          ],
        }),
      );
    });
    const page = `<html><head><style>p{}</style></head><body><h2>Plan</h2>
      <p onclick="x()">Rest and <b>fluids</b>.<script>alert(1)</script></p>
      <img src="https://tracker.test/x.png"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><a href="javascript:x()">More</a>
      <a href="https://clinic.test/plan" target="_top">Clinic</a><a href="/portal">Portal</a>
      <table><tr><td colspan="2">Temp</td></tr></table></body></html>`;
    const download = vi
      .spyOn(medplum, 'downloadResponse')
      .mockResolvedValue(fileResponse(new Blob([page], { type: 'text/html' })));
    const created: Blob[] = [];
    URL.createObjectURL = (blob: Blob) => {
      created.push(blob);
      return 'blob:test';
    };
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Progress note' }));
    const dialog = await screen.findByRole('dialog', { name: 'Progress note' });
    const frame = await within(dialog).findByTitle('Progress note');
    expect(download).toHaveBeenCalledWith('Binary/page');
    // Without allow-scripts, no script, onclick or javascript: link in the note can run.
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-same-origin allow-popups allow-popups-to-escape-sandbox',
    );
    const shown = new DOMParser().parseFromString(frame.getAttribute('srcdoc') ?? '', 'text/html');
    expect(shown.head.firstElementChild?.getAttribute('content')).toContain("default-src 'none'");
    expect(shown.querySelector('h2')?.textContent).toBe('Plan');
    expect(shown.querySelector('img[src^="data:"]')).not.toBeNull();
    // Only a link to a website works, in a tab of its own.
    const links = Array.from(shown.querySelectorAll('[href]'));
    expect(links.map((a) => a.outerHTML)).toEqual([
      '<a href="https://clinic.test/plan" target="_blank" rel="noopener noreferrer">Clinic</a>',
    ]);
    expect(within(dialog).getByText(/1 picture isn't shown/)).toBeDefined();
    // Opened by mistake, the copy must not run as a page of Boshi's.
    expect(created.map((b) => b.type)).toEqual(['application/octet-stream']);
    const copy = within(dialog).getByRole('link', { name: 'Download a copy' });
    expect(copy.getAttribute('download')).toBe(
      'Progress note - Oct 12, 2026 - Dr. Lin - Test Clinic.html',
    );
    // The copy is the portal's own file, with nothing left out.
    expect(created[0]?.size).toBe(new Blob([page]).size);
    expect(within(dialog).getByText(/Oct 12, 2026 · Dr\. Lin · Test: Clinic/)).toBeDefined();

    // Printed, it says whose it is, when and who it is from, above the note.
    let printed = '';
    const tab = {
      document: {
        readyState: 'complete',
        write: (html: string) => (printed = html),
        close: vi.fn(),
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    const opened = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await user.click(within(dialog).getByRole('button', { name: 'Print or save as PDF' }));
    expect(tab.print).toHaveBeenCalledOnce();
    opened.mockRestore();
    const paper = new DOMParser().parseFromString(printed, 'text/html');
    const words = paper.body.textContent;
    expect(words).toMatch(
      /Patient: Hana Sato.*Date: Oct 12, 2026.*From: Dr\. Lin, Test: Clinic.*Plan/s,
    );
    expect(paper.querySelector('img[src^="data:"]')).not.toBeNull();
    expect(paper.querySelector('script, iframe, [onclick]')).toBeNull();
    expect(paper.head.innerHTML).toContain("default-src 'none'");
  }, 20_000);

  it('says so when a portal listed a document without its file', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(
        doc(hana, 'Visit note', '11506-3', {
          meta: { source: sourceUri('epic', 'https://portal.test/R4') },
          content: [{ attachment: { contentType: 'text/html' } }],
        }),
      );
    });
    const download = vi.spyOn(medplum, 'downloadResponse');
    expect(await screen.findByText(/No file included/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Open Visit note' }));
    expect(await screen.findByText(/did not include its file/)).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  }, 20_000);

  it('never shows an error page as if it were the document', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      const content = [{ attachment: { url: 'Binary/note', contentType: 'text/html' } }];
      await m.createResource(doc(hana, 'Visit note', '11506-3', { content }));
    });
    const page = new Blob(['Cannot GET //storage/1'], { type: 'text/html' });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(fileResponse(page, 404));

    await user.click(await screen.findByRole('button', { name: 'Open Visit note' }));
    expect(await screen.findByText(/could not open this file/)).toBeDefined();
    expect(screen.queryByText(/Cannot GET/)).toBeNull();
    expect(screen.queryByText('Download a copy')).toBeNull();
  }, 20_000);

  it('goes back to the list with Back', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(doc(hana, 'Scan', '11506-3'));
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Scan' }));
    await screen.findByRole('dialog', { name: 'Scan' });
    window.history.back();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Open Scan' })).toBeDefined();
  }, 20_000);

  it('edits a document’s details and keeps the file', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(doc(hana, 'Scan', '11506-3'));
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Scan' }));
    await user.click(await screen.findByRole('button', { name: 'Edit details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit document details' });
    const title = within(dialog).getByRole('textbox', { name: 'Title (optional)' });
    await user.clear(title);
    await user.type(title, 'Asthma action plan');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: /What kind of document is it/ }),
      '11502-2',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Doctor or clinic (optional)' }),
      'Dr. Elena Lin',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await screen.findByRole('dialog', { name: 'Asthma action plan' });
    const [saved] = await medplum.searchResources('DocumentReference', {}, { cache: 'no-cache' });
    expect(saved?.description).toBe('Asthma action plan');
    expect(saved?.type?.coding?.[0]?.code).toBe('11502-2');
    expect(saved?.author).toEqual([{ display: 'Dr. Elena Lin' }]);
    expect(saved?.content[0]?.attachment.url).toBe('Binary/x');
  }, 20_000);

  it('removes a document after asking, marking it entered in error', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(doc(hana, 'Wrong child', '11506-3'));
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(await screen.findByRole('button', { name: 'Open Wrong child' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove this document?' });
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }));

    expect(await screen.findByText('No documents for Hana yet')).toBeDefined();
    const [saved] = await medplum.searchResources('DocumentReference', {}, { cache: 'no-cache' });
    expect(saved?.status).toBe('entered-in-error');
  }, 20_000);

  it('does not offer to change a document from a patient portal', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      await m.createResource(
        doc(hana, 'Portal note', '11506-3', {
          meta: { source: sourceUri('epic', 'fhir.example.org') },
        }),
      );
    });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
      fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    await user.click(await screen.findByRole('button', { name: 'Open Portal note' }));
    expect(await screen.findByText(/can only be changed there/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull();
  }, 20_000);
});
