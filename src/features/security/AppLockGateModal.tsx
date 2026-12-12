import React, { useEffect, useRef, useState } from 'react';
import { Fingerprint, Lock, ShieldCheck } from 'lucide-react';
import type { ReminderBackupState } from '../../db/types';
import { BillSafeLogo, GlassCard, StatusTag } from '../../components';
import {
  checkBiometricCapability,
  verifyAppLockPin,
  verifyBiometricUnlock,
  type BiometricAdapter,
} from './appLock';

interface AppLockGateModalProps {
  open: boolean;
  backupState: ReminderBackupState;
  biometricAdapter?: BiometricAdapter;
  onUnlock: () => void;
  onBiometricPromptActive?: (active: boolean) => void;
}

export const AppLockGateModal: React.FC<AppLockGateModalProps> = ({
  open,
  backupState,
  biometricAdapter,
  onUnlock,
  onBiometricPromptActive,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const autoPromptedRef = useRef(false);

  const wantsBiometric = backupState.appLockMode === 'biometric';
  const hasPin = Boolean(backupState.appLockPinHash && backupState.appLockPinSalt);

  const triggerBiometric = async () => {
    setVerifying(true);
    setError(null);
    onBiometricPromptActive?.(true);
    try {
      const res = await verifyBiometricUnlock(biometricAdapter);
      if (res.unlocked) {
        setPin('');
        onUnlock();
      } else {
        setError(res.error || 'Biometric unlock cancelled. Enter your PIN below.');
      }
    } finally {
      onBiometricPromptActive?.(false);
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (!open) {
      autoPromptedRef.current = false;
      setPin('');
      setError(null);
      return;
    }

    let cancelled = false;
    if (wantsBiometric) {
      void checkBiometricCapability(biometricAdapter).then((cap) => {
        if (cancelled) return;
        setBiometricAvailable(cap.available);
        if (cap.available && !autoPromptedRef.current) {
          autoPromptedRef.current = true;
          void triggerBiometric();
        }
      });
    } else {
      setBiometricAvailable(false);
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, wantsBiometric]);

  if (!open) return null;

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasPin) {
      setError('No PIN configured. Use biometric unlock.');
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const ok = await verifyAppLockPin(
        pin,
        backupState.appLockPinSalt,
        backupState.appLockPinHash,
      );
      if (ok) {
        setPin('');
        onUnlock();
      } else {
        setError('Incorrect PIN. Please try again.');
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-lock-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 95,
        background: 'rgba(22, 19, 31, 0.72)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <GlassCard
        variant="hero"
        style={{
          width: '100%',
          maxWidth: 400,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          background: 'rgba(255, 255, 255, 0.96)',
        }}
      >
        <div className="row-between">
          <StatusTag tone="ink">
            <Lock size={12} /> Vault Locked
          </StatusTag>
          <BillSafeLogo size={38} />
        </div>

        <div>
          <h2 id="app-lock-title" className="h" style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>
            Unlock BillSafe Vault
          </h2>
          <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
            Your bills, invoices, and warranty proofs are protected on resume.
          </p>
        </div>

        {wantsBiometric && biometricAvailable && (
          <button
            type="button"
            className="cta-lime"
            disabled={verifying}
            onClick={triggerBiometric}
          >
            <Fingerprint size={18} /> {verifying ? 'Verifying...' : 'Unlock with Biometrics'}
          </button>
        )}

        {hasPin && (
          <form
            onSubmit={handlePinSubmit}
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div className="field">
              <label htmlFor="unlock-pin-input">Enter App Lock PIN</label>
              <input
                id="unlock-pin-input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                placeholder="4–8 digit PIN"
                value={pin}
                onChange={(e) => {
                  setError(null);
                  setPin(e.target.value.replace(/\D/g, ''));
                }}
              />
            </div>

            <button
              type="submit"
              className="cta-primary"
              disabled={verifying || pin.trim().length < 4}
            >
              <ShieldCheck size={16} /> Unlock Vault
            </button>
          </form>
        )}

        {error && (
          <div className="toast-banner" style={{ background: 'var(--tag-coral)' }}>
            {error}
          </div>
        )}
      </GlassCard>
    </div>
  );
};
