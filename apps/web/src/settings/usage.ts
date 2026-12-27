import {
  addCounts,
  errorPlace,
  type DailySummary,
  type Feature,
  type UsageCounts,
} from '@boshi/usage';
import type { MedplumClient } from '@medplum/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect } from 'react';
import { ACCOUNTS_BASE, callAccounts } from '../people/accounts-api.ts';

/*
 * Counts what is used (ADR-021), from the fixed list in @boshi/usage. The counts go to the
 * household's own Boshi server only, which drops them if the household has usage data turned off,
 * and otherwise sends one summary a day. This device never contacts Boshi's makers.
 */

const EVERY_MS = 60_000;

const nothing = (): UsageCounts => ({ features: {}, errors: [] });
let waiting = nothing();

/** Counts one use. Say it where something has worked, and never anything about what it was. */
export function countUse(feature: Feature): void {
  waiting = addCounts(waiting, { features: { [feature]: 1 }, errors: [] });
}

function countError(error: unknown): void {
  waiting = addCounts(waiting, { features: {}, errors: [{ ...errorPlace(error), count: 1 }] });
}

/**
 * Hands the counts to the household's server. Quiet about problems: nobody should notice this.
 * `leaving` is for a page about to go away, which can't wait for a new sign-in token.
 */
export async function flushUsage(medplum: MedplumClient, leaving = false): Promise<void> {
  if (!leaving) {
    await medplum.refreshIfExpired().catch(() => undefined);
  }
  const token = medplum.getAccessToken();
  if (!token || (Object.keys(waiting.features).length === 0 && waiting.errors.length === 0)) {
    return;
  }
  const counts = waiting;
  const household = medplum.getProject()?.id;
  waiting = nothing();
  try {
    await fetch(`${ACCOUNTS_BASE}/usage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(counts),
      keepalive: true,
    });
  } catch {
    // Away from home, say: keep them for the next time, unless another household was opened.
    if (medplum.getProject()?.id === household) {
      waiting = addCounts(counts, waiting);
    }
  }
}

/** Counts page visits and errors, and hands the counts over. Once, around the signed-in pages. */
export function useUsageCounting(page: Feature | undefined): void {
  const medplum = useMedplum();
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      countError(event.error);
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      countError(event.reason);
    };
    const onLeave = () => {
      if (document.visibilityState === 'hidden') {
        void flushUsage(medplum, true);
      }
    };
    const timer = setInterval(() => void flushUsage(medplum), EVERY_MS);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    document.addEventListener('visibilitychange', onLeave);
    return () => {
      clearInterval(timer);
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      document.removeEventListener('visibilitychange', onLeave);
      // Signed out, or another household opened: what is left must not count for that one.
      waiting = nothing();
    };
  }, [medplum]);

  // After the effect above, whose clean-up empties the counts.
  useEffect(() => {
    if (page) {
      countUse(page);
    }
  }, [page]);
}

/** From GET /usage: whether the server allows usage data, and what this household last sent. */
export interface UsageStatus {
  serverAllows: boolean;
  lastSent?: { at: string; summary: DailySummary };
}

export const loadUsageStatus = (medplum: MedplumClient): Promise<UsageStatus> =>
  callAccounts(medplum, 'GET', '/usage');
