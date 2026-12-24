import { describe, expect, it } from 'vitest';
import { detectCda, hl7Date, isXmlFile, parseCda, type NarrativeNode } from './ccda.ts';
import { SAMPLE_CCD } from './sample-ccd.ts';

const header = (inner: string) =>
  `<?xml version="1.0"?><ClinicalDocument xmlns="urn:hl7-org:v3">${inner}</ClinicalDocument>`;

describe('detectCda', () => {
  it('recognises a CCD and reads its title, date and C-CDA version', () => {
    expect(detectCda(SAMPLE_CCD)).toEqual({
      isCcd: true,
      typeCode: '34133-9',
      format: 'r21',
      title: 'Jane Doe Health Summary',
      date: '2025-11-04',
    });
  });

  it('recognises a CCD by its LOINC code alone', () => {
    const info = detectCda(header('<code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/>'));
    expect(info?.isCcd).toBe(true);
    expect(info?.format).toBe('r11');
  });

  it('recognises a CCD by its template alone', () => {
    const info = detectCda(header('<templateId root="2.16.840.1.113883.10.20.22.1.2"/>'));
    expect(info?.isCcd).toBe(true);
    expect(info?.typeCode).toBe('34133-9');
  });

  it('files other C-CDA documents under their own type when Boshi knows it', () => {
    const info = detectCda(
      header(
        '<templateId root="2.16.840.1.113883.10.20.22.1.8" extension="2015-08-01"/><code code="18842-5" codeSystem="2.16.840.1.113883.6.1"/>',
      ),
    );
    expect(info).toMatchObject({ isCcd: false, typeCode: '18842-5', format: 'r21' });
  });

  it('falls back to "Other" for an unknown C-CDA document type', () => {
    const info = detectCda(header('<code code="99999-9" codeSystem="2.16.840.1.113883.6.1"/>'));
    expect(info?.typeCode).toBe('34109-9');
  });

  it('ignores XML that is not a CDA document', () => {
    expect(detectCda('<?xml version="1.0"?><note><to>Jane</to></note>')).toBeUndefined();
    // Right name, wrong namespace.
    expect(
      detectCda('<ClinicalDocument><code code="34133-9"/></ClinicalDocument>'),
    ).toBeUndefined();
    expect(detectCda('<ClinicalDocument xmlns="urn:hl7-org:v3">')).toBeUndefined();
    expect(detectCda('not xml at all')).toBeUndefined();
  });
});

describe('hl7Date', () => {
  it('reads the date part of an HL7 timestamp', () => {
    expect(hl7Date('20251104093000-0500')).toBe('2025-11-04');
    expect(hl7Date('20251104')).toBe('2025-11-04');
    expect(hl7Date('2025')).toBeUndefined();
    expect(hl7Date(null)).toBeUndefined();
  });
});

describe('isXmlFile', () => {
  it('goes by type or file name', () => {
    expect(isXmlFile({ name: 'summary.xml', type: '' })).toBe(true);
    expect(isXmlFile({ name: 'export', type: 'text/xml' })).toBe(true);
    expect(isXmlFile({ name: 'scan.pdf', type: 'application/pdf' })).toBe(false);
  });
});

/** Every tag used anywhere in a narrative tree. */
function tags(nodes: NarrativeNode[]): string[] {
  return nodes.flatMap((n) => (typeof n === 'string' ? [] : [n.tag, ...tags(n.children)]));
}

function textOf(nodes: NarrativeNode[]): string {
  return nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');
}

describe('parseCda', () => {
  const doc = parseCda(SAMPLE_CCD);

  it('reads the header for display', () => {
    expect(doc).toMatchObject({
      title: 'Jane Doe Health Summary',
      date: '2025-11-04',
      patient: 'Jane Doe',
      author: "Example Children's Clinic",
    });
  });

  it('keeps sections, their titles and nested sections', () => {
    expect(doc?.sections.map((s) => s.title)).toEqual(['Allergies', 'Medications']);
    expect(doc?.sections[1]?.sections[0]?.title).toBe('Past medications');
    expect(doc?.sections[1]?.sections[0]?.narrative).toEqual(['None']);
  });

  it('turns the narrative into safe tags only', () => {
    const allergies = doc?.sections[0]?.narrative ?? [];
    expect(tags(allergies)).toEqual([
      'table',
      'thead',
      'tr',
      'th',
      'th',
      'tbody',
      'tr',
      'td',
      'td',
      'strong',
    ]);
    expect(JSON.stringify(allergies)).not.toContain('onclick');
    expect(JSON.stringify(allergies)).not.toContain('alert');
    const meds = doc?.sections[1]?.narrative ?? [];
    expect(tags(meds)).toContain('ol');
    expect(textOf(meds)).toContain('Reviewed with parent.');
    expect(textOf(meds)).not.toContain('alert');
  });

  it('wraps bare table rows in a tbody and keeps cell spans', () => {
    const table = doc?.sections[1]?.narrative.find(
      (n): n is Exclude<NarrativeNode, string> => typeof n !== 'string' && n.tag === 'table',
    );
    expect(table?.children).toEqual([
      {
        tag: 'tbody',
        children: [{ tag: 'tr', children: [{ tag: 'td', colSpan: 2, children: ['Bare row'] }] }],
      },
    ]);
  });

  it('returns undefined for something that is not a CDA document', () => {
    expect(parseCda('<html><body>Hi</body></html>')).toBeUndefined();
  });

  it('copes with a document with no structured body', () => {
    expect(parseCda(header('<title>Scanned letter</title>'))).toEqual({
      title: 'Scanned letter',
      sections: [],
    });
  });
});
