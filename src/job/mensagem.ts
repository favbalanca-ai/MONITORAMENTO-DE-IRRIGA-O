import type { LinhaBalanco } from "../motor/balanco.ts";
import type { DataISO, DiaClima } from "../motor/tipos.ts";
import { diaAnterior } from "../motor/agregacao.ts";
import { avisoChuva, chuvaPrevista, resumoPrevisao, type DiaPrevisao } from "../motor/previsao.ts";
import type { ResumoCiclo } from "../motor/ciclo.ts";
import type { BalancoReservatorio } from "../motor/reservatorio.ts";
import type { ResumoBoletim } from "../motor/boletim.ts";

/** Número no formato brasileiro (1.234,5) sem depender do Intl — o Apps Script nem sempre tem pt-BR. */
function br_(x: number, casas: number): string {
  const [int, dec] = Math.abs(x).toFixed(casas).split(".");
  const milhar = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${x < 0 && Number(x.toFixed(casas)) !== 0 ? "-" : ""}${milhar}${dec ? "," + dec : ""}`;
}
const n1 = (x: number) => br_(x, 1);
/** "vento de oeste + pressão caindo (×2,1)": o que a estação viu hoje e quanto isso mudou as chances. */
function textoSinalAplicado(sa: { oeste: boolean; pressaoCai: boolean; norte?: boolean; fator: number }): string {
  const partes = [sa.oeste ? "vento de oeste" : "", sa.pressaoCai ? "pressão caindo" : "", sa.norte ? "vento norte" : ""].filter(Boolean);
  return `${partes.join(" + ")} (×${String(sa.fator).replace(".", ",")})`;
}

/** "5 de 6 preveem chuva (6,2 a 18,6 mm)": a faixa é só dos modelos que veem chuva — 0 mm não é chuva. */
function textoFaixaModelos(f: { comChuva: number; modelos: number; minMm: number; maxMm: number; minComChuvaMm?: number | null }): string {
  if (!f.comChuva) return `nenhum dos ${f.modelos} prevê chuva`;
  const min = f.minComChuvaMm ?? (f.minMm >= 1 ? f.minMm : null);
  return `${f.comChuva} de ${f.modelos} preveem chuva (${min === null ? "até " + n1(f.maxMm) : n1(min) + " a " + n1(f.maxMm)} mm)`;
}
const n2 = (x: number) => br_(x, 2);
const n0 = (x: number) => br_(x, 0);
const br = (d: DataISO) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

function horas(h: number): string {
  const total = Math.round(h * 60);
  return `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")} min`;
}

export interface ItemRelatorio {
  pivo: { nome: string; cultura: { nome: string }; laminaMinimaMm?: number; equipamento?: { raioM: number; anguloGraus: number }; tipo?: string; semBalanco?: boolean; fonte?: string };
  linha?: LinhaBalanco;
  /** Relatório meteorológico do ciclo (graus-dia, luz, chuva, ET₀…). */
  ciclo?: ResumoCiclo;
  /** Últimos 7 dias do balanço (para a tabelinha do relatório). */
  historico?: LinhaBalanco[];
  /** Dias do balanço com clima estimado ou sem dados suficientes. */
  diasIncertos?: number;
  /** Motivo para não ter linha (ex.: plantio no futuro). */
  aviso?: string;
  ultimaIrrigacao?: { data: DataISO; mm: number } | null;
  ultimaMedicao?: { data: DataISO; umidadeRaizPct: number; diferencaMm?: number | null } | null;
  /** Último DAS do ciclo da cultura. */
  fimCicloDas?: number;
}

export type Semaforo = "ruim" | "atencao" | "bom" | "sem";
/** Mesmo semáforo do app: vermelho irrigar, amarelo déficit ≥ 70 % da lâmina mínima, verde ok, cinza sem dados. */
export function semaforoDoItem(it: ItemRelatorio): Semaforo {
  const x = it.linha;
  if (!x || x.decisao === "SEM DADOS") return "sem";
  if (x.decisao === "IRRIGAR") return "ruim";
  const lm = it.pivo.laminaMinimaMm ?? 0;
  return lm > 0 && x.deficit / lm >= 0.7 ? "atencao" : "bom";
}
const SEM_EMOJI: Record<Semaforo, string> = { ruim: "🔴", atencao: "🟡", bom: "🟢", sem: "⚫" };
const SEM_COR: Record<Semaforo, string> = { ruim: "#c62828", atencao: "#f0b429", bom: "#2e7d32", sem: "#9e9e9e" };

const areaHa = (eq?: { raioM: number; anguloGraus: number }) => (eq ? (Math.PI * eq.raioM ** 2 * (eq.anguloGraus / 360)) / 10_000 : 0);

/** Totais do dia: pivôs em cada estado, água e energia das irrigações recomendadas. */
/** Observação curta quando a medição achou o solo bem diferente da conta (≥ 5 mm). */
function notaMedicao(um: { diferencaMm?: number | null }): string {
  const d = um.diferencaMm;
  if (d === undefined || d === null || Math.abs(d) < 5) return "";
  return d > 0 ? ` — solo ${n1(d)} mm mais úmido do que a conta: provável irrigação ou chuva não lançada` : ` — solo ${n1(-d)} mm mais seco do que a conta`;
}

export function resumoDoDia(itens: ItemRelatorio[]) {
  const cont: Record<Semaforo, number> = { ruim: 0, atencao: 0, bom: 0, sem: 0 };
  let aguaM3 = 0, kwh = 0, custo = 0, ha = 0;
  for (const it of itens) {
    cont[semaforoDoItem(it)]++;
    const r = it.linha?.recomendacao;
    if (it.linha?.decisao === "IRRIGAR" && r) {
      const a = areaHa(it.pivo.equipamento);
      aguaM3 += r.laminaBrutaMm * a * 10; // mm × ha × 10 = m³
      ha += a;
      kwh += r.energiaKwh;
      custo += r.custoRs;
    }
  }
  return { cont, aguaM3, kwh, custo, ha };
}

/** Texto do relatório do dia — cabe no WhatsApp, com *negrito* no estilo do WhatsApp. */
/** Linha do ciclo para o relatório: graus-dia, luz, chuva e ET₀ acumulados desde o plantio. */
export function linhaCiclo(c: ResumoCiclo): string {
  const gd = `${n0(c.grausDia)} GD` + (c.grausDiaCiclo ? ` de ${n0(c.grausDiaCiclo)} (${n0((c.fracaoGrausDia ?? 0) * 100)}%)` : c.tBaseC !== null ? ` (base ${c.tBaseC} °C)` : "");
  const luz = `luz ${n1(c.fotoperiodoHojeH)} h/dia (${n0(c.fotoperiodoAcumH)} h acum.)` + (c.horasSolAcumH !== null ? ` · sol ${n0(c.horasSolAcumH)} h` : "");
  return `Ciclo ${c.dias} d: ${gd} · ${luz} · chuva ${n1(c.chuvaMm)} mm em ${c.diasComChuva} d · ET₀ ${n0(c.et0Mm)} mm · ${n0(c.tminAbs)}–${n0(c.tmaxAbs)} °C` +
    (c.diasQuentes ? ` · ${c.diasQuentes} d > 32 °C` : "") + (c.diasFrios ? ` · ${c.diasFrios} d < 10 °C` : "") + (c.faltamDias >= 0 ? ` · faltam ${c.faltamDias} d` : ` · ciclo encerrado há ${-c.faltamDias} d`);
}

const SEM_RES: Record<BalancoReservatorio["semaforo"], string> = { ruim: "🔴", atencao: "🟡", bom: "🟢", sem: "⚫" };

/** Frases do reservatório para o relatório: volume, reposição, consumo e dias de irrigação. */
export function linhasReservatorio(b: BalancoReservatorio): string[] {
  const l: string[] = [];
  const vol = b.volumeM3 === null ? "nível não lançado" : `${n0(b.volumeM3)} m³ (${n0(b.pct ?? 0)}% de ${n0(b.volumeUtilM3)} m³)`;
  l.push(`${SEM_RES[b.semaforo]} *${b.nome}* — ${vol}${b.nivel ? ` · nível ${n0(b.nivel.pct)}% lançado ${br(b.nivel.data)}` : ""}`);
  l.push(`   Entra ${n0(b.reposicaoDiaM3)} m³/dia na bomba · ${b.pivos.length ? `${b.pivos.join(", ")} ${b.pivos.length === 1 ? "consome" : "consomem"} ${n0(b.demandaDiaM3)} m³/dia` : "nenhum pivô ligado"}` +
    (b.pedidoHojeM3 > 0 ? ` · hoje pedem ${n0(b.pedidoHojeM3)} m³` : ""));
  if (b.volumeM3 !== null) {
    if (b.cobreHoje === false) l.push(`   ⚠️ Falta ${n0(b.faltaHojeM3)} m³ pra irrigação de hoje${b.horasParaCobrir !== null ? ` (${n1(b.horasParaCobrir)} h de bomba)` : ""}`);
    if (b.diasAutonomia !== null) l.push(`   💧 Água pra *${n1(b.diasAutonomia)} dias* de irrigação com a reposição (reserva de ${n0(b.reservaMinM3)} m³ fora)`);
    else l.push(`   💧 A reposição cobre o consumo${b.diasAteEncher !== null ? ` · enche em ${n1(b.diasAteEncher)} dias` : " · cheio"}`);
  }
  l.push(`   Hoje: saiu ${n0(b.saidaHojeM3)} m³ · entrou ${n0(b.entradaHojeM3)} m³ · saldo ${b.saldoHojeM3 >= 0 ? "+" : "−"}${n0(Math.abs(b.saldoHojeM3))} m³`);
  if (b.projecao.length) l.push(`   Previsão: ${b.projecao.slice(0, 5).map((d) => `${br(d.data)} −${n0(d.consumoM3)}${d.volumeM3 !== null ? ` (${n0(d.volumeM3)} m³)` : ""}`).join(" · ")}${b.chegaNaReservaEm ? ` · ⚠️ reserva em ${br(b.chegaNaReservaEm)}` : ""}`);
  if (b.sugestao) l.push(`   💡 ${b.sugestao}`);
  for (const a of b.alertas.filter((a) => !/^Falta água|^Água pra/.test(a))) l.push(`   ⚠️ ${a}`);
  return l;
}

/** Plano de várias voltas: quantas, quanto tempo rodando direto, custo total e se o pivô vence o consumo. */
export function textoPlano(r: { voltas: number; laminaBrutaMm: number; percentimetroPct: number; tempoVoltaH: number; tempoTotalH: number; custoTotalRs: number; capacidadeDiaLiquidaMm: number; saldoDiaMm: number | null; diasParaRepor: number | null }): string {
  const base = `${r.voltas} voltas de ${n1(r.laminaBrutaMm)} mm a ${n0(r.percentimetroPct)}% (${horas(r.tempoVoltaH)} cada), rodando direto ${n1(r.tempoTotalH / 24)} dias, R$ ${n0(r.custoTotalRs)} no total`;
  const dia = `; o pivô aplica ${n1(r.capacidadeDiaLiquidaMm)} mm/dia líquidos`;
  if (r.saldoDiaMm === null) return base + dia + ".";
  if (r.diasParaRepor === null) return base + dia + `, menos que o consumo: rodando direto ele só acompanha, o déficit não baixa.`;
  return base + dia + `, sobra ${n1(r.saldoDiaMm)} mm/dia sobre o consumo: déficit zera em ≈ ${n0(Math.ceil(r.diasParaRepor))} dias.`;
}

/** Frase da conta "com chuva" da projeção, só quando a chuva prevista que conta muda o dia da próxima irrigação. */
function textoComChuva(pj: { dias: { acao: string; data: string; chuvaConta: number }[]; proximaIrrigacao: string | null; proximaComChuva: string | null; emDiasComChuva: number | null; horizonte: number }): string | null {
  const chuva = pj.dias.find((d) => d.chuvaConta > 0);
  if (!chuva || pj.proximaComChuva === pj.proximaIrrigacao) return null;
  return pj.proximaComChuva
    ? `Com a chuva prevista pra ${br(chuva.data)}, aguenta até ${br(pj.proximaComChuva)} (em ${pj.emDiasComChuva} dia${pj.emDiasComChuva === 1 ? "" : "s"})`
    : `Com a chuva prevista pra ${br(chuva.data)}, não precisa irrigar nos próximos ${pj.horizonte} dias`;
}

/** Clima do dia do relatório, com a ET₀ e (opcional) a hora local da última leitura gravada da estação. */
export type ClimaRelatorio = DiaClima & { et0: number; ultimaLeitura?: string | null };

/** A partir de quantas horas sem leitura o relatório avisa que a estação parou. */
export const ESTACAO_PARADA_H = 3;

/**
 * Aviso de estação parada: a janela do dia fecha às 18h; se a última leitura gravada é de mais de
 * `ESTACAO_PARADA_H` horas antes disso (ou não há leitura nenhuma), o clima do dia saiu estimado.
 * Só avisa quando quem chamou informou `ultimaLeitura` (undefined = não sabe). Hora local × hora local,
 * sem fuso: a diferença é a mesma.
 */
export function avisoEstacaoParada(data: DataISO, clima: Pick<ClimaRelatorio, "ultimaLeitura">): string | null {
  if (clima.ultimaLeitura === undefined) return null;
  if (!clima.ultimaLeitura) return "Estação parada: nenhuma leitura gravada. O clima deste dia é estimado — veja Wi‑Fi e energia da estação e o LOG.";
  const fim = Date.parse(`${data}T18:00:00Z`), ult = Date.parse(`${clima.ultimaLeitura.slice(0, 16)}:00Z`);
  if (!Number.isFinite(ult)) return null;
  const horas = (fim - ult) / 3_600_000;
  if (horas < ESTACAO_PARADA_H) return null;
  const quando = `${clima.ultimaLeitura.slice(11, 16)} de ${br(clima.ultimaLeitura.slice(0, 10))}`;
  const ha = horas >= 48 ? `${Math.round(horas / 24)} dias` : `${Math.round(horas)} h`;
  return `Estação parada: sem leitura há ${ha} (última ${quando}). O clima deste dia saiu estimado — veja Wi‑Fi e energia da estação e o LOG.`;
}

/**
 * Alertas do pivô que valem repetir no relatório: tira os de cobertura ("Só N leituras", "Clima estimado") e
 * o que o próprio relatório já disse em outra linha — déficit acima da AFD quando a decisão é IRRIGAR
 * (a linha 🚿 traz o % da AFD) e os avisos de voltas/capacidade quando a linha 📋 Plano aparece.
 */
export function alertasSemRepetir(x: Pick<LinhaBalanco, "alertas" | "decisao" | "recomendacao">): string[] {
  const irrigar = x.decisao === "IRRIGAR", comPlano = irrigar && !!x.recomendacao?.limitadoPelaLaminaMax;
  return x.alertas.filter((a) => !a.startsWith("Só ") && !a.startsWith("Clima estimado") &&
    !(irrigar && / passou da AFD /.test(a)) &&
    !(comPlano && (/^Déficit maior do que uma volta repõe/.test(a) || /só acompanha, o déficit não baixa/.test(a))));
}

/** Linhas do boletim em PDF (Rural Clima) no relatório: veranico e chuva dos próximos 15/45 dias. */
export function linhasBoletim(b: ResumoBoletim | null | undefined): string[] {
  if (!b || !b.diasRestantes) return [];
  const l: string[] = [];
  if (b.veranico) l.push(`📄 Boletim ${br(b.rodada)} (${b.cidade}): ${b.veranico.emCurso ? "veranico em curso, " : ""}${b.veranico.dias} dias sem chuva de ${br(b.veranico.de)} a ${br(b.veranico.ate)}.`);
  l.push(`📄 Boletim ${br(b.rodada)}${b.veranico ? "" : ` (${b.cidade})`}: ${n0(b.chuva15Mm)} mm em 15 dias · ${n0(b.chuvaMm)} mm até ${br(b.ate!)}${b.velho ? ` · ⚠️ rodada com ${b.idadeDias} dias, importe o boletim novo` : ""}.`);
  return l;
}

export function montarMensagem(
  data: DataISO,
  clima: ClimaRelatorio,
  itens: ItemRelatorio[],
  previsao: DiaPrevisao[] = [],
  nomeFazenda = "",
  reservatorios: BalancoReservatorio[] = [],
  boletim: ResumoBoletim | null = null,
): { assunto: string; texto: string } {
  const irrigar = itens.filter((i) => i.linha?.decisao === "IRRIGAR").length;
  const assunto = `Manejo ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}: ${irrigar ? `irrigar ${irrigar} pivô(s)` : "nenhum pivô para irrigar"}`;
  const rs = resumoDoDia(itens);
  const l: string[] = [
    `💧 *Manejo de irrigação — ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}*`,
    `Janela ${br(diaAnterior(data))} 18h → ${br(data)} 18h`,
    `🔴 ${rs.cont.ruim} irrigar · 🟡 ${rs.cont.atencao} atenção · 🟢 ${rs.cont.bom} ok${rs.cont.sem ? ` · ⚫ ${rs.cont.sem} sem dados` : ""}`,
  ];
  if (rs.ha > 0) l.push(`Hoje: ${n0(rs.aguaM3)} m³ de água em ${n1(rs.ha)} ha · ${n0(rs.kwh)} kWh · R$ ${n2(rs.custo)}`);
  l.push(`ET₀ ${n1(clima.et0)} mm · chuva ${n1(clima.chuva)} mm · ${n0(clima.tmin)}–${n0(clima.tmax)} °C · UR ${n0(clima.ur)}% · vento ${n1(clima.vento)} m/s` +
    (clima.horasSol !== undefined ? ` · sol ${n1(clima.horasSol)} h` : "") + ` · ${clima.n} de 144 leituras`);
  if (clima.estimados?.length) l.push(`⚠️ Estação sem dado de ${clima.estimados.join(", ")}: valores do dia vizinho.`);
  const parada = avisoEstacaoParada(data, clima);
  if (parada) l.push(`🔴 ${parada}`);
  const prox = previsao.filter((d) => d.data > data).slice(0, 3);
  if (prox.length) {
    const p = chuvaPrevista(previsao, data, 2);
    l.push(
      `🌧 Previsão: ${prox.map((d) => `${br(d.data)} ${d.chuvaMm === null ? "?" : n1(d.chuvaMm)} mm${d.probPct === null ? "" : ` (${n0(d.probPct)}%)`}`).join(" · ")}` +
        ` — ${n1(p.mm)} mm em 2 dias`,
    );
    const r = prox[0]?.resumo;
    if (r) l.push(`   INMET amanhã: ${r}`);
    const f = prox[0]?.faixaChuva;
    if (f) l.push(`   Modelos amanhã: ${textoFaixaModelos(f)}`);
    const t = prox[0]?.tendencia;
    if (t && t.emissoes >= 2) l.push(`   Tendência amanhã: ${t.texto} · confiança ${t.nivel} (${t.confianca})`);
    const sa = prox[0]?.sinalEstacao;
    if (sa && sa.probModelosPct !== null && prox[0]!.probPct !== null) l.push(`   Sinal da estação: ${textoSinalAplicado(sa)} → chance de amanhã ${n0(sa.probModelosPct)}% → ${n0(prox[0]!.probPct)}%`);
    const r7 = resumoPrevisao(previsao, data, 7);
    if (r7.et0Mm !== null && r7.dias >= 3) l.push(`   ${r7.dias} dias: chuva ${n1(r7.chuvaMm)} mm · ET₀ ${n1(r7.et0Mm)} mm · saldo ${r7.saldoMm! >= 0 ? "+" : ""}${n1(r7.saldoMm!)} mm`);
  }
  l.push(...linhasBoletim(boletim));
  for (const b of reservatorios) { l.push(""); l.push(...linhasReservatorio(b)); }

  for (const it of itens) {
    l.push("");
    const x = it.linha;
    if (!x) {
      l.push(`${it.pivo.semBalanco ? "🌱" : "⚫"} *${it.pivo.nome}* — ${it.pivo.cultura.nome}${it.pivo.semBalanco ? " (talhão)" : ""} — ${it.aviso ?? "sem cálculo"}`);
      if (it.ciclo) l.push(`   ${linhaCiclo(it.ciclo)}`);
      continue;
    }
    const sem = semaforoDoItem(it);
    const fim = it.fimCicloDas !== undefined ? it.fimCicloDas - x.das : null;
    l.push(`${SEM_EMOJI[sem]} *${it.pivo.nome}* — ${it.pivo.cultura.nome} ${x.estadio}, ${x.das} DAS${fim !== null ? (fim >= 0 ? ` (faltam ${fim} d do ciclo)` : ` (ciclo encerrado há ${-fim} d)`) : ""}`);
    const pctAfd = x.afdMm > 0 ? Math.round((x.deficit / x.afdMm) * 100) : 0;
    if (x.decisao === "IRRIGAR") {
      l.push(`🚿 *IRRIGAR* — repor ${n1(x.deficit)} mm (${pctAfd}% da AFD de ${n1(x.afdMm)} mm)`);
      const chuva = avisoChuva(x.deficit, previsao, data);
      if (chuva) l.push(`   🌧 ${chuva}`);
      const r = x.recomendacao;
      if (r) {
        l.push(`   Percentímetro *${n0(r.percentimetroPct)}%* · volta ${horas(r.tempoVoltaH)} · ${n1(r.laminaBrutaMm)} mm brutos (${n0(r.laminaBrutaMm * areaHa(it.pivo.equipamento) * 10)} m³)`);
        if (r.ponta) l.push(`   Ligar às *${r.ponta.inicioSugerido}* (fora da ponta): ${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)} — no começo da ponta sairia R$ ${n2(r.ponta.custoPiorRs)}`);
        else l.push(`   Energia ${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)}`);
        if (x.projecao?.deficitFimVoltaMm !== undefined) l.push(`   Déficit ao fim da volta ≈ ${n1(x.projecao.deficitFimVoltaMm)} mm`);
        if (r.limitadoPelaLaminaMax) l.push(`   📋 Plano: ${textoPlano(r)}`);
      } else {
        l.push("   (cadastre o equipamento para ter percentímetro, tempo e custo)");
      }
    } else if (x.decisao === "SEM DADOS") {
      l.push(`⛔ *SEM DADOS* — estação com poucas leituras; déficit estimado ${n1(x.deficit)} mm`);
    } else {
      l.push(`✅ NÃO IRRIGAR — déficit ${n1(x.deficit)} mm (${pctAfd}% da AFD; lâmina mínima ${n1(it.pivo.laminaMinimaMm ?? 0)} mm)`);
      const pj = x.projecao;
      if (pj && pj.horizonte > 0) {
        l.push(pj.proximaIrrigacao
          ? `   Próxima irrigação prevista: ${br(pj.proximaIrrigacao)} (em ${pj.emDias} dia${pj.emDias === 1 ? "" : "s"}, sem chuva)`
          : `   Sem irrigação prevista nos próximos ${pj.horizonte} dias (sem chuva)`);
        const cc = textoComChuva(pj);
        if (cc) l.push(`   ${cc}`);
      }
    }
    l.push(`   ETc ${n1(x.etc)} mm (Kc ${n2(x.kc)}) · raiz ${n0(x.raizCm)} cm · CAD ${n1(x.cadMm)} mm${x.irrigacao ? ` · irrigado hoje ${n1(x.irrigacao)} mm` : ""}${x.chuva ? ` · chuva ${n1(x.chuva)} mm` : ""}${it.pivo.fonte ? ` · água do ${it.pivo.fonte}` : ""}`);
    const ui = it.ultimaIrrigacao, um = it.ultimaMedicao;
    if (ui || um) l.push(`   ${ui ? `Última irrigação ${br(ui.data)} (${n1(ui.mm)} mm)` : "Sem irrigação lançada"}${um ? ` · última medição ${br(um.data)} (${n0(um.umidadeRaizPct)}%)${notaMedicao(um)}` : ""}`);
    if (it.historico && it.historico.length > 1) {
      l.push(`   Déficit (mm) nos últimos dias: ${it.historico.map((h) => `${br(h.data)} ${n0(h.deficit)}`).join(" · ")}`);
    }
    if (it.ciclo) l.push(`   ${linhaCiclo(it.ciclo)}`);
    for (const a of alertasSemRepetir(x)) l.push(`   ⚠️ ${a}`);
    if (it.diasIncertos) l.push(`   ℹ️ ${it.diasIncertos} dia(s) do balanço com clima estimado ou incompleto.`);
  }
  l.push("", "Legenda: 🔴 irrigar · 🟡 déficit chegando na lâmina mínima · 🟢 ok · ⚫ sem dados. Chuva prevista não entra no balanço: só avisa.");
  return { assunto, texto: l.join("\n") };
}

const h = (t: unknown) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Versão em HTML do mesmo relatório, para o e-mail (cores do semáforo e tabelinha por pivô). */
export function montarMensagemHtml(
  data: DataISO,
  clima: ClimaRelatorio,
  itens: ItemRelatorio[],
  previsao: DiaPrevisao[] = [],
  linkApp = "",
  nomeFazenda = "",
  reservatorios: BalancoReservatorio[] = [],
  boletim: ResumoBoletim | null = null,
): string {
  const rs = resumoDoDia(itens);
  const prox = previsao.filter((d) => d.data > data).slice(0, 3);
  const p2 = chuvaPrevista(previsao, data, 2);
  const chip = (txt: string, cor: string) => `<span style="display:inline-block;background:${cor};color:#fff;border-radius:999px;padding:3px 10px;font-weight:700;font-size:12px;margin-right:4px">${txt}</span>`;
  const linha = (rot: string, val: string) => `<tr><td style="padding:3px 8px 3px 0;color:#64757d;white-space:nowrap">${rot}</td><td style="padding:3px 0">${val}</td></tr>`;
  let html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#33474f;max-width:640px;font-size:14px;line-height:1.45">`;
  html += `<h2 style="color:#16404d;margin:0 0 4px">💧 Manejo de irrigação — ${h(br(data))}${nomeFazenda ? ` · ${h(nomeFazenda)}` : ""}</h2>`;
  html += `<div style="color:#64757d;font-size:13px;margin-bottom:10px">Janela ${h(br(diaAnterior(data)))} 18h → ${h(br(data))} 18h</div>`;
  html += `<div style="margin-bottom:10px">${chip(`${rs.cont.ruim} irrigar`, SEM_COR.ruim)}${chip(`${rs.cont.atencao} atenção`, SEM_COR.atencao)}${chip(`${rs.cont.bom} ok`, SEM_COR.bom)}${rs.cont.sem ? chip(`${rs.cont.sem} sem dados`, SEM_COR.sem) : ""}</div>`;
  if (rs.ha > 0) html += `<div style="margin-bottom:6px"><b>Hoje:</b> ${n0(rs.aguaM3)} m³ de água em ${n1(rs.ha)} ha · ${n0(rs.kwh)} kWh · R$ ${n2(rs.custo)}</div>`;
  html += `<div style="background:#f4f6f8;border-radius:10px;padding:8px 12px;margin-bottom:10px">ET₀ <b>${n1(clima.et0)}</b> mm · chuva <b>${n1(clima.chuva)}</b> mm · ${n0(clima.tmin)}–${n0(clima.tmax)} °C · UR ${n0(clima.ur)}% · vento ${n1(clima.vento)} m/s · ${clima.n}/144 leituras`;
  if (clima.estimados?.length) html += `<br><span style="color:#b7791f">⚠️ Estação sem dado de ${h(clima.estimados.join(", "))}: valores do dia vizinho.</span>`;
  const parada = avisoEstacaoParada(data, clima);
  if (parada) html += `<br><span style="color:#b00020;font-weight:600">🔴 ${h(parada)}</span>`;
  if (prox.length) html += `<br>🌧 Previsão: ${prox.map((d) => `${h(br(d.data))} <b>${d.chuvaMm === null ? "?" : n1(d.chuvaMm)}</b> mm${d.probPct === null ? "" : ` (${n0(d.probPct)}%)`}`).join(" · ")} — ${n1(p2.mm)} mm em 2 dias${prox[0]?.resumo ? `<br><span style="color:#64757d">INMET amanhã: ${h(prox[0].resumo)}</span>` : ""}`;
  const f1 = prox[0]?.faixaChuva;
  if (f1) html += `<br><span style="color:#64757d">Modelos amanhã: ${h(textoFaixaModelos(f1))}</span>`;
  const t1 = prox[0]?.tendencia;
  if (t1 && t1.emissoes >= 2) html += `<br><span style="color:#64757d">Tendência amanhã: ${h(t1.texto)} · confiança ${t1.nivel} (${t1.confianca})</span>`;
  const sa1 = prox[0]?.sinalEstacao;
  if (sa1 && sa1.probModelosPct !== null && prox[0]!.probPct !== null) html += `<br><span style="color:#64757d">Sinal da estação: ${h(textoSinalAplicado(sa1))} → chance de amanhã ${n0(sa1.probModelosPct)}% → <b>${n0(prox[0]!.probPct)}%</b></span>`;
  const r7 = resumoPrevisao(previsao, data, 7);
  if (r7.et0Mm !== null && r7.dias >= 3) html += `<br><span style="color:#64757d">${r7.dias} dias: chuva ${n1(r7.chuvaMm)} mm · ET₀ ${n1(r7.et0Mm)} mm · saldo ${r7.saldoMm! >= 0 ? "+" : ""}${n1(r7.saldoMm!)} mm</span>`;
  for (const lb of linhasBoletim(boletim)) html += `<br><span style="${/sem chuva/.test(lb) ? "color:#b7791f;font-weight:600" : "color:#64757d"}">${h(lb)}</span>`;
  html += `</div>`;
  for (const b of reservatorios) {
    const cor = SEM_COR[b.semaforo];
    const [titulo, ...resto] = linhasReservatorio(b).map((t) => t.replace(/^\s+/, "").replace(/^(🔴|🟡|🟢|⚫) /u, "").replace(/\*/g, ""));
    html += `<div style="border:1px solid #e2e8ec;border-left:5px solid ${cor};border-radius:10px;padding:10px 12px;margin-bottom:10px;background:#f7fbfc">`;
    html += `<div style="display:flex;justify-content:space-between"><b style="font-size:15px;color:#16404d">🏞 ${h(titulo)}</b>${b.pct !== null ? chip(`${n0(b.pct)}%`, cor) : ""}</div>`;
    if (b.pct !== null) html += `<div style="height:10px;background:#eef2f4;border-radius:6px;overflow:hidden;margin:6px 0"><div style="width:${Math.min(100, b.pct).toFixed(0)}%;height:10px;background:#2e7d8c"></div></div>`;
    for (const t of resto) html += `<div style="font-size:13px;margin-top:3px">${h(t)}</div>`;
    html += `</div>`;
  }
  for (const it of itens) {
    const x = it.linha, sem = semaforoDoItem(it);
    html += `<div style="border:1px solid #e2e8ec;border-left:5px solid ${SEM_COR[sem]};border-radius:10px;padding:10px 12px;margin-bottom:10px">`;
    const fim = it.fimCicloDas !== undefined && x ? it.fimCicloDas - x.das : null;
    html += `<div style="display:flex;justify-content:space-between"><b style="font-size:15px;color:#16404d">${h(it.pivo.nome)}</b>${x ? chip(x.decisao, SEM_COR[sem]) : ""}</div>`;
    if (!x) {
      html += `<div style="color:#64757d">${h(it.pivo.cultura.nome)}${it.pivo.semBalanco ? " · talhão" : ""} — ${h(it.aviso ?? "sem cálculo")}</div>`;
      if (it.ciclo) html += `<div style="font-size:13px;margin-top:6px">${h(linhaCiclo(it.ciclo))}</div>`;
      html += `</div>`; continue;
    }
    html += `<div style="color:#64757d;font-size:13px;margin-bottom:6px">${h(it.pivo.cultura.nome)} · ${h(x.estadio)} · ${x.das} DAS${fim !== null ? (fim >= 0 ? ` · faltam ${fim} d do ciclo` : ` · <span style="color:#c62828">ciclo encerrado há ${-fim} d</span>`) : ""}</div>`;
    const pct = x.afdMm > 0 ? Math.min(100, (x.deficit / x.afdMm) * 100) : 0;
    html += `<div style="height:10px;background:#eef2f4;border-radius:6px;overflow:hidden;margin:4px 0"><div style="width:${pct.toFixed(0)}%;height:10px;background:#e65100"></div></div>`;
    html += `<table style="border-collapse:collapse;font-size:13px">`;
    html += linha("Déficit", `<b>${n1(x.deficit)} mm</b> (${Math.round(pct)}% da AFD de ${n1(x.afdMm)} mm; lâmina mínima ${n1(it.pivo.laminaMinimaMm ?? 0)} mm)`);
    const r = x.recomendacao;
    if (x.decisao === "IRRIGAR" && r) {
      html += linha("Ajuste", `Percentímetro <b>${n0(r.percentimetroPct)}%</b> · volta ${h(horas(r.tempoVoltaH))} · ${n1(r.laminaBrutaMm)} mm brutos (${n0(r.laminaBrutaMm * areaHa(it.pivo.equipamento) * 10)} m³)`);
      html += linha("Energia", r.ponta ? `Ligar às <b>${h(r.ponta.inicioSugerido)}</b>: ${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)} (na ponta: R$ ${n2(r.ponta.custoPiorRs)})` : `${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)}`);
      if (x.projecao?.deficitFimVoltaMm !== undefined) html += linha("Fim da volta", `déficit ≈ ${n1(x.projecao.deficitFimVoltaMm)} mm`);
      if (r.limitadoPelaLaminaMax) html += linha("Plano", h(textoPlano(r)));
      const chuva = avisoChuva(x.deficit, previsao, data);
      if (chuva) html += linha("Chuva", `🌧 ${h(chuva)}`);
    } else if (x.decisao === "IRRIGAR") html += linha("Ajuste", "cadastre o equipamento para ter percentímetro, tempo e custo");
    else if (x.projecao && x.projecao.horizonte > 0) html += linha("Próxima", x.projecao.proximaIrrigacao ? `${h(br(x.projecao.proximaIrrigacao))} (em ${x.projecao.emDias} dia${x.projecao.emDias === 1 ? "" : "s"}, sem chuva)` : `sem irrigação prevista em ${x.projecao.horizonte} dias (sem chuva)`);
    if (x.decisao !== "IRRIGAR" && x.projecao && textoComChuva(x.projecao)) html += linha("Com a chuva", h(textoComChuva(x.projecao)!));
    html += linha("Hoje", `ETc ${n1(x.etc)} mm (Kc ${n2(x.kc)}) · raiz ${n0(x.raizCm)} cm · CAD ${n1(x.cadMm)} mm${x.irrigacao ? ` · irrigado ${n1(x.irrigacao)} mm` : ""}${x.chuva ? ` · chuva ${n1(x.chuva)} mm` : ""}${it.pivo.fonte ? ` · água do ${h(it.pivo.fonte)}` : ""}`);
    if (it.ultimaIrrigacao || it.ultimaMedicao) html += linha("Lançamentos", `${it.ultimaIrrigacao ? `última irrigação ${h(br(it.ultimaIrrigacao.data))} (${n1(it.ultimaIrrigacao.mm)} mm)` : "sem irrigação lançada"}${it.ultimaMedicao ? ` · última medição ${h(br(it.ultimaMedicao.data))} (${n0(it.ultimaMedicao.umidadeRaizPct)}%)${h(notaMedicao(it.ultimaMedicao))}` : ""}`);
    if (it.historico && it.historico.length > 1) html += linha("Déficit (mm)", it.historico.map((d) => `${h(br(d.data))} <b>${n0(d.deficit)}</b>`).join(" · "));
    if (it.ciclo) html += linha("Ciclo", h(linhaCiclo(it.ciclo)).replace(/^Ciclo \d+ d: /, ""));
    html += `</table>`;
    const alertas = alertasSemRepetir(x);
    if (alertas.length) html += `<div style="margin-top:6px">${alertas.map((a) => `<div style="background:#fff2cc;color:#7a5200;border-radius:8px;padding:5px 9px;font-size:13px;margin-top:4px">⚠️ ${h(a)}</div>`).join("")}</div>`;
    if (it.diasIncertos) html += `<div style="color:#64757d;font-size:12px;margin-top:4px">ℹ️ ${it.diasIncertos} dia(s) do balanço com clima estimado ou incompleto.</div>`;
    html += `</div>`;
  }
  html += `<div style="color:#64757d;font-size:12px">Legenda: vermelho irrigar · amarelo déficit chegando na lâmina mínima · verde ok · cinza sem dados. Chuva prevista não entra no balanço: só avisa.${linkApp ? ` <a href="${h(linkApp)}" style="color:#2e7d8c">Abrir o app</a>` : ""}</div></div>`;
  return html;
}

/**
 * Alerta curto para o celular (Telegram): só o que precisa de ação hoje. Negrito no estilo do
 * Telegram (*texto*). Sem nada para irrigar, uma linha só.
 */
export function montarAlerta(
  data: DataISO,
  itens: ItemRelatorio[],
  reservatorios: BalancoReservatorio[] = [],
  nomeFazenda = "",
  linkApp = "",
): string {
  const rs = resumoDoDia(itens);
  const l: string[] = [`💧 *Manejo ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}*`];
  const irrigar = itens.filter((it) => it.linha?.decisao === "IRRIGAR");
  if (irrigar.length) {
    l.push(`🚿 *IRRIGAR ${irrigar.length === 1 ? "1 pivô" : `${irrigar.length} pivôs`}* · ${n0(rs.aguaM3)} m³ · R$ ${n2(rs.custo)}`);
    for (const it of irrigar) {
      const x = it.linha!, r = x.recomendacao;
      l.push(`• *${it.pivo.nome}*: ${n1(x.deficit)} mm de déficit` + (r ? ` → percentímetro *${n0(r.percentimetroPct)}%*, volta ${horas(r.tempoVoltaH)}` + (r.ponta ? `, ligar às *${r.ponta.inicioSugerido}*` : "") : ""));
    }
  } else l.push(`✅ Nenhum pivô para irrigar hoje${rs.cont.atencao ? ` · 🟡 ${rs.cont.atencao} em atenção` : ""}`);
  const estresse = itens.filter((it) => it.linha && it.linha.afdMm > 0 && it.linha.deficit >= it.linha.afdMm);
  if (estresse.length) l.push(`⚠️ Em estresse (déficit ≥ AFD): ${estresse.map((it) => it.pivo.nome).join(", ")}`);
  if (rs.cont.sem) l.push(`⚫ ${rs.cont.sem} sem dados da estação`);
  for (const b of reservatorios) {
    if (b.semaforo === "ruim") l.push(`🏞 *${b.nome}*: ${b.alertas[0] ?? "água no limite"}`);
    else if (b.semaforo === "atencao" && b.diasAutonomia !== null) l.push(`🏞 ${b.nome}: água pra ${n1(b.diasAutonomia)} dias`);
  }
  if (linkApp) l.push(`App: ${linkApp}`);
  return l.join("\n");
}
