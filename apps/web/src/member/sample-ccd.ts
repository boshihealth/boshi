/**
 * A small, made-up CCD (the Doe family) for tests. It includes a script and an event handler, which
 * must never reach the page.
 */
export const SAMPLE_CCD = `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1" displayName="Summary of episode note"/>
  <title>Jane Doe Health Summary</title>
  <effectiveTime value="20251104093000-0500"/>
  <recordTarget>
    <patientRole>
      <patient><name><given>Jane</given><family>Doe</family></name></patient>
    </patientRole>
  </recordTarget>
  <author>
    <assignedAuthor>
      <representedOrganization><name>Example Children's Clinic</name></representedOrganization>
    </assignedAuthor>
  </author>
  <component>
    <structuredBody>
      <component>
        <section>
          <title>Allergies</title>
          <text>
            <table border="1">
              <thead><tr><th>Substance</th><th>Reaction</th></tr></thead>
              <tbody>
                <tr><td onclick="alert(1)">Peanut</td><td><content styleCode="Bold">Hives</content></td></tr>
              </tbody>
            </table>
          </text>
        </section>
      </component>
      <component>
        <section>
          <title>Medications</title>
          <text>
            <list listType="ordered"><item>Amoxicillin 250 mg</item><item>Vitamin D</item></list>
            <paragraph>Reviewed with parent.<script>alert('x')</script></paragraph>
            <table><tr><td colspan="2">Bare row</td></tr></table>
          </text>
          <component>
            <section>
              <title>Past medications</title>
              <text>None</text>
            </section>
          </component>
        </section>
      </component>
    </structuredBody>
  </component>
</ClinicalDocument>`;
