import { das, fimDoCicloDas, fracaoCiclo, grausDiaDoDia, kcDoDia } from "./cultura.ts";
import { divergenciaHargreaves, et0Hargreaves, et0PenmanMonteith, LIMITE_DIVERGENCIA_HS } from "./et0.ts";
import { PONTA_PADRAO, recomendar, type Ponta, type Recomendacao } from "./equipamento.ts";
import type { DiaPrevisao } from "./previsao.ts";
import { cad, deficitDaUmidade, fatorDeplecao, profundidadeRaiz } from "./solo.ts";
import type { AjusteUmidade, DataISO, Decisao, DiaClima, Estacao, Irrigacao, Pivo } from "./tipos.ts";

/** Chuva abaixo disso fica na folha e evapora: não entra no balanço (Embrapa). Configurável na estação. */
export const CHUVA_MINIMA_EFETIVA_MM = 2;

/** Abaixo disso a janela não tem dados suficientes para decidir. */
export const MIN_LEITURAS = 100;
/** Radiação diária abaixo disso (MJ/m²) é suspeita de falha do sensor. */
export const RAD_SUSPEITA_MJ = 1;
/** Sem medição de umidade há mais que isso, o balanço começa a derivar. */
export const DIAS_MEDICAO_VELHA = 15;
/** A partir desta diferença (mm) entre a conta e a medição de umidade, o app avisa que algo não foi lançado. */
export const MEDICAO_DIFERENCA_AVISO_MM = 5;

export interface LinhaBalanco {
  data: DataISO;
  das: number;
  estadio: string;
  kc: number;
  et0: number;
  et0Hargreaves: number;
  etc: number;
  chuva: number;
  irrigacao: number;
  raizCm: number;
  cadMm: number;
  fatorDeplecao: number;
  afdMm: number;
  /** Déficit no fim do dia (mm). */
  deficit: number;
  /** O déficit do dia foi substituído por uma medição de umidade. */
  ajustado: boolean;
  /** Só no dia de uma medição: quanto o solo estava mais úmido (+) ou mais seco (−) do que a conta dizia, em mm de déficit. */
  medicaoDiferencaMm?: number;
  leituras: number;
  decisao: Decisao;
  recomendacao?: Recomendacao;
  alertas: string[];
  /** Olhando pra frente com a ET₀ prevista (só na última linha). */
  projecao?: Projecao;
}

export interface Projecao {
  /** Primeiro dia em que o déficit (sem chuva) passa da lâmina mínima; null = não passa no horizonte. */
  proximaIrrigacao: DataISO | null;
  /** Dias até lá (0 = hoje já pede). */
  emDias: number | null;
  /** Déficit esperado quando a volta terminar, se ligar agora (mm). */
  deficitFimVoltaMm?: number;
  /** Déficit esperado dia a dia, sem contar chuva (`deficit`) e contando a chuva prevista que "conta" (`deficitComChuva`). */
  dias: DiaProjetado[];
  /** Quantos dias do horizonte a previsão cobriu. */
  horizonte: number;
  /** Primeiro dia que pede irrigação contando a chuva prevista (e assumindo que a irrigação de hoje, se pedida, foi feita). */
  proximaComChuva: DataISO | null;
  emDiasComChuva: number | null;
}

export interface DiaProjetado {
  data: DataISO;
  /** Déficit sem chuva (mm). */
  deficit: number;
  et0: number;
  kc: number;
  /** Chuva prevista no dia (mm) e a chance (%). */
  chuvaMm: number;
  probPct: number | null;
  /** Chuva que entrou na conta: só quando a chance é ≥ `PROB_CHUVA_CONTA` e o volume passa da chuva mínima. */
  chuvaConta: number;
  /** Déficit contando a chuva que conta e as irrigações que a própria projeção pede (mm). */
  deficitComChuva: number;
  /** O que o dia pede: "irrigar" (déficit passou da lâmina mínima), "chuva" (a chuva segurou) ou "ok". */
  acao: "ok" | "irrigar" | "chuva";
  /** Lâmina a repor no dia "irrigar" (mm). */
  irrigarMm: number | null;
}

/** Chance mínima para a chuva prevista entrar na projeção "com chuva" (%). */
export const PROB_CHUVA_CONTA = 50;

export interface EntradaBalanco {
  pivo: Pivo;
  estacao: Estacao;
  /** Dias consecutivos, em ordem. */
  dias: DiaClima[];
  irrigacoes?: Irrigacao[];
  ajustes?: AjusteUmidade[];
  /** Chuva do dia abaixo disso não conta (mm). Padrão 2; a planilha original usava 0. */
  chuvaMinimaMm?: number;
  /** Horário de ponta da energia, para o custo e a hora de ligar. */
  ponta?: Ponta;
  /** Previsão (ET₀ e chuva) para projetar os próximos dias. */
  previsao?: DiaPrevisao[];
}

/** Chuva efetiva: abaixo do mínimo não molha o solo. */
export function chuvaEfetiva(chuvaMm: number, minimoMm: number): number {
  return chuvaMm < minimoMm ? 0 : chuvaMm;
}

const somaPorData = (itens: Irrigacao[]): Map<DataISO, number> => {
  const m = new Map<DataISO, number>();
  for (const i of itens) m.set(i.data, (m.get(i.data) ?? 0) + i.mm);
  return m;
};

/**
 * Balanço hídrico diário de um pivô.
 *
 *   déficit_0 = déficit(umidade inicial)
 *   déficit_d = max(0, déficit_{d−1} + ETc_d − chuva_d − irrigação_d)
 *   se houve medição de umidade no dia d: déficit_d = déficit(θ medida)
 *
 * O balanço continua andando em dias SEM DADOS (com o clima que houver), mas a decisão fica bloqueada.
 */
export function simularBalanco({ pivo, estacao, dias, irrigacoes = [], ajustes = [], chuvaMinimaMm = CHUVA_MINIMA_EFETIVA_MM, ponta = PONTA_PADRAO, previsao = [] }: EntradaBalanco): LinhaBalanco[] {
  const { solo, cultura } = pivo;
  const irrigPorDia = somaPorData(irrigacoes);
  const ajustePorDia = new Map(ajustes.map((a) => [a.data, a]));
  const linhas: LinhaBalanco[] = [];
  let ultimaMedicao: DataISO | null = null;
  let anterior: number | null = null;

  // soma térmica: antes do primeiro dia com clima, assume o ritmo médio da cultivar (GD do ciclo / dias do ciclo)
  const usaGrausDia = !!pivo.grausDiaCiclo && cultura.tBaseC !== undefined && dias.length > 0;
  let gdAcum = usaGrausDia ? (das(dias[0]!.data, pivo.plantio) * pivo.grausDiaCiclo!) / fimDoCicloDas(cultura) : 0;
  const fracaoDoDia = (tmed: number, d: number) => {
    if (!usaGrausDia) return undefined;
    gdAcum += grausDiaDoDia(cultura, tmed);
    return fracaoCiclo(cultura, d, { acumulado: gdAcum, ciclo: pivo.grausDiaCiclo! });
  };

  for (const dia of dias) {
    const d = das(dia.data, pivo.plantio);
    const fracao = fracaoDoDia(dia.tmed, d);
    const { estadio, kc } = kcDoDia(cultura, d, pivo.plantioDiretoPalhada, fracao);
    const raizCm = profundidadeRaiz(solo, d);
    const cadMm = cad(solo, raizCm);
    const semLeituras = dia.n < MIN_LEITURAS;
    const et0Externa = semLeituras && dia.et0Externa !== undefined && Number.isFinite(dia.et0Externa) ? dia.et0Externa : null;
    const et0 = et0Externa ?? et0PenmanMonteith(dia, estacao);
    const hs = et0Hargreaves(dia, estacao);
    const f = fatorDeplecao(solo, et0);
    const afdMm = cadMm * f;
    const etc = et0 * kc;
    const irrigacao = irrigPorDia.get(dia.data) ?? 0;
    const chuva = chuvaEfetiva(dia.chuva, chuvaMinimaMm);

    const inicial = anterior ?? deficitDaUmidade(solo, pivo.umidadeInicialPct, raizCm);
    // o solo não seca além do ponto de murcha: o déficit para na CAD (o que a planta deixou de consumir virou estresse)
    const semTeto = inicial + etc - chuva - irrigacao;
    let deficit = Math.min(cadMm, Math.max(0, semTeto));
    const noTeto = semTeto > cadMm;

    const ajuste = ajustePorDia.get(dia.data);
    let medicaoDiferencaMm: number | undefined;
    if (ajuste) {
      const daConta = deficit;
      deficit = Math.min(cadMm, deficitDaUmidade(solo, ajuste.umidadeRaizPct, raizCm));
      medicaoDiferencaMm = daConta - deficit;
      ultimaMedicao = dia.data;
    }
    anterior = deficit;

    const decisao: Decisao =
      semLeituras && et0Externa === null ? "SEM DADOS" : deficit >= pivo.laminaMinimaMm ? "IRRIGAR" : "NÃO IRRIGAR";

    const alertas: string[] = [];
    if (et0Externa !== null) alertas.push(`Estação com só ${dia.n} leituras: ET₀ do dia veio do Open-Meteo (${et0Externa.toFixed(2)} mm).`);
    else if (dia.estimados?.some((e) => !/^chuva/.test(e))) alertas.push(`Clima estimado pelo dia vizinho (sem leitura de: ${dia.estimados.filter((e) => !/^chuva/.test(e)).join(", ")}).`);
    if (dia.chuvaExterna && dia.chuvaExterna.mm >= 1 && dia.chuvaExterna.mm > dia.chuva) alertas.push(`A estação não mediu o dia: a chuva entrou como ${dia.chuva.toFixed(1)} mm, mas o ${dia.chuvaExterna.fonte} mediu ${dia.chuvaExterna.mm.toFixed(1)} mm. Confira e, se choveu, lance uma medição de umidade.`);
    if (semLeituras && et0Externa === null) alertas.push(`Só ${dia.n} leituras na janela (mínimo ${MIN_LEITURAS}).`);
    if (dia.chuva > 0 && chuva === 0) alertas.push(`Chuva de ${dia.chuva.toFixed(1)} mm abaixo de ${chuvaMinimaMm} mm: não conta (fica na folha).`);
    if (et0Externa === null && dia.rad < RAD_SUSPEITA_MJ) alertas.push(`Radiação de ${dia.rad.toFixed(2)} MJ/m² — suspeita de falha do sensor.`);
    if (et0Externa === null && divergenciaHargreaves(et0, hs) > LIMITE_DIVERGENCIA_HS)
      alertas.push(`ET₀ Penman-Monteith (${et0.toFixed(2)}) diverge mais de 35% da Hargreaves (${hs.toFixed(2)}).`);
    if (noTeto && !ajuste) alertas.push(`Solo no ponto de murcha: o déficit parou na CAD (${cadMm.toFixed(1)} mm); a planta já deixou de consumir.`);
    else if (deficit >= afdMm) alertas.push(`Déficit de ${deficit.toFixed(1)} mm passou da AFD (${afdMm.toFixed(1)} mm): risco de estresse.`);
    if (medicaoDiferencaMm !== undefined && medicaoDiferencaMm >= MEDICAO_DIFERENCA_AVISO_MM)
      alertas.push(`Medição de umidade: o solo estava ${medicaoDiferencaMm.toFixed(1)} mm mais úmido do que a conta dizia. Provável irrigação ou chuva não lançada desde a última medição.`);
    else if (medicaoDiferencaMm !== undefined && -medicaoDiferencaMm >= MEDICAO_DIFERENCA_AVISO_MM)
      alertas.push(`Medição de umidade: o solo estava ${(-medicaoDiferencaMm).toFixed(1)} mm mais seco do que a conta dizia. Confira a irrigação lançada e o volume do pluviômetro.`);
    if (ajuste?.umidadeProfundaPct !== undefined) {
      const limiteSeco = solo.cc - f * (solo.cc - solo.pmp);
      if (ajuste.umidadeProfundaPct >= solo.cc) alertas.push("Camada profunda na capacidade de campo: risco de percolação.");
      else if (ajuste.umidadeProfundaPct <= limiteSeco) alertas.push("Camada profunda muito seca.");
    }
    if (ajuste?.tensaoKpa !== undefined && ajuste.tensaoKpa <= pivo.tensaoIrrigarKpa)
      alertas.push(`Tensiômetro em ${ajuste.tensaoKpa} kPa (limite ${pivo.tensaoIrrigarKpa} kPa): irrigar.`);
    const diasSemMedicao = das(dia.data, ultimaMedicao ?? dias[0]!.data);
    if (diasSemMedicao > DIAS_MEDICAO_VELHA)
      alertas.push(`Última medição de umidade há ${diasSemMedicao} dias.`);
    const passouCiclo = d - fimDoCicloDas(cultura);
    if (passouCiclo > 0)
      alertas.push(`Ciclo da cultura encerrado há ${passouCiclo} dia(s): confira o plantio ou desative o pivô.`);

    let recomendacao: Recomendacao | undefined;
    if (pivo.equipamento) {
      recomendacao = recomendar(pivo.equipamento, deficit, ponta, etc);
      if (pivo.laminaMinimaMm < recomendacao.lamina100Mm * (pivo.equipamento.eficienciaPct / 100))
        alertas.push(
          `Lâmina mínima (${pivo.laminaMinimaMm} mm) é menor do que o pivô aplica a 100% ` +
            `(${recomendacao.lamina100Mm.toFixed(1)} mm brutos).`,
        );
      if (decisao === "IRRIGAR" && recomendacao.limitadoPelaLaminaMax)
        alertas.push(`Déficit maior do que uma volta repõe: plano de ${recomendacao.voltas} voltas de ${recomendacao.laminaBrutaMm.toFixed(1)} mm.`);
      if (decisao === "IRRIGAR" && recomendacao.diasParaRepor === null)
        alertas.push(`O pivô aplica ${recomendacao.capacidadeDiaLiquidaMm.toFixed(1)} mm/dia líquidos e a cultura consome ${etc.toFixed(1)}: rodando direto ele só acompanha, o déficit não baixa.`);
    }

    linhas.push({
      data: dia.data,
      das: d,
      estadio: estadio.nome,
      kc,
      et0,
      et0Hargreaves: hs,
      etc,
      chuva,
      irrigacao,
      raizCm,
      cadMm,
      fatorDeplecao: f,
      afdMm,
      deficit,
      ajustado: Boolean(ajuste),
      medicaoDiferencaMm,
      leituras: dia.n,
      decisao,
      recomendacao: decisao === "IRRIGAR" ? recomendacao : undefined,
      alertas,
    });
  }

  const ultima = linhas[linhas.length - 1];
  if (ultima && previsao.length) {
    ultima.projecao = projetar(pivo, ultima, previsao, usaGrausDia ? { acumulado: gdAcum, ciclo: pivo.grausDiaCiclo! } : null, ultima.decisao === "IRRIGAR" ? recomendarSeHouver(pivo, ultima.deficit, ponta, ultima.etc) : undefined, chuvaMinimaMm);
  }
  return linhas;
}

function recomendarSeHouver(pivo: Pivo, deficit: number, ponta: Ponta, etc?: number): Recomendacao | undefined {
  return pivo.equipamento ? recomendar(pivo.equipamento, deficit, ponta, etc) : undefined;
}

/**
 * Projeta o déficit dia a dia com a ET₀ prevista (Open-Meteo), em duas contas:
 *  - "sem chuva" (`deficit`): a chuva prevista vira aviso, não desconto; é a conta da decisão oficial.
 *  - "com chuva" (`deficitComChuva`): desconta a chuva prevista quando a chance é ≥ 50% e o volume passa da
 *    chuva mínima, assume que a irrigação de hoje (se pedida) foi feita e que cada dia "irrigar" repõe o déficit.
 *    É a faixa de 5 dias do app: diz quando vai precisar e se a chuva segura.
 * Diz quando o déficit passa da lâmina mínima e quanto estará ao fim da volta.
 */
export function projetar(pivo: Pivo, hoje: LinhaBalanco, previsao: DiaPrevisao[], grausDia: { acumulado: number; ciclo: number } | null, rec?: Recomendacao, chuvaMinimaMm = CHUVA_MINIMA_EFETIVA_MM): Projecao {
  const { cultura } = pivo;
  const prox = previsao.filter((p) => p.data > hoje.data && p.et0Mm !== null && p.et0Mm !== undefined).slice(0, 7);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  let deficit = hoje.deficit;
  let comChuva = hoje.decisao === "IRRIGAR" ? 0 : hoje.deficit;
  let gd = grausDia ? grausDia.acumulado : 0;
  const dias: Projecao["dias"] = [];
  let proxima: DataISO | null = hoje.decisao === "IRRIGAR" ? hoje.data : null;
  let proximaCC: DataISO | null = null;
  for (const p of prox) {
    const d = das(p.data, pivo.plantio);
    let fracao: number | undefined;
    if (grausDia) {
      const tmed = p.tmax !== null && p.tmin !== null ? (p.tmax + p.tmin) / 2 : NaN;
      gd += grausDiaDoDia(cultura, tmed);
      fracao = fracaoCiclo(cultura, d, { acumulado: gd, ciclo: grausDia.ciclo });
    }
    const { kc } = kcDoDia(cultura, d, pivo.plantioDiretoPalhada, fracao);
    const et0 = p.et0Mm as number;
    deficit = Math.min(hoje.cadMm, Math.max(0, deficit + et0 * kc));
    if (proxima === null && deficit >= pivo.laminaMinimaMm) proxima = p.data;
    const chuvaMm = p.chuvaMm ?? 0;
    const conta = (p.probPct === null || p.probPct >= PROB_CHUVA_CONTA) ? chuvaEfetiva(chuvaMm, chuvaMinimaMm) : 0;
    comChuva = Math.min(hoje.cadMm, Math.max(0, comChuva + et0 * kc - conta));
    let acao: DiaProjetado["acao"] = conta > 0 ? "chuva" : "ok";
    let irrigarMm: number | null = null;
    if (comChuva >= pivo.laminaMinimaMm) {
      acao = "irrigar";
      irrigarMm = r1(comChuva);
      if (proximaCC === null) proximaCC = p.data;
      comChuva = 0;
    }
    dias.push({ data: p.data, deficit: r1(deficit), et0, kc, chuvaMm: r1(chuvaMm), probPct: p.probPct ?? null, chuvaConta: r1(conta), deficitComChuva: r1(acao === "irrigar" ? irrigarMm! : comChuva), acao, irrigarMm });
  }
  const emDias = proxima === null ? null : das(proxima, hoje.data);
  const primeiro = dias[0];
  const deficitFimVoltaMm = rec && primeiro ? r1(Math.min(hoje.cadMm, hoje.deficit + (primeiro.et0 * primeiro.kc * rec.tempoVoltaH) / 24)) : undefined;
  return { proximaIrrigacao: proxima, emDias, deficitFimVoltaMm, dias, horizonte: dias.length, proximaComChuva: proximaCC, emDiasComChuva: proximaCC === null ? null : das(proximaCC, hoje.data) };
}
