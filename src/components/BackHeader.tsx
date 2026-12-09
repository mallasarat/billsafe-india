import React from 'react';
import { ChevronLeft } from 'lucide-react';

interface BackHeaderProps {
  eyebrow: string;
  title: string;
  onBack: () => void;
  backLabel?: string;
  rightSlot?: React.ReactNode;
}

export const BackHeader: React.FC<BackHeaderProps> = ({
  eyebrow,
  title,
  onBack,
  backLabel = 'Back',
  rightSlot,
}) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
    <button
      type="button"
      onClick={onBack}
      aria-label={backLabel}
      className="glass icon-circle glass-interactive"
    >
      <ChevronLeft size={21} strokeWidth={2.4} />
    </button>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="lab">{eyebrow}</div>
      <div
        className="h"
        style={{
          fontSize: 23,
          fontWeight: 700,
          lineHeight: 1.15,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {title}
      </div>
    </div>
    {rightSlot}
  </div>
);
