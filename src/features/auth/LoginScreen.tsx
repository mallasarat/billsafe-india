import React, { useState } from 'react';
import { Phone, User, ShieldCheck } from 'lucide-react';
import { db, getOrCreateBackupState } from '../../db/schema';
import type { ReminderBackupState } from '../../db/types';
import { BillSafeLogo, GlassCard } from '../../components';

export function normalizeIndianPhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (!/^\d{10}$/.test(digits)) {
    return null;
  }
  return `+91 ${digits}`;
}

interface LoginScreenProps {
  initialName?: string;
  initialPhone?: string;
  onLoggedIn: (state: ReminderBackupState) => void | Promise<void>;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  initialName = '',
  initialPhone = '',
  onLoggedIn,
}) => {
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }

    const normalizedPhone = normalizeIndianPhone(phone);
    if (!normalizedPhone) {
      setError('Please enter a valid 10-digit phone number.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const current = await getOrCreateBackupState(db);
      const updated: ReminderBackupState = {
        ...current,
        userName: trimmedName,
        userPhone: normalizedPhone,
        loggedInAt: new Date().toISOString(),
      };
      await db.reminderBackupState.put(updated);
      await onLoggedIn(updated);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      autoComplete="off"
      className="stagger-list"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        paddingTop: 20,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
        <BillSafeLogo size={64} />
        <div style={{ textAlign: 'center' }}>
          <div className="lab">Welcome to BillSafe</div>
          <h1 className="h" style={{ fontSize: 28, fontWeight: 700, margin: '4px 0 0' }}>
            Sign in to BillSafe
          </h1>
          <p className="muted" style={{ marginTop: 6, maxWidth: 320 }}>
            Enter your name and phone number to secure your bills and warranties on this device.
          </p>
        </div>
      </div>

      <GlassCard variant="hero" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field">
          <label htmlFor="login-name" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <User size={13} /> Full Name *
          </label>
          <input
            id="login-name"
            name="billsafe_member_name"
            type="text"
            required
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="words"
            spellCheck={false}
            aria-autocomplete="none"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
            placeholder="e.g. Rahul Sharma"
            value={name}
            onChange={(e) => {
              setError(null);
              setName(e.target.value);
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="login-phone" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Phone size={13} /> Phone Number *
          </label>
          <input
            id="login-phone"
            name="billsafe_member_phone"
            type="tel"
            inputMode="numeric"
            required
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-autocomplete="none"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
            maxLength={14}
            placeholder="10-digit mobile number"
            value={phone}
            onChange={(e) => {
              setError(null);
              setPhone(e.target.value);
            }}
          />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            color: 'var(--ink-secondary)',
            paddingTop: 2,
          }}
        >
          <ShieldCheck size={15} color="var(--ink-primary)" />
          <span>Stored privately on your device. Works 100% offline.</span>
        </div>
      </GlassCard>

      {error && (
        <div
          className="toast-banner"
          style={{ background: 'var(--tag-amber)', color: 'var(--ink-primary)' }}
        >
          {error}
        </div>
      )}

      <button type="submit" className="cta-primary" disabled={submitting}>
        {submitting ? 'Signing in...' : 'Continue to Vault'}
      </button>
    </form>
  );
};
