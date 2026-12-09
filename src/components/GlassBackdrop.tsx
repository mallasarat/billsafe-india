import React from 'react';

/**
 * Ambient blurred lime, violet, and coral mesh blobs behind the frosted glass UI.
 */
export const GlassBackdrop: React.FC = () => (
  <div className="blob-layer" aria-hidden="true">
    <div className="blob blob-1" />
    <div className="blob blob-2" />
    <div className="blob blob-3" />
  </div>
);
