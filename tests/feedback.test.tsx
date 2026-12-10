import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsBackupScreen } from '../src/features/backup/SettingsBackupScreen';
import { db, getOrCreateBackupState, wipeAllLocalData } from '../src/db/schema';
import { buildGmailComposeUrl } from '../src/lib/download';

describe('Settings Feedback Connected to Gmail', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  afterEach(() => {
    delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    vi.restoreAllMocks();
  });

  it('validates problem description and opens Gmail web compose to mallasarat200@gmail.com', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({}) as Window);
    const state = await getOrCreateBackupState(db);
    state.userName = 'Aarav Mehta';
    state.userPhone = '+91 9876543210';

    render(
      <SettingsBackupScreen
        backupState={state}
        enableCloudVaultSync={false}
        onStateChanged={vi.fn()}
      />,
    );

    expect(screen.getByText(/mallasarat200@gmail\.com/i)).toBeTruthy();

    // Reject too-short feedback
    fireEvent.click(screen.getByRole('button', { name: /Send Feedback via Gmail/i }));
    expect(await screen.findByText(/describe what the problem is/i)).toBeTruthy();
    expect(openSpy).not.toHaveBeenCalled();

    // Fill problem type & description and submit
    fireEvent.change(screen.getByLabelText(/Problem Type/i), {
      target: { value: 'Camera / File Upload' },
    });
    fireEvent.change(screen.getByLabelText(/What's the problem\?/i), {
      target: { value: 'Live camera preview freezes when switching back from Vault.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Feedback via Gmail/i }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    const openedUrl = openSpy.mock.calls[0][0] as string;
    expect(openedUrl).toContain('https://mail.google.com/mail/?view=cm&fs=1');
    expect(openedUrl).toContain(encodeURIComponent('mallasarat200@gmail.com'));
    expect(openedUrl).toContain(encodeURIComponent('[BillSafe Feedback] Camera / File Upload'));
    expect(openedUrl).toContain(
      encodeURIComponent('Live camera preview freezes when switching back from Vault.'),
    );
    expect(openedUrl).toContain(encodeURIComponent('Aarav Mehta'));
  });

  it('formats Gmail compose URL accurately', () => {
    const url = buildGmailComposeUrl({
      toEmail: 'mallasarat200@gmail.com',
      subject: '[BillSafe Feedback] Bug',
      body: 'Details here',
    });
    expect(url).toBe(
      'https://mail.google.com/mail/?view=cm&fs=1&to=mallasarat200%40gmail.com&su=%5BBillSafe%20Feedback%5D%20Bug&body=Details%20here',
    );
  });
});
