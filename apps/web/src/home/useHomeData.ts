import { REMINDER_TASK_CODE } from '@boshi/fhir-model';
import type { Appointment, Practitioner, Task } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';
import { recall, startKeeping } from '../components/kept.ts';
import { toDateString } from './dates.ts';

export interface HomeData {
  /** Booked appointments from yesterday on (the page hides those that have ended). */
  appointments: Appointment[];
  /** Open reminders, plus those ticked off in the last few days. */
  reminders: Task[];
  practitioners: Practitioner[];
}

const KEPT_AS = 'home';

const reminderCode = `${REMINDER_TASK_CODE.system}|${REMINDER_TASK_CODE.code}`;

/**
 * Loads what Home shows across the family. Each search returns only what the signed-in person may
 * read, so members not shared with them (ADR-020) are left out by the server.
 */
export function useHomeData(): {
  data: HomeData | undefined;
  error: string | undefined;
  reload: () => void;
} {
  const medplum = useMedplum();
  const [data, setData] = useState(() => recall<HomeData>(medplum, KEPT_AS));
  const [error, setError] = useState<string>();
  const [key, setKey] = useState(0);
  const freshKey = useFreshKey();

  useEffect(() => {
    let cancelled = false;
    const keep = startKeeping<HomeData>(medplum, KEPT_AS);
    const now = new Date();
    const yesterday = toDateString(new Date(now.getTime() - 24 * 3600 * 1000));
    const recent = new Date(now.getTime() - 3 * 24 * 3600 * 1000).toISOString();
    const opts = { cache: 'no-cache' as const };
    Promise.all([
      medplum.searchResources(
        'Appointment',
        { status: 'booked', date: `ge${yesterday}`, _sort: 'date', _count: '100' },
        opts,
      ),
      medplum.searchResources(
        'Task',
        { code: reminderCode, status: 'requested,accepted,in-progress', _count: '200' },
        opts,
      ),
      medplum.searchResources(
        'Task',
        { code: reminderCode, status: 'completed', _lastUpdated: `ge${recent}`, _count: '50' },
        opts,
      ),
      medplum.searchResources('Practitioner', { _count: '200' }, opts),
    ])
      .then(([appointments, open, done, practitioners]) => {
        const read = {
          appointments: [...appointments],
          reminders: [...open, ...done],
          practitioners: [...practitioners],
        };
        keep(read);
        if (!cancelled) {
          setError(undefined);
          setData(read);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !recall(medplum, KEPT_AS)) {
          setError(
            err instanceof Error ? err.message : 'Could not load appointments and reminders.',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, key, freshKey]);

  const reload = useCallback(() => {
    setKey((k) => k + 1);
  }, []);
  return { data, error, reload };
}

/** Booked appointments that have already happened, most recent first (loaded on request). */
export async function loadPastAppointments(
  medplum: ReturnType<typeof useMedplum>,
): Promise<Appointment[]> {
  const results = await medplum.searchResources(
    'Appointment',
    { status: 'booked', date: `lt${new Date().toISOString()}`, _sort: '-date', _count: '20' },
    { cache: 'no-cache' },
  );
  return [...results];
}
