'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Download,
  FileText,
  Info,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { cn } from '@/lib/utils';
import { useAppStore, type Parcel } from '@/lib/store';
import { hasPermission, isDemoRole } from '@/src/types/auth';
import GeoGisCopyright from '@/components/ui/GeoGisCopyright';
import type { AclaratoriaCatastralData, CardinalOrientation, ToleranceLevel } from '@/types/aclaratoria';
import {
  buildInitialAclaratoriaData,
  computeBalanceCabida,
  computeInversePatven98,
  computeInverseRigida02,
  computeLinderos,
  DEFAULT_CLAUSULA_SUBSANACION,
  formatFormalDateVE,
  parseDocumentaryCoordsText,
  round2,
  round3,
} from '@/utils/aclaratoriaCalculations';
import { exportAclaratoriaToDocx } from '@/utils/exportAclaratoriaDocx';

interface AclaratoriaModalProps {
  isOpen: boolean;
  parcel: Parcel | null;
  onClose: () => void;
}

type EditorTab = 'encabezado' | 'inmueble' | 'coordenadas' | 'linderos' | 'legal';

const TOLERANCE_STYLES: Record<
  ToleranceLevel,
  { badge: string; printBg: string; border: string; text: string }
> = {
  normal: {
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    printBg: 'bg-emerald-50 text-emerald-800 border-emerald-300',
    border: 'border-emerald-500/40',
    text: 'text-emerald-400',
  },
  aceptable: {
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
    printBg: 'bg-cyan-50 text-cyan-800 border-cyan-300',
    border: 'border-cyan-500/40',
    text: 'text-cyan-400',
  },
  nota: {
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    printBg: 'bg-amber-50 text-amber-800 border-amber-300',
    border: 'border-amber-500/40',
    text: 'text-amber-400',
  },
  critica: {
    badge: 'bg-red-500/15 text-red-300 border-red-500/40',
    printBg: 'bg-red-50 text-red-800 border-red-300',
    border: 'border-red-500/40',
    text: 'text-red-400',
  },
};

export default function AclaratoriaModal({ isOpen, parcel, onClose }: AclaratoriaModalProps) {
  const savedParcels = useAppStore((s) => s.savedParcels);
  const huso = useAppStore((s) => s.huso);
  const adicoraCorrection = useAppStore((s) => s.adicoraCorrection);
  const projectMeta = useAppStore((s) => s.projectMeta);
  const user = useAppStore((s) => s.user);

  const isDemo = Boolean(user?.rol) && isDemoRole(user?.rol);
  const canExportReports = user
    ? hasPermission(user.rol, 'export_reports', user?.roleConfig?.capabilities)
    : false;
  const canExportPdf = user
    ? hasPermission(user.rol, 'export_pdf', user?.roleConfig?.capabilities)
    : false;
  const canPrint = user
    ? hasPermission(user.rol, 'print_view', user?.roleConfig?.capabilities)
    : false;

  const [mounted, setMounted] = useState(false);
  const [activeTab, setActiveTab] = useState<EditorTab>('encabezado');
  const [data, setData] = useState<AclaratoriaCatastralData | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [exportingDocx, setExportingDocx] = useState(false);
  const [printingPdf, setPrintingPdf] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isOpen || !parcel) {
      setData(null);
      return;
    }
    const initial = buildInitialAclaratoriaData(parcel, savedParcels, {
      huso,
      adicoraCorrection,
      projectName: projectMeta.nombre,
      reviewerName: user?.nombre || '',
    });
    setData(initial);
    setActiveTab('encabezado');
    setShowPasteBox(false);
    setPasteText('');
  }, [isOpen, parcel?.id]);

  const otherParcels = useMemo(
    () => (parcel ? savedParcels.filter((p) => p.id !== parcel.id) : []),
    [savedParcels, parcel],
  );

  if (!mounted || !isOpen || !parcel || !data) return null;

  const updateEncabezado = (patch: Partial<AclaratoriaCatastralData['encabezado']>) => {
    setData((prev) => (prev ? { ...prev, encabezado: { ...prev.encabezado, ...patch } } : prev));
  };

  const updateInmueble = (patch: Partial<AclaratoriaCatastralData['inmueble']>) => {
    setData((prev) => {
      if (!prev) return prev;
      const nextInmueble = { ...prev.inmueble, ...patch };
      const nextBalance =
        patch.cabidaDocumentalM2 !== undefined
          ? computeBalanceCabida(patch.cabidaDocumentalM2, prev.geodesia.verticesRegven)
          : prev.geodesia.balance;
      return {
        ...prev,
        inmueble: nextInmueble,
        geodesia: { ...prev.geodesia, balance: nextBalance },
      };
    });
  };

  const handleApplyInverse = (mode: 'rigida02' | 'patven98') => {
    setData((prev) => {
      if (!prev) return prev;
      const nextOrig =
        mode === 'rigida02'
          ? computeInverseRigida02(prev.geodesia.verticesRegven, parcel.adicoraCorrection ? {
              de: parcel.adicoraCorrection.de,
              dn: parcel.adicoraCorrection.dn,
              cotaGeoidal: parcel.adicoraCorrection.cotaGeoidal ?? adicoraCorrection.cotaGeoidal,
            } : adicoraCorrection)
          : computeInversePatven98(prev.geodesia.verticesRegven, prev.geodesia.huso);

      return {
        ...prev,
        geodesia: {
          ...prev.geodesia,
          metodoOrigen: mode === 'rigida02' ? 'rigida02_inversa' : 'patven98_inversa',
          verticesOriginales: nextOrig,
        },
      };
    });
    toast.success(
      mode === 'rigida02'
        ? 'Coordenadas documentales calculadas por inversa RIGIDA02'
        : 'Coordenadas documentales calculadas por inversa PATVEN-98',
    );
  };

  const applyImportedDocumentaryText = (rawText: string) => {
    const parsed = parseDocumentaryCoordsText(rawText);
    if (parsed.length === 0) {
      toast.error('No se detectaron coordenadas válidas (formato P,Este,Norte).');
      return;
    }
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        geodesia: {
          ...prev.geodesia,
          metodoOrigen: 'importado',
          verticesOriginales: parsed,
        },
      };
    });
    setShowPasteBox(false);
    setPasteText('');
    toast.success(`${parsed.length} vértices documentales cargados en Tabla 1.`);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      applyImportedDocumentaryText(String(ev.target?.result || ''));
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const updateDocumentaryVertex = (idx: number, field: 'id' | 'este' | 'norte', val: string) => {
    setData((prev) => {
      if (!prev) return prev;
      const next = prev.geodesia.verticesOriginales.map((v, i) => {
        if (i !== idx) return v;
        if (field === 'id') return { ...v, id: val };
        const n = Number(val);
        return { ...v, [field]: Number.isFinite(n) ? round3(n) : v[field] };
      });
      return {
        ...prev,
        geodesia: { ...prev.geodesia, metodoOrigen: 'importado', verticesOriginales: next },
      };
    });
  };

  const updateColindante = (idx: number, val: string) => {
    setData((prev) => {
      if (!prev) return prev;
      const next = prev.geodesia.linderos.map((l, i) =>
        i === idx ? { ...l, colindante: val, autoDetectedColindante: false } : l,
      );
      return { ...prev, geodesia: { ...prev.geodesia, linderos: next } };
    });
  };

  const handleRecalculateFromRegven = () => {
    setData((prev) => {
      if (!prev) return prev;
      const linderos = computeLinderos(prev.geodesia.verticesRegven, otherParcels, prev.geodesia.linderos);
      const balance = computeBalanceCabida(prev.inmueble.cabidaDocumentalM2, prev.geodesia.verticesRegven);
      return {
        ...prev,
        geodesia: { ...prev.geodesia, linderos, balance },
      };
    });
    toast.success('Linderos y Balance de Cabida recalculados en sentido horario.');
  };

  const handleExportDocx = async () => {
    if (isDemo || !canExportReports) {
      toast.error('La exportación de informes Word está restringida para su rol.');
      return;
    }
    setExportingDocx(true);
    try {
      await exportAclaratoriaToDocx(data);
      toast.success('Informe Word (.docx) descargado exitosamente.');
    } catch (err: any) {
      console.error('[Aclaratoria DOCX Error]', err);
      toast.error(`Error generando Word: ${err?.message || 'Error inesperado'}`);
    } finally {
      setExportingDocx(false);
    }
  };

  const handlePrintPdf = async () => {
    if (isDemo || !canPrint || !canExportPdf) {
      toast.error('La impresión/PDF de informes está restringida para su rol.');
      return;
    }
    setPrintingPdf(true);
    try {
      try {
        const res = await fetch('/api/export/pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ projectName: `Aclaratoria ${data.inmueble.denominacion}` }),
        });
        if (res.status === 401 || res.status === 403) {
          const err = await res.json().catch(() => ({}));
          toast.error(err?.error || 'Exportación PDF no autorizada.');
          return;
        }
      } catch {
        // Tolerar caída transitoria offline para impresión local
      }
      window.print();
    } finally {
      setPrintingPdf(false);
    }
  };

  const tolStyle = TOLERANCE_STYLES[data.geodesia.balance.tolerancia];
  const formalDate = formatFormalDateVE(data.encabezado.fecha);
  const signoDiff = data.geodesia.balance.diferenciaM2 >= 0 ? '+' : '';
  const ubicacionCompleta = [
    data.inmueble.sector ? `Sector ${data.inmueble.sector}` : '',
    data.inmueble.parroquia ? `Parroquia ${data.inmueble.parroquia}` : '',
    data.inmueble.municipio ? `Municipio ${data.inmueble.municipio}` : '',
    data.inmueble.estado ? `Estado ${data.inmueble.estado}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  const cardinalOrder: CardinalOrientation[] = ['NORTE', 'ESTE', 'SUR', 'OESTE'];

  const modalNode = (
    <div
      id="aclaratoria-print-overlay"
      className="fixed inset-0 z-[210] bg-slate-950/90 backdrop-blur-md flex flex-col overflow-hidden print:static print:bg-white print:p-0 print:overflow-visible print:block"
    >
      <style
        dangerouslySetInnerHTML={{
          __html: `
            @media print {
              @page {
                size: letter portrait;
                margin: 14mm;
              }
              html, body {
                background: #ffffff !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow: visible !important;
                height: auto !important;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              body > *:not(#aclaratoria-print-overlay) {
                display: none !important;
              }
              #aclaratoria-print-overlay {
                position: static !important;
                inset: auto !important;
                background: #ffffff !important;
                display: block !important;
                width: 100% !important;
                height: auto !important;
                overflow: visible !important;
              }
              #aclaratoria-print-document {
                width: 100% !important;
                max-width: none !important;
                margin: 0 !important;
                padding: 0 !important;
                box-shadow: none !important;
                border: none !important;
              }
            }
          `,
        }}
      />

      {/* ── Barra Superior de Acciones ───────────────────────────────────── */}
      <div className="shrink-0 bg-slate-900 border-b border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1E3A5F] border border-sky-400/30 flex items-center justify-center text-sky-200 shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider truncate">
              Informe Técnico Municipal de Aclaratoria · {data.inmueble.denominacion}
            </h2>
            <p className="text-[10px] text-slate-400 font-mono truncate">
              {data.geodesia.epsgRegven} (Huso {data.geodesia.huso}N) · {data.geodesia.verticesRegven.length} vértices · Catastro / SAREN
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className={cn('px-2.5 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1.5', tolStyle.badge)}>
            {data.geodesia.balance.tolerancia === 'normal' || data.geodesia.balance.tolerancia === 'aceptable' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            Δ {signoDiff}{data.geodesia.balance.diferenciaPct.toFixed(2)}% · {data.geodesia.balance.toleranciaLabel}
          </div>

          {!canExportReports || isDemo ? (
            <span className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[10px] font-semibold flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5" />
              Solo lectura ({isDemo ? 'Demo' : user?.rol || 'Restringido'})
            </span>
          ) : null}

          <button
            type="button"
            onClick={handleExportDocx}
            disabled={exportingDocx || isDemo || !canExportReports}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1E3A5F] hover:bg-[#274b7a] text-white border border-sky-400/30 text-[10px] font-extrabold uppercase tracking-wider transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            title="Descargar informe editable en Microsoft Word (.docx)"
          >
            {exportingDocx ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            Exportar Word (.docx)
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            disabled={printingPdf || isDemo || !canPrint || !canExportPdf}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            title="Imprimir o guardar como PDF"
          >
            {printingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
            PDF / Imprimir
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ── Cuerpo Dual: Formulario (Izquierda) + Vista Previa (Derecha) ── */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden print:block print:overflow-visible">
        {/* PANEL IZQUIERDO: FORMULARIO EDITABLE */}
        <div className="w-full lg:w-[44%] xl:w-[42%] shrink-0 bg-slate-900/95 border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col min-h-0 print:hidden">
          <div className="shrink-0 flex overflow-x-auto gap-1 p-2 border-b border-slate-800 bg-slate-950/60">
            {(
              [
                ['encabezado', '1. Institucional'],
                ['inmueble', '2. Inmueble/SAREN'],
                ['coordenadas', '3. Coordenadas'],
                ['linderos', '4. Linderos'],
                ['legal', '5. Balance/Legal'],
              ] as Array<[EditorTab, string]>
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={cn(
                  'px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider whitespace-nowrap transition-colors',
                  activeTab === tabId
                    ? 'bg-[#1E3A5F] text-white border border-sky-400/40'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/70',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs text-slate-200">
            {activeTab === 'encabezado' && (
              <div className="space-y-3">
                <InputRow label="Alcaldía / Ente Municipal" value={data.encabezado.alcaldia} onChange={(v) => updateEncabezado({ alcaldia: v })} />
                <InputRow label="Dirección / Dependencia" value={data.encabezado.direccion} onChange={(v) => updateEncabezado({ direccion: v })} />
                <InputRow label="Sede / Ciudad" value={data.encabezado.sede} onChange={(v) => updateEncabezado({ sede: v })} />
                <div className="grid grid-cols-2 gap-3">
                  <InputRow label="N° Oficio / Informe" value={data.encabezado.numeroOficio} onChange={(v) => updateEncabezado({ numeroOficio: v })} />
                  <InputRow label="Fecha de Emisión" type="date" value={data.encabezado.fecha} onChange={(v) => updateEncabezado({ fecha: v })} />
                </div>
                <div className="pt-2 border-t border-slate-800 space-y-3">
                  <InputRow label="Director(a) de Catastro" value={data.encabezado.directorNombre} placeholder="Nombre y apellido" onChange={(v) => updateEncabezado({ directorNombre: v })} />
                  <InputRow label="Cargo Director(a)" value={data.encabezado.directorCargo} onChange={(v) => updateEncabezado({ directorCargo: v })} />
                  <InputRow label="Revisor Técnico / Profesional" value={data.encabezado.revisorNombre} placeholder="Ing. Geodesta / Topógrafo" onChange={(v) => updateEncabezado({ revisorNombre: v })} />
                  <div className="grid grid-cols-2 gap-3">
                    <InputRow label="Cargo Revisor" value={data.encabezado.revisorCargo} onChange={(v) => updateEncabezado({ revisorCargo: v })} />
                    <InputRow label="CIV / CVIG" value={data.encabezado.revisorCiv} placeholder="Ej. 123456" onChange={(v) => updateEncabezado({ revisorCiv: v })} />
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'inmueble' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <InputRow label="Denominación Parcela" value={data.inmueble.denominacion} onChange={(v) => updateInmueble({ denominacion: v })} />
                  <InputRow label="Código Catastral (20 dígitos SUNAC)" value={data.inmueble.codigoCatastral} placeholder="00-00-00-U00-000-000-000" onChange={(v) => updateInmueble({ codigoCatastral: v })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <InputRow label="Propietario / Solicitante" value={data.inmueble.propietario} onChange={(v) => updateInmueble({ propietario: v })} />
                  <InputRow label="C.I. / RIF" value={data.inmueble.cedulaRif} onChange={(v) => updateInmueble({ cedulaRif: v })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <InputRow label="Sector" value={data.inmueble.sector} onChange={(v) => updateInmueble({ sector: v })} />
                  <InputRow label="Parroquia" value={data.inmueble.parroquia} onChange={(v) => updateInmueble({ parroquia: v })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <InputRow label="Municipio" value={data.inmueble.municipio} onChange={(v) => updateInmueble({ municipio: v })} />
                  <InputRow label="Estado" value={data.inmueble.estado} onChange={(v) => updateInmueble({ estado: v })} />
                </div>
                <div className="pt-2 border-t border-slate-800 space-y-3">
                  <InputRow label="Oficina de Registro Público (SAREN)" value={data.inmueble.oficinaRegistro} onChange={(v) => updateInmueble({ oficinaRegistro: v })} />
                  <div className="grid grid-cols-3 gap-2">
                    <InputRow label="Fecha Doc." value={data.inmueble.fechaRegistro} placeholder="DD/MM/AAAA" onChange={(v) => updateInmueble({ fechaRegistro: v })} />
                    <InputRow label="Número" value={data.inmueble.numeroRegistro} onChange={(v) => updateInmueble({ numeroRegistro: v })} />
                    <InputRow label="Folio" value={data.inmueble.folio} onChange={(v) => updateInmueble({ folio: v })} />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <InputRow label="Protocolo" value={data.inmueble.protocolo} onChange={(v) => updateInmueble({ protocolo: v })} />
                    <InputRow label="Tomo" value={data.inmueble.tomo} onChange={(v) => updateInmueble({ tomo: v })} />
                    <InputRow label="Matrícula" value={data.inmueble.matricula} onChange={(v) => updateInmueble({ matricula: v })} />
                  </div>
                  <InputRow
                    label="Cabida Documental (m²)"
                    type="number"
                    value={String(data.inmueble.cabidaDocumentalM2)}
                    onChange={(v) => {
                      const num = Number(v);
                      if (Number.isFinite(num) && num >= 0) {
                        updateInmueble({ cabidaDocumentalM2: round2(num) });
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {activeTab === 'coordenadas' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleApplyInverse('rigida02')}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-[10px] font-bold uppercase"
                  >
                    <Compass className="w-3 h-3" />
                    Inversa RIGIDA02
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyInverse('patven98')}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold uppercase"
                  >
                    <Compass className="w-3 h-3" />
                    Inversa PATVEN-98
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold uppercase"
                  >
                    <Upload className="w-3 h-3" />
                    TXT/CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPasteBox((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-[10px] font-bold uppercase"
                  >
                    Pegar P,E,N
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.csv"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </div>

                {showPasteBox && (
                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <textarea
                      rows={4}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      placeholder={'V01, 410749.098, 1326070.850\nV02, 410751.778, 1326100.830'}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-[11px] font-mono text-slate-200 outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowPasteBox(false)}
                        className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 text-[10px]"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={() => applyImportedDocumentaryText(pasteText)}
                        className="px-2.5 py-1 rounded bg-emerald-500 text-slate-950 font-bold text-[10px]"
                      >
                        Aplicar a Tabla 1
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <h4 className="text-[10px] font-bold uppercase tracking-wider text-sky-300 mb-1.5">
                    Tabla 1 — Coordenadas Originales / Documentales (Editable)
                  </h4>
                  <div className="border border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-[11px] font-mono">
                      <thead className="bg-slate-950 text-slate-400">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Vértice</th>
                          <th className="py-1.5 px-2 text-right">Este Doc. (m)</th>
                          <th className="py-1.5 px-2 text-right">Norte Doc. (m)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.geodesia.verticesOriginales.map((v, idx) => (
                          <tr key={idx} className="border-t border-slate-800/80">
                            <td className="p-1">
                              <input
                                value={v.id}
                                onChange={(e) => updateDocumentaryVertex(idx, 'id', e.target.value)}
                                className="w-full bg-slate-950/60 border border-slate-800 rounded px-1.5 py-1 text-slate-200"
                              />
                            </td>
                            <td className="p-1">
                              <input
                                type="number"
                                step="0.001"
                                value={v.este}
                                onChange={(e) => updateDocumentaryVertex(idx, 'este', e.target.value)}
                                className="w-full bg-slate-950/60 border border-slate-800 rounded px-1.5 py-1 text-right text-slate-200"
                              />
                            </td>
                            <td className="p-1">
                              <input
                                type="number"
                                step="0.001"
                                value={v.norte}
                                onChange={(e) => updateDocumentaryVertex(idx, 'norte', e.target.value)}
                                className="w-full bg-slate-950/60 border border-slate-800 rounded px-1.5 py-1 text-right text-slate-200"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <h4 className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 mb-1.5">
                    Tabla 2 — Coordenadas REGVEN Z{data.geodesia.huso}N ({data.geodesia.epsgRegven})
                  </h4>
                  <div className="border border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-[11px] font-mono">
                      <thead className="bg-slate-950 text-slate-400">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Vértice</th>
                          <th className="py-1.5 px-2 text-right">Este REGVEN (m)</th>
                          <th className="py-1.5 px-2 text-right">Norte REGVEN (m)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.geodesia.verticesRegven.map((v, idx) => (
                          <tr key={idx} className="border-t border-slate-800/80 bg-slate-950/30">
                            <td className="py-1 px-2 font-bold text-emerald-300">{v.id}</td>
                            <td className="py-1 px-2 text-right">{v.este.toFixed(3)}</td>
                            <td className="py-1 px-2 text-right">{v.norte.toFixed(3)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'linderos' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
                    Tramos en sentido horario ({data.geodesia.linderos.length})
                  </span>
                  <button
                    type="button"
                    onClick={handleRecalculateFromRegven}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[10px] font-bold"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Recalcular
                  </button>
                </div>

                {data.geodesia.linderos.map((l, idx) => (
                  <div key={idx} className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-mono">
                      <span className="font-bold text-sky-300">
                        {l.orientacion} · {l.label}
                      </span>
                      <span className="text-slate-400">
                        {l.distanciaM.toFixed(2)} m · Az {l.azimutDMS} · {l.rumbo}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={l.colindante}
                        onChange={(e) => updateColindante(idx, e.target.value)}
                        placeholder="Nombre del colindante actual"
                        className="flex-1 bg-slate-900 border border-slate-700 focus:border-sky-400 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-100 outline-none"
                      />
                      {l.autoDetectedColindante && (
                        <span className="px-2 py-1 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[9px] font-bold shrink-0">
                          Vecino detectado
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeTab === 'legal' && (
              <div className="space-y-4">
                <div className={cn('p-3 rounded-xl border bg-slate-950/70 space-y-2', tolStyle.border)}>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Balance de Cabida (Gauss / Shoelace)
                    </span>
                    <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded border', tolStyle.badge)}>
                      {data.geodesia.balance.toleranciaLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                    <div>Doc.: {data.geodesia.balance.areaDocumentalM2.toFixed(2)} m²</div>
                    <div>Gráf.: {data.geodesia.balance.areaGraficaM2.toFixed(2)} m²</div>
                    <div>Perím.: {data.geodesia.balance.perimetroM.toFixed(2)} m</div>
                    <div className={tolStyle.text}>
                      Dif.: {signoDiff}{data.geodesia.balance.diferenciaM2.toFixed(2)} m² ({signoDiff}{data.geodesia.balance.diferenciaPct.toFixed(2)}%)
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Observaciones Técnicas
                  </label>
                  <textarea
                    rows={3}
                    value={data.observacionesTecnicas}
                    onChange={(e) => setData((prev) => (prev ? { ...prev, observacionesTecnicas: e.target.value } : prev))}
                    className="w-full bg-slate-950 border border-slate-700 focus:border-sky-400 rounded-lg p-2.5 text-xs text-slate-200 outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Cláusula Legal y Subsanación SAREN
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setData((prev) => (prev ? { ...prev, clausulaSubsanacion: DEFAULT_CLAUSULA_SUBSANACION } : prev))
                      }
                      className="flex items-center gap-1 text-[10px] text-sky-300 hover:text-sky-200"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Restablecer
                    </button>
                  </div>
                  <textarea
                    rows={7}
                    value={data.clausulaSubsanacion}
                    onChange={(e) => setData((prev) => (prev ? { ...prev, clausulaSubsanacion: e.target.value } : prev))}
                    className="w-full bg-slate-950 border border-slate-700 focus:border-sky-400 rounded-lg p-2.5 text-xs text-slate-200 leading-relaxed outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* PANEL DERECHO: VISTA PREVIA INSTITUCIONAL EN TIEMPO REAL */}
        <div className="flex-1 overflow-auto bg-slate-950/90 p-4 md:p-6 flex justify-center print:p-0 print:bg-white print:overflow-visible print:block">
          <div
            id="aclaratoria-print-document"
            className="w-full max-w-[820px] bg-white text-slate-900 shadow-2xl border border-slate-300 p-8 md:p-10 space-y-5 h-fit font-sans"
          >
            {/* Encabezado Institucional */}
            <div className="text-center space-y-0.5">
              <p className="text-[10px] font-bold tracking-widest text-slate-500 uppercase">
                República Bolivariana de Venezuela
              </p>
              <h1 className="text-base font-extrabold text-[#1E3A5F] uppercase tracking-wide">
                {data.encabezado.alcaldia}
              </h1>
              <h2 className="text-xs font-bold text-[#1E3A5F] uppercase tracking-wider">
                {data.encabezado.direccion}
              </h2>
              <p className="text-[11px] text-slate-500">{data.encabezado.sede}</p>
            </div>

            <div className="bg-[#1E3A5F] text-white text-center py-2 px-3 rounded-sm font-bold text-xs uppercase tracking-wider">
              Informe Técnico Municipal de Aclaratoria de Linderos, Medidas y Coordenadas
            </div>

            <div className="flex flex-wrap justify-between items-center text-xs border-b border-slate-300 pb-2">
              <span className="font-bold text-[#1E3A5F]">
                Oficio N°: <span className="font-mono text-slate-900">{data.encabezado.numeroOficio}</span>
              </span>
              <span className="text-slate-700">
                Fecha: <span className="font-semibold">{formalDate}</span>
              </span>
            </div>

            {/* I. Identificación del Inmueble */}
            <section className="space-y-2">
              <h3 className="text-xs font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                I. Identificación del Inmueble y Antecedente Registral
              </h3>
              <table className="w-full text-[11px] border-collapse border border-slate-300">
                <tbody>
                  <tr>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1 w-[22%]">Denominación</td>
                    <td className="border border-slate-300 px-2 py-1 w-[28%]">{data.inmueble.denominacion || '—'}</td>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1 w-[22%]">Cód. Catastral</td>
                    <td className="border border-slate-300 px-2 py-1 font-mono w-[28%]">{data.inmueble.codigoCatastral || 'En trámite'}</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Propietario</td>
                    <td className="border border-slate-300 px-2 py-1">{data.inmueble.propietario || '—'}</td>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">C.I. / RIF</td>
                    <td className="border border-slate-300 px-2 py-1 font-mono">{data.inmueble.cedulaRif || '—'}</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Ubicación</td>
                    <td className="border border-slate-300 px-2 py-1">{ubicacionCompleta || '—'}</td>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Cabida Doc.</td>
                    <td className="border border-slate-300 px-2 py-1 font-mono">
                      {data.inmueble.cabidaDocumentalM2.toFixed(2)} m² ({(data.inmueble.cabidaDocumentalM2 / 10000).toFixed(4)} ha)
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Oficina Registro</td>
                    <td className="border border-slate-300 px-2 py-1">{data.inmueble.oficinaRegistro || '—'}</td>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Fecha / Matrícula</td>
                    <td className="border border-slate-300 px-2 py-1">
                      {data.inmueble.fechaRegistro || '—'} · Mat. {data.inmueble.matricula || '—'}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">N° / Folio</td>
                    <td className="border border-slate-300 px-2 py-1">
                      N° {data.inmueble.numeroRegistro || '—'} · Folio {data.inmueble.folio || '—'}
                    </td>
                    <td className="border border-slate-300 bg-[#EFF6FF] font-bold text-[#1E3A5F] px-2 py-1">Prot. / Tomo</td>
                    <td className="border border-slate-300 px-2 py-1">
                      Prot. {data.inmueble.protocolo || '—'} · Tomo {data.inmueble.tomo || '—'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>

            {/* II & III. Tablas 1 y 2 de Coordenadas (strictly 3 columns each) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <section className="space-y-1.5">
                <h3 className="text-[11px] font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                  II. Tabla 1 — Coordenadas Originales / Documentales
                </h3>
                <table className="w-full text-[11px] border-collapse border border-slate-300 font-mono">
                  <thead>
                    <tr className="bg-[#1E3A5F] text-white">
                      <th className="border border-slate-300 px-2 py-1 text-center">Vértice</th>
                      <th className="border border-slate-300 px-2 py-1 text-right">Este Documental (m)</th>
                      <th className="border border-slate-300 px-2 py-1 text-right">Norte Documental (m)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.geodesia.verticesOriginales.map((v, i) => (
                      <tr key={i} className={i % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                        <td className="border border-slate-300 px-2 py-1 text-center font-bold">{v.id}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{v.este.toFixed(3)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{v.norte.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-[11px] font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                  III. Tabla 2 — Coordenadas REGVEN Z{data.geodesia.huso}N
                </h3>
                <table className="w-full text-[11px] border-collapse border border-slate-300 font-mono">
                  <thead>
                    <tr className="bg-[#1E3A5F] text-white">
                      <th className="border border-slate-300 px-2 py-1 text-center">Vértice</th>
                      <th className="border border-slate-300 px-2 py-1 text-right">Este REGVEN Z{data.geodesia.huso}N (m)</th>
                      <th className="border border-slate-300 px-2 py-1 text-right">Norte REGVEN Z{data.geodesia.huso}N (m)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.geodesia.verticesRegven.map((v, i) => (
                      <tr key={i} className={i % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                        <td className="border border-slate-300 px-2 py-1 text-center font-bold">{v.id}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{v.este.toFixed(3)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{v.norte.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>

            {/* IV. Linderos en Sentido Horario */}
            <section className="space-y-2">
              <h3 className="text-xs font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                IV. Linderos, Medidas y Colindancias (Sentido Horario)
              </h3>
              <table className="w-full text-[10.5px] border-collapse border border-slate-300">
                <thead>
                  <tr className="bg-[#1E3A5F] text-white">
                    <th className="border border-slate-300 px-1.5 py-1 text-center">Orient.</th>
                    <th className="border border-slate-300 px-1.5 py-1 text-center">Tramo</th>
                    <th className="border border-slate-300 px-1.5 py-1 text-right">Dist. (m)</th>
                    <th className="border border-slate-300 px-1.5 py-1 text-center">Azimut</th>
                    <th className="border border-slate-300 px-1.5 py-1 text-center">Rumbo</th>
                    <th className="border border-slate-300 px-1.5 py-1 text-left">Colindante Actual</th>
                  </tr>
                </thead>
                <tbody>
                  {data.geodesia.linderos.map((l, i) => (
                    <tr key={i} className={i % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                      <td className="border border-slate-300 px-1.5 py-1 text-center font-bold text-[#1E3A5F]">{l.orientacion}</td>
                      <td className="border border-slate-300 px-1.5 py-1 text-center font-mono font-bold">{l.label}</td>
                      <td className="border border-slate-300 px-1.5 py-1 text-right font-mono">{l.distanciaM.toFixed(2)}</td>
                      <td className="border border-slate-300 px-1.5 py-1 text-center font-mono">{l.azimutDMS}</td>
                      <td className="border border-slate-300 px-1.5 py-1 text-center font-mono">{l.rumbo}</td>
                      <td className="border border-slate-300 px-1.5 py-1">{l.colindante}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="space-y-1 text-[11px] leading-snug text-slate-800 pt-1">
                {cardinalOrder.map((dir) => {
                  const segs = data.geodesia.linderos.filter((l) => l.orientacion === dir);
                  if (segs.length === 0) return null;
                  const distTotal = segs.reduce((acc, s) => acc + s.distanciaM, 0);
                  return (
                    <p key={dir} className="text-justify">
                      <strong className="text-[#1E3A5F]">POR EL {dir} ({distTotal.toFixed(2)} m): </strong>
                      {segs
                        .map(
                          (s) =>
                            `tramo ${s.label} de ${s.distanciaM.toFixed(2)} m (Az. ${s.azimutDMS}, Rumbo ${s.rumbo}), colindando con ${s.colindante}`,
                        )
                        .join('; ')}
                      .
                    </p>
                  );
                })}
              </div>
            </section>

            {/* V. Balance de Cabida */}
            <section className="space-y-2">
              <h3 className="text-xs font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                V. Balance de Cabida (Superficie y Perímetro)
              </h3>
              <table className="w-full text-[11px] border-collapse border border-slate-300">
                <thead>
                  <tr className="bg-[#1E3A5F] text-white">
                    <th className="border border-slate-300 px-2 py-1 text-left">Concepto</th>
                    <th className="border border-slate-300 px-2 py-1 text-right">Área (m²)</th>
                    <th className="border border-slate-300 px-2 py-1 text-right">Área (ha)</th>
                    <th className="border border-slate-300 px-2 py-1 text-center">Estado / Perímetro</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="border border-slate-300 px-2 py-1 font-semibold">Superficie Documental</td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono">{data.geodesia.balance.areaDocumentalM2.toFixed(2)}</td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono">{data.geodesia.balance.areaDocumentalHa.toFixed(4)}</td>
                    <td className="border border-slate-300 px-2 py-1 text-center text-slate-500">Base registral</td>
                  </tr>
                  <tr className="bg-slate-50">
                    <td className="border border-slate-300 px-2 py-1 font-semibold">Superficie Gráfica REGVEN ({data.geodesia.epsgRegven})</td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono">{data.geodesia.balance.areaGraficaM2.toFixed(2)}</td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono">{data.geodesia.balance.areaGraficaHa.toFixed(4)}</td>
                    <td className="border border-slate-300 px-2 py-1 text-center font-mono">
                      Perím.: {data.geodesia.balance.perimetroM.toFixed(2)} m
                    </td>
                  </tr>
                  <tr className="bg-[#EFF6FF]">
                    <td className="border border-slate-300 px-2 py-1 font-bold text-[#1E3A5F]">Diferencia (Gráfica − Documental)</td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono font-bold text-[#1E3A5F]">
                      {signoDiff}{data.geodesia.balance.diferenciaM2.toFixed(2)} m²
                    </td>
                    <td className="border border-slate-300 px-2 py-1 text-right font-mono font-bold text-[#1E3A5F]">
                      {signoDiff}{data.geodesia.balance.diferenciaPct.toFixed(2)} %
                    </td>
                    <td className="border border-slate-300 px-2 py-1 text-center">
                      <span className={cn('inline-block px-2 py-0.5 rounded border text-[10px] font-bold', tolStyle.printBg)}>
                        {data.geodesia.balance.toleranciaLabel}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>

            {/* VI. Cláusula Legal */}
            <section className="space-y-2">
              <h3 className="text-xs font-extrabold text-[#1E3A5F] uppercase border-b-2 border-[#1E3A5F] pb-1">
                VI. Fundamentación Legal y Nota Marginal SAREN
              </h3>
              {data.observacionesTecnicas && (
                <p className="text-[11px] text-slate-800 text-justify leading-relaxed">
                  <strong className="text-[#1E3A5F]">Observaciones Técnicas: </strong>
                  {data.observacionesTecnicas}
                </p>
              )}
              <p className="text-[11px] text-slate-800 text-justify leading-relaxed">
                {data.clausulaSubsanacion}
              </p>
            </section>

            {/* Firmas */}
            <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
              <div>
                <div className="border-t border-slate-800 pt-1.5 font-bold text-[#1E3A5F]">
                  {data.encabezado.directorNombre || 'Director(a) de Catastro Municipal'}
                </div>
                <div className="text-slate-600">{data.encabezado.directorCargo}</div>
                <div className="text-[10px] text-slate-500">{data.encabezado.alcaldia}</div>
              </div>
              <div>
                <div className="border-t border-slate-800 pt-1.5 font-bold text-[#1E3A5F]">
                  {data.encabezado.revisorNombre || 'Revisor Técnico Responsable'}
                </div>
                <div className="text-slate-600">{data.encabezado.revisorCargo}</div>
                <div className="text-[10px] text-slate-500">
                  {data.encabezado.revisorCiv ? `CIV / CVIG: ${data.encabezado.revisorCiv}` : 'CIV / CVIG: __________'}
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[9.5px] text-slate-500">
              <span className="flex items-center gap-1">
                <Info className="w-3 h-3" />
                Documento Técnico Catastral · SIRGAS-REGVEN
              </span>
              <GeoGisCopyright variant="footer" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}

function InputRow({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'text' | 'number' | 'date';
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-slate-950 border border-slate-700 focus:border-sky-400 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none transition-colors"
      />
    </label>
  );
}
