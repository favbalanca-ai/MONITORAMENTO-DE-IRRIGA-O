/**
 * Boletim de previsão em PDF (Rural Clima / StoneX, modelo RC-Model): 45 dias de chuva, mínima e máxima
 * por cidade. O app lê o PDF no celular e manda os números (`__boletim`); aqui fica o que é cálculo:
 * validar, juntar aos modelos do Open-Meteo, estender a previsão de 60 dias e achar o veranico.
 */
import type { DataISO } from "./tipos.ts";
import { faixaChuva, type DiaPrevisao, type DiaSazonal, type DiaLongoPrazo } from "./previsao.ts";

export interface DiaBoletim {
  data: DataISO;
  chuvaMm: number;
  tmin: number | null;
  tmax: number | null;
}

export interface Boletim {
  /** Quem emite ("Rural Clima RC-Model"). */
  fonte: string;
  /** Cidade do gráfico usado ("Chapada Gaucha - MG"). */
  cidade: string;
  /** Data da rodada do modelo (a do boletim). */
  rodada: DataISO;
  /** Quando foi importado (hora local). */
  importadoEm: string;
  dias: DiaBoletim[];
}

/** Nome do boletim na comparação modelo a modelo. */
export const MODELO_BOLETIM = "RC-Model (boletim)";
/** A partir de quantos dias seguidos sem chuva o boletim vira aviso de veranico. */
export const VERANICO_MIN_DIAS = 7;
/** Dia com menos que isto conta como "sem chuva" no veranico. */
export const VERANICO_LIMIAR_MM = 1;
/** Boletim com rodada mais velha que isto é avisado como velho. */
export const BOLETIM_VELHO_DIAS = 7;

const ehData = (s: unknown): s is DataISO => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
const numOuNull = (x: unknown): number | null => (x === null || x === undefined || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : NaN);

/** Confere o que o app mandou; devolve o boletim limpo (dias em ordem, sem repetidos) ou lança erro em português. */
export function validarBoletim(x: unknown, importadoEm: string): Boletim {
  const b = x as Partial<Boletim> | null;
  if (!b || typeof b !== "object") throw new Error("Boletim vazio.");
  if (!ehData(b.rodada)) throw new Error("Boletim sem a data da rodada.");
  const cidade = String(b.cidade || "").trim().slice(0, 80);
  if (!cidade) throw new Error("Boletim sem a cidade.");
  if (!Array.isArray(b.dias) || !b.dias.length) throw new Error("Boletim sem dias.");
  if (b.dias.length > 120) throw new Error("Boletim com dias demais.");
  const porDia = new Map<DataISO, DiaBoletim>();
  for (const d of b.dias as Partial<DiaBoletim>[]) {
    if (!d || !ehData(d.data)) throw new Error("Boletim com dia sem data.");
    const chuva = numOuNull(d.chuvaMm), tmin = numOuNull(d.tmin), tmax = numOuNull(d.tmax);
    if (chuva === null || Number.isNaN(chuva) || chuva < 0 || chuva > 500) throw new Error(`Chuva inválida em ${d.data}.`);
    if (Number.isNaN(tmin) || Number.isNaN(tmax) || (tmin !== null && (tmin < -20 || tmin > 50)) || (tmax !== null && (tmax < -20 || tmax > 55))) throw new Error(`Temperatura inválida em ${d.data}.`);
    porDia.set(d.data, { data: d.data, chuvaMm: Math.round(chuva * 10) / 10, tmin: tmin === null ? null : Math.round(tmin * 10) / 10, tmax: tmax === null ? null : Math.round(tmax * 10) / 10 });
  }
  return {
    fonte: String(b.fonte || "Rural Clima RC-Model").trim().slice(0, 60),
    cidade, rodada: b.rodada, importadoEm,
    dias: [...porDia.values()].sort((a, c) => (a.data < c.data ? -1 : 1)),
  };
}

export interface Veranico {
  /** Dias seguidos sem chuva (abaixo de `VERANICO_LIMIAR_MM`). */
  dias: number;
  de: DataISO;
  ate: DataISO;
  /** Já começou (o primeiro dia é hoje ou já passou)? */
  emCurso: boolean;
}

/** Maior sequência de dias sem chuva no boletim a partir de `hoje` (inclusive); null se menor que o mínimo. */
export function veranicoBoletim(dias: DiaBoletim[], hoje: DataISO, minDias = VERANICO_MIN_DIAS): Veranico | null {
  let melhor: Veranico | null = null, atual: Veranico | null = null;
  for (const d of [...dias].filter((x) => x.data >= hoje).sort((a, b) => (a.data < b.data ? -1 : 1))) {
    if (d.chuvaMm < VERANICO_LIMIAR_MM) {
      if (atual && somarDiasBoletim_(atual.ate, 1) === d.data) { atual.ate = d.data; atual.dias++; }
      else atual = { dias: 1, de: d.data, ate: d.data, emCurso: d.data <= hoje };
      if (!melhor || atual.dias > melhor.dias) melhor = atual;
    } else atual = null;
  }
  return melhor && melhor.dias >= minDias ? { ...melhor } : null;
}

/** Junta o boletim aos modelos de cada dia (como mais um modelo) e refaz a faixa/concordância. */
export function juntarBoletim(dias: DiaPrevisao[], boletim: DiaBoletim[] | null | undefined): DiaPrevisao[] {
  if (!boletim || !boletim.length) return dias;
  const porDia = new Map<DataISO, DiaBoletim>();
  for (const b of boletim) porDia.set(b.data, b);
  return dias.map((d) => {
    const b = porDia.get(d.data);
    const modelos = (d.modelos || []).filter((m) => m.nome !== MODELO_BOLETIM);
    if (!b) return modelos.length === (d.modelos || []).length ? d : { ...d, modelos };
    modelos.push({ nome: MODELO_BOLETIM, chuvaMm: b.chuvaMm, tmax: b.tmax, tmin: b.tmin });
    const e: DiaPrevisao = { ...d, modelos };
    const f = modelos.length >= 2 ? faixaChuva(modelos) : undefined;
    if (f) e.faixaChuva = f;
    return e;
  });
}

/**
 * Série de `n` dias depois de `hoje`: modelos (até 14 dias) → boletim (até 45 dias) → sazonal.
 * É a `montarLongoPrazo` com o boletim no meio.
 */
export function montarLongoPrazoComBoletim(dias: DiaPrevisao[], sazonal: DiaSazonal[], boletim: DiaBoletim[] | null | undefined, hoje: DataISO, n = 60): DiaLongoPrazo[] {
  const porDia = new Map<DataISO, DiaPrevisao>();
  for (const d of dias) if (d.chuvaMm !== null && d.chuvaMm !== undefined) porDia.set(d.data, d);
  const bol = new Map<DataISO, DiaBoletim>();
  for (const b of boletim || []) bol.set(b.data, b);
  const saz = new Map<DataISO, DiaSazonal>();
  for (const s of sazonal) saz.set(s.data, s);
  const out: DiaLongoPrazo[] = [];
  let data = hoje;
  for (let i = 0; i < n; i++) {
    data = somarDiasBoletim_(data, 1);
    const m = porDia.get(data);
    if (m) { out.push({ data, fonte: "modelos", chuvaMm: m.chuvaMm, probPct: m.probPct, tmax: m.tmax, tmin: m.tmin, radiacaoMJ: m.radiacaoMJ ?? null }); continue; }
    const b = bol.get(data);
    if (b) { out.push({ data, fonte: "boletim", chuvaMm: b.chuvaMm, probPct: null, tmax: b.tmax, tmin: b.tmin, radiacaoMJ: null }); continue; }
    const s = saz.get(data);
    if (s) out.push({ data, fonte: "sazonal", chuvaMm: s.chuvaMm, probPct: null, tmax: s.tmax, tmin: s.tmin, radiacaoMJ: s.radiacaoMJ });
  }
  return out;
}

export interface ResumoBoletim {
  cidade: string;
  rodada: DataISO;
  /** Dias do boletim ainda por vir (hoje em diante). */
  diasRestantes: number;
  /** Último dia coberto. */
  ate: DataISO | null;
  /** Chuva somada de hoje até o fim do boletim (mm). */
  chuvaMm: number;
  /** Chuva dos próximos 15 dias (mm). */
  chuva15Mm: number;
  veranico: Veranico | null;
  /** Rodada com mais de `BOLETIM_VELHO_DIAS` dias. */
  velho: boolean;
  idadeDias: number;
}

/** O que o app e o relatório mostram do boletim, já contado a partir de hoje. */
export function resumoBoletim(b: Boletim, hoje: DataISO): ResumoBoletim {
  const prox = b.dias.filter((d) => d.data >= hoje);
  const idade = Math.round((Date.parse(hoje + "T00:00:00Z") - Date.parse(b.rodada + "T00:00:00Z")) / 86_400_000);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    cidade: b.cidade, rodada: b.rodada, diasRestantes: prox.length, ate: prox.length ? prox[prox.length - 1]!.data : null,
    chuvaMm: r1(prox.reduce((t, d) => t + d.chuvaMm, 0)),
    chuva15Mm: r1(prox.slice(0, 15).reduce((t, d) => t + d.chuvaMm, 0)),
    veranico: veranicoBoletim(b.dias, hoje), velho: idade > BOLETIM_VELHO_DIAS, idadeDias: idade,
  };
}

const somarDiasBoletim_ = (data: DataISO, k: number): DataISO => new Date(Date.parse(data + "T00:00:00Z") + k * 86_400_000).toISOString().slice(0, 10);
