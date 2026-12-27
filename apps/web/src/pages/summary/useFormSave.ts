import type { Author, ExistingRecords } from '@boshi/forms';
import { notifications } from '@mantine/notifications';
import type { Bundle, Resource } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { currentAuthor, loadExisting } from './edit.ts';
import { countUse } from '../../settings/usage.ts';

interface FormSaveOptions<E extends object> {
  /** The form's current problems; empty when it can be saved. */
  errors: E;
  /**
   * Builds the transaction (response, records, Provenance) to save. When editing, `existing` holds
   * the records as saved now, for the conversion to update in place. It may first save something
   * the records point to (e.g. a provider added to the care team), so it can be async.
   */
  build: (
    now: string,
    author: Author | undefined,
    existing: ExistingRecords | undefined,
  ) => Bundle | Promise<Bundle>;
  /** The record being edited, if this is an edit rather than a new entry. */
  editing?: Resource | undefined;
  /** Shown once saved, e.g. "Saved Jane's medication." */
  savedMessage: string;
  /** What went wrong, in plain words, e.g. "We couldn't save this medication." */
  failedMessage: string;
  onSaved: () => void;
}

/**
 * Saving a manual-entry form: shows problems only after the first try, then turns the answers into
 * records with the same function a bot will use (@boshi/forms) and saves them in one transaction.
 * An edit first reads the record as saved now and the form response it came from, so the save
 * updates both in place (Medplum keeps the earlier versions).
 */
export function useFormSave<E extends object>({
  errors,
  build,
  editing,
  savedMessage,
  failedMessage,
  onSaved,
}: FormSaveOptions<E>) {
  const medplum = useMedplum();
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  async function save() {
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setSaveError(undefined);
    try {
      const existing = editing ? await loadExisting(medplum, editing) : undefined;
      await medplum.executeBatch(
        await build(new Date().toISOString(), currentAuthor(medplum), existing),
      );
      if (!editing) {
        countUse('add.summary-record');
      }
      notifications.show({ message: savedMessage });
      onSaved();
    } catch {
      setSaveError(`${failedMessage} Check your connection and try again.`);
    } finally {
      setBusy(false);
    }
  }

  return {
    /** The problems to show now (none until the parent first tries to save). */
    shown: showErrors ? errors : ({} as Partial<E>),
    busy,
    saveError,
    save: () => void save(),
  };
}
