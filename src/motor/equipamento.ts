import type { Equipamento } from "./tipos.ts";

export interface Capacidade {
  areaHa: number;
  /** Tempo da volta com percentímetro em 100% (h). */
  t100h: number;
  /** Lâmina aplicada com percentímetro em 100% (mm) — a menor possível. */
  lamina100Mm: number;
  /** Lâmina aplicada no percentímetro mínimo (mm) — a maior possível. */
  laminaMaxMm: number;
}

/**
 * Capacidade do pivô. Dois jeitos de cadastrar, e os dois podem se misturar:
 * - pela placa: lâmina bruta a 100 % e tempo da volta a 100 % (o que o fabricante imprime);
 * - pelo equipamento: vazão e velocidade da última torre (o app calcula a lâmina e a volta).
 * O dado da placa, quando existe, vale sobre o calculado.
 */
export function capacidade(eq: Equipamento): Capacidade {
  const fracao = eq.anguloGraus / 360;
  const areaHa = (Math.PI * eq.raioM ** 2 * fracao) / 10_000;
  const t100h = eq.tempoVolta100H != null && eq.tempoVolta100H > 0
    ? eq.tempoVolta100H   // da placa (no setorial, o tempo do próprio setor)
    : (fracao * 2 * Math.PI * eq.raioM) / ((eq.velocidadeUltimaTorreMMin ?? 0) * 60);
  const lamina100Mm = eq.lamina100Mm != null && eq.lamina100Mm > 0
    ? eq.lamina100Mm
    : ((eq.vazaoM3h ?? 0) * t100h) / (areaHa * 10);
  const laminaMaxMm = lamina100Mm / (eq.percentimetroMinPct / 100);
  return { areaHa, t100h, lamina100Mm, laminaMaxMm };
}
/** Vazão (m³/h): a cadastrada ou a que a lâmina da placa implica. */
export function vazaoM3h(eq: Equipamento): number {
  if (eq.vazaoM3h != null && eq.vazaoM3h > 0) return eq.vazaoM3h;
  const c = capacidade(eq);
  return c.t100h > 0 ? (c.lamina100Mm * c.areaHa * 10) / c.t100h : 0;
}

/** Volta mais longa que vale a pena programar quando o pivô não tem a sua (h). */
export const VOLTA_MAX_PADRAO_H = 36;

export interface Recomendacao extends Capacidade {
  /** Lâmina bruta, percentímetro e duração de UMA volta (a primeira, quando há várias). */
  laminaBrutaMm: number;
  percentimetroPct: number;
  tempoVoltaH: number;
  /** Energia e custo de uma volta (ligando na hora sugerida). */
  energiaKwh: number;
  custoRs: number;
  /** O déficit pede mais do que uma volta (no tempo máximo ou no percentímetro mínimo) entrega: vale o plano abaixo. */
  limitadoPelaLaminaMax: boolean;
  /** Plano: quantas voltas iguais repõem o déficit, rodando direto, e quanto custam todas. */
  voltas: number;
  tempoTotalH: number;
  energiaTotalKwh: number;
  custoTotalRs: number;
  /** Quanto o pivô consegue aplicar por dia rodando direto, qualquer percentímetro (mm brutos e líquidos). */
  capacidadeDiaMm: number;
  capacidadeDiaLiquidaMm: number;
  /** Com o consumo do dia (`etcMm`): quanto o solo ganha por dia rodando direto; null sem consumo informado. */
  saldoDiaMm: number | null;
  /** Dias rodando direto até zerar o déficit; null quando o pivô não vence o consumo (só acompanha). */
  diasParaRepor: number | null;
  /** Só com tarifa de ponta cadastrada. */
  ponta?: {
    /** Hora de ligar (hh:mm) para pegar o mínimo de ponta: logo depois que ela acaba. */
    inicioSugerido: string;
    /** Horas da volta que caem na ponta mesmo ligando na hora sugerida. */
    horasNaPonta: number;
    /** Custo se ligar no começo da ponta (o pior caso), para comparar. */
    custoPiorRs: number;
  };
}

/** Horário de ponta (hora decimal). Padrão da maioria das distribuidoras: 18h às 21h. */
export interface Ponta {
  inicioH: number;
  fimH: number;
}
export const PONTA_PADRAO: Ponta = { inicioH: 18, fimH: 21 };

/** Horas dentro da ponta numa volta que começa em `inicioH` (hora decimal do dia) e dura `duracaoH`. */
export function horasNaPonta(inicioH: number, duracaoH: number, ponta: Ponta = PONTA_PADRAO): number {
  let total = 0;
  for (let dia = 0; dia * 24 < inicioH + duracaoH + 24; dia++) {
    const a = Math.max(inicioH, dia * 24 + ponta.inicioH);
    const b = Math.min(inicioH + duracaoH, dia * 24 + ponta.fimH);
    if (b > a) total += b - a;
  }
  return total;
}

const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;

/** Lâmina líquida (mm) aplicada numa volta com o percentímetro em `pct` %. */
export function laminaDoPercentimetro(eq: Equipamento, pct: number): { brutaMm: number; liquidaMm: number } {
  const cap = capacidade(eq);
  const brutaMm = cap.lamina100Mm / (pct / 100);
  return { brutaMm, liquidaMm: brutaMm * (eq.eficienciaPct / 100) };
}

/**
 * Ajuste do pivô para repor o déficit líquido (mm). Cabe numa volta? Vai numa volta. Não cabe (a volta passaria
 * de `voltaMaxH` ou do percentímetro mínimo)? Vira um plano de N voltas iguais, uma atrás da outra, com a lâmina
 * que cabe em cada uma. O percentímetro não muda quanto o pivô aplica por dia (lâmina a 100 % ÷ tempo a 100 %):
 * por isso o plano também diz a capacidade diária e, com o consumo do dia, em quantos dias rodando direto o
 * déficit zera — ou avisa que o pivô só acompanha o consumo.
 */
export function recomendar(eq: Equipamento, deficitMm: number, ponta: Ponta = PONTA_PADRAO, etcMm?: number | null): Recomendacao {
  const cap = capacidade(eq);
  const ef = eq.eficienciaPct / 100;
  const necessaria = deficitMm / ef;
  const voltaMaxH = eq.voltaMaxH != null && eq.voltaMaxH > 0 ? eq.voltaMaxH : VOLTA_MAX_PADRAO_H;
  // maior lâmina que uma volta pode ter: limitada pelo percentímetro mínimo e pelo tempo máximo da volta
  const laminaVoltaMaxMm = Math.min(cap.laminaMaxMm, Math.max(cap.lamina100Mm, (cap.lamina100Mm * voltaMaxH) / cap.t100h));
  const voltas = Math.max(1, Math.ceil(necessaria / laminaVoltaMaxMm - 1e-9));
  const laminaBrutaMm = Math.min(laminaVoltaMaxMm, Math.max(cap.lamina100Mm, necessaria / voltas));
  const percentimetroPct = (cap.lamina100Mm / laminaBrutaMm) * 100;
  const tempoVoltaH = cap.t100h / (percentimetroPct / 100);
  const energiaKwh = eq.potenciaKw * tempoVoltaH;
  const capacidadeDiaMm = (cap.lamina100Mm / cap.t100h) * 24;
  const capacidadeDiaLiquidaMm = capacidadeDiaMm * ef;
  const saldoDiaMm = etcMm != null && Number.isFinite(etcMm) ? capacidadeDiaLiquidaMm - etcMm : null;
  const r: Recomendacao = {
    ...cap,
    laminaBrutaMm,
    percentimetroPct,
    tempoVoltaH,
    energiaKwh,
    custoRs: energiaKwh * eq.tarifaRsKwh,
    limitadoPelaLaminaMax: voltas > 1,
    voltas,
    tempoTotalH: tempoVoltaH * voltas,
    energiaTotalKwh: energiaKwh * voltas,
    custoTotalRs: energiaKwh * voltas * eq.tarifaRsKwh,
    capacidadeDiaMm,
    capacidadeDiaLiquidaMm,
    saldoDiaMm,
    diasParaRepor: saldoDiaMm === null ? (deficitMm > 0 ? deficitMm / capacidadeDiaLiquidaMm : 0) : saldoDiaMm > 0.05 ? deficitMm / saldoDiaMm : null,
  };
  const tarifaPonta = eq.tarifaPontaRsKwh;
  if (tarifaPonta != null && tarifaPonta > 0) {
    const custo = (inicioH: number) => {
      const hp = horasNaPonta(inicioH, tempoVoltaH, ponta);
      return eq.potenciaKw * ((tempoVoltaH - hp) * eq.tarifaRsKwh + hp * tarifaPonta);
    };
    r.custoRs = custo(ponta.fimH);
    r.custoTotalRs = r.custoRs * voltas;
    r.ponta = { inicioSugerido: hhmm(ponta.fimH), horasNaPonta: horasNaPonta(ponta.fimH, tempoVoltaH, ponta), custoPiorRs: custo(ponta.inicioH) };
  }
  return r;
}
