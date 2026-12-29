/**
 * Leitura do "Resumo de Operações" exportado pela Irricontrol (Excel) e conversão das voltas
 * do pivô em irrigações diárias para o balanço hídrico.
 *
 * O arquivo .xlsx é um zip; quem descompacta é quem chama (Utilities.unzip no Apps Script,
 * zlib nos testes). Aqui só se lê o XML das planilhas: a aba "Infos" diz fazenda, pivô e período,
 * e a aba "Consumo Irrigado" traz uma volta por linha (início, fim, ângulo inicial e final,
 * horas e lâmina aplicada onde o pivô passou).
 *
 * Regras:
 *  - a lâmina da Irricontrol vale só no pedaço do círculo percorrido; o balanço quer a média da
 *    área, então multiplica pela fração do círculo (ângulo percorrido ÷ ângulo total do pivô);
 *  - a volta entra no dia em que termina; se termina depois das 18h, entra no dia seguinte
 *    (janela do balanço: 18h às 18h);
 *  - o relatório não diz o sentido do giro: se o pivô fosse para a frente numa velocidade
 *    impossível (ex.: 300° em 3 h), ele andou de ré, e o que vale é o ângulo de ré; se nem de ré
 *    dá, a linha é um ajuste e é descartada;
 *  - lâmina líquida = bruta × eficiência do equipamento.
 */

export interface ArquivoZip {
  /** Caminho dentro do zip, ex.: "xl/worksheets/sheet3.xml". */
  nome: string;
  /** Conteúdo como texto (UTF-8). */
  texto: string;
}

export interface VoltaIrricontrol {
  /** Hora local "AAAA-MM-DDTHH:MM:SS". */
  inicio: string;
  fim: string;
  anguloIni: number;
  anguloFim: number;
  horas: number;
  /** Lâmina (mm) aplicada onde o pivô passou. */
  laminaMm: number;
}

export interface ResumoIrricontrol {
  fazenda: string;
  pivo: string;
  /** Período do relatório, como está no arquivo (texto). */
  periodo: string;
  voltas: VoltaIrricontrol[];
}

export interface IrrigacaoDoDia {
  /** "AAAA-MM-DD". */
  data: string;
  /** Lâmina bruta média na área (mm). */
  brutaMm: number;
  /** Lâmina líquida (mm), já com a eficiência. */
  liquidaMm: number;
  voltas: number;
  horas: number;
  /** Graus percorridos no dia, somando as voltas. */
  grausPercorridos: number;
}

/** Velocidade máxima plausível do pivô (°/h) quando o cadastro não tem o tempo da volta a 100%. */
export const VELOCIDADE_MAX_PADRAO_GRAUS_H = 60;
/** Folga sobre a velocidade a 100% (paradas curtas, arredondamentos do relatório). */
const FOLGA_VELOCIDADE = 1.25;
/** Hora local a partir da qual a volta já conta para o dia seguinte (janela do balanço). */
export const HORA_VIRADA_DIA = 18;

const NOME_ABA_VOLTAS = "consumo irrigado";
const NOME_ABA_INFOS = "infos";

function decodificarXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function atributo(tag: string, nome: string): string {
  const m = new RegExp(`\\s${nome}="([^"]*)"`).exec(tag);
  return m ? decodificarXml(m[1]!) : "";
}

/** Letras da célula ("AB12" → coluna 28, base 1). */
function colunaDaRef(ref: string): number {
  let c = 0;
  for (const ch of ref.replace(/\d+$/, "").toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return c;
}

/** Texto de cada planilha pelo nome da aba (workbook.xml + rels → caminho do XML). */
export function abasDoXlsx(arquivos: ArquivoZip[]): Map<string, string> {
  const por = new Map(arquivos.map((a) => [a.nome.replace(/^\//, ""), a.texto]));
  const workbook = por.get("xl/workbook.xml");
  const rels = por.get("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new Error("Arquivo não é uma planilha Excel (.xlsx).");
  const alvoPorRel = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const alvo = atributo(m[0], "Target");
    alvoPorRel.set(atributo(m[0], "Id"), alvo.replace(/^\//, "").replace(/^(?!xl\/)/, "xl/"));
  }
  const out = new Map<string, string>();
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const nome = atributo(m[0], "name");
    const rid = atributo(m[0], "r:id") || atributo(m[0], "id");
    const caminho = alvoPorRel.get(rid);
    const texto = caminho ? por.get(caminho) : undefined;
    if (texto) out.set(nome.trim().toLowerCase(), texto);
  }
  return out;
}

/** Strings compartilhadas (quando o gerador usa sharedStrings em vez de inlineStr). */
function stringsCompartilhadas(arquivos: ArquivoZip[]): string[] {
  const ss = arquivos.find((a) => a.nome.replace(/^\//, "") === "xl/sharedStrings.xml");
  if (!ss) return [];
  return Array.from(ss.texto.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) =>
    Array.from(m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((t) => decodificarXml(t[1]!)).join(""));
}

/** Linhas da planilha como matriz (células vazias = ""). Números viram number, texto vira string. */
export function linhasDaPlanilha(xml: string, compartilhadas: string[] = []): (string | number)[][] {
  const linhas: (string | number)[][] = [];
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const linha: (string | number)[] = [];
    for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c${c[1]}>`;
      const col = colunaDaRef(atributo(tag, "r"));
      const tipo = atributo(tag, "t");
      const corpo = c[2] ?? "";
      let valor: string | number = "";
      if (tipo === "inlineStr") {
        valor = Array.from(corpo.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((t) => decodificarXml(t[1]!)).join("");
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(corpo);
        if (v) {
          if (tipo === "s") valor = compartilhadas[Number(v[1])] ?? "";
          else if (tipo === "str" || tipo === "e") valor = decodificarXml(v[1]!);
          else if (tipo === "b") valor = v[1] === "1" ? "VERDADEIRO" : "FALSO";
          else valor = Number(v[1]);
        }
      }
      if (col > 0) {
        while (linha.length < col - 1) linha.push("");
        linha[col - 1] = valor;
      }
    }
    linhas.push(linha);
  }
  return linhas;
}

/** "10/10/2026, 21:30:37" → "2026-10-10T21:30:37". Aceita também sem segundos. */
export function dataHoraIrricontrol(texto: string): string | null {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(texto));
  if (!m) return null;
  const p = (x: string) => x.padStart(2, "0");
  return `${m[3]}-${p(m[2]!)}-${p(m[1]!)}T${p(m[4]!)}:${m[5]}:${m[6] ?? "00"}`;
}

const numeroCelula = (v: string | number): number | null => {
  if (typeof v === "number") return isFinite(v) ? v : null;
  const n = Number(String(v).replace(",", "."));
  return v !== "" && isFinite(n) ? n : null;
};

/** Lê fazenda, pivô, período e as voltas do Excel da Irricontrol já descompactado. */
export function lerResumoIrricontrol(arquivos: ArquivoZip[]): ResumoIrricontrol {
  const abas = abasDoXlsx(arquivos);
  const comp = stringsCompartilhadas(arquivos);
  const xmlVoltas = abas.get(NOME_ABA_VOLTAS);
  if (!xmlVoltas) throw new Error('A planilha não tem a aba "Consumo Irrigado" do Resumo de Operações da Irricontrol.');
  const infos = abas.has(NOME_ABA_INFOS) ? linhasDaPlanilha(abas.get(NOME_ABA_INFOS)!, comp) : [];
  const cabInfos = infos[0] ?? [];
  const texto = (v: string | number | undefined) => String(v ?? "").trim();

  const linhas = linhasDaPlanilha(xmlVoltas, comp);
  const cab = (linhas[0] ?? []).map((x) => texto(x).toLowerCase().replace(/\s+/g, " "));
  const col = (prefixo: string) => cab.findIndex((h) => h.indexOf(prefixo) === 0);
  const cIni = col("início") >= 0 ? col("início") : col("inicio");
  const cFim = col("fim"), cA0 = col("ângulo inicial"), cA1 = col("ângulo final"), cH = col("total"), cL = col("lâmina");
  if ([cIni, cFim, cA0, cA1, cH, cL].some((c) => c < 0)) throw new Error('A aba "Consumo Irrigado" não tem as colunas esperadas (Início, Fim, Ângulo inicial, Ângulo final, Total, Lâmina).');

  const voltas: VoltaIrricontrol[] = [];
  for (const l of linhas.slice(1)) {
    const inicio = dataHoraIrricontrol(texto(l[cIni])), fim = dataHoraIrricontrol(texto(l[cFim]));
    const a0 = numeroCelula(l[cA0] ?? ""), a1 = numeroCelula(l[cA1] ?? ""), h = numeroCelula(l[cH] ?? ""), lam = numeroCelula(l[cL] ?? "");
    if (!inicio || !fim || a0 === null || a1 === null || h === null || lam === null) continue;
    voltas.push({ inicio, fim, anguloIni: a0, anguloFim: a1, horas: h, laminaMm: lam });
  }
  voltas.sort((a, b) => (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0));
  return { fazenda: texto(cabInfos[0]), pivo: texto(cabInfos[1]), periodo: texto(cabInfos[3]), voltas };
}

/** Graus percorridos no sentido de avanço (0 a 360). */
export function grausPercorridos(v: Pick<VoltaIrricontrol, "anguloIni" | "anguloFim">): number {
  return (((v.anguloFim - v.anguloIni) % 360) + 360) % 360;
}

/**
 * Graus que o pivô de fato percorreu na volta, ou null se a linha é um ajuste sem irrigação.
 * Para a frente quando a velocidade cabe no limite; senão de ré (360° − avanço), se couber.
 */
export function grausDaVolta(v: VoltaIrricontrol, velocidadeMaxGrausH = VELOCIDADE_MAX_PADRAO_GRAUS_H): number | null {
  if (v.horas <= 0) return null;
  const frente = grausPercorridos(v);
  if (frente / v.horas <= velocidadeMaxGrausH) return frente;
  const re = 360 - frente;
  return re / v.horas <= velocidadeMaxGrausH ? re : null;
}

/** Dia do balanço em que a volta entra ("AAAA-MM-DD"). */
export function diaDaVolta(fim: string): string {
  const d = new Date(`${fim.slice(0, 10)}T00:00:00Z`);
  if (Number(fim.slice(11, 13)) >= HORA_VIRADA_DIA) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export interface OpcoesVoltas {
  /** Eficiência do equipamento (%). Vazio = 100. */
  eficienciaPct?: number | null;
  /** Ângulo total do pivô (°); vazio ou ≥ 360 = círculo inteiro. */
  anguloPivoGraus?: number | null;
  /** Tempo da volta completa a 100% (h), do cadastro: define a velocidade máxima plausível. */
  tempoVolta100H?: number | null;
}

/** Soma as voltas por dia do balanço e converte em lâmina média na área (bruta e líquida). */
export function irrigacoesPorDia(voltas: VoltaIrricontrol[], opcoes: OpcoesVoltas = {}): IrrigacaoDoDia[] {
  const ef = opcoes.eficienciaPct && opcoes.eficienciaPct > 0 ? Math.min(100, opcoes.eficienciaPct) / 100 : 1;
  const total = opcoes.anguloPivoGraus && opcoes.anguloPivoGraus > 0 && opcoes.anguloPivoGraus < 360 ? opcoes.anguloPivoGraus : 360;
  const vMax = opcoes.tempoVolta100H && opcoes.tempoVolta100H > 0 ? (360 / opcoes.tempoVolta100H) * FOLGA_VELOCIDADE : VELOCIDADE_MAX_PADRAO_GRAUS_H;
  const dias = new Map<string, IrrigacaoDoDia>();
  for (const v of voltas) {
    if (v.laminaMm <= 0) continue;
    const percorridos = grausDaVolta(v, vMax);
    if (percorridos === null) continue;
    const graus = Math.min(percorridos, total);
    if (graus <= 0) continue;
    const dia = diaDaVolta(v.fim);
    const d = dias.get(dia) ?? { data: dia, brutaMm: 0, liquidaMm: 0, voltas: 0, horas: 0, grausPercorridos: 0 };
    d.brutaMm += v.laminaMm * (graus / total);
    d.voltas += 1;
    d.horas += v.horas;
    d.grausPercorridos += graus;
    dias.set(dia, d);
  }
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return Array.from(dias.values())
    .map((d) => ({ ...d, brutaMm: r1(d.brutaMm), liquidaMm: r1(d.brutaMm * ef), horas: r1(d.horas), grausPercorridos: Math.round(d.grausPercorridos) }))
    .filter((d) => d.liquidaMm >= 0.1)
    .sort((a, b) => (a.data < b.data ? -1 : 1));
}

/** "Pivô 120", "PIVO 120", "pivo-120", "P120" → "120": casa o nome da Irricontrol com o da aba PIVOS. */
export function chavePivoIrricontrol(nome: string): string {
  const s = String(nome ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return s.replace(/piv[oô]s?|^p(?=\s*\d)/g, "").replace(/[^a-z0-9]+/g, "");
}

/** Id do lançamento importado: um por pivô e dia; reimportar regrava a mesma linha. */
export function idIrrigacaoIrricontrol(pivo: string, data: string): string {
  return `irc-${chavePivoIrricontrol(pivo) || "pivo"}-${data.replace(/-/g, "")}`.slice(0, 40);
}
