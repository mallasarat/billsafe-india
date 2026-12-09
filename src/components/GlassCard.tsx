import React from 'react';

interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'hero';
  interactive?: boolean;
}

export const GlassCard: React.FC<GlassCardProps> = ({
  variant = 'default',
  interactive = false,
  className = '',
  children,
  ...rest
}) => {
  const classes = [
    'glass',
    variant === 'hero' ? 'glass-hero' : 'glass-card',
    interactive ? 'glass-interactive' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
};
