import React, { useId } from 'react';

interface BillSafeLogoProps {
  /** Height in px (width scales proportionally from 100:114 viewBox). */
  size?: number;
  /** Runs the full choreographed SplashLime opening animation when true. */
  animated?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const SHIELD_PATH =
  'M50 2C58 6.5 70 12 84 13.4Q90 14 90 20V52C90 78 76 98 50 110C24 98 10 78 10 52V20Q10 14 16 13.4C30 12 42 6.5 50 2Z';

const STARBURST_PATH =
  'M10.32 0.00L10.09 0.66L9.52 1.25L8.92 1.77L8.58 2.30L8.61 2.92L8.87 3.67L9.07 4.47L8.94 5.16L8.41 5.62L7.62 5.84L6.83 5.99L6.28 6.28L5.99 6.83L5.84 7.62L5.62 8.41L5.16 8.94L4.47 9.07L3.67 8.87L2.92 8.61L2.30 8.58L1.77 8.92L1.25 9.52L0.66 10.09L0.00 10.32L-0.66 10.09L-1.25 9.52L-1.77 8.92L-2.30 8.58L-2.92 8.61L-3.67 8.87L-4.47 9.07L-5.16 8.94L-5.62 8.41L-5.84 7.62L-5.99 6.83L-6.28 6.28L-6.83 5.99L-7.62 5.84L-8.41 5.62L-8.94 5.16L-9.07 4.47L-8.87 3.67L-8.61 2.92L-8.58 2.30L-8.92 1.77L-9.52 1.25L-10.09 0.66L-10.32 0.00L-10.09 -0.66L-9.52 -1.25L-8.92 -1.77L-8.58 -2.30L-8.61 -2.92L-8.87 -3.67L-9.07 -4.47L-8.94 -5.16L-8.41 -5.62L-7.62 -5.84L-6.83 -5.99L-6.28 -6.28L-5.99 -6.83L-5.84 -7.62L-5.62 -8.41L-5.16 -8.94L-4.47 -9.07L-3.67 -8.87L-2.92 -8.61L-2.30 -8.58L-1.77 -8.92L-1.25 -9.52L-0.66 -10.09L-0.00 -10.32L0.66 -10.09L1.25 -9.52L1.77 -8.92L2.30 -8.58L2.92 -8.61L3.67 -8.87L4.47 -9.07L5.16 -8.94L5.62 -8.41L5.84 -7.62L5.99 -6.83L6.28 -6.28L6.83 -5.99L7.62 -5.84L8.41 -5.62L8.94 -5.16L9.07 -4.47L8.87 -3.67L8.61 -2.92L8.58 -2.30L8.92 -1.77L9.52 -1.25L10.09 -0.66Z';

export const BillSafeLogo: React.FC<BillSafeLogoProps> = ({
  size = 44,
  animated = false,
  className,
  style,
}) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `bs-shield-clip-${uid}`;
  const width = Math.round((size * 100) / 114);

  return (
    <svg
      width={width}
      height={size}
      viewBox="0 0 100 114"
      role="img"
      aria-label="BillSafe logo mark"
      className={className}
      style={{ overflow: 'visible', flexShrink: 0, ...style }}
    >
      <defs>
        <clipPath id={clipId}>
          <path d={SHIELD_PATH} />
        </clipPath>
      </defs>

      {/* Shield offset drop shadow + lime body */}
      <g
        style={
          animated
            ? {
                transformBox: 'fill-box',
                transformOrigin: 'center',
                animation: 'bs-pop 0.6s 0.1s cubic-bezier(0.2, 0.9, 0.3, 1.25) both',
              }
            : undefined
        }
      >
        <path
          d={SHIELD_PATH}
          transform="translate(2.4 2.4)"
          fill="#111111"
          stroke="#111111"
          strokeWidth="3"
          strokeLinejoin="round"
        />
        <path
          d={SHIELD_PATH}
          fill="#D2F24C"
          style={animated ? { animation: 'bs-fade 0.4s 0.5s both' } : undefined}
        />
      </g>

      {/* Clipped receipt inside shield */}
      <g clipPath={`url(#${clipId})`}>
        <g
          style={
            animated
              ? {
                  animation: 'bs-slide 0.7s 0.75s cubic-bezier(0.2, 0.9, 0.3, 1.15) both',
                }
              : undefined
          }
        >
          <path
            d="M19 20H66L85 39V130H15V24Q15 20 19 20Z"
            transform="translate(2.6 2.6)"
            fill="#111111"
          />
          <path
            d="M19 20H66L85 39V130H15V24Q15 20 19 20Z"
            fill="#FFFFFF"
            stroke="#111111"
            strokeWidth="2.4"
            strokeLinejoin="round"
          />
          <path
            d="M66 20V35Q66 39 70 39H85Z"
            fill="#E2DED2"
            stroke="#111111"
            strokeWidth="2.2"
            strokeLinejoin="round"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: '0 0',
                    animation: 'bs-pop 0.35s 1.3s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="24.5"
            y="31.8"
            width="31.6"
            height="7.1"
            rx="2"
            fill="#111111"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.35s 1.4s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="24.5"
            y="44.3"
            width="48"
            height="3.9"
            rx="1.9"
            fill="#DAD7CC"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.35s 1.5s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="24.5"
            y="53.7"
            width="26.5"
            height="3.9"
            rx="1.9"
            fill="#DAD7CC"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.35s 1.6s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="24.5"
            y="63.3"
            width="21.2"
            height="3.9"
            rx="1.9"
            fill="#DAD7CC"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.35s 1.7s ease-out both',
                  }
                : undefined
            }
          />
          <path
            d="M24.5 75.5H71.5"
            stroke="#111111"
            strokeWidth="1.2"
            strokeDasharray="3 1.8"
            fill="none"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.4s 1.8s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="24.5"
            y="81.8"
            width="15.3"
            height="5"
            rx="2.5"
            fill="#DAD7CC"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.3s 1.95s ease-out both',
                  }
                : undefined
            }
          />
          <rect
            x="51.4"
            y="81.8"
            width="21"
            height="5"
            rx="2.5"
            fill="#111111"
            style={
              animated
                ? {
                    transformBox: 'fill-box',
                    transformOrigin: 'left',
                    animation: 'bs-grow 0.3s 2s ease-out both',
                  }
                : undefined
            }
          />

          {/* Starburst stamp + lime checkmark */}
          <g transform="translate(64.3 61.4)">
            <g
              style={
                animated
                  ? {
                      transformBox: 'fill-box',
                      transformOrigin: 'center',
                      animation: 'bs-stamp 0.5s 2.1s cubic-bezier(0.3, 1.2, 0.4, 1) both',
                    }
                  : undefined
              }
            >
              <path d={STARBURST_PATH} fill="#111111" />
            </g>
            <path
              d="M-4.2 0.3 -1.2 3.3 4.2-2.6"
              pathLength={1}
              fill="none"
              stroke="#D2F24C"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={animated ? 1 : undefined}
              style={
                animated
                  ? { animation: 'bs-draw 0.3s 2.5s ease-out both' }
                  : undefined
              }
            />
          </g>
        </g>
      </g>

      {/* Outer shield contour stroke */}
      <path
        d={SHIELD_PATH}
        fill="none"
        stroke="#111111"
        strokeWidth="3"
        strokeLinejoin="round"
        pathLength={animated ? 1 : undefined}
        strokeDasharray={animated ? 1 : undefined}
        style={
          animated
            ? { animation: 'bs-draw 0.8s 0.1s ease-in-out both' }
            : undefined
        }
      />
    </svg>
  );
};
