import React from 'react';
import {
  Wind,
  Laptop,
  Droplets,
  BatteryCharging,
  Bike,
  Armchair,
  Package,
} from 'lucide-react';
import type { ItemCategory } from '../db/types';

interface CategoryTileProps {
  category: ItemCategory;
}

const TILE_STYLES: Record<ItemCategory, { bg: string; icon: React.ReactNode }> = {
  major_appliance: {
    bg: 'var(--tag-lilac)',
    icon: <Wind size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  mobile_laptop: {
    bg: 'var(--lime)',
    icon: <Laptop size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  water_purifier_kitchen: {
    bg: 'var(--tag-apricot)',
    icon: <Droplets size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  power_backup_audio: {
    bg: 'var(--tag-amber)',
    icon: <BatteryCharging size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  vehicle: {
    bg: 'var(--tag-pink)',
    icon: <Bike size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  furniture_mattress: {
    bg: 'var(--tag-lavender)',
    icon: <Armchair size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
  other: {
    bg: 'var(--tag-pink)',
    icon: <Package size={26} strokeWidth={2} color="var(--ink-primary)" />,
  },
};

export const CategoryTile: React.FC<CategoryTileProps> = ({ category }) => {
  const cfg = TILE_STYLES[category] ?? TILE_STYLES.other;
  return (
    <div
      style={{
        width: 56,
        height: 56,
        borderRadius: 'var(--radius-icon)',
        background: cfg.bg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
      }}
      aria-hidden="true"
    >
      {cfg.icon}
    </div>
  );
};
