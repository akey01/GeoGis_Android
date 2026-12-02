export type CardinalOrientation = 'NORTE' | 'ESTE' | 'SUR' | 'OESTE';

export type ToleranceLevel = 'normal' | 'aceptable' | 'nota' | 'critica';

export type DocumentaryOriginMethod =
  | 'documental'
  | 'rigida02_inversa'
  | 'patven98_inversa'
  | 'importado';

export interface AclaratoriaVertex {
  id: string;
  este: number;
  norte: number;
}

export interface LinderoTramo {
  index: number;
  fromId: string;
  toId: string;
  label: string;
  orientacion: CardinalOrientation;
  distanciaM: number;
  azimutDeg: number;
  azimutDMS: string;
  rumbo: string;
  colindante: string;
  autoDetectedColindante?: boolean;
}

export interface BalanceCabida {
  areaDocumentalM2: number;
  areaDocumentalHa: number;
  areaGraficaM2: number;
  areaGraficaHa: number;
  perimetroM: number;
  diferenciaM2: number;
  diferenciaPct: number;
  tolerancia: ToleranceLevel;
  toleranciaLabel: string;
}

export interface AclaratoriaEncabezado {
  alcaldia: string;
  direccion: string;
  sede: string;
  numeroOficio: string;
  fecha: string; // YYYY-MM-DD
  directorNombre: string;
  directorCargo: string;
  revisorNombre: string;
  revisorCargo: string;
  revisorCiv: string;
}

export interface AclaratoriaInmueble {
  denominacion: string;
  codigoCatastral: string; // 20 dígitos SUNAC
  propietario: string;
  cedulaRif: string;
  sector: string;
  parroquia: string;
  municipio: string;
  estado: string;
  oficinaRegistro: string;
  fechaRegistro: string;
  numeroRegistro: string;
  folio: string;
  protocolo: string;
  tomo: string;
  matricula: string;
  cabidaDocumentalM2: number;
}

export interface AclaratoriaGeodesia {
  huso: number;
  epsgRegven: string;
  metodoOrigen: DocumentaryOriginMethod;
  verticesOriginales: AclaratoriaVertex[];
  verticesRegven: AclaratoriaVertex[];
  linderos: LinderoTramo[];
  balance: BalanceCabida;
}

export interface AclaratoriaCatastralData {
  parcelId: string;
  encabezado: AclaratoriaEncabezado;
  inmueble: AclaratoriaInmueble;
  geodesia: AclaratoriaGeodesia;
  observacionesTecnicas: string;
  clausulaSubsanacion: string;
}
