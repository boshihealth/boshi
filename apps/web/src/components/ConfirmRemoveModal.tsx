import { Button, Group, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { Modal } from './Popup.tsx';

interface ConfirmRemoveModalProps {
  /** e.g. "Remove this document?" */
  title: string;
  /** What will happen, in plain words. */
  children: ReactNode;
  /** The red button's label; "Remove" by default. */
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** A plain "are you sure?" before something is removed. Mount it only while it is open. */
export function ConfirmRemoveModal({
  title,
  children,
  confirmLabel = 'Remove',
  busy = false,
  onConfirm,
  onClose,
}: ConfirmRemoveModalProps) {
  return (
    <Modal opened onClose={onClose} title={title} centered>
      <Stack>
        {typeof children === 'string' ? <Text size="sm">{children}</Text> : children}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Keep it
          </Button>
          <Button color="red" loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
