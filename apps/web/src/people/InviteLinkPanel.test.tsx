import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { InviteLinkPanel } from './InviteLinkPanel.tsx';

const url = 'https://boshi.vpn.example/setpassword/1/s?email=a';
const homeUrl = 'http://192.168.1.20:8105/setpassword/1/s?email=a';
const expiresAt = '2027-01-05T12:00:00Z';

const show = (link: { url: string; homeUrl?: string }) =>
  renderWithProviders(
    <InviteLinkPanel
      link={{ ...link, expiresAt }}
      name="John"
      purpose="invite"
      onDone={() => undefined}
    />,
  );
const shown = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Link' }).value;

describe('InviteLinkPanel', () => {
  it('offers the home link first, and the one for a VPN', async () => {
    const user = userEvent.setup();
    show({ url, homeUrl });
    expect(shown()).toBe(homeUrl);
    await user.click(screen.getByRole('radio', { name: 'Through a VPN' }));
    expect(shown()).toBe(url);
  });

  it('asks nothing when there is one address', () => {
    show({ url });
    expect(shown()).toBe(url);
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('copies without the clipboard, which browsers leave out on plain http', async () => {
    const user = userEvent.setup();
    show({ url, homeUrl });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('not allowed'));
    const copy = vi.fn(() => true);
    Object.assign(document, { execCommand: copy });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();
    expect(copy).toHaveBeenCalledWith('copy');
  });
});
