import {
  Drawer as MantineDrawer,
  Modal as MantineModal,
  type DrawerProps,
  type ModalProps,
} from '@mantine/core';
import { useBackCloses } from './back-closes.ts';

/** Mantine's Modal, closed by the browser's Back too. Use this one, not Mantine's own. */
export function Modal(props: ModalProps) {
  useBackCloses(props.opened, props.onClose);
  return <MantineModal {...props} />;
}

/** Mantine's Drawer, closed by the browser's Back too. Use this one, not Mantine's own. */
export function Drawer(props: DrawerProps) {
  useBackCloses(props.opened, props.onClose);
  return <MantineDrawer {...props} />;
}
