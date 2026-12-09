import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { BillSafeLogo } from '../../components';

interface SplashLandingScreenProps {
  onContinue: () => void;
}

export const SplashLandingScreen: React.FC<SplashLandingScreenProps> = ({ onContinue }) => {
  const [playKey, setPlayKey] = useState(0);
  const [exiting, setExiting] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  const handleReplay = () => {
    if (exiting) return;
    setPlayKey((k) => k + 1);
  };

  const handleContinue = () => {
    if (exiting) return;
    setExiting(true);
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const delayMs = reduced ? 20 : 380;
    exitTimerRef.current = window.setTimeout(() => {
      onContinue();
    }, delayMs);
  };

  return (
    <div
      className={`splash-landing ${exiting ? 'splash-landing-exit' : ''}`}
      role="region"
      aria-label="BillSafe welcome screen"
    >
      <div
        key={playKey}
        className={`splash-stage ${exiting ? 'splash-stage-exit' : ''}`}
      >
        <div
          style={{
            position: 'relative',
            width: 176,
            height: 201,
            animation: 'bs-thud 0.35s 2.15s ease-in-out both',
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 8,
              top: 20,
              width: 160,
              height: 160,
              borderRadius: '50%',
              background: '#D2F24C',
              animation: 'bs-ring 0.9s 2.15s ease-out both',
            }}
            aria-hidden="true"
          />
          <BillSafeLogo
            size={201}
            animated
            style={{ position: 'absolute', inset: 0 }}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              fontFamily: "'Outfit', 'Space Grotesk', Inter, sans-serif",
              fontWeight: 700,
              fontSize: 60,
              letterSpacing: '-0.03em',
              lineHeight: 1,
              color: '#111111',
              display: 'flex',
            }}
          >
            <span style={{ animation: 'bs-rise 0.5s 2.4s cubic-bezier(0.2, 0.9, 0.3, 1) both' }}>
              Bill
            </span>
            <span style={{ animation: 'bs-rise 0.5s 2.52s cubic-bezier(0.2, 0.9, 0.3, 1) both' }}>
              Safe
            </span>
          </div>
          <div
            style={{
              fontFamily: 'Inter, sans-serif',
              fontWeight: 600,
              fontSize: 12,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: '#111111',
              textAlign: 'center',
              animation: 'bs-fade 0.6s 2.9s ease-out both',
            }}
          >
            Receipt &amp; deadline protection
          </div>
        </div>
      </div>

      <div className={`splash-actions ${exiting ? 'splash-actions-exit' : ''}`}>
        <button
          type="button"
          className="splash-continue-btn"
          onClick={handleContinue}
          disabled={exiting}
        >
          <span>Continue</span>
          <ArrowRight size={17} strokeWidth={2.4} />
        </button>
        <button
          type="button"
          className="splash-replay-btn"
          onClick={handleReplay}
          disabled={exiting}
          aria-label="Replay landing animation"
        >
          <RotateCcw size={14} />
          <span>Replay</span>
        </button>
      </div>
    </div>
  );
};
