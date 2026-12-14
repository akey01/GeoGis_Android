'use client';

import React, { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export const GEOGIS_LOGO_HORIZONTAL_SRC = '/images/akeygis6-logo-horizontal.png';
export const GEOGIS_ISOTIPO_SRC = '/images/akeygis6-isotipo.png';

export type GeoGisLogoVariant = 'horizontal' | 'compact' | 'icon';

export interface GeoGisLogoProps {
  variant?: GeoGisLogoVariant;
  className?: string;
  showSubtitle?: boolean;
  customLogoUrl?: string | null;
  organizationName?: string | null;
}

/**
 * Logotipo oficial GeoCerm6 by PCRM C.A. con soporte dinámico White-Label por organización.
 */
export function GeoGisLogo({
  variant = 'horizontal',
  className,
  showSubtitle,
  customLogoUrl,
  organizationName,
}: GeoGisLogoProps) {
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customLogoUrl]);

  const useCustom = Boolean(customLogoUrl && !customFailed);

  if (variant === 'icon') {
    if (useCustom) {
      return (
        <span
          aria-label={organizationName || 'GeoCerm6 by PCRM C.A.'}
          className={cn(
            'inline-flex items-center justify-center w-9 h-9 rounded-md overflow-hidden shrink-0 select-none',
            className,
          )}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={customLogoUrl as string}
            alt={organizationName || 'Logo Organización'}
            onError={() => setCustomFailed(true)}
            draggable={false}
            className="w-full h-full object-contain"
          />
        </span>
      );
    }

    return (
      <span
        aria-label="GeoCerm6 by PCRM C.A."
        className={cn(
          'inline-flex items-center justify-center w-9 h-9 shrink-0 select-none',
          className,
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={GEOGIS_ISOTIPO_SRC}
          alt="GeoCerm6"
          width={36}
          height={36}
          draggable={false}
          className="w-full h-full object-contain drop-shadow-[0_1px_6px_rgba(20,184,166,0.28)]"
        />
      </span>
    );
  }

  const shouldShowSubtitle = showSubtitle ?? variant === 'horizontal';
  const isHorizontal = variant === 'horizontal';

  if (useCustom) {
    return (
      <span
        aria-label={organizationName || 'GeoCerm6 by PCRM C.A.'}
        className={cn(
          'inline-flex items-center gap-2 shrink-0 select-none',
          isHorizontal ? 'h-10' : 'h-9',
          className,
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={customLogoUrl as string}
          alt={organizationName || 'Logo Organización'}
          onError={() => setCustomFailed(true)}
          draggable={false}
          className="h-8 w-auto max-w-[125px] object-contain rounded"
        />
        {organizationName && (
          <span className="flex flex-col justify-center min-w-0 leading-none">
            <span className="text-xs font-extrabold text-white truncate max-w-[130px]">
              {organizationName}
            </span>
            {shouldShowSubtitle && (
              <span className="text-[7.5px] font-mono uppercase tracking-[0.14em] text-teal-400 mt-0.5 whitespace-nowrap">
                GeoCerm6 · PCRM
              </span>
            )}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      aria-label="GeoCerm6 by PCRM C.A."
      className={cn(
        'inline-flex items-center shrink-0 select-none',
        isHorizontal ? 'gap-2.5 h-10' : 'gap-2 h-9',
        className,
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={GEOGIS_ISOTIPO_SRC}
        alt="GeoCerm6"
        width={36}
        height={36}
        draggable={false}
        className={cn(
          'object-contain shrink-0 drop-shadow-[0_1px_6px_rgba(20,184,166,0.28)]',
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
          <span className="text-[#FFFFFF]">GEOCERM</span>
          <span className="text-[#14B8A6]">6</span>
        </span>
        {shouldShowSubtitle && (
          <span className="text-[#8A99AD] font-semibold uppercase tracking-[0.16em] text-[7.5px] leading-none mt-1 whitespace-nowrap">
            BY PCRM C.A.
          </span>
        )}
      </span>
    </span>
  );
}

export default GeoGisLogo;
