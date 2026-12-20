/** Data local no formato "YYYY-MM-DD". */
export type DataISO = string;

/** Data e hora locais da estação no formato "YYYY-MM-DDTHH:MM:SS" (sem fuso). */
export type DataHoraLocal = string;

/** Uma leitura da estação já normalizada para unidades do SI. */
export interface Leitura {
  quando: DataHoraLocal;
  /** Chuva acumulada do dia (mm). Zera à meia-noite. */
  chuvaAcumDia: number | null;
  tempC: number | null;
  urPct: number | null;
  /** Radiação solar instantânea (W/m²). */
  radWm2: number | null;
  ventoMs: number | null;
  /** Intervalo que a leitura representa (min). Ao vivo = 10; histórico pode ser 5 ou 30. */
  intervaloMin?: number;
  /** Origem: "ecowitt", "ecowitt-historico-30min", "planilha"... */
  fonte?: string;
  /** Tudo o mais que a estação mandou, "grupo.campo" → valor já em unidade SI (só na coleta ao vivo). */
  extras?: Record<string, number>;
}

/** Clima agregado de um dia (janela 18h de D−1 até 18h de D). */
export interface DiaClima {
  data: DataISO;
  tmax: number;
  tmin: number;
  tmed: number;
  ur: number;
  /** Vento médio medido na altura do anemômetro (m/s). */
  vento: number;
  /** Radiação solar global (MJ/m²/dia). */
  rad: number;
  /** Chuva na janela (mm). */
  chuva: number;
  /** Só informação: o que outra fonte (INMET, Open-Meteo) mediu de chuva num dia em que a estação não mediu. A chuva do balanço é sempre a da estação. */
  chuvaExterna?: { mm: number; fonte: string };
  /** ET₀ de fora (Open-Meteo) para o dia em que a estação não teve leituras suficientes (mm). */
  et0Externa?: number;
  /** Leituras na janela, em equivalentes de 10 min (144 = dia completo). */
  n: number;
  /** Horas com sol "forte" (radiação acima de 120 W/m²) medidas pela estação. */
  horasSol?: number;
  /** Campos que faltaram na janela e foram preenchidos com o dia válido mais próximo. */
  estimados?: string[];
}

export interface Estacao {
  /** Graus decimais, negativo no hemisfério sul. */
  latitude: number;
  /** Metros. */
  altitude: number;
  /** Altura do anemômetro (m). */
  alturaAnemometro: number;
}

export interface Estadio {
  nome: string;
  /** Fração do ciclo (DAS/ciclo) até a qual vale este estádio. */
  ateFracao: number;
  /** Kc do estádio (ou do começo dele, quando há `kcFim`). */
  kc: number;
  /** Se existir, o Kc anda em linha reta de `kc` até `kcFim` ao longo do estádio (curva FAO/Embrapa). */
  kcFim?: number;
}

export interface Cultura {
  nome: string;
  /** Duração do ciclo (dias). Conta a partir da emergência quando há `emergenciaDias`. */
  cicloDias: number;
  estadios: Estadio[];
  /** Dias da semeadura até a emergência. As tabelas que contam em DAE descontam isso do DAS. */
  emergenciaDias?: number;
  /** Kc = a·DAE² + b·DAE + c (equação ajustada em experimento). Os estádios ficam só como nome. */
  kcEquacao?: [number, number, number];
  /** Os Kc já foram medidos em plantio direto: a palhada não corta o primeiro estádio de novo. */
  kcJaComPalhada?: boolean;
  /** De onde vieram os números (boletim da Embrapa etc.). */
  fonte?: string;
  /** Ciclo original do catálogo, guardado quando o pivô encurta/estica o ciclo (`comCiclo`). */
  cicloPadraoDias?: number;
  /** Valores que a Embrapa sugere para solo/decisão; o app oferece ao escolher a cultura. */
  sugestao?: SugestaoCultura;
  /** Temperatura-base (°C) para soma térmica; com `grausDiaCiclo` no pivô, o estádio anda por graus-dia. */
  tBaseC?: number;
}

/** Sugestões por cultura para o cadastro do pivô (o agrônomo confirma). */
export interface SugestaoCultura {
  raizMaxCm: number;
  diasRaiz: number;
  fatorDeplecaoFixo?: number;
  tensaoIrrigarKpa?: number;
  /** Explicação curta mostrada no app. */
  porque: string;
}

export interface Solo {
  /** Capacidade de campo (% em volume). */
  cc: number;
  /** Ponto de murcha permanente (% em volume). */
  pmp: number;
  /** Profundidade da raiz no plantio (cm). */
  raizIniCm: number;
  /** Profundidade máxima da raiz (cm). */
  raizMaxCm: number;
  /** Dias do plantio até a raiz máxima. */
  diasRaiz: number;
  /** Fator de depleção fixo; `null` usa o fator variável pela ET₀ (Embrapa). */
  fatorDeplecaoFixo: number | null;
}

export interface Equipamento {
  raioM: number;
  anguloGraus: number;
  /** Vazão (m³/h). Pode faltar quando a placa dá a lâmina a 100% e o tempo da volta. */
  vazaoM3h?: number | null;
  /** Velocidade da última torre com percentímetro em 100% (m/min). Idem. */
  velocidadeUltimaTorreMMin?: number | null;
  /** Da placa do pivô: lâmina bruta aplicada com percentímetro em 100% (mm). Preenchida, vale sobre a conta por vazão. */
  lamina100Mm?: number | null;
  /** Da placa do pivô: tempo da volta completa a 100% (h). Preenchido, vale sobre a conta por velocidade. */
  tempoVolta100H?: number | null;
  percentimetroMinPct: number;
  eficienciaPct: number;
  potenciaKw: number;
  tarifaRsKwh: number;
  /** Tarifa no horário de ponta (R$/kWh). Vazio = tarifa única. */
  tarifaPontaRsKwh?: number | null;
  /** Volta mais longa que vale a pena programar (h). Déficit maior vira um plano de várias voltas. Vazio = 36 h. */
  voltaMaxH?: number | null;
}

export interface Pivo {
  nome: string;
  cultura: Cultura;
  plantio: DataISO;
  plantioDiretoPalhada: boolean;
  /** Umidade na zona radicular no início da simulação (%). */
  umidadeInicialPct: number;
  solo: Solo;
  /** Déficit a partir do qual a decisão é IRRIGAR (mm). */
  laminaMinimaMm: number;
  /** Data em que a umidade inicial vale e o balanço começa (padrão: plantio). */
  inicioBalanco?: DataISO;
  /** Tensão a partir da qual o tensiômetro indica irrigar (kPa, negativo). */
  tensaoIrrigarKpa: number;
  equipamento?: Equipamento;
  /** Graus-dia da cultivar até a maturação (da semente). Vazio = estádio por dias corridos. */
  grausDiaCiclo?: number | null;
}

export interface Irrigacao {
  data: DataISO;
  /** Lâmina líquida aplicada (mm). */
  mm: number;
}

export interface AjusteUmidade {
  data: DataISO;
  fonte?: string;
  /** Umidade medida na zona radicular (%). */
  umidadeRaizPct: number;
  /** Umidade medida na camada abaixo da raiz (%). */
  umidadeProfundaPct?: number;
  tensaoKpa?: number;
}

export type Decisao = "IRRIGAR" | "NÃO IRRIGAR" | "SEM DADOS";
