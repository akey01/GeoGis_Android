'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export const GEOGIS_LOGO_HORIZONTAL_SRC = '/images/geogis6-logo-horizontal.png';
export const GEOGIS_ISOTIPO_SRC = '/images/geogis6-isotipo.png';

export type GeoGisLogoVariant = 'horizontal' | 'compact' | 'icon';

export interface GeoGisLogoProps {
  variant?: GeoGisLogoVariant;
  className?: string;
  showSubtitle?: boolean;
}

/**
 * Logotipo oficial GeoGIS6 adaptado a estética oscura (#0B131E) y acento esmeralda (#10B981).
 */
export function GeoGisLogo({
  variant = 'horizontal',
  className,
  showSubtitle,
}: GeoGisLogoProps) {
  if (variant === 'icon') {
    return (
      <span
        aria-label="GeoGIS6 - Geographic Information Systems"
        className={cn(
          'inline-flex items-center justify-center w-9 h-9 shrink-0 select-none',
          className,
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={GEOGIS_ISOTIPO_SRC}
          alt="GeoGIS6"
          width={36}
          height={36}
          draggable={false}
          className="w-full h-full object-contain drop-shadow-[0_1px_6px_rgba(16,185,129,0.25)]"
        />
      </span>
    );
  }

  const shouldShowSubtitle = showSubtitle ?? variant === 'horizontal';
  const isHorizontal = variant === 'horizontal';

  return (
    <span
      aria-label="GeoGIS6 - Geographic Information Systems"
      className={cn(
        'inline-flex items-center shrink-0 select-none',
        isHorizontal ? 'gap-2.5 h-10' : 'gap-2 h-9',
        className,
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={GEOGIS_ISOTIPO_SRC}
        alt="GeoGIS6"
        width={36}
        height={36}
        draggable={false}
        className={cn(
          'object-contain shrink-0 drop-shadow-[0_1px_6px_rgba(16,185,129,0.22)]',
          isHorizontal ? 'w-9 h-9' : 'w-8 h-8',
        )}
      />
      <span className="flex flex-col justify-center min-w-0 leading-none">
        <span
          className={cn(
            'font-extrabold tracking-tight uppercase leading-none whitespace-nowrap',
            isHorizontal ? 'text-[18px]' : 'text-[15px]',
          )}
        >
          <span className="text-[#FFFFFF]">GEOGIS</span>
          <span className="text-[#10B981]">6</span>
        </span>
        {shouldShowSubtitle && (
          <span className="text-[#8A99AD] font-semibold uppercase tracking-[0.16em] text-[7.5px] leading-none mt-1 whitespace-nowrap">
            GEOGRAPHIC INFORMATION SYSTEMS
          </span>
        )}
      </span>
    </span>
  );
}

export default GeoGisLogo;
