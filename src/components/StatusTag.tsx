import React from 'react';

export type StatusTagTone =
  | 'mint'
  | 'amber'
  | 'apricot'
  | 'coral'
  | 'lavender'
  | 'lilac'
  | 'lime'
  | 'ink';

interface StatusTagProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTagTone;
}

export const StatusTag: React.FC<StatusTagProps> = ({
  tone = 'lavender',
  className = '',
  children,
  ...rest
}) => (
  <span className={`tag tag-${tone} ${className}`} {...rest}>
    {children}
  </span>
);
