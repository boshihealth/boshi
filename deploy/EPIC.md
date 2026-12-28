# Registering with Epic

To bring in records from MyChart, your Boshi server needs its own registration at [fhir.epic.com](https://fhir.epic.com), Epic's site for developers. You do this once per server, not once per person or per hospital.

> **Status:** steps 1 to 3 work with Epic's test portal, which has only made-up patients. Step 4, for real hospitals, comes from Epic's documentation: nobody has tried it with Boshi yet.

**Why Boshi doesn't come with a registration:** Epic wants each app's client ID kept private, and sends people back only to addresses registered for that app. Every Boshi server has its own address.

## Before you start

- **Set up [HTTPS](README.md#https) first.** Real portals need it, and you register the address your family opens Boshi at.
- **Work out your callback address:** `BOSHI_WEB_ORIGIN` from `deploy/.env`, followed by `/api/connector/callback`. For example, `https://boshi.example.com/api/connector/callback`.
- **For real portals, you need a public page with terms and conditions**, at an `https://` address. You can use Boshi's: `https://boshihealth.com/terms.html`.

## 1. Create the app

Sign up at [fhir.epic.com](https://fhir.epic.com), open **Build Apps** and choose **Create**. Epic changes this form now and then, so the wording may differ a little.

| Field                               | What to choose                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Application Name                    | The name your family sees when they sign in to a portal, such as "Boshi Health". Epic asks you not to use "Epic" in it. |
| Audience                            | **Patients**                                                                                                            |
| Automatic Client Distribution       | **USCDI v3**                                                                                                            |
| APIs                                | The [list below](#apis-to-select)                                                                                       |
| Endpoint URI                        | Your callback address. It must match exactly.                                                                           |
| Can Register Dynamic Clients        | Ticked: this lets Boshi stay signed in                                                                                  |
| How dynamic clients request a token | **JWT Bearer Grant Type**                                                                                               |
| Is Confidential Client              | Not ticked                                                                                                              |
| SMART on FHIR Version               | **R4**                                                                                                                  |
| SMART Scope Version                 | **SMART v2**                                                                                                            |
| FHIR ID Generation Scheme           | **Use 64-Character-Limited FHIR IDs**. A note says Epic uses the other kind at hospitals that don't support this one.   |
| Summary, Description                | Your own words, such as "A self-hosted family health record that lets people keep their own copy."                      |
| Intended Purposes                   | **Individuals' Access to their EHI** (electronic health information)                                                    |
| Intended Users                      | **Individual/Caregiver**                                                                                                |

Leave the rest for step 4, and choose **Save & Ready for Sandbox**. Epic's test portal can take from half an hour to a day to pick up a new app or a change.

### APIs to select

Choose only **Read** and **Search** entries marked **(R4)**. Other kinds can stop Epic from sending your app to hospitals. Where Epic splits an API into several, choose these:

| API                       | Which ones                                                |
| ------------------------- | --------------------------------------------------------- |
| AllergyIntolerance        | Patient Chart                                             |
| Binary, DocumentReference | Clinical Notes, Labs, Generated CDAs (also called "CCDA") |
| CarePlan, CareTeam        | Longitudinal                                              |
| Condition                 | Problems, Health Concern, Encounter Diagnosis             |
| Device                    | Implants                                                  |
| DiagnosticReport          | Results                                                   |
| Encounter                 | Patient Chart                                             |
| Goal                      | Patient, Care Plan                                        |
| MedicationDispense        | Fill Status                                               |
| MedicationRequest         | Orders                                                    |
| Observation               | Labs, Vitals, Social History                              |
| Procedure                 | Orders, Surgeries                                         |
| ServiceRequest            | Order Procedure                                           |

Also choose Coverage, Immunization, Location, Medication, Organization, Patient, Practitioner, PractitionerRole and Specimen.

"Outside Record" entries cover records the hospital got from somewhere else. They are optional.

### Data Use Questionnaire

There are two versions, from 2021 and 2018. Answer both, because hospitals use different ones. You are answering for your own server, so check that each answer is true for you. For a server at home, used only by your household, these fit how Boshi works:

- **Who offers the app:** an individual or independent developer
- **Business associate agreement:** no
- **Funding:** volunteers, or available in the open source community
- **Where data is stored:** on the user's device (2021), as the closest choice to your own server; on servers in the country where yours is (2018)
- **How long:** indefinitely
- **Who else has access:** people and groups users authorize. Household admins see everyone's records, so don't choose "No one".
- **Whether users approve each person or group (2021):** yes, for each entity, if an admin sets each person's access in Boshi and every adult agrees to who can see their records, admins included. Ask them before you connect their portal: Boshi doesn't ask them itself.
- **Whether users are told of each access:** no (2021); they authorize it generally and are not notified (2018)
- **A complete copy of their data:** yes, with Boshi's export
- **Deleting data:** only some. Single records from a portal can be hidden, but not deleted, in Boshi. Deleting a family member deletes all of theirs.
- **Kept after an account is closed:** yes. Removing someone's access leaves their records.
- **Other uses of data, or of other people's data:** none
- **A record of who has looked:** no. Boshi doesn't have one yet.

## 2. Give Boshi the client IDs

The app's page at Epic shows two client IDs. On your server, in the repository folder:

```sh
bash deploy/scripts/add-connector-settings.sh
cd deploy && docker compose up -d --build
```

The script asks for the **Non-Production Client ID** (test portal) and the **Production Client ID** (real portals). You can give both now, but the second works only after step 4.

They aren't passwords, but Epic asks you to keep them private. Keep them out of public repositories, screenshots and bug reports.

## 3. Try the test portal

1. In Boshi, add a **made-up** family member. Boshi doesn't let test and real records mix in one person.
2. In **Settings → Patient portals**, choose **Connect a portal**, then that person and Epic's test portal. Sign in as one of [Epic's test patients](https://fhir.epic.com/Documentation?docId=testpatients).
3. Choose **Bring in records**, then open a few, including a document.
4. After a few hours, choose **Update now**. It should work without a new sign-in.

Fix anything that's wrong now, because step 4 can't be undone.

## 4. Turn on real portals

**Save & Ready for Production** locks the app at Epic. You can still add callback addresses, but almost any other change means registering a new app. Check first:

- [ ] The name is the one your family should see, without "test" or "sandbox".
- [ ] The Endpoint URI is your `https://` callback address. Remove any `http://localhost` one: Epic advises against it for real use.
- [ ] Everything else in step 1 is right, above all the list of APIs.
- [ ] **Terms and Conditions Secure URL** is a page anyone can open.
- [ ] Both versions of the [Data Use Questionnaire](#data-use-questionnaire) are answered, truthfully for your own server. People see the answers when they connect a portal, or a warning if there are none.
- [ ] You have read Epic's terms of use, and agree to them.
- [ ] You have a fresh [backup](README.md#back-up).

Then choose **Save & Ready for Production**. Boshi doesn't need **Request Connection Hub Listing**, which is a paid listing in Epic's app directory.

Hospitals pick up new apps by themselves, each on its own 12-hour cycle, so wait at least 12 hours. Then connect one real portal and check its records before you connect more.

## If something goes wrong

`docker compose logs connector` (in `deploy`) gives the reason a sign-in failed, without codes, tokens or names.

- **Epic shows an error instead of its sign-in page.** Usually the callback address doesn't match exactly, or the change hasn't reached that portal yet. Look for `http` instead of `https`, a missing port, or a `/` at the end. Then wait and try again.
- **The test portal works, but a real one doesn't.** Check that the app is ready for production, that 12 hours have passed, and that Boshi has the Production Client ID. Hospitals can also turn off automatic distribution. If only one refuses, look for it under **Review & Manage Downloads** at Epic.
- **Boshi asks for a new sign-in after about an hour.** The portal didn't accept Boshi's key. Check **Can Register Dynamic Clients** and **JWT Bearer Grant Type**.
- **Some kinds of records are missing.** Check the list of APIs. Hospitals may also share different things.
- **Your Boshi address changed.** Add the new callback address at Epic. You can do this even after the app is locked.

## More from Epic

- [App creation and request process](https://fhir.epic.com/Documentation?docId=epiconfhirrequestprocess), including which apps reach hospitals automatically
- [Patient-facing apps](https://fhir.epic.com/Documentation?docId=patientfacingfhirapps)

Epic and MyChart are trademarks of Epic Systems Corporation. Boshi Health is an independent project and is not affiliated with or endorsed by Epic.
