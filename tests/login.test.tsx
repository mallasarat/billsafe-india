import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LoginScreen, normalizeIndianPhone } from '../src/features/auth/LoginScreen';
import { db, wipeAllLocalData } from '../src/db/schema';

describe('LoginScreen & Phone Normalization', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  it('normalizes valid 10-digit Indian phone numbers with optional 0 or +91 prefixes', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('+91 9876543210');
    expect(normalizeIndianPhone('+91 9876543210')).toBe('+91 9876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('+91 9876543210');
    expect(normalizeIndianPhone('09876543210')).toBe('+91 9876543210');
    expect(normalizeIndianPhone('12345')).toBeNull();
    expect(normalizeIndianPhone('abcdefghij')).toBeNull();
  });

  it('validates name & phone before persisting credentials to Dexie', async () => {
    const onLoggedIn = vi.fn();
    render(<LoginScreen onLoggedIn={onLoggedIn} />);

    // Short name rejected
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText(/Phone Number/i), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

    expect(await screen.findByText(/at least 2 characters/i)).toBeTruthy();
    expect(onLoggedIn).not.toHaveBeenCalled();

    // Invalid phone rejected
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Rahul Sharma' } });
    fireEvent.change(screen.getByLabelText(/Phone Number/i), { target: { value: '98765' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

    expect(await screen.findByText(/valid 10-digit phone number/i)).toBeTruthy();
    expect(onLoggedIn).not.toHaveBeenCalled();

    // Valid credentials persisted
    fireEvent.change(screen.getByLabelText(/Phone Number/i), { target: { value: '+91 9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

    await waitFor(() => {
      expect(onLoggedIn).toHaveBeenCalledTimes(1);
    });

    const saved = await db.reminderBackupState.get('singleton');
    expect(saved?.userName).toBe('Rahul Sharma');
    expect(saved?.userPhone).toBe('+91 9876543210');
    expect(saved?.loggedInAt).toBeTruthy();
  });
});
