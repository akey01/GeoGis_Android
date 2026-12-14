'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface GeoGisCopyrightProps {
  variant?: 'map' | 'footer';
  className?: string;
}

export default function GeoGisCopyright({ variant = 'map', className }: GeoGisCopyrightProps) {
  if (variant === 'footer') {
    return (
      <div
        className={cn(
          'select-none text-[10px] font-mono tracking-wide text-slate-400 print:text-slate-600',
          className,
        )}
      >
        © 2026 GeoCerm6 by PCRM C.A.
      </div>
    );
  }

  return (
    <div
      className={cn(
        'pointer-events-none select-none px-1.5 py-0.5 rounded bg-[#0d1322]/65 backdrop-blur-sm border border-[#242a3a]/60 text-[9px] font-mono tracking-wide text-[#bcc9cd]/85 shadow-sm',
        className,
      )}
    >
      © 2026 GeoCerm6 by PCRM C.A.
    </div>
  );
}
