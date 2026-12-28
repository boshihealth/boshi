import type { MedplumClient } from '@medplum/core';
import type { AsyncJob, OperationOutcome, ProjectMembership } from '@medplum/fhirtypes';
import { disconnectPortal, loadConnections } from '../portals/connector-api.ts';

const POLL_MS = 1000;
/** Medplum goes on by itself after this; Boshi only stops waiting for it. */
const WAIT_MS = 5 * 60_000;

const readMemberships = (medplum: MedplumClient) =>
  medplum.searchResources('ProjectMembership', { _count: '1000' }, { cache: 'no-cache' });

/** Why this member can't be deleted now, in words for the admin; undefined if they can. */
export async function whyCannotDelete(
  medplum: MedplumClient,
  memberId: string,
): Promise<string | undefined> {
  return reasonAgainst(medplum, memberId, await readMemberships(medplum));
}

async function reasonAgainst(
  medplum: MedplumClient,
  memberId: string,
  memberships: readonly ProjectMembership[],
): Promise<string | undefined> {
  const login = memberships.find((m) => m.profile.reference === `Patient/${memberId}`);
  if (login && login.id === medplum.getProjectMembership()?.id) {
    return 'This is you. You can’t delete yourself.';
  }
  if (login) {
    const project = await medplum.readResource('Project', medplum.getProject()?.id ?? '');
    return project.owner?.reference && project.owner.reference === login.user.reference
      ? 'This person set up the household, so they can’t be deleted.'
      : 'This person can sign in. Remove their access first, under People.';
  }
  const { connections } = await loadConnections(medplum);
  return connections.some((c) => c.memberId === memberId && c.syncing)
    ? 'Records are coming in from a patient portal for this person. Try again when that has finished.'
    : undefined;
}

/**
 * Deletes a family member and every record about them for good, with earlier versions. In this
 * order, so that stopping part-way leaves nothing that adds records or points at someone gone:
 * their portals, other people's access to them, then the records, by Medplum's own `$expunge`.
 *
 * It takes everything in their FHIR patient compartment and the files those records hold. Doctors,
 * clinics and medicines belong to the whole household, so they stay.
 */
export async function deleteMember(
  medplum: MedplumClient,
  memberId: string,
  pollMs = POLL_MS,
): Promise<void> {
  const memberships = await readMemberships(medplum);
  const reason = await reasonAgainst(medplum, memberId, memberships);
  if (reason) {
    throw new Error(reason);
  }

  const { connections } = await loadConnections(medplum);
  for (const connection of connections.filter((c) => c.memberId === memberId)) {
    await disconnectPortal(medplum, connection.id);
  }

  const memberRef = `Patient/${memberId}`;
  for (const membership of memberships) {
    const access = membership.access?.filter(
      (a) => !a.parameter?.some((p) => p.valueReference?.reference === memberRef),
    );
    // Never saved empty: to Medplum, no access rules at all means no limits.
    if (access?.length && access.length !== membership.access?.length) {
      await medplum.updateResource({ ...membership, access });
    }
  }

  await expunge(medplum, memberId, pollMs);
  medplum.invalidateAll();
}

async function expunge(medplum: MedplumClient, memberId: string, pollMs: number): Promise<void> {
  const url = medplum.fhirUrl('Patient', memberId, '$expunge');
  url.searchParams.set('everything', 'true');
  const accepted: OperationOutcome = await medplum.post(url, {});
  // The job's address ends in "job/<id>/status". Only the ID is used, on the address Boshi is
  // open at, which can differ from the one the server gives.
  const jobId = /\/job\/([A-Za-z0-9-]+)\/status$/.exec(accepted.issue[0]?.diagnostics ?? '')?.[1];
  if (!jobId) {
    throw new Error('The server didn’t start deleting. Please try again.');
  }
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const job: AsyncJob = await medplum.get(medplum.fhirUrl('job', jobId, 'status'), {
      cache: 'no-cache',
    });
    if (job.status === 'completed') {
      return;
    }
    // Medplum answers "OK" for these too.
    if (job.status === 'error' || job.status === 'cancelled') {
      throw new Error('Not everything could be deleted. Please try again.');
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('This is taking a while. The server is still deleting; look again later.');
}
