import React from 'react';
import { Home, Briefcase, Plus, FileText } from 'lucide-react';

export type NavTabId = 'home' | 'vault' | 'scan' | 'claims';

interface BottomNavProps {
  active: NavTabId;
  onNavigate: (tab: NavTabId) => void;
}

/**
 * 4-slot floating glass bottom navigation.
 */
export const BottomNav: React.FC<BottomNavProps> = ({ active, onNavigate }) => {
  return (
    <nav className="bottom-nav-wrap" aria-label="Main">
      <div className="bottom-nav-pill">
        <button
          type="button"
          className={`nav-item ${active === 'home' ? 'active' : ''}`}
          aria-label="Home"
          onClick={() => onNavigate('home')}
        >
          <Home size={20} strokeWidth={2.1} />
          <span>Home</span>
        </button>

        <button
          type="button"
          className={`nav-item ${active === 'vault' ? 'active' : ''}`}
          aria-label="Vault"
          onClick={() => onNavigate('vault')}
        >
          <Briefcase size={20} strokeWidth={2.1} />
          <span>Vault</span>
        </button>

        <button
          type="button"
          className="nav-scan-fab"
          aria-label="Scan"
          onClick={() => onNavigate('scan')}
        >
          <Plus size={24} strokeWidth={2.4} />
        </button>

        <button
          type="button"
          className={`nav-item ${active === 'claims' ? 'active' : ''}`}
          aria-label="Claims"
          onClick={() => onNavigate('claims')}
        >
          <FileText size={20} strokeWidth={2.1} />
          <span>Claims</span>
        </button>
      </div>
    </nav>
  );
};
