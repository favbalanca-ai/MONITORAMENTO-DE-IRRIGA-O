/**
 * GERADO AUTOMATICAMENTE por scripts/gerar_apps_script.ts — NÃO EDITE AQUI.
 * Para mudar o cálculo, altere o TypeScript em src/, rode os testes e gere de novo.
 */
var Motor = (function () {
  "use strict";
  // ---- src/motor/unidades.ts ----
  /**
   * Normalização das unidades na entrada. Toda leitura da Ecowitt traz `.value` e `.unit`;
   * a conversão olha o `.unit` em vez de supor a unidade (a planilha já recebeu °F e W/m² misturados).
   */
  /** Converte um valor que pode vir como texto ("75.9", "75,9") para número; inválido vira `null`. */
  function numero(v) {
      if (typeof v === "number")
          return Number.isFinite(v) ? v : null;
      if (typeof v === "string" && v.trim() !== "") {
          const n = Number(v.trim().replace(",", "."));
          return Number.isFinite(n) ? n : null;
      }
      return null;
  }
  const unidade = (u) => (u ?? "").trim().toLowerCase().replace(/[º˚]/g, "°");
  class UnidadeDesconhecida extends Error {
      constructor(grandeza, u) {
          super(`Unidade de ${grandeza} desconhecida: "${u}"`);
      }
  }
  function paraCelsius(v, u) {
      const x = unidade(u);
      if (x === "℃" || x === "°c" || x === "c")
          return v;
      if (x === "℉" || x === "°f" || x === "f")
          return ((v - 32) * 5) / 9;
      throw new UnidadeDesconhecida("temperatura", u);
  }
  function paraMm(v, u) {
      const x = unidade(u);
      if (x === "mm")
          return v;
      if (x === "in" || x === "inch" || x === "inches")
          return v * 25.4;
      throw new UnidadeDesconhecida("chuva", u);
  }
  function paraMs(v, u) {
      const x = unidade(u);
      if (x === "m/s")
          return v;
      if (x === "mph")
          return v * 0.44704;
      if (x === "km/h" || x === "kmh")
          return v / 3.6;
      if (x === "knots" || x === "kn" || x === "knot")
          return v * 0.514444;
      if (x === "ft/s")
          return v * 0.3048;
      throw new UnidadeDesconhecida("vento", u);
  }
  function paraWm2(v, u) {
      const x = unidade(u).replace("²", "2");
      if (x === "w/m2")
          return v;
      if (x === "lux")
          return v / 126.7; // aproximação usual para luz solar
      throw new UnidadeDesconhecida("radiação", u);
  }
  /**
   * Converte para SI pelo texto da unidade, sem saber a grandeza (para os extras da estação).
   * Unidade desconhecida ou vazia: devolve o valor como veio.
   */
  function paraSI(v, u) {
      const x = unidade(u);
      if (x === "℉" || x === "°f" || x === "f")
          return { valor: ((v - 32) * 5) / 9, unidade: "°C" };
      if (x === "℃" || x === "°c" || x === "c")
          return { valor: v, unidade: "°C" };
      if (x === "in/hr" || x === "in/h")
          return { valor: v * 25.4, unidade: "mm/h" };
      if (x === "in" || x === "inch" || x === "inches")
          return { valor: v * 25.4, unidade: "mm" };
      if (x === "mph")
          return { valor: v * 0.44704, unidade: "m/s" };
      if (x === "km/h" || x === "kmh")
          return { valor: v / 3.6, unidade: "m/s" };
      if (x === "knots" || x === "kn" || x === "knot")
          return { valor: v * 0.514444, unidade: "m/s" };
      if (x === "ft/s")
          return { valor: v * 0.3048, unidade: "m/s" };
      if (x === "inhg")
          return { valor: v * 33.8639, unidade: "hPa" };
      if (x === "mmhg")
          return { valor: v * 1.33322, unidade: "hPa" };
      if (x === "lux")
          return { valor: v / 126.7, unidade: "W/m²" };
      if (x === "mi" || x === "mile" || x === "miles")
          return { valor: v * 1.609344, unidade: "km" };
      if (x === "ft" || x === "feet")
          return { valor: v * 0.3048, unidade: "m" };
      return { valor: v, unidade: u ?? "" };
  }
  /** Leitura média em W/m² → MJ/m²/dia. */
  const wm2ParaMJDia = (wm2) => (wm2 * 86400) / 1e6;
  // ---- src/motor/agregacao.ts ----
  /** Hora local que fecha a janela do dia. */
  const HORA_FECHAMENTO = "18:00:00";
  function diaAnterior(data) {
      return somarDias(data, -1);
  }
  /** Data ISO deslocada `n` dias (negativo = para trás). */
  function somarDias(data, n) {
      const t = Date.parse(data + "T00:00:00Z") + n * 86400000;
      return new Date(t).toISOString().slice(0, 10);
  }
  const media = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const valores = (ls, k) => ls.map((l) => l[k]).filter((v) => v !== null && Number.isFinite(v));
  /**
   * Agrega as leituras da janela do dia D: de 18:00 de D−1 até 18:00 de D.
   *
   * Chuva: a Ecowitt manda o acumulado do dia, que zera à meia-noite. Então a chuva da janela é
   * (máx − mín entre 18h e 0h de D−1) + máx entre 0h e 18h de D.
   *
   * Radiação: média das leituras (W/m²) convertida para o dia todo — nunca a soma, porque o
   * número de leituras varia (repetidas ou faltando).
   *
   * `n` conta leituras em equivalentes de 10 min, para que um dia recuperado do histórico de 30 min
   * (48 leituras) valha o mesmo que um dia ao vivo (144).
   *
   * Devolve `null` se não houver nenhuma leitura com temperatura na janela.
   */
  function agregarDia(leituras, data) {
      const ini = `${diaAnterior(data)}T${HORA_FECHAMENTO}`;
      const meiaNoite = `${data}T00:00:00`;
      const fim = `${data}T${HORA_FECHAMENTO}`;
      const janela = leituras.filter((l) => l.quando >= ini && l.quando < fim);
      const temps = valores(janela, "tempC");
      if (temps.length === 0)
          return null;
      const noite = valores(janela.filter((l) => l.quando < meiaNoite), "chuvaAcumDia");
      const dia = valores(janela.filter((l) => l.quando >= meiaNoite), "chuvaAcumDia");
      const chuvaNoite = noite.length ? Math.max(...noite) - Math.min(...noite) : 0;
      const chuvaDia = dia.length ? Math.max(...dia) : 0;
      const urs = valores(janela, "urPct");
      const ventos = valores(janela, "ventoMs");
      const rads = valores(janela, "radWm2");
      return {
          data,
          tmax: Math.max(...temps),
          tmin: Math.min(...temps),
          tmed: media(temps),
          ur: urs.length ? media(urs) : NaN,
          vento: ventos.length ? media(ventos) : NaN,
          rad: rads.length ? wm2ParaMJDia(media(rads)) : NaN,
          chuva: chuvaNoite + chuvaDia,
          n: fatiasCobertas(janela, ini, fim),
          horasSol: horasDeSol(janela),
      };
  }
  /** Radiação a partir da qual a leitura conta como "sol" (W/m²) — o limiar clássico de insolação do heliógrafo. */
  const RAD_SOL_WM2 = 120;
  /** Horas de sol efetivo: leituras com radiação acima do limiar, cada uma valendo o seu intervalo. */
  function horasDeSol(janela) {
      let min = 0;
      for (const l of janela)
          if (l.radWm2 !== null && l.radWm2 > RAD_SOL_WM2)
              min += l.intervaloMin ?? 10;
      return Math.round((min / 60) * 10) / 10;
  }
  /**
   * Quanto da janela tem leitura, em equivalentes de 10 min (máximo 144). Cada leitura "vale" o tempo do seu
   * intervalo a partir dela (10 min ao vivo, 30 min no histórico), cortado no fim da janela; o que se sobrepõe
   * conta uma vez só. Assim a coleta ao vivo às 08:32 e a recuperação do histórico às 08:30, ou duas leituras
   * segundos uma da outra, não somam — antes `n` passava de 144. As médias continuam usando todas as leituras
   * (repetidas têm o mesmo valor; é o que a planilha original fazia).
   */
  function fatiasCobertas(janela, ini, fim) {
      const tFim = Date.parse(fim + "Z");
      const tramos = janela
          .map((l) => { const a = Date.parse(l.quando + "Z"); return [a, Math.min(tFim, a + (l.intervaloMin ?? 10) * 60000)]; })
          .sort((a, b) => a[0] - b[0]);
      let coberto = 0, ate = Date.parse(ini + "Z");
      for (const [a, b] of tramos) {
          if (b <= ate)
              continue;
          coberto += b - Math.max(a, ate);
          ate = b;
      }
      return Math.min(144, Math.ceil(coberto / 600000 - 1e-9));
  }
  // ---- src/motor/completar.ts ----
  const CAMPOS = ["tmax", "tmin", "tmed", "ur", "vento", "rad"];
  function proximoDia(data) {
      return new Date(Date.parse(data + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
  }
  function datasEntre(ini, fim) {
      const r = [];
      for (let d = ini; d <= fim; d = proximoDia(d))
          r.push(d);
      return r;
  }
  /**
   * Clima de todos os dias de `ini` a `fim`, sem buracos (o balanço precisa de dias seguidos).
   *
   * Dia sem leitura nenhuma, ou com algum sensor sem dado, recebe o valor do dia válido anterior
   * mais próximo (ou do seguinte, se não houver anterior) e fica marcado em `estimados`.
   * Chuva nunca é estimada: sem leitura, conta 0. A decisão desses dias já sai "SEM DADOS" pelo `n`.
   * Devolve [] se não houver nenhum dia com dado no período.
   */
  function climaCompleto(leituras, ini, fim) {
      const ordenadas = [...leituras].sort((a, b) => (a.quando < b.quando ? -1 : 1));
      const brutos = datasEntre(ini, fim).map((data) => {
          const de = `${diaAnterior(data)}T18:00:00`;
          const ate = `${data}T18:00:00`;
          const janela = ordenadas.filter((l) => l.quando >= de && l.quando < ate);
          return { data, dia: agregarDia(janela, data) };
      });
      const valido = (d, c) => d !== null && Number.isFinite(d[c]);
      if (!brutos.some((b) => CAMPOS.every((c) => valido(b.dia, c))))
          return [];
      return brutos.map(({ data, dia }, i) => {
          const r = dia ? { ...dia } : { data, tmax: NaN, tmin: NaN, tmed: NaN, ur: NaN, vento: NaN, rad: NaN, chuva: 0, n: 0 };
          const estimados = [];
          for (const c of CAMPOS) {
              if (Number.isFinite(r[c]))
                  continue;
              const fonte = brutos.slice(0, i).reverse().find((b) => valido(b.dia, c)) ?? brutos.slice(i + 1).find((b) => valido(b.dia, c));
              if (!fonte?.dia)
                  continue; // impossível: há ao menos um dia completo
              r[c] = fonte.dia[c];
              estimados.push(c);
          }
          if (!Number.isFinite(r.chuva))
              r.chuva = 0;
          if (estimados.length)
              r.estimados = estimados;
          return r;
      });
  }
  // ---- src/motor/et0.ts ----
  /** Pressão de vapor de saturação (kPa) — FAO-56 eq. 11. */
  const eSat = (t) => 0.6108 * Math.exp((17.27 * t) / (t + 237.3));
  /** Dia do ano (1–366) de uma data "YYYY-MM-DD". */
  function diaDoAno(data) {
      const [a, m, d] = data.split("-").map(Number);
      return (Date.UTC(a, m - 1, d) - Date.UTC(a, 0, 0)) / 86400000;
  }
  /** Radiação extraterrestre diária Ra (MJ/m²/dia) — FAO-56 eq. 21. */
  function radiacaoExtraterrestre(latitude, data) {
      const j = diaDoAno(data);
      const phi = (latitude * Math.PI) / 180;
      const dr = 1 + 0.033 * Math.cos((2 * Math.PI * j) / 365);
      const delta = 0.409 * Math.sin((2 * Math.PI * j) / 365 - 1.39);
      const ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(delta))));
      return (((24 * 60) / Math.PI) *
          0.082 *
          dr *
          (ws * Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.sin(ws)));
  }
  /** Fotoperíodo: horas entre o nascer e o pôr do sol pela latitude e data — FAO-56 eq. 34 (N = 24/π · ωs). */
  function fotoperiodoH(latitude, data) {
      const j = diaDoAno(data);
      const phi = (latitude * Math.PI) / 180;
      const delta = 0.409 * Math.sin((2 * Math.PI * j) / 365 - 1.39);
      const ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(delta))));
      return (24 / Math.PI) * ws;
  }
  /** Converte o vento medido na altura h para 2 m — FAO-56 eq. 47. */
  const ventoA2m = (u, h) => h === 2 ? u : (u * 4.87) / Math.log(67.8 * h - 5.42);
  /** ET₀ Penman-Monteith FAO-56 (mm/dia), com G = 0. */
  function et0PenmanMonteith(dia, est) {
      const z = est.altitude;
      const P = 101.3 * Math.pow((293 - 0.0065 * z) / 293, 5.26);
      const gamma = 0.000665 * P;
      const es = (eSat(dia.tmax) + eSat(dia.tmin)) / 2;
      const ea = (dia.ur / 100) * es;
      const delta = (4098 * eSat(dia.tmed)) / Math.pow(dia.tmed + 237.3, 2);
      const u2 = ventoA2m(dia.vento, est.alturaAnemometro);
      const Ra = radiacaoExtraterrestre(est.latitude, dia.data);
      const Rso = (0.75 + 2e-5 * z) * Ra;
      const razao = Math.min(1, Math.max(0.3, dia.rad / Rso));
      const Rns = 0.77 * dia.rad;
      const Rnl = ((4.903e-9 * (Math.pow(dia.tmax + 273.16, 4) + Math.pow(dia.tmin + 273.16, 4))) / 2) *
          (0.34 - 0.14 * Math.sqrt(ea)) *
          (1.35 * razao - 0.35);
      const Rn = Rns - Rnl;
      const et0 = (0.408 * delta * Rn + ((gamma * 900) / (dia.tmed + 273)) * u2 * (es - ea)) /
          (delta + gamma * (1 + 0.34 * u2));
      return Math.max(0, et0);
  }
  /** ET₀ Hargreaves-Samani (mm/dia) — usada só como conferência. */
  function et0Hargreaves(dia, est) {
      const Ra = radiacaoExtraterrestre(est.latitude, dia.data);
      return 0.0023 * 0.408 * Ra * (dia.tmed + 17.8) * Math.sqrt(Math.max(0, dia.tmax - dia.tmin));
  }
  /** Divergência relativa acima da qual a ET₀ PM é sinalizada frente à Hargreaves. */
  const LIMITE_DIVERGENCIA_HS = 0.35;
  function divergenciaHargreaves(pm, hs) {
      return hs > 0 ? Math.abs(pm - hs) / hs : 0;
  }
  // ---- src/motor/cultura.ts ----
  /**
   * Soja, ciclo de 120 dias. Mesmos Kc da aba KC da planilha.
   * Valores de referência — o agrônomo precisa validar.
   */
  const SOJA = {
      nome: "Soja",
      cicloDias: 120,
      estadios: [
          { nome: "V1", ateFracao: 0.17, kc: 0.45 },
          { nome: "V3", ateFracao: 0.3, kc: 0.75 },
          { nome: "R1", ateFracao: 0.46, kc: 1.05 },
          { nome: "R3", ateFracao: 0.63, kc: 1.15 },
          { nome: "R5", ateFracao: 0.83, kc: 1.2 },
          { nome: "R7", ateFracao: 1.0, kc: 0.9 },
      ],
      fonte: "Aba KC da planilha original da fazenda.",
      sugestao: { raizMaxCm: 50, diasRaiz: 55, tensaoIrrigarKpa: -70, porque: "Raiz de 50 cm aos 55 dias e tensão de −70 kPa, como no exemplo da fazenda." },
      tBaseC: 10,
  };
  /**
   * Soja precoce (cultivares de grupo de maturação 5.x–6.x, ~100 dias no Cerrado). Mesmos degraus de Kc da
   * soja, nas mesmas frações do ciclo: V1 até ~17 d, V3 ~30 d, R1 ~46 d, R3 ~63 d, R5 ~83 d, R7 100 d.
   * Raiz máxima mais cedo (45 cm aos 45 dias). Valores de referência — o agrônomo precisa validar.
   */
  const SOJA_PRECOCE = {
      ...SOJA,
      nome: "Soja precoce",
      cicloDias: 100,
      fonte: "Kc da aba KC da planilha original; ciclo de 100 dias das cultivares precoces (Embrapa Soja, Tecnologias de Produção de Soja).",
      sugestao: { raizMaxCm: 45, diasRaiz: 45, tensaoIrrigarKpa: -70, porque: "Ciclo curto: a raiz chega a 45 cm por volta dos 45 dias; tensão de −70 kPa como na soja." },
  };
  /** Monta estádios a partir de "até o dia N" (as tabelas da Embrapa vêm em dias). */
  function porDias(ciclo, linhas) {
      return linhas.map(([nome, ateDia, kc, kcFim]) => ({ nome, ateFracao: ateDia / ciclo, kc, ...(kcFim === undefined ? {} : { kcFim }) }));
  }
  /**
   * Milho grão, ciclo de 120 dias. Curva de 4 fases da Embrapa Milho e Sorgo (planilha de manejo e
   * Comunicado Técnico 47): fases de 17%, 28%, 33% e 22% do ciclo; Kc 0,50 na fase inicial, sobe em
   * linha reta até 1,20 no florescimento/enchimento e desce até 0,60 na maturação (FAO-56, adotado pela Embrapa).
   */
  const MILHO = {
      nome: "Milho",
      cicloDias: 120,
      estadios: [
          { nome: "Inicial", ateFracao: 0.17, kc: 0.5 },
          { nome: "Vegetativo", ateFracao: 0.45, kc: 0.5, kcFim: 1.2 },
          { nome: "Florescimento/enchimento", ateFracao: 0.78, kc: 1.2 },
          { nome: "Maturação", ateFracao: 1.0, kc: 1.2, kcFim: 0.6 },
      ],
      fonte: "Embrapa Milho e Sorgo — Comunicado Técnico 47 (2002) e Circular Técnica 10 / planilha de manejo de irrigação; Kc final FAO-56.",
      sugestao: { raizMaxCm: 40, diasRaiz: 54, tensaoIrrigarKpa: -60, porque: "Embrapa Milho e Sorgo usa 40 cm de raiz efetiva, atingida no fim da fase vegetativo." },
      tBaseC: 10,
  };
  /**
   * Sorgo granífero, ciclo de 120 dias. Fases de 24, 42, 30 e 24 dias (Embrapa, Comunicado Técnico 254,
   * 2021); Kc 0,50 → 1,10 → 0,55 (FAO-56, faixa 1,00–1,15 citada pela Embrapa).
   */
  const SORGO = {
      nome: "Sorgo",
      cicloDias: 120,
      estadios: porDias(120, [
          ["Inicial", 24, 0.5],
          ["Vegetativo", 66, 0.5, 1.1],
          ["Florescimento/enchimento", 96, 1.1],
          ["Maturação", 120, 1.1, 0.55],
      ]),
      fonte: "Embrapa Milho e Sorgo — Comunicado Técnico 254 (2021), planilha para obtenção do coeficiente de cultura; Kc FAO-56.",
      sugestao: { raizMaxCm: 40, diasRaiz: 66, tensaoIrrigarKpa: -60, porque: "Mesma raiz efetiva do milho (40 cm), atingida no fim da fase vegetativa." },
      tBaseC: 10,
  };
  /**
   * Feijão comum, sistema convencional. Tabela de Kc por dias após a emergência (DAE) da Agência de
   * Informação Embrapa (Embrapa Arroz e Feijão, manejo de irrigação). Ciclo de 94 DAE.
   */
  const FEIJAO = {
      nome: "Feijão",
      cicloDias: 94,
      emergenciaDias: 7,
      estadios: porDias(94, [
          ["Emergência (0–14 DAE)", 14, 0.49],
          ["Vegetativo (15–24 DAE)", 24, 0.69],
          ["Vegetativo (25–34 DAE)", 34, 0.77],
          ["Pré-floração (35–44 DAE)", 44, 0.9],
          ["Floração (45–54 DAE)", 54, 1.06],
          ["Vagens (55–64 DAE)", 64, 0.89],
          ["Enchimento (65–74 DAE)", 74, 0.74],
          ["Maturação (75–84 DAE)", 84, 0.48],
          ["Maturação (85–94 DAE)", 94, 0.27],
      ]),
      fonte: "Embrapa Arroz e Feijão — Agência de Informação Embrapa, Feijão: manejo de irrigação (Kc por DAE, sistema convencional).",
      sugestao: { raizMaxCm: 30, diasRaiz: 45, tensaoIrrigarKpa: -35, porque: "Embrapa: tensiômetro a 15 cm, irrigar entre 30 e 40 kPa; raiz efetiva rasa (~30 cm)." },
      tBaseC: 3,
  };
  /**
   * Feijão em plantio direto (medido na cv. Aporé): germinação até início da floração 35 dias (Kc 0,69),
   * floração 25 dias (1,28), formação de vagens até maturação 20 dias (1,04). Já medido sobre palhada.
   */
  const FEIJAO_PD = {
      nome: "Feijão plantio direto",
      cicloDias: 80,
      emergenciaDias: 7,
      kcJaComPalhada: true,
      estadios: porDias(80, [
          ["Vegetativo", 35, 0.69],
          ["Floração", 60, 1.28],
          ["Vagens/maturação", 80, 1.04],
      ]),
      fonte: "Embrapa Arroz e Feijão — Agência de Informação Embrapa, Feijão: manejo de irrigação (plantio direto, cv. Aporé).",
      sugestao: { raizMaxCm: 30, diasRaiz: 42, tensaoIrrigarKpa: -35, porque: "Embrapa: tensiômetro a 15 cm, irrigar entre 30 e 40 kPa; raiz efetiva rasa (~30 cm)." },
      tBaseC: 3,
  };
  /**
   * Trigo irrigado no Cerrado (BRS 394, Embrapa Cerrados): Kc = −0,000268·DAE² + 0,032979·DAE + 0,392945.
   * Médias por fase no trabalho: 0,57 / 0,97 / 1,28 / 1,39 / 1,08. Ciclo de ~115 DAE.
   * Atenção: o Kc foi ajustado com a ET₀ de Hargreaves-Samani.
   */
  const TRIGO = {
      nome: "Trigo",
      cicloDias: 115,
      emergenciaDias: 5,
      kcEquacao: [-0.000268, 0.032979, 0.392945],
      estadios: [
          { nome: "Estabelecimento", ateFracao: 0.2, kc: 0.57 },
          { nome: "Perfilhamento", ateFracao: 0.4, kc: 0.97 },
          { nome: "Alongamento/emborrachamento", ateFracao: 0.6, kc: 1.28 },
          { nome: "Espigamento/floração", ateFracao: 0.8, kc: 1.39 },
          { nome: "Enchimento/maturação", ateFracao: 1.0, kc: 1.08 },
      ],
      fonte: "Embrapa Cerrados — Coeficientes de cultura do trigo BRS 394 irrigado no Cerrado (2024).",
      sugestao: { raizMaxCm: 40, diasRaiz: 50, fatorDeplecaoFixo: 0.4, tensaoIrrigarKpa: -50, porque: "Embrapa Cerrados: raiz de 40 cm e irrigar quando 40% da CAD foi consumida (fator fixo 0,4)." },
      tBaseC: 0,
  };
  /**
   * Algodão herbáceo: Kc = −0,00006·DAE² + 0,009·DAE + 0,632 (Embrapa Algodão, BRS 200 Marrom).
   * Pico de ~0,97 aos 75 DAE. Ciclo de 150 DAE. Dados do Nordeste: conferir para o Cerrado.
   */
  const ALGODAO = {
      nome: "Algodão",
      cicloDias: 150,
      emergenciaDias: 5,
      kcEquacao: [-0.00006, 0.009, 0.632],
      estadios: [
          { nome: "Inicial", ateFracao: 0.2, kc: 0.7 },
          { nome: "Botão floral", ateFracao: 0.4, kc: 0.9 },
          { nome: "Floração", ateFracao: 0.7, kc: 0.97 },
          { nome: "Capulhos", ateFracao: 1.0, kc: 0.8 },
      ],
      fonte: "Embrapa Algodão — Coeficientes de cultivo do algodoeiro herbáceo (2009).",
      sugestao: { raizMaxCm: 60, diasRaiz: 75, tensaoIrrigarKpa: -60, porque: "Raiz profunda (~60 cm) atingida na floração; conferir para o Cerrado." },
      tBaseC: 15,
  };
  /** Dias após a semeadura. */
  function das(data, plantio) {
      return Math.round((Date.parse(data + "T00:00:00Z") - Date.parse(plantio + "T00:00:00Z")) / 86400000);
  }
  /**
   * Mesma cultura com outro ciclo (a cultivar que a fazenda plantou). As frações dos estádios se mantêm;
   * uma equação por DAE é esticada/encolhida na mesma proporção. Ciclo vazio/igual devolve a própria cultura.
   */
  function comCiclo(cultura, cicloDias) {
      const padrao = cultura.cicloPadraoDias ?? cultura.cicloDias;
      if (!cicloDias || cicloDias === cultura.cicloDias)
          return cultura;
      return { ...cultura, cicloDias, cicloPadraoDias: padrao };
  }
  /** Último DAS do ciclo (emergência + ciclo). Depois disso o Kc fica parado no final e o balanço avisa. */
  function fimDoCicloDas(cultura) {
      return (cultura.emergenciaDias ?? 0) + cultura.cicloDias;
  }
  /** Kc de cada dia, do plantio até o fim do ciclo (para desenhar a curva). */
  function curvaKc(cultura, palhada) {
      const fim = fimDoCicloDas(cultura);
      const kcs = [];
      for (let d = 0; d <= fim; d++)
          kcs.push(Math.round(kcDoDia(cultura, d, palhada).kc * 1000) / 1000);
      return kcs;
  }
  /** Dias após a emergência (antes da emergência conta como 0). Sem `emergenciaDias`, é o próprio DAS. */
  function dae(cultura, diasAposSemeadura) {
      return Math.max(0, diasAposSemeadura - (cultura.emergenciaDias ?? 0));
  }
  /**
   * Fração do ciclo já percorrida. Por dias corridos (DAE/ciclo) ou, quando o pivô tem os graus-dia da
   * cultivar e a cultura tem temperatura-base, pela soma térmica acumulada (GD/GD do ciclo).
   */
  function fracaoCiclo(cultura, diasAposSemeadura, grausDia) {
      if (grausDia && grausDia.ciclo > 0)
          return Math.max(0, grausDia.acumulado) / grausDia.ciclo;
      return dae(cultura, diasAposSemeadura) / cultura.cicloDias;
  }
  /** Graus-dia de um dia: temperatura média acima da base (nunca negativo). */
  function grausDiaDoDia(cultura, tmed) {
      return cultura.tBaseC === undefined || !Number.isFinite(tmed) ? 0 : Math.max(0, tmed - cultura.tBaseC);
  }
  /** Estádio pela fração do ciclo. Depois do fim do ciclo, fica no último estádio. */
  function estadioPorDas(cultura, diasAposSemeadura, fracao) {
      const f = fracao ?? dae(cultura, diasAposSemeadura) / cultura.cicloDias;
      const e = cultura.estadios.find((x) => f <= x.ateFracao) ?? cultura.estadios[cultura.estadios.length - 1];
      if (!e)
          throw new Error(`Cultura ${cultura.nome} sem estádios cadastrados.`);
      return e;
  }
  /** Kc sem a correção da palhada: equação, reta dentro do estádio ou degrau. */
  function kcBase(cultura, estadio, diasAposSemeadura, fracao) {
      const f = fracao ?? dae(cultura, diasAposSemeadura) / cultura.cicloDias;
      if (cultura.kcEquacao) {
          const [a, b, c] = cultura.kcEquacao;
          const padrao = cultura.cicloPadraoDias ?? cultura.cicloDias;
          const x = Math.min(1, f) * padrao; // "dia equivalente" no ciclo padrão da equação
          return a * x * x + b * x + c;
      }
      if (estadio.kcFim === undefined)
          return estadio.kc;
      const i = cultura.estadios.indexOf(estadio);
      const ini = i > 0 ? cultura.estadios[i - 1].ateFracao : 0;
      const t = Math.min(1, Math.max(0, (f - ini) / (estadio.ateFracao - ini)));
      return estadio.kc + (estadio.kcFim - estadio.kc) * t;
  }
  /**
   * Kc do dia. Em plantio direto sobre palhada, o Kc do primeiro estádio cai pela metade
   * (Embrapa Milho e Sorgo; aplicado à soja por analogia).
   */
  function kcDoDia(cultura, diasAposSemeadura, palhada, fracao) {
      const estadio = estadioPorDas(cultura, diasAposSemeadura, fracao);
      const kc = kcBase(cultura, estadio, diasAposSemeadura, fracao);
      const primeiro = estadio === cultura.estadios[0];
      return { estadio, kc: palhada && primeiro && !cultura.kcJaComPalhada ? kc * 0.5 : kc };
  }
  /**
   * Catálogo de culturas por chave (a escrita na coluna Cultura da aba PIVOS).
   * Valores de boletins da Embrapa — referência; o agrônomo precisa validar para a fazenda.
   */
  const CULTURAS = {
      soja: SOJA,
      "soja precoce": SOJA_PRECOCE,
      milho: MILHO,
      sorgo: SORGO,
      feijao: FEIJAO,
      "feijao pd": FEIJAO_PD,
      trigo: TRIGO,
      algodao: ALGODAO,
  };
  // ---- src/motor/solo.ts ----
  /** Profundidade da raiz (cm): cresce em linha reta do plantio até `diasRaiz`. */
  function profundidadeRaiz(solo, diasAposSemeadura) {
      const t = Math.min(1, Math.max(0, diasAposSemeadura / solo.diasRaiz));
      return solo.raizIniCm + (solo.raizMaxCm - solo.raizIniCm) * t;
  }
  /** Capacidade de água disponível (mm) para a raiz com `zCm`. */
  const cad = (solo, zCm) => ((solo.cc - solo.pmp) / 100) * zCm * 10;
  /** Fator de depleção variável pela ET₀ do dia (Embrapa). */
  function fatorDeplecaoPorEt0(et0) {
      if (et0 <= 2.5)
          return 0.75;
      if (et0 <= 5)
          return 0.6;
      if (et0 <= 7.5)
          return 0.5;
      return 0.4;
  }
  const fatorDeplecao = (solo, et0) => solo.fatorDeplecaoFixo ?? fatorDeplecaoPorEt0(et0);
  /** Déficit (mm) correspondente a uma umidade medida θ (%). Nunca negativo. */
  const deficitDaUmidade = (solo, thetaPct, zCm) => Math.max(0, ((solo.cc - thetaPct) / 100) * zCm * 10);
  // ---- src/motor/equipamento.ts ----
  /**
   * Capacidade do pivô. Dois jeitos de cadastrar, e os dois podem se misturar:
   * - pela placa: lâmina bruta a 100 % e tempo da volta a 100 % (o que o fabricante imprime);
   * - pelo equipamento: vazão e velocidade da última torre (o app calcula a lâmina e a volta).
   * O dado da placa, quando existe, vale sobre o calculado.
   */
  function capacidade(eq) {
      const fracao = eq.anguloGraus / 360;
      const areaHa = (Math.PI * eq.raioM ** 2 * fracao) / 10000;
      const t100h = eq.tempoVolta100H != null && eq.tempoVolta100H > 0
          ? eq.tempoVolta100H // da placa (no setorial, o tempo do próprio setor)
          : (fracao * 2 * Math.PI * eq.raioM) / ((eq.velocidadeUltimaTorreMMin ?? 0) * 60);
      const lamina100Mm = eq.lamina100Mm != null && eq.lamina100Mm > 0
          ? eq.lamina100Mm
          : ((eq.vazaoM3h ?? 0) * t100h) / (areaHa * 10);
      const laminaMaxMm = lamina100Mm / (eq.percentimetroMinPct / 100);
      return { areaHa, t100h, lamina100Mm, laminaMaxMm };
  }
  /** Vazão (m³/h): a cadastrada ou a que a lâmina da placa implica. */
  function vazaoM3h(eq) {
      if (eq.vazaoM3h != null && eq.vazaoM3h > 0)
          return eq.vazaoM3h;
      const c = capacidade(eq);
      return c.t100h > 0 ? (c.lamina100Mm * c.areaHa * 10) / c.t100h : 0;
  }
  /** Volta mais longa que vale a pena programar quando o pivô não tem a sua (h). */
  const VOLTA_MAX_PADRAO_H = 36;
  const PONTA_PADRAO = { inicioH: 18, fimH: 21 };
  /** Horas dentro da ponta numa volta que começa em `inicioH` (hora decimal do dia) e dura `duracaoH`. */
  function horasNaPonta(inicioH, duracaoH, ponta = PONTA_PADRAO) {
      let total = 0;
      for (let dia = 0; dia * 24 < inicioH + duracaoH + 24; dia++) {
          const a = Math.max(inicioH, dia * 24 + ponta.inicioH);
          const b = Math.min(inicioH + duracaoH, dia * 24 + ponta.fimH);
          if (b > a)
              total += b - a;
      }
      return total;
  }
  const hhmm = (h) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
  /** Lâmina líquida (mm) aplicada numa volta com o percentímetro em `pct` %. */
  function laminaDoPercentimetro(eq, pct) {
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
  function recomendar(eq, deficitMm, ponta = PONTA_PADRAO, etcMm) {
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
      const r = {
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
          const custo = (inicioH) => {
              const hp = horasNaPonta(inicioH, tempoVoltaH, ponta);
              return eq.potenciaKw * ((tempoVoltaH - hp) * eq.tarifaRsKwh + hp * tarifaPonta);
          };
          r.custoRs = custo(ponta.fimH);
          r.custoTotalRs = r.custoRs * voltas;
          r.ponta = { inicioSugerido: hhmm(ponta.fimH), horasNaPonta: horasNaPonta(ponta.fimH, tempoVoltaH, ponta), custoPiorRs: custo(ponta.inicioH) };
      }
      return r;
  }
  // ---- src/motor/balanco.ts ----
  /** Chuva abaixo disso fica na folha e evapora: não entra no balanço (Embrapa). Configurável na estação. */
  const CHUVA_MINIMA_EFETIVA_MM = 2;
  /** Abaixo disso a janela não tem dados suficientes para decidir. */
  const MIN_LEITURAS = 100;
  /** Radiação diária abaixo disso (MJ/m²) é suspeita de falha do sensor. */
  const RAD_SUSPEITA_MJ = 1;
  /** Sem medição de umidade há mais que isso, o balanço começa a derivar. */
  const DIAS_MEDICAO_VELHA = 15;
  /** A partir desta diferença (mm) entre a conta e a medição de umidade, o app avisa que algo não foi lançado. */
  const MEDICAO_DIFERENCA_AVISO_MM = 5;
  /** Chance mínima para a chuva prevista entrar na projeção "com chuva" (%). */
  const PROB_CHUVA_CONTA = 50;
  /** Chuva efetiva: abaixo do mínimo não molha o solo. */
  function chuvaEfetiva(chuvaMm, minimoMm) {
      return chuvaMm < minimoMm ? 0 : chuvaMm;
  }
  const somaPorData = (itens) => {
      const m = new Map();
      for (const i of itens)
          m.set(i.data, (m.get(i.data) ?? 0) + i.mm);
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
  function simularBalanco({ pivo, estacao, dias, irrigacoes = [], ajustes = [], chuvaMinimaMm = CHUVA_MINIMA_EFETIVA_MM, ponta = PONTA_PADRAO, previsao = [] }) {
      const { solo, cultura } = pivo;
      const irrigPorDia = somaPorData(irrigacoes);
      const ajustePorDia = new Map(ajustes.map((a) => [a.data, a]));
      const linhas = [];
      let ultimaMedicao = null;
      let anterior = null;
      // soma térmica: antes do primeiro dia com clima, assume o ritmo médio da cultivar (GD do ciclo / dias do ciclo)
      const usaGrausDia = !!pivo.grausDiaCiclo && cultura.tBaseC !== undefined && dias.length > 0;
      let gdAcum = usaGrausDia ? (das(dias[0].data, pivo.plantio) * pivo.grausDiaCiclo) / fimDoCicloDas(cultura) : 0;
      const fracaoDoDia = (tmed, d) => {
          if (!usaGrausDia)
              return undefined;
          gdAcum += grausDiaDoDia(cultura, tmed);
          return fracaoCiclo(cultura, d, { acumulado: gdAcum, ciclo: pivo.grausDiaCiclo });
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
          let medicaoDiferencaMm;
          if (ajuste) {
              const daConta = deficit;
              deficit = Math.min(cadMm, deficitDaUmidade(solo, ajuste.umidadeRaizPct, raizCm));
              medicaoDiferencaMm = daConta - deficit;
              ultimaMedicao = dia.data;
          }
          anterior = deficit;
          const decisao = semLeituras && et0Externa === null ? "SEM DADOS" : deficit >= pivo.laminaMinimaMm ? "IRRIGAR" : "NÃO IRRIGAR";
          const alertas = [];
          if (et0Externa !== null)
              alertas.push(`Estação com só ${dia.n} leituras: ET₀ do dia veio do Open-Meteo (${et0Externa.toFixed(2)} mm).`);
          else if (dia.estimados?.some((e) => !/^chuva/.test(e)))
              alertas.push(`Clima estimado pelo dia vizinho (sem leitura de: ${dia.estimados.filter((e) => !/^chuva/.test(e)).join(", ")}).`);
          if (dia.chuvaExterna && dia.chuvaExterna.mm >= 1 && dia.chuvaExterna.mm > dia.chuva)
              alertas.push(`A estação não mediu o dia: a chuva entrou como ${dia.chuva.toFixed(1)} mm, mas o ${dia.chuvaExterna.fonte} mediu ${dia.chuvaExterna.mm.toFixed(1)} mm. Confira e, se choveu, lance uma medição de umidade.`);
          if (semLeituras && et0Externa === null)
              alertas.push(`Só ${dia.n} leituras na janela (mínimo ${MIN_LEITURAS}).`);
          if (dia.chuva > 0 && chuva === 0)
              alertas.push(`Chuva de ${dia.chuva.toFixed(1)} mm abaixo de ${chuvaMinimaMm} mm: não conta (fica na folha).`);
          if (et0Externa === null && dia.rad < RAD_SUSPEITA_MJ)
              alertas.push(`Radiação de ${dia.rad.toFixed(2)} MJ/m² — suspeita de falha do sensor.`);
          if (et0Externa === null && divergenciaHargreaves(et0, hs) > LIMITE_DIVERGENCIA_HS)
              alertas.push(`ET₀ Penman-Monteith (${et0.toFixed(2)}) diverge mais de 35% da Hargreaves (${hs.toFixed(2)}).`);
          if (noTeto && !ajuste)
              alertas.push(`Solo no ponto de murcha: o déficit parou na CAD (${cadMm.toFixed(1)} mm); a planta já deixou de consumir.`);
          else if (deficit >= afdMm)
              alertas.push(`Déficit de ${deficit.toFixed(1)} mm passou da AFD (${afdMm.toFixed(1)} mm): risco de estresse.`);
          if (medicaoDiferencaMm !== undefined && medicaoDiferencaMm >= MEDICAO_DIFERENCA_AVISO_MM)
              alertas.push(`Medição de umidade: o solo estava ${medicaoDiferencaMm.toFixed(1)} mm mais úmido do que a conta dizia. Provável irrigação ou chuva não lançada desde a última medição.`);
          else if (medicaoDiferencaMm !== undefined && -medicaoDiferencaMm >= MEDICAO_DIFERENCA_AVISO_MM)
              alertas.push(`Medição de umidade: o solo estava ${(-medicaoDiferencaMm).toFixed(1)} mm mais seco do que a conta dizia. Confira a irrigação lançada e o volume do pluviômetro.`);
          if (ajuste?.umidadeProfundaPct !== undefined) {
              const limiteSeco = solo.cc - f * (solo.cc - solo.pmp);
              if (ajuste.umidadeProfundaPct >= solo.cc)
                  alertas.push("Camada profunda na capacidade de campo: risco de percolação.");
              else if (ajuste.umidadeProfundaPct <= limiteSeco)
                  alertas.push("Camada profunda muito seca.");
          }
          if (ajuste?.tensaoKpa !== undefined && ajuste.tensaoKpa <= pivo.tensaoIrrigarKpa)
              alertas.push(`Tensiômetro em ${ajuste.tensaoKpa} kPa (limite ${pivo.tensaoIrrigarKpa} kPa): irrigar.`);
          const diasSemMedicao = das(dia.data, ultimaMedicao ?? dias[0].data);
          if (diasSemMedicao > DIAS_MEDICAO_VELHA)
              alertas.push(`Última medição de umidade há ${diasSemMedicao} dias.`);
          const passouCiclo = d - fimDoCicloDas(cultura);
          if (passouCiclo > 0)
              alertas.push(`Ciclo da cultura encerrado há ${passouCiclo} dia(s): confira o plantio ou desative o pivô.`);
          let recomendacao;
          if (pivo.equipamento) {
              recomendacao = recomendar(pivo.equipamento, deficit, ponta, etc);
              if (pivo.laminaMinimaMm < recomendacao.lamina100Mm * (pivo.equipamento.eficienciaPct / 100))
                  alertas.push(`Lâmina mínima (${pivo.laminaMinimaMm} mm) é menor do que o pivô aplica a 100% ` +
                      `(${recomendacao.lamina100Mm.toFixed(1)} mm brutos).`);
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
          ultima.projecao = projetar(pivo, ultima, previsao, usaGrausDia ? { acumulado: gdAcum, ciclo: pivo.grausDiaCiclo } : null, ultima.decisao === "IRRIGAR" ? recomendarSeHouver(pivo, ultima.deficit, ponta, ultima.etc) : undefined, chuvaMinimaMm);
      }
      return linhas;
  }
  function recomendarSeHouver(pivo, deficit, ponta, etc) {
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
  function projetar(pivo, hoje, previsao, grausDia, rec, chuvaMinimaMm = CHUVA_MINIMA_EFETIVA_MM) {
      const { cultura } = pivo;
      const prox = previsao.filter((p) => p.data > hoje.data && p.et0Mm !== null && p.et0Mm !== undefined).slice(0, 7);
      const r1 = (x) => Math.round(x * 10) / 10;
      let deficit = hoje.deficit;
      let comChuva = hoje.decisao === "IRRIGAR" ? 0 : hoje.deficit;
      let gd = grausDia ? grausDia.acumulado : 0;
      const dias = [];
      let proxima = hoje.decisao === "IRRIGAR" ? hoje.data : null;
      let proximaCC = null;
      for (const p of prox) {
          const d = das(p.data, pivo.plantio);
          let fracao;
          if (grausDia) {
              const tmed = p.tmax !== null && p.tmin !== null ? (p.tmax + p.tmin) / 2 : NaN;
              gd += grausDiaDoDia(cultura, tmed);
              fracao = fracaoCiclo(cultura, d, { acumulado: gd, ciclo: grausDia.ciclo });
          }
          const { kc } = kcDoDia(cultura, d, pivo.plantioDiretoPalhada, fracao);
          const et0 = p.et0Mm;
          deficit = Math.min(hoje.cadMm, Math.max(0, deficit + et0 * kc));
          if (proxima === null && deficit >= pivo.laminaMinimaMm)
              proxima = p.data;
          const chuvaMm = p.chuvaMm ?? 0;
          const conta = (p.probPct === null || p.probPct >= PROB_CHUVA_CONTA) ? chuvaEfetiva(chuvaMm, chuvaMinimaMm) : 0;
          comChuva = Math.min(hoje.cadMm, Math.max(0, comChuva + et0 * kc - conta));
          let acao = conta > 0 ? "chuva" : "ok";
          let irrigarMm = null;
          if (comChuva >= pivo.laminaMinimaMm) {
              acao = "irrigar";
              irrigarMm = r1(comChuva);
              if (proximaCC === null)
                  proximaCC = p.data;
              comChuva = 0;
          }
          dias.push({ data: p.data, deficit: r1(deficit), et0, kc, chuvaMm: r1(chuvaMm), probPct: p.probPct ?? null, chuvaConta: r1(conta), deficitComChuva: r1(acao === "irrigar" ? irrigarMm : comChuva), acao, irrigarMm });
      }
      const emDias = proxima === null ? null : das(proxima, hoje.data);
      const primeiro = dias[0];
      const deficitFimVoltaMm = rec && primeiro ? r1(Math.min(hoje.cadMm, hoje.deficit + (primeiro.et0 * primeiro.kc * rec.tempoVoltaH) / 24)) : undefined;
      return { proximaIrrigacao: proxima, emDias, deficitFimVoltaMm, dias, horizonte: dias.length, proximaComChuva: proximaCC, emDiasComChuva: proximaCC === null ? null : das(proximaCC, hoje.data) };
  }
  // ---- src/motor/cadastro.ts ----
  /** Cadastro da fazenda (estação e pivôs) e sua validação — usado pelo banco e pela planilha. */
  
  const DATA = /^\d{4}-\d{2}-\d{2}$/;
  function fusoValidoIntl(fuso) {
      try {
          new Intl.DateTimeFormat("pt-BR", { timeZone: fuso });
          return true;
      }
      catch {
          return false;
      }
  }
  /** Confere o cadastro e devolve a lista de problemas (vazia = ok). */
  function validarCadastro(c, fusoValido = fusoValidoIntl) {
      const erros = [];
      const num = (v, onde, min = -Infinity, max = Infinity) => {
          if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max)
              erros.push(`${onde}: número inválido (${v})`);
      };
      num(c.estacao?.latitude, "estacao.latitude", -90, 90);
      num(c.estacao?.altitude, "estacao.altitude", -500, 6000);
      num(c.estacao?.alturaAnemometro, "estacao.alturaAnemometro", 0.5, 20);
      if (!c.estacao?.fuso || !fusoValido(c.estacao.fuso))
          erros.push(`estacao.fuso: fuso desconhecido (${c.estacao?.fuso})`);
      const nomes = new Set();
      (c.pivos ?? []).forEach((p, i) => {
          const o = `pivos[${i}] (${p.nome})`;
          if (!p.nome)
              erros.push(`pivos[${i}]: falta o nome`);
          if (nomes.has(p.nome))
              erros.push(`${o}: nome repetido`);
          nomes.add(p.nome);
          if (!CULTURAS[p.cultura])
              erros.push(`${o}: cultura "${p.cultura}" não cadastrada (há: ${Object.keys(CULTURAS).join(", ")})`);
          if (p.cicloDias != null)
              num(p.cicloDias, `${o}.cicloDias`, 30, 400);
          if (p.grausDiaCiclo != null)
              num(p.grausDiaCiclo, `${o}.grausDiaCiclo`, 200, 6000);
          if (!DATA.test(p.plantio ?? ""))
              erros.push(`${o}: plantio deve ser AAAA-MM-DD`);
          if (p.inicioBalanco !== undefined && !DATA.test(p.inicioBalanco))
              erros.push(`${o}: inicioBalanco deve ser AAAA-MM-DD`);
          num(p.umidadeInicialPct, `${o}.umidadeInicialPct`, 0, 100);
          num(p.solo?.cc, `${o}.solo.cc`, 0, 100);
          num(p.solo?.pmp, `${o}.solo.pmp`, 0, 100);
          if (p.solo && p.solo.pmp >= p.solo.cc)
              erros.push(`${o}: PMP precisa ser menor que a CC`);
          num(p.solo?.raizIniCm, `${o}.solo.raizIniCm`, 0, 300);
          num(p.solo?.raizMaxCm, `${o}.solo.raizMaxCm`, 0, 300);
          num(p.solo?.diasRaiz, `${o}.solo.diasRaiz`, 1, 400);
          if (p.solo?.fatorDeplecaoFixo != null)
              num(p.solo.fatorDeplecaoFixo, `${o}.solo.fatorDeplecaoFixo`, 0.05, 1);
          num(p.laminaMinimaMm, `${o}.laminaMinimaMm`, 0, 100);
          num(p.tensaoIrrigarKpa, `${o}.tensaoIrrigarKpa`, -1500, 0);
          if (p.latitude != null)
              num(p.latitude, `${o}.latitude`, -90, 90);
          if (p.longitude != null)
              num(p.longitude, `${o}.longitude`, -180, 180);
          if ((p.latitude == null) !== (p.longitude == null))
              erros.push(`${o}: latitude e longitude precisam vir juntas`);
          if (p.equipamento) {
              const e = p.equipamento;
              num(e.raioM, `${o}.equipamento.raioM`, 1);
              num(e.anguloGraus, `${o}.equipamento.anguloGraus`, 1, 360);
              const temTempo = (e.tempoVolta100H != null && e.tempoVolta100H > 0) || (e.velocidadeUltimaTorreMMin != null && e.velocidadeUltimaTorreMMin > 0);
              const temAgua = (e.vazaoM3h != null && e.vazaoM3h > 0) || (e.lamina100Mm != null && e.lamina100Mm > 0);
              if (!temTempo)
                  erros.push(`${o}.equipamento: informe o tempo da volta a 100 % (ou a velocidade da última torre)`);
              if (!temAgua)
                  erros.push(`${o}.equipamento: informe a vazão (ou a lâmina a 100 % da placa)`);
              if (e.tempoVolta100H != null)
                  num(e.tempoVolta100H, `${o}.equipamento.tempoVolta100H`, 0.5, 500);
              if (e.velocidadeUltimaTorreMMin != null)
                  num(e.velocidadeUltimaTorreMMin, `${o}.equipamento.velocidadeUltimaTorreMMin`, 0.01);
              if (e.vazaoM3h != null)
                  num(e.vazaoM3h, `${o}.equipamento.vazaoM3h`, 0.1);
              if (e.lamina100Mm != null)
                  num(e.lamina100Mm, `${o}.equipamento.lamina100Mm`, 0.1, 100);
              num(e.percentimetroMinPct, `${o}.equipamento.percentimetroMinPct`, 1, 100);
              num(e.eficienciaPct, `${o}.equipamento.eficienciaPct`, 1, 100);
              num(e.potenciaKw, `${o}.equipamento.potenciaKw`, 0);
              num(e.tarifaRsKwh, `${o}.equipamento.tarifaRsKwh`, 0);
              if (e.tarifaPontaRsKwh != null)
                  num(e.tarifaPontaRsKwh, `${o}.equipamento.tarifaPontaRsKwh`, 0);
          }
      });
      return erros;
  }
  // ---- src/coletor/tempo.ts ----
  const formatadores = new Map();
  function formatador(fuso) {
      let f = formatadores.get(fuso);
      if (!f) {
          f = new Intl.DateTimeFormat("en-CA", {
              timeZone: fuso,
              year: "numeric", month: "2-digit", day: "2-digit",
              hour: "2-digit", minute: "2-digit", second: "2-digit",
              hourCycle: "h23",
          });
          formatadores.set(fuso, f);
      }
      return f;
  }
  /** Instante (ms desde 1970) → data e hora locais "YYYY-MM-DDTHH:MM:SS" no fuso da estação. */
  function paraLocal(ms, fuso) {
      const p = Object.fromEntries(formatador(fuso).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  }
  /** Data e hora locais → instante (ms). */
  function deLocal(local, fuso) {
      const comoUtc = Date.parse(local + "Z");
      const desvio = Date.parse(paraLocal(comoUtc, fuso) + "Z") - comoUtc;
      return comoUtc - desvio;
  }
  /** Minutos entre duas datas-hora locais (b − a). */
  const minutosEntre = (a, b) => (Date.parse(b + "Z") - Date.parse(a + "Z")) / 60000;
  /** Soma minutos a uma data-hora local. */
  const somarMinutos = (a, min) => new Date(Date.parse(a + "Z") + min * 60000).toISOString().slice(0, 19);
  // ---- src/motor/previsao.ts ----
  /**
   * Modelos numéricos pedidos ao Open-Meteo além do "melhor ajuste" (best_match, que o Open-Meteo escolhe
   * para o lugar). Cada um vem de um centro meteorológico diferente — comparar ajuda a ver se a chuva é
   * consenso ou chute de um modelo só.
   */
  const MODELOS_PREVISAO = [
      { id: "best_match", nome: "Melhor ajuste", origem: "Open-Meteo" },
      { id: "ecmwf_ifs025", nome: "ECMWF", origem: "Europa" },
      { id: "gfs_seamless", nome: "GFS", origem: "EUA (NOAA)" },
      { id: "icon_seamless", nome: "ICON", origem: "Alemanha (DWD)" },
      { id: "gem_seamless", nome: "GEM", origem: "Canadá" },
      { id: "meteofrance_seamless", nome: "Météo-France", origem: "França" },
      { id: "ukmo_seamless", nome: "UKMO", origem: "Reino Unido (Met Office)" },
      { id: "jma_seamless", nome: "JMA", origem: "Japão" },
      { id: "ecmwf_aifs025", nome: "ECMWF AIFS", origem: "Europa (modelo de IA)" },
  ];
  const INMET_URL = "https://apiprevmet3.inmet.gov.br/previsao/";
  /**
   * Pede 14 dias à frente (o máximo útil do Open-Meteo é 16) e os 7 passados: a ET₀ deles tapa dias em que a
   * estação ficou sem leituras. Vento em km/h.
   */
  function urlOpenMeteo(latitude, longitude, fuso, dias = 14, passados = 7, modelos = MODELOS_PREVISAO.map((m) => m.id)) {
      return ("https://api.open-meteo.com/v1/forecast?latitude=" + latitude + "&longitude=" + longitude +
          "&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min,et0_fao_evapotranspiration" +
          ",weather_code,relative_humidity_2m_mean,wind_speed_10m_max,wind_gusts_10m_max,shortwave_radiation_sum,sunshine_duration,uv_index_max,precipitation_hours" +
          "&wind_speed_unit=kmh&timezone=" + encodeURIComponent(fuso) + "&forecast_days=" + dias + "&past_days=" + passados +
          (modelos.length > 1 ? "&models=" + modelos.join(",") : ""));
  }
  /** Conjunto (ensemble) do ECMWF: chuva hora a hora de cada uma das 51 rodadas, 14 dias. */
  function urlOpenMeteoEnsemble(latitude, longitude, fuso, dias = 14) {
      return ("https://ensemble-api.open-meteo.com/v1/ensemble?latitude=" + latitude + "&longitude=" + longitude +
          "&hourly=precipitation&models=ecmwf_ifs025&timezone=" + encodeURIComponent(fuso) + "&forecast_days=" + dias);
  }
  const quantil = (ordenado, q) => {
      if (!ordenado.length)
          return 0;
      const pos = (ordenado.length - 1) * q, i = Math.floor(pos), f = pos - i;
      return i + 1 < ordenado.length ? ordenado[i] * (1 - f) + ordenado[i + 1] * f : ordenado[i];
  };
  /**
   * Resposta do ensemble (`hourly.precipitation`, `hourly.precipitation_member01`… ou a série diária
   * `daily.precipitation_sum*`) → por dia, a chuva de cada rodada e o resumo (chance ≥ 1 mm, faixa).
   */
  function lerEnsemble(json) {
      const raiz = json;
      const h = raiz?.hourly, dd = raiz?.daily;
      const serie = h && Array.isArray(h["time"]) ? h : dd && Array.isArray(dd["time"]) ? dd : null;
      if (!serie)
          throw new Error("Ensemble: resposta sem série de chuva.");
      const base = serie === h ? "precipitation" : "precipitation_sum";
      const chaves = Object.keys(serie).filter((k) => k === base || new RegExp("^" + base + "_member\\d+$").test(k));
      if (!chaves.length)
          throw new Error("Ensemble: resposta sem as rodadas de chuva.");
      const porDia = new Map();
      const tempos = serie["time"];
      tempos.forEach((t, i) => {
          const data = String(t).slice(0, 10);
          let v = porDia.get(data);
          if (!v) {
              v = new Array(chaves.length).fill(0);
              porDia.set(data, v);
          }
          const soma = v;
          chaves.forEach((k, m) => { const x = num(serie[k]?.[i]); if (x !== null)
              soma[m] = (soma[m] ?? 0) + x; });
      });
      const r1 = (x) => Math.round(x * 10) / 10;
      const out = new Map();
      for (const [data, v] of porDia) {
          const ord = [...v].sort((a, b) => a - b);
          out.set(data, {
              probPct: Math.round((100 * ord.filter((x) => x >= 1).length) / ord.length),
              minMm: r1(ord[0]), p10Mm: r1(quantil(ord, 0.1)), p50Mm: r1(quantil(ord, 0.5)), p90Mm: r1(quantil(ord, 0.9)), maxMm: r1(ord[ord.length - 1]),
              membros: ord.length,
          });
      }
      return out;
  }
  /** Anexa o ensemble aos dias: a chance de chuva passa a ser a contada nas rodadas; a do modelo fica em `probModeloPct`. */
  function aplicarEnsemble(dias, ensemble) {
      return dias.map((d) => {
          const e = ensemble.get(d.data);
          if (!e)
              return d;
          return { ...d, ensemble: e, probModeloPct: d.probPct, probPct: e.probPct };
      });
  }
  /** Faixa de chuva entre os modelos do dia (mediana, mínimo, máximo e quantos preveem ≥ 1 mm). */
  function faixaChuva(modelos) {
      const v = modelos.map((m) => m.chuvaMm).filter((x) => x !== null).sort((a, b) => a - b);
      if (v.length < 2)
          return undefined;
      const r1 = (x) => Math.round(x * 10) / 10;
      const meio = v.length / 2;
      const mediana = v.length % 2 ? v[Math.floor(meio)] : (v[meio - 1] + v[meio]) / 2;
      const comChuva = v.filter((x) => x >= 1);
      return { minMm: r1(v[0]), maxMm: r1(v[v.length - 1]), medianaMm: r1(mediana), comChuva: comChuva.length, modelos: v.length, minComChuvaMm: comChuva.length ? r1(comChuva[0]) : null };
  }
  /** Código WMO (Open-Meteo `weather_code`) → texto curto em português. */
  function descricaoTempo(codigo) {
      if (codigo === null || codigo === undefined || !Number.isFinite(codigo))
          return "";
      const c = Math.round(codigo);
      if (c === 0)
          return "Sol";
      if (c === 1)
          return "Sol com poucas nuvens";
      if (c === 2)
          return "Parcialmente nublado";
      if (c === 3)
          return "Nublado";
      if (c === 45 || c === 48)
          return "Nevoeiro";
      if (c === 51 || c === 53 || c === 55)
          return "Garoa";
      if (c === 56 || c === 57)
          return "Garoa gelada";
      if (c === 61)
          return "Chuva fraca";
      if (c === 63)
          return "Chuva moderada";
      if (c === 65)
          return "Chuva forte";
      if (c === 66 || c === 67)
          return "Chuva gelada";
      if (c >= 71 && c <= 77)
          return "Neve";
      if (c === 80)
          return "Pancadas de chuva fracas";
      if (c === 81)
          return "Pancadas de chuva";
      if (c === 82)
          return "Pancadas de chuva fortes";
      if (c === 85 || c === 86)
          return "Pancadas de neve";
      if (c === 95)
          return "Tempestade";
      if (c === 96 || c === 99)
          return "Tempestade com granizo";
      return "";
  }
  /** Ícone (emoji) para o código WMO — o app e o relatório usam. */
  function iconeTempo(codigo) {
      if (codigo === null || codigo === undefined || !Number.isFinite(codigo))
          return "";
      const c = Math.round(codigo);
      if (c === 0)
          return "☀️";
      if (c === 1)
          return "🌤️";
      if (c === 2)
          return "⛅";
      if (c === 3)
          return "☁️";
      if (c === 45 || c === 48)
          return "🌫️";
      if (c >= 51 && c <= 57)
          return "🌦️";
      if (c >= 61 && c <= 67)
          return "🌧️";
      if (c >= 71 && c <= 77)
          return "🌨️";
      if (c >= 80 && c <= 82)
          return "🌦️";
      if (c === 85 || c === 86)
          return "🌨️";
      if (c >= 95)
          return "⛈️";
      return "";
  }
  /** Totais dos próximos `n` dias depois de `hoje` (chuva, ET₀, saldo, extremos de temperatura). */
  function resumoPrevisao(previsao, hoje, n = 7) {
      const prox = previsao.filter((d) => d.data > hoje).slice(0, n);
      let chuva = 0, et0 = 0, temEt0 = false, comChuva = 0;
      let tmax = null, tmin = null;
      for (const d of prox) {
          chuva += d.chuvaMm ?? 0;
          if ((d.chuvaMm ?? 0) >= 1)
              comChuva++;
          if (d.et0Mm !== null && d.et0Mm !== undefined) {
              et0 += d.et0Mm;
              temEt0 = true;
          }
          if (d.tmax !== null)
              tmax = tmax === null ? d.tmax : Math.max(tmax, d.tmax);
          if (d.tmin !== null)
              tmin = tmin === null ? d.tmin : Math.min(tmin, d.tmin);
      }
      const r1 = (x) => Math.round(x * 10) / 10;
      return {
          dias: prox.length, chuvaMm: r1(chuva), et0Mm: temEt0 ? r1(et0) : null, saldoMm: temEt0 ? r1(chuva - et0) : null,
          diasComChuva: comChuva, tmaxAbs: tmax, tminAbs: tmin, ate: prox.length ? prox[prox.length - 1].data : null,
      };
  }
  const num = (v) => {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.replace(",", ".")) : NaN;
      return Number.isFinite(n) ? n : null;
  };
  /**
   * Resposta do Open-Meteo (`daily.time[]` + séries) → um item por dia. Com vários modelos pedidos, cada
   * série vem com o sufixo do modelo (`precipitation_sum_ecmwf_ifs025`); o "melhor ajuste" vira o valor
   * principal e os demais entram em `modelos`.
   */
  function lerOpenMeteo(json) {
      const bruto = json?.daily;
      if (!bruto || !Array.isArray(bruto["time"]))
          throw new Error("Open-Meteo: resposta sem a série diária.");
      const multi = !bruto["precipitation_sum"] && !!bruto["precipitation_sum_best_match"];
      // d = séries principais (sem sufixo, ou as do best_match)
      const d = multi
          ? Object.fromEntries(Object.entries(bruto).map(([k, v]) => [k.replace(/_best_match$/, ""), v]))
          : bruto;
      const outros = multi
          ? MODELOS_PREVISAO.filter((m) => m.id !== "best_match" && Array.isArray(bruto["precipitation_sum_" + m.id]))
          : [];
      const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
      return d["time"].map((t, i) => {
          const dia = {
              data: String(t).slice(0, 10),
              chuvaMm: num(d["precipitation_sum"]?.[i]),
              probPct: num(d["precipitation_probability_max"]?.[i]),
              tmax: num(d["temperature_2m_max"]?.[i]),
              tmin: num(d["temperature_2m_min"]?.[i]),
              et0Mm: num(d["et0_fao_evapotranspiration"]?.[i]),
          };
          // campos novos: só entram quando a resposta os traz (respostas antigas guardadas continuam valendo)
          const cod = num(d["weather_code"]?.[i]);
          if (cod !== null) {
              dia.codigoTempo = cod;
              dia.tempo = descricaoTempo(cod);
          }
          if (d["relative_humidity_2m_mean"])
              dia.urPct = num(d["relative_humidity_2m_mean"]?.[i]);
          if (d["wind_speed_10m_max"])
              dia.ventoKmh = num(d["wind_speed_10m_max"]?.[i]);
          if (d["wind_gusts_10m_max"])
              dia.rajadaKmh = num(d["wind_gusts_10m_max"]?.[i]);
          if (d["shortwave_radiation_sum"])
              dia.radiacaoMJ = num(d["shortwave_radiation_sum"]?.[i]);
          if (d["sunshine_duration"])
              dia.solH = r1(num(d["sunshine_duration"]?.[i]) === null ? null : num(d["sunshine_duration"]?.[i]) / 3600);
          if (d["uv_index_max"])
              dia.uvMax = num(d["uv_index_max"]?.[i]);
          if (d["precipitation_hours"])
              dia.horasChuva = num(d["precipitation_hours"]?.[i]);
          if (outros.length) {
              const modelos = [{ nome: MODELOS_PREVISAO[0].nome, chuvaMm: dia.chuvaMm, tmax: dia.tmax, tmin: dia.tmin }];
              for (const m of outros) {
                  modelos.push({ nome: m.nome, chuvaMm: num(bruto["precipitation_sum_" + m.id]?.[i]), tmax: num(bruto["temperature_2m_max_" + m.id]?.[i]), tmin: num(bruto["temperature_2m_min_" + m.id]?.[i]) });
              }
              // modelos que não chegam até esse dia (horizonte menor) ficam de fora
              dia.modelos = modelos.filter((m) => m.chuvaMm !== null || m.tmax !== null);
              const f = faixaChuva(dia.modelos);
              if (f)
                  dia.faixaChuva = f;
          }
          return dia;
      });
  }
  /**
   * Resposta do INMET (`{ "<ibge>": { "dd/mm/aaaa": { manha, tarde, noite } | {...} } }`) → um item por dia,
   * com o resumo por turno. Os dois primeiros dias vêm por turno; os demais, inteiros.
   */
  function lerInmet(json) {
      const raiz = json;
      const porCidade = raiz && Object.values(raiz)[0];
      if (!porCidade || typeof porCidade !== "object")
          throw new Error("INMET: resposta sem previsão para o município.");
      const dias = [];
      for (const [dataBr, v] of Object.entries(porCidade)) {
          const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dataBr);
          if (!m || !v || typeof v !== "object")
              continue;
          const data = `${m[3]}-${m[2]}-${m[1]}`;
          const turnos = ["manha", "tarde", "noite"].filter((t) => v[t] && typeof v[t] === "object");
          const partes = turnos.length ? turnos.map((t) => v[t]) : [v];
          const rotulo = { manha: "manhã", tarde: "tarde", noite: "noite" };
          const resumo = turnos.length
              ? turnos.map((t, i) => `${rotulo[t]}: ${String(partes[i]["resumo"] ?? "").toLowerCase()}`).join("; ")
              : String(v["resumo"] ?? "").toLowerCase();
          const tmaxs = partes.map((p) => num(p["temp_max"])).filter((x) => x !== null);
          const tmins = partes.map((p) => num(p["temp_min"])).filter((x) => x !== null);
          dias.push({
              data,
              chuvaMm: null,
              probPct: null,
              tmax: tmaxs.length ? Math.max(...tmaxs) : null,
              tmin: tmins.length ? Math.min(...tmins) : null,
              resumo: resumo.replace(/\s+/g, " ").trim(),
          });
      }
      return dias.sort((a, b) => (a.data < b.data ? -1 : 1));
  }
  /** Junta números do Open-Meteo com o texto do INMET pela data. Qualquer uma das listas pode faltar. */
  function juntarPrevisao(openMeteo, inmet) {
      const porData = new Map();
      for (const d of openMeteo)
          porData.set(d.data, { ...d });
      for (const d of inmet) {
          const x = porData.get(d.data);
          if (x) {
              if (d.resumo)
                  x.resumo = d.resumo;
              if (x.tmax === null)
                  x.tmax = d.tmax;
              if (x.tmin === null)
                  x.tmin = d.tmin;
          }
          else
              porData.set(d.data, { ...d });
      }
      return [...porData.values()].sort((a, b) => (a.data < b.data ? -1 : 1));
  }
  /** Chuva prevista (mm) e probabilidade máxima nos próximos `dias` depois de `hoje`. */
  function chuvaPrevista(previsao, hoje, dias = 2) {
      const prox = previsao.filter((d) => d.data > hoje).slice(0, dias);
      let mm = 0, prob = null;
      for (const d of prox) {
          mm += d.chuvaMm ?? 0;
          if (d.probPct !== null)
              prob = Math.max(prob ?? 0, d.probPct);
      }
      return { mm: Math.round(mm * 10) / 10, probPct: prob, ate: prox.length ? prox[prox.length - 1].data : null };
  }
  const dBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  /**
   * Aviso para um pivô com decisão IRRIGAR: se a chuva prevista nos próximos 2 dias cobre ≥ 80% do déficit
   * com probabilidade ≥ 50%, vale pensar em adiar. Sem previsão numérica, não avisa.
   */
  function avisoChuva(deficitMm, previsao, hoje) {
      const p = chuvaPrevista(previsao, hoje, 2);
      if (!p.ate || p.mm <= 0 || deficitMm <= 0)
          return null;
      if (p.mm < 0.8 * deficitMm || (p.probPct !== null && p.probPct < 50))
          return null;
      const prob = p.probPct !== null ? ` (${Math.round(p.probPct)}% de chance)` : "";
      return `Previsão de ${p.mm.toFixed(1).replace(".", ",")} mm de chuva até ${dBr(p.ate)}${prob} cobre o déficit: avalie adiar a irrigação.`;
  }
  function urlOpenMeteoHoras(latitude, longitude, fuso, dias = 3) {
      return ("https://api.open-meteo.com/v1/forecast?latitude=" + latitude + "&longitude=" + longitude +
          "&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,precipitation,precipitation_probability" +
          "&wind_speed_unit=ms&timezone=" + encodeURIComponent(fuso) + "&forecast_days=" + dias);
  }
  function lerOpenMeteoHoras(json) {
      const h = json?.hourly;
      if (!h || !Array.isArray(h["time"]))
          throw new Error("Open-Meteo: resposta sem a série horária.");
      return h["time"].map((t, i) => ({
          quando: String(t).slice(0, 13) + ":00",
          tempC: num(h["temperature_2m"]?.[i]),
          urPct: num(h["relative_humidity_2m"]?.[i]),
          ventoMs: num(h["wind_speed_10m"]?.[i]),
          rajadaMs: num(h["wind_gusts_10m"]?.[i]),
          chuvaMm: num(h["precipitation"]?.[i]),
          probPct: num(h["precipitation_probability"]?.[i]),
      }));
  }
  /** Temperatura de bulbo úmido (°C) por T e UR — Stull (2011). */
  function bulboUmido(tempC, urPct) {
      return tempC * Math.atan(0.151977 * Math.sqrt(urPct + 8.313659)) + Math.atan(tempC + urPct) - Math.atan(urPct - 1.676331) +
          0.00391838 * Math.pow(urPct, 1.5) * Math.atan(0.023101 * urPct) - 4.686035;
  }
  const deltaT = (tempC, urPct) => tempC - bulboUmido(tempC, urPct);
  /** Faixas usuais (Embrapa/ANDEF), uma só para qualquer pulverização. Vento em km/h: [bom até, atenção até]. */
  const FAIXAS_APLICACAO = {
      deltaT: { minimo: 2, idealAte: 8, atencaoAte: 10 },
      ventoKmh: { minimo: 3, bomAte: 10, atencaoAte: 15 },
      ur: { atencaoAbaixo: 55, ruimAbaixo: 50 },
      temp: { atencaoAcima: 30, ruimAcima: 35 },
  };
  const dec1 = (x) => x.toFixed(1).replace(".", ",");
  const int0 = (x) => String(Math.round(x));
  /**
   * Condições de pulverização para um instante (leitura da estação ou hora prevista).
   * O nível é o pior item; os motivos explicam.
   */
  function condicoesAplicacao(x) {
      const F = FAIXAS_APLICACAO;
      const dt = deltaT(x.tempC, x.urPct);
      const ventoKmh = x.ventoMs == null ? null : x.ventoMs * 3.6;
      const rajadaKmh = x.rajadaMs == null ? null : x.rajadaMs * 3.6;
      const ORDEM = { bom: 0, atencao: 1, ruim: 2 };
      const motivos = [];
      let pior = "bom";
      const marca = (nivel, texto) => { motivos.push([nivel, texto]); if (ORDEM[nivel] > ORDEM[pior])
          pior = nivel; };
      if (dt < F.deltaT.minimo)
          marca("ruim", `Delta T ${dec1(dt)} °C: abaixo de ${F.deltaT.minimo} — gota não seca, risco de inversão térmica`);
      else if (dt <= F.deltaT.idealAte)
          marca("bom", `Delta T ${dec1(dt)} °C: ideal (${F.deltaT.minimo} a ${F.deltaT.idealAte})`);
      else if (dt <= F.deltaT.atencaoAte)
          marca("atencao", `Delta T ${dec1(dt)} °C: alto — só com gota grossa`);
      else
          marca("ruim", `Delta T ${dec1(dt)} °C: acima de ${F.deltaT.atencaoAte} — a gota evapora antes de chegar`);
      if (ventoKmh !== null) {
          if (ventoKmh < F.ventoKmh.minimo)
              marca("atencao", `Vento ${int0(ventoKmh)} km/h: calmaria — deriva imprevisível, inversão`);
          else if (ventoKmh <= F.ventoKmh.bomAte)
              marca("bom", `Vento ${int0(ventoKmh)} km/h: ideal (${F.ventoKmh.minimo} a ${F.ventoKmh.bomAte})`);
          else if (ventoKmh <= F.ventoKmh.atencaoAte)
              marca("atencao", `Vento ${int0(ventoKmh)} km/h: no limite (${F.ventoKmh.bomAte} a ${F.ventoKmh.atencaoAte})`);
          else
              marca("ruim", `Vento ${int0(ventoKmh)} km/h: acima de ${F.ventoKmh.atencaoAte} — deriva`);
          if (rajadaKmh !== null && rajadaKmh > F.ventoKmh.atencaoAte && ventoKmh <= F.ventoKmh.atencaoAte)
              marca("atencao", `Rajadas de ${int0(rajadaKmh)} km/h`);
      }
      if (x.urPct < F.ur.ruimAbaixo)
          marca("ruim", `UR ${int0(x.urPct)}%: abaixo de ${F.ur.ruimAbaixo}`);
      else if (x.urPct < F.ur.atencaoAbaixo)
          marca("atencao", `UR ${int0(x.urPct)}%: entre ${F.ur.ruimAbaixo} e ${F.ur.atencaoAbaixo}`);
      if (x.tempC > F.temp.ruimAcima)
          marca("ruim", `Temperatura ${int0(x.tempC)} °C: acima de ${F.temp.ruimAcima}`);
      else if (x.tempC > F.temp.atencaoAcima)
          marca("atencao", `Temperatura ${int0(x.tempC)} °C: acima de ${F.temp.atencaoAcima}`);
      if (x.chovendo)
          marca("ruim", "Chovendo — lava o produto");
      return { deltaT: dt, nivel: pior, motivos };
  }
  /**
   * Nível de aplicação hora a hora (chuva prevista ≥ 0,2 mm ou chance ≥ 60 % conta como "chovendo").
   * Com `temLuz` (ver `marcadorDeLuz`), cada hora ganha `luz`: fora da primeira–última luz o avião não voa.
   */
  function aplicacaoPorHora(horas, temLuz) {
      const out = [];
      for (const h of horas) {
          if (h.tempC === null || h.urPct === null)
              continue;
          const c = condicoesAplicacao({ tempC: h.tempC, urPct: h.urPct, ventoMs: h.ventoMs, rajadaMs: h.rajadaMs, chovendo: (h.chuvaMm ?? 0) >= 0.2 || (h.probPct ?? 0) >= 60 });
          const x = { quando: h.quando, deltaT: Math.round(c.deltaT * 10) / 10, nivel: c.nivel, ventoKmh: h.ventoMs === null ? null : Math.round(h.ventoMs * 3.6), chuvaMm: h.chuvaMm, tempC: h.tempC, urPct: h.urPct };
          if (temLuz)
              x.luz = temLuz(h.quando);
          out.push(x);
      }
      return out;
  }
  /** Janelas de horas seguidas no nível pedido ou melhor (mínimo `minHoras`), depois de `apartirDe`. */
  function janelasBoas(horas, apartirDe, minHoras = 2, max = 4, ateNivel = "bom") {
      const ORDEM = { bom: 0, atencao: 1, ruim: 2 };
      const janelas = [];
      let ini = null, n = 0, ultima = "";
      const fecha = () => { if (ini && n >= minHoras)
          janelas.push({ inicio: ini, fim: ultima, horas: n }); ini = null; n = 0; };
      for (const h of horas) {
          if (h.quando < apartirDe)
              continue;
          // hora sem luz do dia fecha a janela: o avião só aplica da primeira à última luz
          if (h.luz !== false && ORDEM[h.nivel] <= ORDEM[ateNivel]) {
              if (!ini)
                  ini = h.quando;
              n++;
              ultima = h.quando;
          }
          else
              fecha();
      }
      fecha();
      return janelas.slice(0, max);
  }
  /**
   * Quando não há janela boa nem de atenção: a hora "menos ruim" — sem chuva, com o menor Delta T
   * (desempate pela maior UR). Devolve null se todas as horas têm chuva.
   */
  function horaMenosRuim(horas, apartirDe) {
      let melhor = null;
      for (const h of horas) {
          if (h.quando < apartirDe || (h.chuvaMm ?? 0) >= 0.2 || h.luz === false)
              continue;
          if (!melhor || h.deltaT < melhor.deltaT || (h.deltaT === melhor.deltaT && h.urPct > melhor.urPct))
              melhor = h;
      }
      return melhor;
  }
  /**
   * Tendência de um dia-alvo a partir do histórico de rodadas. Sobe/cai quando a chance mudou 10 pontos
   * ou mais em relação à rodada anterior; com uma rodada só é "nova".
   */
  function tendenciaPrevisao(pontos) {
      const ps = [...pontos].sort((a, b) => (a.emissao < b.emissao ? -1 : a.emissao > b.emissao ? 1 : 0));
      const atual = ps[ps.length - 1];
      const anterior = ps.length > 1 ? ps[ps.length - 2] : undefined;
      const deltaProb = atual && anterior && atual.probPct !== null && anterior.probPct !== null ? Math.round(atual.probPct - anterior.probPct) : null;
      const deltaChuva = atual && anterior && atual.chuvaMm !== null && anterior.chuvaMm !== null ? Math.round((atual.chuvaMm - anterior.chuvaMm) * 10) / 10 : null;
      let direcao = ps.length < 2 ? "nova" : "estavel";
      if (deltaProb !== null && deltaProb >= 10)
          direcao = "subindo";
      else if (deltaProb !== null && deltaProb <= -10)
          direcao = "caindo";
      else if (deltaProb === null && deltaChuva !== null && ps.length >= 2)
          direcao = deltaChuva >= 3 ? "subindo" : deltaChuva <= -3 ? "caindo" : "estavel";
      const prob = atual?.probPct ?? 0;
      const concord = atual && atual.modelos && atual.comChuva !== null && atual.comChuva !== undefined ? (100 * atual.comChuva) / atual.modelos : prob;
      const ultimas = ps.slice(-3).map((p) => p.probPct).filter((x) => x !== null);
      const estab = ultimas.length >= 2 ? Math.max(0, 100 - 2 * (Math.max(...ultimas) - Math.min(...ultimas))) : 50;
      const confianca = Math.round(0.5 * prob + 0.3 * concord + 0.2 * estab);
      const nivel = confianca >= 70 ? "alta" : confianca >= 45 ? "media" : "baixa";
      const seq = ps.slice(-4).map((p) => (p.probPct === null ? (p.chuvaMm === null ? "?" : p.chuvaMm.toFixed(0) + " mm") : Math.round(p.probPct) + "%")).join(" → ");
      const rot = { subindo: "subindo", caindo: "caindo", estavel: "estável", nova: "primeira rodada" };
      return { pontos: ps, emissoes: ps.length, deltaProb, deltaChuva, direcao, confianca, nivel, texto: seq + " · " + rot[direcao] };
  }
  /** Previsão sazonal do NCEP (CFSv2): diária, até 9 meses; aqui 61 dias. */
  function urlOpenMeteoSazonal(latitude, longitude, fuso, dias = 61) {
      return ("https://seasonal-api.open-meteo.com/v1/seasonal?latitude=" + latitude + "&longitude=" + longitude +
          "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,shortwave_radiation_sum" +
          "&timezone=" + encodeURIComponent(fuso) + "&forecast_days=" + dias);
  }
  /** Resposta sazonal (`daily.<var>`, `daily.<var>_member01`…) → um item por dia com a média das rodadas. */
  function lerSazonal(json) {
      const d = json?.daily;
      if (!d || !Array.isArray(d["time"]))
          throw new Error("Sazonal: resposta sem a série diária.");
      const colunas = (base) => Object.keys(d).filter((k) => k === base || new RegExp("^" + base + "_member\\d+$").test(k));
      const vars = { chuvaMm: colunas("precipitation_sum"), tmax: colunas("temperature_2m_max"), tmin: colunas("temperature_2m_min"), radiacaoMJ: colunas("shortwave_radiation_sum") };
      if (!vars.chuvaMm.length && !vars.tmax.length)
          throw new Error("Sazonal: resposta sem chuva nem temperatura.");
      const r1 = (x) => Math.round(x * 10) / 10;
      const media = (ks, i) => {
          const v = ks.map((k) => num(d[k]?.[i])).filter((x) => x !== null);
          return v.length ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null;
      };
      const membros = Math.max(vars.chuvaMm.length, vars.tmax.length);
      return d["time"].map((t, i) => ({
          data: String(t).slice(0, 10),
          chuvaMm: media(vars.chuvaMm, i), tmax: media(vars.tmax, i), tmin: media(vars.tmin, i), radiacaoMJ: media(vars.radiacaoMJ, i),
          membros,
      }));
  }
  /**
   * Série de `n` dias depois de `hoje`: os dias cobertos pelos modelos (com número) entram deles; o resto
   * vem do sazonal. Dias sem nenhuma das duas fontes ficam de fora.
   */
  function montarLongoPrazo(dias, sazonal, hoje, n = 60) {
      const porDia = new Map();
      for (const d of dias)
          if (d.chuvaMm !== null && d.chuvaMm !== undefined)
              porDia.set(d.data, d);
      const saz = new Map();
      for (const s of sazonal)
          saz.set(s.data, s);
      const out = [];
      let data = hoje;
      for (let i = 0; i < n; i++) {
          data = somarDiasIso(data, 1);
          const m = porDia.get(data);
          if (m) {
              out.push({ data, fonte: "modelos", chuvaMm: m.chuvaMm, probPct: m.probPct, tmax: m.tmax, tmin: m.tmin, radiacaoMJ: m.radiacaoMJ ?? null });
              continue;
          }
          const s = saz.get(data);
          if (s)
              out.push({ data, fonte: "sazonal", chuvaMm: s.chuvaMm, probPct: null, tmax: s.tmax, tmin: s.tmin, radiacaoMJ: s.radiacaoMJ });
      }
      return out;
  }
  const somarDiasIso = (data, k) => new Date(Date.parse(data + "T00:00:00Z") + k * 86400000).toISOString().slice(0, 10);
  // ---- src/motor/sol.ts ----
  /**
   * Nascer e pôr do sol e crepúsculo civil (primeira e última luz) para um lugar e um dia — algoritmo
   * simplificado da NOAA, erro de poucos minutos. Serve para a pulverização aérea, que só acontece com luz.
   */
  
  const RAD = Math.PI / 180;
  const J2000 = 2451545.0;
  /** Dia juliano às 0h UTC de uma data ISO. */
  function julianoDe(data) {
      return Date.parse(data + "T00:00:00Z") / 86400000 + 2440587.5;
  }
  /** Instantes (ms UTC) em que o sol cruza o ângulo `anguloGraus` abaixo (negativo) do horizonte. */
  function cruzamentos(data, latitude, longitude, anguloGraus) {
      const n = Math.round(julianoDe(data) - J2000 + 0.5);
      const jEstrela = n - longitude / 360;
      const M = ((357.5291 + 0.98560028 * jEstrela) % 360 + 360) % 360;
      const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
      const lambda = ((M + C + 180 + 102.9372) % 360 + 360) % 360;
      const jTransito = J2000 + jEstrela + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
      const declinacao = Math.asin(Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD));
      const cosW = (Math.sin(anguloGraus * RAD) - Math.sin(latitude * RAD) * Math.sin(declinacao)) / (Math.cos(latitude * RAD) * Math.cos(declinacao));
      if (cosW > 1 || cosW < -1)
          return null;
      const w = Math.acos(cosW) / RAD;
      const paraMs = (jd) => (jd - 2440587.5) * 86400000;
      return [paraMs(jTransito - w / 360), paraMs(jTransito + w / 360)];
  }
  const horaMinutoLocal_ = (ms, fuso) => paraLocal(ms, fuso).slice(11, 16);
  /** Primeira luz (crepúsculo civil, sol a −6°), nascer, pôr e última luz, em hora local do fuso. */
  function luzDoDia(data, latitude, longitude, fuso) {
      const sol = cruzamentos(data, latitude, longitude, -0.833);
      const civil = cruzamentos(data, latitude, longitude, -6);
      return {
          data,
          primeiraLuz: civil ? horaMinutoLocal_(civil[0], fuso) : null,
          nascer: sol ? horaMinutoLocal_(sol[0], fuso) : null,
          por: sol ? horaMinutoLocal_(sol[1], fuso) : null,
          ultimaLuz: civil ? horaMinutoLocal_(civil[1], fuso) : null,
      };
  }
  /** Função "tem luz nessa hora?" para marcar as horas previstas: `quando` = "YYYY-MM-DDTHH:00" local. */
  function marcadorDeLuz(latitude, longitude, fuso) {
      const cache = new Map();
      return (quando) => {
          const data = quando.slice(0, 10);
          let l = cache.get(data);
          if (!l) {
              l = luzDoDia(data, latitude, longitude, fuso);
              cache.set(data, l);
          }
          if (!l.primeiraLuz || !l.ultimaLuz)
              return true;
          const h = quando.slice(11, 16);
          // a hora prevista vale de HH:00 a HH:59: conta como luz se qualquer parte dela tem luz
          const fim = h.slice(0, 2) + ":59";
          return fim >= l.primeiraLuz && h <= l.ultimaLuz;
      };
  }
  // ---- src/motor/pesos.ts ----
  const dias = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
  const r2 = (x) => Math.round(x * 100) / 100;
  /** Calcula o placar e os pesos. `hoje` é a data local; só entram alvos anteriores a hoje. */
  function calcularPesos(registros, observacoes, hoje, op = {}) {
      const janela = op.janelaDias ?? 30, meiaVida = op.meiaVidaDias ?? 7, antMax = op.antecedenciaMax ?? 7, minimo = op.minimoDias ?? 5;
      const obs = new Map();
      for (const o of observacoes)
          obs.set(o.data, o);
      const acum = new Map();
      const alvosGerais = new Set();
      for (const r of registros) {
          if (r.alvo >= hoje)
              continue;
          const idade = dias(r.alvo, hoje);
          if (idade > janela)
              continue;
          const ant = dias(r.emissao, r.alvo);
          if (ant < 1 || ant > antMax)
              continue;
          const o = obs.get(r.alvo);
          if (!o)
              continue;
          const w = Math.pow(0.5, idade / meiaVida);
          let a = acum.get(r.modelo);
          if (!a) {
              a = { wChuva: 0, eChuva: 0, wTemp: 0, eTemp: 0, wSim: 0, acertos: 0, n: 0, alvos: new Set() };
              acum.set(r.modelo, a);
          }
          let contou = false;
          if (r.chuvaMm !== null && o.chuvaMm !== null) {
              a.wChuva += w;
              a.eChuva += w * Math.abs(r.chuvaMm - o.chuvaMm);
              a.wSim += w;
              if ((r.chuvaMm >= 1) === (o.chuvaMm >= 1))
                  a.acertos += w;
              contou = true;
          }
          const erros = [];
          if (r.tmax !== null && o.tmax !== null)
              erros.push(Math.abs(r.tmax - o.tmax));
          if (r.tmin !== null && o.tmin !== null)
              erros.push(Math.abs(r.tmin - o.tmin));
          if (erros.length) {
              a.wTemp += w;
              a.eTemp += (w * erros.reduce((s, x) => s + x, 0)) / erros.length;
              contou = true;
          }
          if (contou) {
              a.n++;
              a.alvos.add(r.alvo);
              alvosGerais.add(r.alvo);
          }
      }
      const placar = [];
      for (const [modelo, a] of acum) {
          if (!a.n)
              continue;
          placar.push({
              modelo, n: a.n,
              maeChuva: a.wChuva > 0 ? r2(a.eChuva / a.wChuva) : null,
              maeTemp: a.wTemp > 0 ? r2(a.eTemp / a.wTemp) : null,
              acertoChuvaPct: a.wSim > 0 ? Math.round((100 * a.acertos) / a.wSim) : null,
              peso: 0,
          });
      }
      const suficiente = alvosGerais.size >= minimo && placar.length >= 2;
      if (!suficiente) {
          // sem história: todos iguais (a lista pode estar vazia; quem consome trata)
          const n = placar.length || 1;
          for (const p of placar)
              p.peso = r2(1 / n);
          return { calculadoEm: hoje, diasComparados: alvosGerais.size, suficiente: false, modelos: placar.sort((x, y) => x.modelo.localeCompare(y.modelo)) };
      }
      // pontuação: quanto menor o erro em relação à mediana dos modelos, maior o peso (chuva 60 %, temperatura 40 %)
      const mediana = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
      const medChuva = mediana(placar.map((p) => p.maeChuva).filter((x) => x !== null));
      const medTemp = mediana(placar.map((p) => p.maeTemp).filter((x) => x !== null));
      const razao = (ref, x) => (x === null ? 1 : (ref + 0.5) / (x + 0.5)); // +0,5 evita dividir por zero e exageros
      const bruto = placar.map((p) => {
          const s = 0.6 * razao(medChuva, p.maeChuva) + 0.4 * razao(medTemp, p.maeTemp);
          return Math.max(0.33, Math.min(3, s * s)); // ao quadrado para separar; entre 1/3 e 3× do peso igual
      });
      const soma = bruto.reduce((s, x) => s + x, 0);
      placar.forEach((p, i) => { p.peso = r2(bruto[i] / soma); });
      return { calculadoEm: hoje, diasComparados: alvosGerais.size, suficiente: true, modelos: placar.sort((x, y) => y.peso - x.peso) };
  }
  /**
   * Consenso ponderado de um dia: média dos modelos pela pontuação do placar. Modelo sem número no dia fica de
   * fora e os pesos se renormalizam. A chance = parcela ponderada dos modelos com ≥ 1 mm, misturada meio a meio
   * com o ensemble quando ele existe.
   */
  function consensoPonderado(dia, pesos) {
      if (!dia.modelos || dia.modelos.length < 2)
          return null;
      const peso = new Map();
      if (pesos && pesos.suficiente)
          for (const p of pesos.modelos)
              peso.set(p.modelo, p.peso);
      let sw = 0, chuva = 0, swT = 0, tmax = 0, tmin = 0, comChuva = 0, n = 0;
      for (const m of dia.modelos) {
          const w = peso.size ? (peso.get(m.nome) ?? 0.5 / peso.size) : 1; // modelo novo no placar: meio peso
          if (m.chuvaMm !== null) {
              sw += w;
              chuva += w * m.chuvaMm;
              if (m.chuvaMm >= 1)
                  comChuva += w;
              n++;
          }
          if (m.tmax !== null && m.tmin !== null) {
              swT += w;
              tmax += w * m.tmax;
              tmin += w * m.tmin;
          }
      }
      if (!sw)
          return null;
      const r1 = (x) => Math.round(x * 10) / 10;
      let prob = Math.round((100 * comChuva) / sw);
      if (dia.ensemble)
          prob = Math.round((dia.ensemble.probPct + prob) / 2);
      return { chuvaMm: r1(chuva / sw), probPct: prob, tmax: swT ? r1(tmax / swT) : null, tmin: swT ? r1(tmin / swT) : null, modelos: n };
  }
  /**
   * Aplica o consenso aos dias: `chuvaMm`, `probPct`, `tmax` e `tmin` passam a ser os ponderados e os valores
   * do "melhor ajuste" ficam guardados em `modeloMm`/`probModeloPct`. Sem placar suficiente, não mexe.
   */
  function aplicarPesos(dias, pesos) {
      if (!pesos || !pesos.suficiente)
          return dias;
      return dias.map((d) => {
          const c = consensoPonderado(d, pesos);
          if (!c)
              return d;
          const e = { ...d, consenso: c, modeloMm: d.chuvaMm, chuvaMm: c.chuvaMm };
          if (c.probPct !== null) {
              if (e.probModeloPct === undefined)
                  e.probModeloPct = d.probPct;
              e.probPct = c.probPct;
          }
          if (c.tmax !== null && c.tmin !== null) {
              e.tmax = c.tmax;
              e.tmin = c.tmin;
          }
          return e;
      });
  }
  /** Chance abaixo disto = "não chove"; acima = "chove"; no meio a previsão ficou em cima do muro. */
  const CHANCE_SECO_PCT = 30;
  const CHANCE_CHUVA_PCT = 70;
  const CHUVA_CONTA_MM = 1;
  /** Veredito de um dia-alvo: compara chance e quantidade previstas com o medido. */
  function vereditoPrevisao(previstoMm, probPct, medidoMm) {
      const choveu = medidoMm >= CHUVA_CONTA_MM;
      const indefinida = probPct !== null && probPct >= CHANCE_SECO_PCT && probPct < CHANCE_CHUVA_PCT;
      const disseChuva = probPct !== null ? probPct >= CHANCE_CHUVA_PCT : previstoMm >= CHUVA_CONTA_MM;
      const acertoChuva = !indefinida && choveu === disseChuva;
      const n1 = (x) => x.toFixed(1).replace(".", ",");
      const chance = probPct !== null ? Math.round(probPct) + "%" : n1(previstoMm) + " mm";
      let acertoQtd = null;
      let veredito, texto;
      if (indefinida) {
          veredito = "indefinida";
          texto = (choveu ? "choveu " + n1(medidoMm) + " mm" : "não choveu") + "; a previsão ficou em cima do muro (" + chance + ")";
      }
      else if (!choveu && !disseChuva) {
          veredito = "acertou";
          texto = "não choveu, como previsto (" + chance + ")";
      }
      else if (!choveu && disseChuva) {
          veredito = "errou";
          texto = "não choveu; a previsão dava " + chance + (previstoMm >= CHUVA_CONTA_MM ? " e " + n1(previstoMm) + " mm" : "");
      }
      else if (choveu && !disseChuva) {
          veredito = "errou";
          texto = "choveu " + n1(medidoMm) + " mm; a previsão dava só " + chance;
      }
      else {
          acertoQtd = Math.abs(previstoMm - medidoMm) <= Math.max(3, 0.5 * previstoMm);
          veredito = acertoQtd ? "acertou" : "parcial";
          texto = "choveu " + n1(medidoMm) + " mm; previsto " + n1(previstoMm) + " mm (" + chance + ")" + (acertoQtd ? "" : medidoMm > previstoMm ? ": veio mais" : ": veio menos");
      }
      return { previstoMm, probPct, medidoMm, choveu, disseChuva, indefinida, acertoChuva, acertoQtd, veredito, texto };
  }
  // ---- src/motor/inmet.ts ----
  /**
   * Estações automáticas do INMET (API pública apitempo.inmet.gov.br): lista de estações, as mais próximas de um
   * ponto e as medições horárias agregadas por dia local. Servem para confirmar a chuva da estação da fazenda
   * e para calibrar os modelos quando a estação falha.
   */
  
  const INMET_ESTACOES_URL = "https://apitempo.inmet.gov.br/estacoes/T";
  const numInmet_ = (v) => {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.replace(",", ".")) : NaN;
      return Number.isFinite(n) ? n : null;
  };
  /** Resposta de /estacoes/T → lista limpa. */
  function lerEstacoesInmet(json) {
      if (!Array.isArray(json))
          throw new Error("INMET: lista de estações inválida.");
      const out = [];
      for (const e of json) {
          const lat = numInmet_(e["VL_LATITUDE"]), lon = numInmet_(e["VL_LONGITUDE"]);
          if (!e["CD_ESTACAO"] || lat === null || lon === null)
              continue;
          out.push({ codigo: String(e["CD_ESTACAO"]), nome: String(e["DC_NOME"] ?? ""), uf: String(e["SG_ESTADO"] ?? ""), latitude: lat, longitude: lon, situacao: String(e["CD_SITUACAO"] ?? "") });
      }
      return out;
  }
  /** Distância em km entre dois pontos (haversine). */
  function distanciaKm(lat1, lon1, lat2, lon2) {
      const R = 6371, r = Math.PI / 180;
      const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(a));
  }
  /** As `n` estações mais próximas de um ponto, com a distância. */
  function estacoesProximas(lista, latitude, longitude, n = 5) {
      return lista
          .map((e) => ({ ...e, distanciaKm: Math.round(distanciaKm(latitude, longitude, e.latitude, e.longitude)) }))
          .sort((a, b) => a.distanciaKm - b.distanciaKm)
          .slice(0, n);
  }
  /** Medições horárias de uma estação entre duas datas (AAAA-MM-DD, em UTC como o INMET guarda). */
  function urlInmetEstacao(ini, fim, codigo) {
      return "https://apitempo.inmet.gov.br/estacao/" + ini + "/" + fim + "/" + encodeURIComponent(codigo);
  }
  /**
   * Resposta horária (`DT_MEDICAO` + `HR_MEDICAO` em UTC, `CHUVA`, `TEM_MAX`, `TEM_MIN`) → um item por dia LOCAL.
   * Também aceita a resposta diária (`CHUVA`, `TEMP_MAX`, `TEMP_MIN`, sem hora).
   */
  function lerInmetEstacao(json, fuso) {
      if (!Array.isArray(json))
          throw new Error("INMET: medições da estação inválidas.");
      const porDia = new Map();
      for (const l of json) {
          const dt = String(l["DT_MEDICAO"] ?? "").slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dt))
              continue;
          const hr = l["HR_MEDICAO"];
          let dia = dt;
          if (hr !== undefined && hr !== null && String(hr) !== "") {
              const h = String(hr).padStart(4, "0");
              const utcMs = Date.parse(dt + "T" + h.slice(0, 2) + ":" + h.slice(2, 4) + ":00Z");
              if (!Number.isFinite(utcMs))
                  continue;
              // a hora do INMET é o FIM do intervalo medido: a chuva "01:00 UTC" caiu entre 00 e 01 → conta no dia da hora anterior
              dia = paraLocal(utcMs - 1, fuso).slice(0, 10);
          }
          const chuva = numInmet_(l["CHUVA"]);
          const tmax = numInmet_(l["TEM_MAX"] ?? l["TEMP_MAX"]), tmin = numInmet_(l["TEM_MIN"] ?? l["TEMP_MIN"]);
          let d = porDia.get(dia);
          if (!d) {
              d = { chuva: null, tmax: null, tmin: null, horas: 0 };
              porDia.set(dia, d);
          }
          if (chuva !== null)
              d.chuva = (d.chuva ?? 0) + chuva;
          if (tmax !== null)
              d.tmax = d.tmax === null ? tmax : Math.max(d.tmax, tmax);
          if (tmin !== null)
              d.tmin = d.tmin === null ? tmin : Math.min(d.tmin, tmin);
          d.horas++;
      }
      const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
      return [...porDia.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
          .map(([data, d]) => ({ data, chuvaMm: r1(d.chuva), tmax: r1(d.tmax), tmin: r1(d.tmin), horas: d.horas }));
  }
  /**
   * Junta a estação da fazenda com o INMET: a estação manda; dias que ela não tem (ou sem chuva medida) vêm do
   * INMET. Dias incompletos do INMET (menos de 20 horas) não entram como fonte.
   */
  function juntarObservacoes(estacao, inmet) {
      const porDia = new Map();
      for (const e of estacao)
          porDia.set(e.data, { ...e, fonte: "estacao" });
      for (const i of inmet) {
          const x = porDia.get(i.data);
          if (x) {
              x.chuvaInmetMm = i.chuvaMm;
              if (x.chuvaMm === null && i.horas >= 20)
                  x.chuvaMm = i.chuvaMm;
              if (x.tmax === null)
                  x.tmax = i.tmax;
              if (x.tmin === null)
                  x.tmin = i.tmin;
              continue;
          }
          if (i.horas >= 20)
              porDia.set(i.data, { data: i.data, chuvaMm: i.chuvaMm, tmax: i.tmax, tmin: i.tmin, fonte: "inmet", chuvaInmetMm: i.chuvaMm });
      }
      return [...porDia.values()].sort((a, b) => (a.data < b.data ? -1 : 1));
  }
  // ---- src/motor/sinais.ts ----
  const LIMIARES_SINAIS = { oesteMinPct: 40, norteMinPct: 40, quedaPressaoHpa: 2, chuvaContaMm: 1 };
  const SETORES = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  /** Oeste "com uma variação pequena": de sudoeste a noroeste (SW, WSW, W, WNW, NW). */
  const OESTE = new Set(["SW", "WSW", "W", "WNW", "NW"]);
  /** Norte com uma variação pequena: NNW, N, NNE. */
  const NORTE = new Set(["NNW", "N", "NNE"]);
  const PALPITE = { oeste: 1.5, pressao: 1.3, norte: 0.7 };
  const DIAS_PARA_CONFIAR = 40;
  const FATOR_MIN = 0.4, FATOR_MAX = 3;
  const umaCasaSinal_ = (x) => Math.round(x * 10) / 10;
  function setorDoVento(graus) {
      return SETORES[Math.round((((graus % 360) + 360) % 360) / 22.5) % 16];
  }
  /** Resume as leituras de um dia (e as de ontem, para a variação da pressão). */
  function sinalDoDia(data, hoje, ontem = []) {
      const cont = new Array(16).fill(0);
      let comVento = 0, oeste = 0, norte = 0, leituras = 0;
      const pressoes = [];
      for (const l of hoje) {
          const temDir = l.direcaoGraus !== null && Number.isFinite(l.direcaoGraus);
          const temP = l.pressaoHpa !== null && Number.isFinite(l.pressaoHpa);
          if (!temDir && !temP)
              continue;
          leituras++;
          if (temP)
              pressoes.push(l.pressaoHpa);
          if (temDir && (l.ventoMs ?? 0) * 3.6 >= 3) {
              comVento++;
              const s = setorDoVento(l.direcaoGraus);
              cont[SETORES.indexOf(s)]++;
              if (OESTE.has(s))
                  oeste++;
              if (NORTE.has(s))
                  norte++;
          }
      }
      const media = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
      const pHoje = media(pressoes);
      const pOntem = media(ontem.map((l) => l.pressaoHpa).filter((x) => x !== null && Number.isFinite(x)));
      let idx = -1, maior = 0;
      cont.forEach((n, i) => { if (n > maior) {
          maior = n;
          idx = i;
      } });
      return {
          data,
          oestePct: comVento ? Math.round((100 * oeste) / comVento) : null,
          nortePct: comVento ? Math.round((100 * norte) / comVento) : null,
          direcao: idx >= 0 ? SETORES[idx] : null,
          pressaoMediaHpa: pHoje === null ? null : umaCasaSinal_(pHoje),
          pressao24hHpa: pHoje === null || pOntem === null ? null : umaCasaSinal_(pHoje - pOntem),
          leituras,
          chuvaDepoisMm: null,
      };
  }
  function temOeste(s, lim = LIMIARES_SINAIS) {
      return s.oestePct === null ? null : s.oestePct >= lim.oesteMinPct;
  }
  function temNorte(s, lim = LIMIARES_SINAIS) {
      return s.nortePct === null || s.nortePct === undefined ? null : s.nortePct >= lim.norteMinPct;
  }
  function temPressaoCaindo(s, lim = LIMIARES_SINAIS) {
      return s.pressao24hHpa === null ? null : s.pressao24hHpa <= -lim.quedaPressaoHpa;
  }
  function aprenderUm(hist, presente, palpite, pesoDado, lim) {
      let com = 0, comChuva = 0, sem = 0, semChuva = 0;
      for (const s of hist) {
          const p = presente(s);
          if (p === null || s.chuvaDepoisMm === null)
              continue;
          const choveu = s.chuvaDepoisMm >= lim.chuvaContaMm;
          if (p) {
              com++;
              if (choveu)
                  comChuva++;
          }
          else {
              sem++;
              if (choveu)
                  semChuva++;
          }
      }
      // razão de verossimilhança P(sinal | chuva) / P(sinal | seca), suavizada (+1 em cada conta) para não explodir com poucos dias
      const chuva = comChuva + semChuva, seca = com + sem - chuva;
      const pSinalChuva = (comChuva + 1) / (chuva + 2), pSinalSeca = (com - comChuva + 1) / (seca + 2);
      const doDado = Math.min(FATOR_MAX, Math.max(FATOR_MIN, pSinalChuva / pSinalSeca));
      // mistura (em log) o palpite inicial com o que o dado diz, conforme o histórico cresce
      const fator = Math.exp((1 - pesoDado) * Math.log(palpite) + pesoDado * Math.log(doDado));
      return {
          com, comChuva, sem, semChuva,
          chuvaComPct: com >= 3 ? Math.round((100 * comChuva) / com) : null,
          chuvaSemPct: sem >= 3 ? Math.round((100 * semChuva) / sem) : null,
          fator: Math.round(fator * 100) / 100,
      };
  }
  /** Aprende com o histórico (dias com `chuvaDepoisMm` conhecido). */
  function aprenderSinais(hist, lim = LIMIARES_SINAIS) {
      const validos = hist.filter((s) => s.chuvaDepoisMm !== null && (s.oestePct !== null || s.pressao24hHpa !== null));
      const pesoDado = Math.min(1, validos.length / DIAS_PARA_CONFIAR);
      const comChuva = validos.filter((s) => s.chuvaDepoisMm >= lim.chuvaContaMm).length;
      return {
          dias: validos.length,
          basePct: validos.length >= 3 ? Math.round((100 * comChuva) / validos.length) : null,
          oeste: aprenderUm(validos, (s) => temOeste(s, lim), PALPITE.oeste, pesoDado, lim),
          pressao: aprenderUm(validos, (s) => temPressaoCaindo(s, lim), PALPITE.pressao, pesoDado, lim),
          norte: aprenderUm(validos, (s) => temNorte(s, lim), PALPITE.norte, pesoDado, lim),
          pesoDado: Math.round(pesoDado * 100) / 100,
          limiares: lim,
      };
  }
  /** Preenche `chuvaDepoisMm` (chuva de D+1 e D+2) com o que a estação mediu. */
  function completarChuvaDepois(hist, chuvaPorDia, proximoDia) {
      return hist.map((s) => {
          if (s.chuvaDepoisMm !== null)
              return s;
          const a = chuvaPorDia.get(proximoDia(s.data, 1)), b = chuvaPorDia.get(proximoDia(s.data, 2));
          if (a === undefined || a === null || b === undefined || b === null)
              return s;
          return { ...s, chuvaDepoisMm: umaCasaSinal_(a + b) };
      });
  }
  /**
   * Aplica o sinal de hoje à chance de amanhã e depois de amanhã. Só mexe na `probPct` (guarda a dos modelos em
   * `sinalEstacao.probModelosPct`); a chuva em mm dos modelos fica como está.
   */
  function aplicarSinais(dias, hojeSinal, ap, hoje, proximoDia) {
      if (!hojeSinal)
          return dias;
      const oeste = temOeste(hojeSinal, ap.limiares) === true;
      const cai = temPressaoCaindo(hojeSinal, ap.limiares) === true;
      const norte = temNorte(hojeSinal, ap.limiares) === true;
      if (!oeste && !cai && !norte)
          return dias;
      const fator = (oeste ? ap.oeste.fator : 1) * (cai ? ap.pressao.fator : 1) * (norte ? ap.norte.fator : 1);
      const alvos = new Set([proximoDia(hoje, 1), proximoDia(hoje, 2)]);
      return dias.map((d) => {
          if (!alvos.has(d.data) || d.probPct === null || d.probPct === undefined)
              return d;
          const p = Math.min(0.98, Math.max(0.02, d.probPct / 100));
          const odds = (p / (1 - p)) * fator;
          const novo = Math.round((100 * odds) / (1 + odds));
          const aplicado = { oeste, pressaoCai: cai, norte, fator: Math.round(fator * 100) / 100, probModelosPct: d.probPct };
          return { ...d, probPct: novo, sinalEstacao: aplicado };
      });
  }
  /** Frase curta do sinal de hoje: "vento de oeste (62% do dia) · pressão −3,1 hPa em 24 h · vento norte (55% do dia)". Vazia sem sinal. */
  function textoSinalHoje(s, lim = LIMIARES_SINAIS) {
      if (!s)
          return "";
      const partes = [];
      if (temOeste(s, lim))
          partes.push(`vento de oeste (${s.oestePct}% do dia)`);
      if (temPressaoCaindo(s, lim))
          partes.push(`pressão ${String(s.pressao24hHpa).replace(".", ",")} hPa em 24 h`);
      if (temNorte(s, lim))
          partes.push(`vento norte (${s.nortePct}% do dia)`);
      return partes.join(" · ");
  }
  /** O que a estação aprendeu, em uma frase. */
  function textoAprendizado(ap) {
      if (ap.dias < 3)
          return "a estação ainda não tem dias suficientes para medir esses sinais";
      const um = (nome, a) => a.chuvaComPct === null ? `${nome}: poucos dias com o sinal` : `${nome}: choveu nos 2 dias seguintes em ${a.chuvaComPct}% dos ${a.com} dias com o sinal` + (a.chuvaSemPct === null ? "" : ` (${a.chuvaSemPct}% sem ele)`);
      return `${ap.dias} dias medidos · ${um("vento de oeste", ap.oeste)} · ${um("pressão caindo", ap.pressao)} · ${um("vento norte", ap.norte)}`;
  }
  // ---- src/motor/ciclo.ts ----
  /**
   * Resumo meteorológico do ciclo de uma área (pivô ou talhão): graus-dia, horas de luz, chuva, ET₀ e extremos
   * do plantio até o dia do cálculo. É o "relatório do ciclo" — serve também para talhão sem pivô.
   */
  
  
  const TEMP_DIA_QUENTE = 32;
  const TEMP_DIA_FRIO = 10;
  function resumoCiclo(cultura, plantio, ate, latitude, clima, et0PorDia, grausDiaCiclo) {
      const porData = new Map(clima.map((d) => [d.data, d]));
      const serie = [];
      let gdAcum = 0, foto = 0, sol = 0, temSol = false, chuva = 0, diasChuva = 0, et0 = 0, tmaxAbs = -Infinity, tminAbs = Infinity, somaT = 0, nT = 0, quentes = 0, frios = 0, comClima = 0;
      let fotoHoje = 0, solHoje = null;
      for (let t = Date.parse(plantio + "T00:00:00Z"); t <= Date.parse(ate + "T00:00:00Z"); t += 86400000) {
          const data = new Date(t).toISOString().slice(0, 10);
          const fp = fotoperiodoH(latitude, data);
          foto += fp;
          fotoHoje = fp;
          const d = porData.get(data);
          if (!d || !Number.isFinite(d.tmed))
              continue;
          comClima++;
          const gd = grausDiaDoDia(cultura, d.tmed);
          gdAcum += gd;
          if (d.horasSol !== undefined) {
              sol += d.horasSol;
              temSol = true;
              solHoje = d.horasSol;
          }
          chuva += d.chuva;
          if (d.chuva >= 1)
              diasChuva++;
          const e = et0PorDia.get(data) ?? 0;
          et0 += e;
          if (d.tmax > tmaxAbs)
              tmaxAbs = d.tmax;
          if (d.tmin < tminAbs)
              tminAbs = d.tmin;
          somaT += d.tmed;
          nT++;
          if (d.tmax >= TEMP_DIA_QUENTE)
              quentes++;
          if (d.tmin <= TEMP_DIA_FRIO)
              frios++;
          serie.push({ data, gd: Math.round(gd * 10) / 10, gdAcum: Math.round(gdAcum), fotoperiodo: Math.round(fp * 100) / 100, horasSol: d.horasSol ?? null, chuva: d.chuva, et0: Math.round(e * 100) / 100, tmax: d.tmax, tmin: d.tmin });
      }
      const fim = fimDoCicloDas(cultura);
      const dias = das(ate, plantio) + 1;
      return {
          plantio, ate, dias, diasComClima: comClima,
          grausDia: Math.round(gdAcum),
          grausDiaCiclo: grausDiaCiclo ?? null,
          fracaoGrausDia: grausDiaCiclo ? Math.round((gdAcum / grausDiaCiclo) * 1000) / 1000 : null,
          tBaseC: cultura.tBaseC ?? null,
          fotoperiodoHojeH: Math.round(fotoHoje * 100) / 100,
          fotoperiodoAcumH: Math.round(foto),
          horasSolAcumH: temSol ? Math.round(sol) : null,
          horasSolHojeH: solHoje,
          chuvaMm: Math.round(chuva * 10) / 10,
          diasComChuva: diasChuva,
          et0Mm: Math.round(et0 * 10) / 10,
          tmaxAbs: nT ? tmaxAbs : NaN,
          tminAbs: nT ? tminAbs : NaN,
          tmedia: nT ? Math.round((somaT / nT) * 10) / 10 : NaN,
          diasQuentes: quentes,
          diasFrios: frios,
          fimCicloDas: fim,
          faltamDias: fim - das(ate, plantio),
          serie,
      };
  }
  // ---- src/motor/reservatorio.ts ----
  const DIAS_NIVEL_VELHO = 7;
  const DIAS_AUTONOMIA_ATENCAO = 3;
  const r0 = (x) => Math.round(x);
  const r1 = (x) => Math.round(x * 10) / 10;
  /** m³ brutos de uma lâmina líquida num pivô. */
  function retiradaM3(p, liquidaMm) {
      const ef = p.eficienciaPct > 0 ? p.eficienciaPct / 100 : 1;
      return (liquidaMm / ef) * p.areaHa * 10;
  }
  function balancoReservatorio(r, niveis, retiradas, pivos, dia, previsao = [], chuvaMinimaMm = CHUVA_MINIMA_EFETIVA_MM) {
      const reposicaoDiaM3 = Math.max(0, r.bombaM3h) * Math.max(0, r.horasBombaDia);
      const ultimo = niveis.filter((n) => n.data <= dia).sort((a, b) => (a.data < b.data ? -1 : 1)).pop() ?? null;
      let volumeM3 = null, reposicao = 0, retirado = 0, diasDesde = null;
      if (ultimo) {
          diasDesde = das(dia, ultimo.data);
          reposicao = reposicaoDiaM3 * diasDesde;
          retirado = retiradas.filter((x) => x.data > ultimo.data && x.data <= dia).reduce((t, x) => t + x.m3, 0);
          volumeM3 = Math.min(r.volumeUtilM3, Math.max(0, (ultimo.pct / 100) * r.volumeUtilM3 + reposicao - retirado));
      }
      const demandaDiaM3 = pivos.reduce((t, p) => t + retiradaM3(p, p.etcMm ?? 0), 0);
      const pedidoHojeM3 = pivos.reduce((t, p) => t + (p.pedidoBrutoMm ? p.pedidoBrutoMm * p.areaHa * 10 : 0), 0);
      const areaHa = pivos.reduce((t, p) => t + p.areaHa, 0);
      const disponivel = volumeM3 === null ? null : Math.max(0, volumeM3 - r.reservaMinM3);
      const faltaHoje = disponivel === null ? 0 : Math.max(0, pedidoHojeM3 - disponivel);
      const cobreHoje = disponivel === null ? null : faltaHoje <= 0;
      const saldoDia = reposicaoDiaM3 - demandaDiaM3;
      let diasAutonomia = null, diasAteEncher = null;
      if (disponivel !== null && saldoDia < 0)
          diasAutonomia = r1(disponivel / -saldoDia);
      if (volumeM3 !== null && saldoDia > 0 && volumeM3 < r.volumeUtilM3)
          diasAteEncher = r1((r.volumeUtilM3 - volumeM3) / saldoDia);
      // movimento de hoje
      const saidaHoje = retiradas.filter((x) => x.data === dia).reduce((t, x) => t + x.m3, 0);
      const saldoHoje = reposicaoDiaM3 - saidaHoje;
      // próximos dias: consumo = Kc × ET₀ prevista (menos a chuva útil prevista), bruto; volume dia a dia
      const prox = previsao.filter((d) => d.data > dia && d.et0Mm !== null && d.et0Mm !== undefined).slice(0, 7);
      const projecao = [];
      let vol = volumeM3, chegaNaReservaEm = null;
      for (const d of prox) {
          const chuva = chuvaEfetiva(d.chuvaMm ?? 0, chuvaMinimaMm);
          const consumo = pivos.reduce((t, p) => t + retiradaM3(p, Math.max(0, (p.kc ?? 0) * d.et0Mm - chuva)), 0);
          if (vol !== null) {
              vol = Math.min(r.volumeUtilM3, Math.max(0, vol + reposicaoDiaM3 - consumo));
              if (chegaNaReservaEm === null && vol <= r.reservaMinM3)
                  chegaNaReservaEm = d.data;
          }
          projecao.push({ data: d.data, consumoM3: r0(consumo), entradaM3: r0(reposicaoDiaM3), volumeM3: vol === null ? null : r0(vol), chuvaMm: d.chuvaMm ?? 0 });
      }
      const consumoPrevistoDiaM3 = projecao.length ? r0(projecao.reduce((t, d) => t + d.consumoM3, 0) / projecao.length) : null;
      const base = consumoPrevistoDiaM3 ?? demandaDiaM3;
      const horasBombaSugeridas = r.bombaM3h > 0 ? Math.min(24, r1(base / r.bombaM3h)) : null;
      let sugestao = "";
      if (!pivos.length)
          sugestao = "Nenhum pivô ligado a este reservatório: escolha-o em Fonte de água no cadastro do pivô.";
      else if (r.bombaM3h <= 0)
          sugestao = `Sem bomba de reposição cadastrada: o piscinão só esvazia (${n0_(base)} m³/dia previstos).`;
      else if (horasBombaSugeridas !== null && horasBombaSugeridas > r.horasBombaDia + 0.5)
          sugestao = `Pra segurar o nível, a bomba precisa de ${n1_(horasBombaSugeridas)} h/dia (hoje são ${n1_(r.horasBombaDia)} h): consumo previsto de ${n0_(base)} m³/dia contra ${n0_(reposicaoDiaM3)} m³/dia de entrada.`;
      else if (horasBombaSugeridas !== null && horasBombaSugeridas < r.horasBombaDia - 1 && volumeM3 !== null && volumeM3 >= r.volumeUtilM3 * 0.95)
          sugestao = `Piscinão cheio e consumo previsto de ${n0_(base)} m³/dia: ${n1_(horasBombaSugeridas)} h/dia de bomba bastam (economia de energia).`;
      else if (horasBombaSugeridas !== null)
          sugestao = `${n1_(r.horasBombaDia)} h/dia de bomba cobrem o consumo previsto de ${n0_(base)} m³/dia.`;
      if (chegaNaReservaEm)
          sugestao += ` Mantendo assim, chega na reserva em ${chegaNaReservaEm.slice(8, 10)}/${chegaNaReservaEm.slice(5, 7)}.`;
      const alertas = [];
      let semaforo = "bom";
      if (!ultimo) {
          alertas.push("Sem nível lançado: lance o nível do reservatório (%) para o cálculo valer.");
          semaforo = "sem";
      }
      else {
          if (diasDesde > DIAS_NIVEL_VELHO)
              alertas.push(`Nível lançado há ${diasDesde} dias: confira e lance de novo.`);
          if (volumeM3 <= r.reservaMinM3) {
              alertas.push("No volume de reserva: não dá pra puxar mais água.");
              semaforo = "ruim";
          }
          else if (cobreHoje === false) {
              alertas.push(`Falta água pra irrigação de hoje: ${r0(faltaHoje)} m³ a mais do que tem.`);
              semaforo = "ruim";
          }
          else if (diasAutonomia !== null && diasAutonomia < DIAS_AUTONOMIA_ATENCAO) {
              alertas.push(`Água pra ${diasAutonomia} dia(s) de irrigação: ligue a bomba mais tempo ou escalone os pivôs.`);
              semaforo = "atencao";
          }
          else if (diasDesde > DIAS_NIVEL_VELHO)
              semaforo = "atencao";
      }
      return {
          nome: r.nome, volumeUtilM3: r.volumeUtilM3, reservaMinM3: r.reservaMinM3,
          volumeM3: volumeM3 === null ? null : r0(volumeM3),
          pct: volumeM3 === null || r.volumeUtilM3 <= 0 ? null : r0((volumeM3 / r.volumeUtilM3) * 100),
          nivel: ultimo, diasDesdeNivel: diasDesde,
          reposicaoDesdeNivelM3: r0(reposicao), retiradoDesdeNivelM3: r0(retirado),
          reposicaoDiaM3: r0(reposicaoDiaM3), demandaDiaM3: r0(demandaDiaM3), areaHa: r1(areaHa),
          pivos: pivos.map((p) => p.nome),
          pedidoHojeM3: r0(pedidoHojeM3), cobreHoje, faltaHojeM3: r0(faltaHoje),
          horasParaCobrir: faltaHoje > 0 && r.bombaM3h > 0 ? r1(faltaHoje / r.bombaM3h) : null,
          diasAutonomia, diasAteEncher,
          saidaHojeM3: r0(saidaHoje), entradaHojeM3: r0(reposicaoDiaM3), saldoHojeM3: r0(saldoHoje),
          projecao, consumoPrevistoDiaM3, chegaNaReservaEm, horasBombaSugeridas, sugestao,
          semaforo, alertas,
      };
  }
  function n1_(x) {
      return (Math.round(x * 10) / 10).toString().replace(".", ",");
  }
  function n0_(x) {
      return Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  // ---- src/motor/boletim.ts ----
  /** Nome do boletim na comparação modelo a modelo. */
  const MODELO_BOLETIM = "RC-Model (boletim)";
  /** A partir de quantos dias seguidos sem chuva o boletim vira aviso de veranico. */
  const VERANICO_MIN_DIAS = 7;
  /** Dia com menos que isto conta como "sem chuva" no veranico. */
  const VERANICO_LIMIAR_MM = 1;
  /** Boletim com rodada mais velha que isto é avisado como velho. */
  const BOLETIM_VELHO_DIAS = 7;
  const ehData = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
  const numOuNull = (x) => (x === null || x === undefined || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : NaN);
  /** Confere o que o app mandou; devolve o boletim limpo (dias em ordem, sem repetidos) ou lança erro em português. */
  function validarBoletim(x, importadoEm) {
      const b = x;
      if (!b || typeof b !== "object")
          throw new Error("Boletim vazio.");
      if (!ehData(b.rodada))
          throw new Error("Boletim sem a data da rodada.");
      const cidade = String(b.cidade || "").trim().slice(0, 80);
      if (!cidade)
          throw new Error("Boletim sem a cidade.");
      if (!Array.isArray(b.dias) || !b.dias.length)
          throw new Error("Boletim sem dias.");
      if (b.dias.length > 120)
          throw new Error("Boletim com dias demais.");
      const porDia = new Map();
      for (const d of b.dias) {
          if (!d || !ehData(d.data))
              throw new Error("Boletim com dia sem data.");
          const chuva = numOuNull(d.chuvaMm), tmin = numOuNull(d.tmin), tmax = numOuNull(d.tmax);
          if (chuva === null || Number.isNaN(chuva) || chuva < 0 || chuva > 500)
              throw new Error(`Chuva inválida em ${d.data}.`);
          if (Number.isNaN(tmin) || Number.isNaN(tmax) || (tmin !== null && (tmin < -20 || tmin > 50)) || (tmax !== null && (tmax < -20 || tmax > 55)))
              throw new Error(`Temperatura inválida em ${d.data}.`);
          porDia.set(d.data, { data: d.data, chuvaMm: Math.round(chuva * 10) / 10, tmin: tmin === null ? null : Math.round(tmin * 10) / 10, tmax: tmax === null ? null : Math.round(tmax * 10) / 10 });
      }
      return {
          fonte: String(b.fonte || "Rural Clima RC-Model").trim().slice(0, 60),
          cidade, rodada: b.rodada, importadoEm,
          dias: [...porDia.values()].sort((a, c) => (a.data < c.data ? -1 : 1)),
      };
  }
  /** Maior sequência de dias sem chuva no boletim a partir de `hoje` (inclusive); null se menor que o mínimo. */
  function veranicoBoletim(dias, hoje, minDias = VERANICO_MIN_DIAS) {
      let melhor = null, atual = null;
      for (const d of [...dias].filter((x) => x.data >= hoje).sort((a, b) => (a.data < b.data ? -1 : 1))) {
          if (d.chuvaMm < VERANICO_LIMIAR_MM) {
              if (atual && somarDiasBoletim_(atual.ate, 1) === d.data) {
                  atual.ate = d.data;
                  atual.dias++;
              }
              else
                  atual = { dias: 1, de: d.data, ate: d.data, emCurso: d.data <= hoje };
              if (!melhor || atual.dias > melhor.dias)
                  melhor = atual;
          }
          else
              atual = null;
      }
      return melhor && melhor.dias >= minDias ? { ...melhor } : null;
  }
  /** Junta o boletim aos modelos de cada dia (como mais um modelo) e refaz a faixa/concordância. */
  function juntarBoletim(dias, boletim) {
      if (!boletim || !boletim.length)
          return dias;
      const porDia = new Map();
      for (const b of boletim)
          porDia.set(b.data, b);
      return dias.map((d) => {
          const b = porDia.get(d.data);
          const modelos = (d.modelos || []).filter((m) => m.nome !== MODELO_BOLETIM);
          if (!b)
              return modelos.length === (d.modelos || []).length ? d : { ...d, modelos };
          modelos.push({ nome: MODELO_BOLETIM, chuvaMm: b.chuvaMm, tmax: b.tmax, tmin: b.tmin });
          const e = { ...d, modelos };
          const f = modelos.length >= 2 ? faixaChuva(modelos) : undefined;
          if (f)
              e.faixaChuva = f;
          return e;
      });
  }
  /**
   * Série de `n` dias depois de `hoje`: modelos (até 14 dias) → boletim (até 45 dias) → sazonal.
   * É a `montarLongoPrazo` com o boletim no meio.
   */
  function montarLongoPrazoComBoletim(dias, sazonal, boletim, hoje, n = 60) {
      const porDia = new Map();
      for (const d of dias)
          if (d.chuvaMm !== null && d.chuvaMm !== undefined)
              porDia.set(d.data, d);
      const bol = new Map();
      for (const b of boletim || [])
          bol.set(b.data, b);
      const saz = new Map();
      for (const s of sazonal)
          saz.set(s.data, s);
      const out = [];
      let data = hoje;
      for (let i = 0; i < n; i++) {
          data = somarDiasBoletim_(data, 1);
          const m = porDia.get(data);
          if (m) {
              out.push({ data, fonte: "modelos", chuvaMm: m.chuvaMm, probPct: m.probPct, tmax: m.tmax, tmin: m.tmin, radiacaoMJ: m.radiacaoMJ ?? null });
              continue;
          }
          const b = bol.get(data);
          if (b) {
              out.push({ data, fonte: "boletim", chuvaMm: b.chuvaMm, probPct: null, tmax: b.tmax, tmin: b.tmin, radiacaoMJ: null });
              continue;
          }
          const s = saz.get(data);
          if (s)
              out.push({ data, fonte: "sazonal", chuvaMm: s.chuvaMm, probPct: null, tmax: s.tmax, tmin: s.tmin, radiacaoMJ: s.radiacaoMJ });
      }
      return out;
  }
  /** O que o app e o relatório mostram do boletim, já contado a partir de hoje. */
  function resumoBoletim(b, hoje) {
      const prox = b.dias.filter((d) => d.data >= hoje);
      const idade = Math.round((Date.parse(hoje + "T00:00:00Z") - Date.parse(b.rodada + "T00:00:00Z")) / 86400000);
      const r1 = (x) => Math.round(x * 10) / 10;
      return {
          cidade: b.cidade, rodada: b.rodada, diasRestantes: prox.length, ate: prox.length ? prox[prox.length - 1].data : null,
          chuvaMm: r1(prox.reduce((t, d) => t + d.chuvaMm, 0)),
          chuva15Mm: r1(prox.slice(0, 15).reduce((t, d) => t + d.chuvaMm, 0)),
          veranico: veranicoBoletim(b.dias, hoje), velho: idade > BOLETIM_VELHO_DIAS, idadeDias: idade,
      };
  }
  const somarDiasBoletim_ = (data, k) => new Date(Date.parse(data + "T00:00:00Z") + k * 86400000).toISOString().slice(0, 10);
  // ---- src/push/p256.ts ----
  /**
   * Curva P-256 (secp256r1) em BigInt, só o necessário para o VAPID do Web Push: chave pública a partir
   * da privada e assinatura ECDSA (ES256) com k determinístico (RFC 6979). O Apps Script (V8) não tem
   * WebCrypto, então isto roda lá; o SHA-256 e o HMAC vêm de fora (Utilities no Apps Script, crypto no Node).
   */
  // Sem literais BigInt com sufixo n: o editor do Apps Script não os aceita, embora o V8 dele suporte BigInt.
  const _0 = BigInt(0), _1 = BigInt(1), _2 = BigInt(2), _3 = BigInt(3), _8 = BigInt(8), _255 = BigInt(255);
  const P = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
  const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
  const A = P - _3;
  const B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
  const GX = BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296");
  const GY = BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5");
  const mod = (a, m = P) => ((a % m) + m) % m;
  function modInv(a, m = P) {
      let [g, x, x1, b] = [mod(a, m), _1, _0, m];
      while (b !== _0) {
          const q = g / b;
          [g, b] = [b, g - q * b];
          [x, x1] = [x1, x - q * x1];
      }
      if (g !== _1)
          throw new Error("sem inverso");
      return mod(x, m);
  }
  function soma(p, q) {
      if (!p)
          return q;
      if (!q)
          return p;
      if (p.x === q.x) {
          if (mod(p.y + q.y) === _0)
              return null;
          return dobra(p);
      }
      const l = mod((q.y - p.y) * modInv(q.x - p.x));
      const x = mod(l * l - p.x - q.x);
      return { x, y: mod(l * (p.x - x) - p.y) };
  }
  function dobra(p) {
      if (!p)
          return null;
      const l = mod((_3 * p.x * p.x + A) * modInv(_2 * p.y));
      const x = mod(l * l - _2 * p.x);
      return { x, y: mod(l * (p.x - x) - p.y) };
  }
  function mult(k, p) {
      let r = null, q = p;
      while (k > _0) {
          if (k & _1)
              r = soma(r, q);
          q = dobra(q);
          k >>= _1;
      }
      return r;
  }
  function naCurva(p) {
      return mod(p.y * p.y - (p.x * p.x * p.x + A * p.x + B)) === _0;
  }
  const bytesParaBigInt = (b) => b.reduce((t, v) => (t << _8) | BigInt(v), _0);
  function bigIntParaBytes(n, tam = 32) {
      const out = new Uint8Array(tam);
      for (let i = tam - 1; i >= 0; i--) {
          out[i] = Number(n & _255);
          n >>= _8;
      }
      return out;
  }
  /** Chave pública (ponto descomprimido, 65 bytes: 0x04 ‖ X ‖ Y) a partir da privada (32 bytes). */
  function chavePublica(privada) {
      const d = bytesParaBigInt(privada);
      if (d <= _0 || d >= N)
          throw new Error("chave privada fora da faixa");
      const q = mult(d, { x: GX, y: GY });
      const out = new Uint8Array(65);
      out[0] = 4;
      out.set(bigIntParaBytes(q.x), 1);
      out.set(bigIntParaBytes(q.y), 33);
      return out;
  }
  /** Chave privada válida a partir de 32+ bytes aleatórios (reduz módulo n−1 e soma 1). */
  function chavePrivadaDe(aleatorio) {
      return bigIntParaBytes((bytesParaBigInt(aleatorio) % (N - _1)) + _1);
  }
  /** k determinístico (RFC 6979, SHA-256) — sem depender de aleatoriedade boa no Apps Script. */
  function kDeterministico(hash, d, hmac) {
      const x = bigIntParaBytes(d), h1 = hash.slice(0, 32);
      let v = new Uint8Array(32).fill(1), k = new Uint8Array(32);
      const cat = (...p) => { const t = new Uint8Array(p.reduce((n, a) => n + a.length, 0)); let o = 0; for (const a of p) {
          t.set(a, o);
          o += a.length;
      } return t; };
      k = hmac(k, cat(v, new Uint8Array([0]), x, h1));
      v = hmac(k, v);
      k = hmac(k, cat(v, new Uint8Array([1]), x, h1));
      v = hmac(k, v);
      for (;;) {
          v = hmac(k, v);
          const cand = bytesParaBigInt(v);
          if (cand > _0 && cand < N)
              return cand;
          k = hmac(k, cat(v, new Uint8Array([0])));
          v = hmac(k, v);
      }
  }
  /** Assinatura ECDSA do hash (SHA-256 da mensagem), formato cru r‖s (64 bytes), como o JWS ES256 pede. */
  function assinar(hash, privada, hmac) {
      const d = bytesParaBigInt(privada), z = bytesParaBigInt(hash.slice(0, 32)) % N;
      for (let tentativa = 0; tentativa < 10; tentativa++) {
          const k = kDeterministico(hash, d + BigInt(tentativa), hmac);
          const p = mult(k, { x: GX, y: GY });
          const r = p.x % N;
          if (r === _0)
              continue;
          let s = mod(modInv(k, N) * (z + r * d), N);
          if (s === _0)
              continue;
          if (s > N / _2)
              s = N - s; // forma baixa (aceita em todo lugar)
          const out = new Uint8Array(64);
          out.set(bigIntParaBytes(r), 0);
          out.set(bigIntParaBytes(s), 32);
          return out;
      }
      throw new Error("não consegui assinar");
  }
  // ---- src/push/vapid.ts ----
  /**
   * VAPID (RFC 8292): o cabeçalho Authorization que o serviço de push (Google, Apple, Mozilla) exige
   * para entregar uma notificação. JWT assinado com ES256 pela chave privada da planilha.
   */
  
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  /** Base64 URL-safe sem padding, em JS puro (o Apps Script não tem btoa nem Buffer). */
  function base64url(b) {
      let s = "";
      for (let i = 0; i < b.length; i += 3) {
          const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
          s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : "") + (i + 2 < b.length ? B64[n & 63] : "");
      }
      return s;
  }
  function deBase64url(s) {
      const limpo = s.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
      const out = [];
      let acc = 0, bits = 0;
      for (const ch of limpo) {
          const v = B64.indexOf(ch);
          if (v < 0)
              continue;
          acc = (acc << 6) | v;
          bits += 6;
          if (bits >= 8) {
              bits -= 8;
              out.push((acc >> bits) & 255);
          }
      }
      return new Uint8Array(out);
  }
  /** UTF-8 em JS puro (o Apps Script não tem TextEncoder). */
  function utf8(t) {
      const out = [];
      for (let i = 0; i < t.length; i++) {
          let c = t.charCodeAt(i);
          if (c >= 0xd800 && c < 0xdc00 && i + 1 < t.length) {
              c = 0x10000 + ((c - 0xd800) << 10) + (t.charCodeAt(++i) - 0xdc00);
          }
          if (c < 0x80)
              out.push(c);
          else if (c < 0x800)
              out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
          else if (c < 0x10000)
              out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
          else
              out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return new Uint8Array(out);
  }
  /** Origem (https://host) do endpoint — o `aud` do VAPID. */
  function origemDe(endpoint) {
      const m = /^(https?:\/\/[^/?#]+)/i.exec(endpoint);
      if (!m)
          throw new Error("endpoint de push inválido");
      return m[1].toLowerCase();
  }
  /**
   * Cabeçalho `Authorization: vapid t=<jwt>, k=<pública>` para um endpoint.
   * `aud` é a origem do endpoint (https://fcm.googleapis.com, https://web.push.apple.com…).
   */
  function cabecalhoVapid(endpoint, assunto, privada, hmac, sha256, agoraMs = Date.now()) {
      const aud = origemDe(endpoint);
      const exp = Math.floor(agoraMs / 1000) + 12 * 3600; // máximo permitido: 24 h
      const cab = base64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
      const corpo = base64url(utf8(JSON.stringify({ aud, exp, sub: assunto })));
      const entrada = cab + "." + corpo;
      const sig = assinar(sha256(utf8(entrada)), privada, hmac);
      const pub = base64url(chavePublica(privada));
      return { Authorization: "vapid t=" + entrada + "." + base64url(sig) + ", k=" + pub };
  }
  // ---- src/coletor/ecowitt.ts ----
  /**
   * Cliente da API v3 da Ecowitt (ecowitt.net).
   *
   * Tempo real: GET /device/real_time → cada grandeza vem como { time, unit, value }.
   * Histórico:  GET /device/history   → cada grandeza vem como { unit, list: { "<unix>": "<valor>" } }.
   *
   * As unidades são pedidas em SI na URL, mas a conversão sempre olha o `.unit` da resposta.
   */
  
  
  const URL_BASE = "https://api.ecowitt.net/api/v3";
  /** ℃, km/h, mm, W/m² — mesmos ids usados por clientes da API v3. */
  const UNIDADES = { temp_unitid: "1", wind_speed_unitid: "7", rainfall_unitid: "12", solar_irradiance_unitid: "16" };
  class ErroEcowitt extends Error {
      constructor(msg, codigo) {
          super(msg);
          this.codigo = codigo;
      }
  }
  const MINUTOS_DO_CICLO = { "5min": 5, "30min": 30, "4hour": 240, "1day": 1440 };
  /** Retenção do ecowitt.net: 5 min por ~90 dias, 30 min por ~1 ano, 4 h por ~2 anos. */
  function cicloParaIdade(dias) {
      if (dias <= 89)
          return "5min";
      if (dias <= 364)
          return "30min";
      return "4hour";
  }
  function credenciais(cfg) {
      return new URLSearchParams({ application_key: cfg.applicationKey, api_key: cfg.apiKey, mac: cfg.mac, ...UNIDADES });
  }
  async function chamar(fetchFn, url) {
      const resp = await fetchFn(url);
      if (!resp.ok)
          throw new ErroEcowitt(`HTTP ${resp.status} da Ecowitt`);
      const corpo = (await resp.json());
      if (corpo.code !== 0)
          throw new ErroEcowitt(`Ecowitt recusou: ${corpo.msg ?? "sem mensagem"} (code ${corpo.code})`, corpo.code);
      return corpo.data;
  }
  const grupoChuva = (d, cfg) => d[cfg.grupoChuva ?? "rainfall"] ?? d.rainfall ?? d.rainfall_piezo;
  function converter(v, conv) {
      const x = numero(v?.value);
      return x === null ? null : conv(x, v?.unit);
  }
  /** Resposta do tempo real → uma leitura. O horário é o da medição na estação, não o da consulta. */
  function leituraDoTempoReal(data, cfg) {
      if (!data || typeof data !== "object" || Array.isArray(data))
          throw new ErroEcowitt("Ecowitt retornou dados vazios.");
      const d = data;
      const campos = {
          temp: d.outdoor?.temperature,
          ur: d.outdoor?.humidity,
          rad: d.solar_and_uvi?.solar,
          chuva: grupoChuva(d, cfg)?.daily,
          vento: d.wind?.wind_speed,
      };
      const tempos = Object.values(campos).map((c) => Number(c?.time)).filter((t) => Number.isFinite(t) && t > 0);
      if (tempos.length === 0)
          throw new ErroEcowitt("Resposta da Ecowitt sem horário de medição.");
      return {
          quando: paraLocal(Math.max(...tempos) * 1000, cfg.fuso),
          chuvaAcumDia: converter(campos.chuva, paraMm),
          tempC: converter(campos.temp, paraCelsius),
          urPct: numero(campos.ur?.value),
          radWm2: converter(campos.rad, paraWm2),
          ventoMs: converter(campos.vento, paraMs),
          intervaloMin: 10,
          fonte: "ecowitt",
          extras: extrasDoTempoReal(d),
      };
  }
  /** Todas as grandezas da resposta, "grupo.campo" → número em SI (°C, mm, m/s, hPa…). Texto é ignorado. */
  function extrasDoTempoReal(d) {
      const out = {};
      for (const [grupo, campos] of Object.entries(d)) {
          if (!campos || typeof campos !== "object")
              continue;
          for (const [campo, v] of Object.entries(campos)) {
              const x = numero(v?.value);
              if (x === null)
                  continue;
              out[`${grupo}.${campo}`] = Math.round(paraSI(x, v?.unit).valor * 100) / 100;
          }
      }
      return out;
  }
  /** Resposta do histórico → leituras, uma por instante, juntando as séries pelo timestamp. */
  function leiturasDoHistorico(data, cfg, ciclo) {
      if (!data || typeof data !== "object" || Array.isArray(data))
          return []; // período sem dados vem como []
      const d = data;
      const porInstante = new Map();
      const leitura = (ts) => {
          let l = porInstante.get(ts);
          if (!l) {
              l = {
                  quando: paraLocal(Number(ts) * 1000, cfg.fuso),
                  chuvaAcumDia: null, tempC: null, urPct: null, radWm2: null, ventoMs: null,
                  intervaloMin: MINUTOS_DO_CICLO[ciclo],
                  fonte: `ecowitt-historico-${ciclo}`,
              };
              porInstante.set(ts, l);
          }
          return l;
      };
      const serie = (s, campo, conv) => {
          for (const [ts, bruto] of Object.entries(s?.list ?? {})) {
              const x = numero(bruto);
              if (x !== null && Number.isFinite(Number(ts)))
                  leitura(ts)[campo] = conv(x, s?.unit);
          }
      };
      serie(d.outdoor?.temperature, "tempC", paraCelsius);
      serie(d.outdoor?.humidity, "urPct", (x) => x);
      serie(d.solar_and_uvi?.solar, "radWm2", paraWm2);
      serie((d[cfg.grupoChuva ?? "rainfall"] ?? d.rainfall ?? d.rainfall_piezo)?.daily, "chuvaAcumDia", paraMm);
      serie(d.wind?.wind_speed, "ventoMs", paraMs);
      return [...porInstante.values()].sort((a, b) => (a.quando < b.quando ? -1 : 1));
  }
  class ClienteEcowitt {
      constructor(cfg, fetchFn = fetch) {
          this.cfg = cfg;
          this.fetchFn = fetchFn;
      }
      async tempoReal() {
          const p = credenciais(this.cfg);
          p.set("call_back", "all");
          return leituraDoTempoReal(await chamar(this.fetchFn, `${URL_BASE}/device/real_time?${p}`), this.cfg);
      }
      /** Datas no formato que a API espera ("YYYY-MM-DD HH:MM:SS"). */
      async historico(ini, fim, ciclo) {
          const p = credenciais(this.cfg);
          p.set("start_date", ini.replace("T", " "));
          p.set("end_date", fim.replace("T", " "));
          p.set("cycle_type", ciclo);
          p.set("call_back", ["outdoor", "solar_and_uvi", this.cfg.grupoChuva ?? "rainfall", "wind"].join(","));
          return leiturasDoHistorico(await chamar(this.fetchFn, `${URL_BASE}/device/history?${p}`), this.cfg, ciclo);
      }
  }
  // ---- src/coletor/lacunas.ts ----
  /** Folga além do intervalo esperado antes de considerar que faltou leitura. */
  const TOLERANCIA = 1.5;
  const INTERVALO_PADRAO = 10;
  const limite = (a, b) => TOLERANCIA * Math.max(a?.intervaloMin ?? INTERVALO_PADRAO, b?.intervaloMin ?? INTERVALO_PADRAO);
  /**
   * Buracos na série entre `ini` e `fim`. Um buraco é um espaço entre leituras maior que 1,5× o
   * intervalo delas (15 min para leituras ao vivo, 45 min para histórico de 30 min).
   */
  function encontrarLacunas(leituras, ini, fim) {
      const ls = leituras.filter((l) => l.quando >= ini && l.quando <= fim).sort((a, b) => (a.quando < b.quando ? -1 : 1));
      const lacunas = [];
      let anterior;
      let marco = ini;
      for (const l of ls) {
          if (minutosEntre(marco, l.quando) > limite(anterior, l))
              lacunas.push({ de: marco, ate: l.quando });
          anterior = l;
          marco = l.quando;
      }
      if (minutosEntre(marco, fim) > limite(anterior))
          lacunas.push({ de: marco, ate: fim });
      return lacunas;
  }
  // ---- src/coletor/irricontrol.ts ----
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
  /** Velocidade máxima plausível do pivô (°/h) quando o cadastro não tem o tempo da volta a 100%. */
  const VELOCIDADE_MAX_PADRAO_GRAUS_H = 60;
  /** Folga sobre a velocidade a 100% (paradas curtas, arredondamentos do relatório). */
  const FOLGA_VELOCIDADE = 1.25;
  /** Hora local a partir da qual a volta já conta para o dia seguinte (janela do balanço). */
  const HORA_VIRADA_DIA = 18;
  const NOME_ABA_VOLTAS = "consumo irrigado";
  const NOME_ABA_INFOS = "infos";
  function decodificarXml(s) {
      return s
          .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
          .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  function atributo(tag, nome) {
      const m = new RegExp(`\\s${nome}="([^"]*)"`).exec(tag);
      return m ? decodificarXml(m[1]) : "";
  }
  /** Letras da célula ("AB12" → coluna 28, base 1). */
  function colunaDaRef(ref) {
      let c = 0;
      for (const ch of ref.replace(/\d+$/, "").toUpperCase())
          c = c * 26 + (ch.charCodeAt(0) - 64);
      return c;
  }
  /** Texto de cada planilha pelo nome da aba (workbook.xml + rels → caminho do XML). */
  function abasDoXlsx(arquivos) {
      const por = new Map(arquivos.map((a) => [a.nome.replace(/^\//, ""), a.texto]));
      const workbook = por.get("xl/workbook.xml");
      const rels = por.get("xl/_rels/workbook.xml.rels");
      if (!workbook || !rels)
          throw new Error("Arquivo não é uma planilha Excel (.xlsx).");
      const alvoPorRel = new Map();
      for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
          const alvo = atributo(m[0], "Target");
          alvoPorRel.set(atributo(m[0], "Id"), alvo.replace(/^\//, "").replace(/^(?!xl\/)/, "xl/"));
      }
      const out = new Map();
      for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
          const nome = atributo(m[0], "name");
          const rid = atributo(m[0], "r:id") || atributo(m[0], "id");
          const caminho = alvoPorRel.get(rid);
          const texto = caminho ? por.get(caminho) : undefined;
          if (texto)
              out.set(nome.trim().toLowerCase(), texto);
      }
      return out;
  }
  /** Strings compartilhadas (quando o gerador usa sharedStrings em vez de inlineStr). */
  function stringsCompartilhadas(arquivos) {
      const ss = arquivos.find((a) => a.nome.replace(/^\//, "") === "xl/sharedStrings.xml");
      if (!ss)
          return [];
      return Array.from(ss.texto.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => Array.from(m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((t) => decodificarXml(t[1])).join(""));
  }
  /** Linhas da planilha como matriz (células vazias = ""). Números viram number, texto vira string. */
  function linhasDaPlanilha(xml, compartilhadas = []) {
      const linhas = [];
      for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
          const linha = [];
          for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
              const tag = `<c${c[1]}>`;
              const col = colunaDaRef(atributo(tag, "r"));
              const tipo = atributo(tag, "t");
              const corpo = c[2] ?? "";
              let valor = "";
              if (tipo === "inlineStr") {
                  valor = Array.from(corpo.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((t) => decodificarXml(t[1])).join("");
              }
              else {
                  const v = /<v>([\s\S]*?)<\/v>/.exec(corpo);
                  if (v) {
                      if (tipo === "s")
                          valor = compartilhadas[Number(v[1])] ?? "";
                      else if (tipo === "str" || tipo === "e")
                          valor = decodificarXml(v[1]);
                      else if (tipo === "b")
                          valor = v[1] === "1" ? "VERDADEIRO" : "FALSO";
                      else
                          valor = Number(v[1]);
                  }
              }
              if (col > 0) {
                  while (linha.length < col - 1)
                      linha.push("");
                  linha[col - 1] = valor;
              }
          }
          linhas.push(linha);
      }
      return linhas;
  }
  /** "10/10/2026, 21:30:37" → "2026-10-10T21:30:37". Aceita também sem segundos. */
  function dataHoraIrricontrol(texto) {
      const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(texto));
      if (!m)
          return null;
      const p = (x) => x.padStart(2, "0");
      return `${m[3]}-${p(m[2])}-${p(m[1])}T${p(m[4])}:${m[5]}:${m[6] ?? "00"}`;
  }
  const numeroCelula = (v) => {
      if (typeof v === "number")
          return isFinite(v) ? v : null;
      const n = Number(String(v).replace(",", "."));
      return v !== "" && isFinite(n) ? n : null;
  };
  /** Lê fazenda, pivô, período e as voltas do Excel da Irricontrol já descompactado. */
  function lerResumoIrricontrol(arquivos) {
      const abas = abasDoXlsx(arquivos);
      const comp = stringsCompartilhadas(arquivos);
      const xmlVoltas = abas.get(NOME_ABA_VOLTAS);
      if (!xmlVoltas)
          throw new Error('A planilha não tem a aba "Consumo Irrigado" do Resumo de Operações da Irricontrol.');
      const infos = abas.has(NOME_ABA_INFOS) ? linhasDaPlanilha(abas.get(NOME_ABA_INFOS), comp) : [];
      const cabInfos = infos[0] ?? [];
      const texto = (v) => String(v ?? "").trim();
      const linhas = linhasDaPlanilha(xmlVoltas, comp);
      const cab = (linhas[0] ?? []).map((x) => texto(x).toLowerCase().replace(/\s+/g, " "));
      const col = (prefixo) => cab.findIndex((h) => h.indexOf(prefixo) === 0);
      const cIni = col("início") >= 0 ? col("início") : col("inicio");
      const cFim = col("fim"), cA0 = col("ângulo inicial"), cA1 = col("ângulo final"), cH = col("total"), cL = col("lâmina");
      if ([cIni, cFim, cA0, cA1, cH, cL].some((c) => c < 0))
          throw new Error('A aba "Consumo Irrigado" não tem as colunas esperadas (Início, Fim, Ângulo inicial, Ângulo final, Total, Lâmina).');
      const voltas = [];
      for (const l of linhas.slice(1)) {
          const inicio = dataHoraIrricontrol(texto(l[cIni])), fim = dataHoraIrricontrol(texto(l[cFim]));
          const a0 = numeroCelula(l[cA0] ?? ""), a1 = numeroCelula(l[cA1] ?? ""), h = numeroCelula(l[cH] ?? ""), lam = numeroCelula(l[cL] ?? "");
          if (!inicio || !fim || a0 === null || a1 === null || h === null || lam === null)
              continue;
          voltas.push({ inicio, fim, anguloIni: a0, anguloFim: a1, horas: h, laminaMm: lam });
      }
      voltas.sort((a, b) => (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0));
      return { fazenda: texto(cabInfos[0]), pivo: texto(cabInfos[1]), periodo: texto(cabInfos[3]), voltas };
  }
  /** Graus percorridos no sentido de avanço (0 a 360). */
  function grausPercorridos(v) {
      return (((v.anguloFim - v.anguloIni) % 360) + 360) % 360;
  }
  /**
   * Graus que o pivô de fato percorreu na volta, ou null se a linha é um ajuste sem irrigação.
   * Para a frente quando a velocidade cabe no limite; senão de ré (360° − avanço), se couber.
   */
  function grausDaVolta(v, velocidadeMaxGrausH = VELOCIDADE_MAX_PADRAO_GRAUS_H) {
      if (v.horas <= 0)
          return null;
      const frente = grausPercorridos(v);
      if (frente / v.horas <= velocidadeMaxGrausH)
          return frente;
      const re = 360 - frente;
      return re / v.horas <= velocidadeMaxGrausH ? re : null;
  }
  /** Dia do balanço em que a volta entra ("AAAA-MM-DD"). */
  function diaDaVolta(fim) {
      const d = new Date(`${fim.slice(0, 10)}T00:00:00Z`);
      if (Number(fim.slice(11, 13)) >= HORA_VIRADA_DIA)
          d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
  }
  /** Soma as voltas por dia do balanço e converte em lâmina média na área (bruta e líquida). */
  function irrigacoesPorDia(voltas, opcoes = {}) {
      const ef = opcoes.eficienciaPct && opcoes.eficienciaPct > 0 ? Math.min(100, opcoes.eficienciaPct) / 100 : 1;
      const total = opcoes.anguloPivoGraus && opcoes.anguloPivoGraus > 0 && opcoes.anguloPivoGraus < 360 ? opcoes.anguloPivoGraus : 360;
      const vMax = opcoes.tempoVolta100H && opcoes.tempoVolta100H > 0 ? (360 / opcoes.tempoVolta100H) * FOLGA_VELOCIDADE : VELOCIDADE_MAX_PADRAO_GRAUS_H;
      const dias = new Map();
      for (const v of voltas) {
          if (v.laminaMm <= 0)
              continue;
          const percorridos = grausDaVolta(v, vMax);
          if (percorridos === null)
              continue;
          const graus = Math.min(percorridos, total);
          if (graus <= 0)
              continue;
          const dia = diaDaVolta(v.fim);
          const d = dias.get(dia) ?? { data: dia, brutaMm: 0, liquidaMm: 0, voltas: 0, horas: 0, grausPercorridos: 0 };
          d.brutaMm += v.laminaMm * (graus / total);
          d.voltas += 1;
          d.horas += v.horas;
          d.grausPercorridos += graus;
          dias.set(dia, d);
      }
      const r1 = (x) => Math.round(x * 10) / 10;
      return Array.from(dias.values())
          .map((d) => ({ ...d, brutaMm: r1(d.brutaMm), liquidaMm: r1(d.brutaMm * ef), horas: r1(d.horas), grausPercorridos: Math.round(d.grausPercorridos) }))
          .filter((d) => d.liquidaMm >= 0.1)
          .sort((a, b) => (a.data < b.data ? -1 : 1));
  }
  /** "Pivô 120", "PIVO 120", "pivo-120", "P120" → "120": casa o nome da Irricontrol com o da aba PIVOS. */
  function chavePivoIrricontrol(nome) {
      const s = String(nome ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return s.replace(/piv[oô]s?|^p(?=\s*\d)/g, "").replace(/[^a-z0-9]+/g, "");
  }
  /** Id do lançamento importado: um por pivô e dia; reimportar regrava a mesma linha. */
  function idIrrigacaoIrricontrol(pivo, data) {
      return `irc-${chavePivoIrricontrol(pivo) || "pivo"}-${data.replace(/-/g, "")}`.slice(0, 40);
  }
  // ---- src/job/mensagem.ts ----
  /** Número no formato brasileiro (1.234,5) sem depender do Intl — o Apps Script nem sempre tem pt-BR. */
  function br_(x, casas) {
      const [int, dec] = Math.abs(x).toFixed(casas).split(".");
      const milhar = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
      return `${x < 0 && Number(x.toFixed(casas)) !== 0 ? "-" : ""}${milhar}${dec ? "," + dec : ""}`;
  }
  const n1 = (x) => br_(x, 1);
  /** "vento de oeste + pressão caindo (×2,1)": o que a estação viu hoje e quanto isso mudou as chances. */
  function textoSinalAplicado(sa) {
      const partes = [sa.oeste ? "vento de oeste" : "", sa.pressaoCai ? "pressão caindo" : "", sa.norte ? "vento norte" : ""].filter(Boolean);
      return `${partes.join(" + ")} (×${String(sa.fator).replace(".", ",")})`;
  }
  /** "5 de 6 preveem chuva (6,2 a 18,6 mm)": a faixa é só dos modelos que veem chuva — 0 mm não é chuva. */
  function textoFaixaModelos(f) {
      if (!f.comChuva)
          return `nenhum dos ${f.modelos} prevê chuva`;
      const min = f.minComChuvaMm ?? (f.minMm >= 1 ? f.minMm : null);
      return `${f.comChuva} de ${f.modelos} preveem chuva (${min === null ? "até " + n1(f.maxMm) : n1(min) + " a " + n1(f.maxMm)} mm)`;
  }
  const n2 = (x) => br_(x, 2);
  const n0 = (x) => br_(x, 0);
  const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  function horas(h) {
      const total = Math.round(h * 60);
      return `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")} min`;
  }
  /** Mesmo semáforo do app: vermelho irrigar, amarelo déficit ≥ 70 % da lâmina mínima, verde ok, cinza sem dados. */
  function semaforoDoItem(it) {
      const x = it.linha;
      if (!x || x.decisao === "SEM DADOS")
          return "sem";
      if (x.decisao === "IRRIGAR")
          return "ruim";
      const lm = it.pivo.laminaMinimaMm ?? 0;
      return lm > 0 && x.deficit / lm >= 0.7 ? "atencao" : "bom";
  }
  const SEM_EMOJI = { ruim: "🔴", atencao: "🟡", bom: "🟢", sem: "⚫" };
  const SEM_COR = { ruim: "#c62828", atencao: "#f0b429", bom: "#2e7d32", sem: "#9e9e9e" };
  const areaHa = (eq) => (eq ? (Math.PI * eq.raioM ** 2 * (eq.anguloGraus / 360)) / 10000 : 0);
  /** Totais do dia: pivôs em cada estado, água e energia das irrigações recomendadas. */
  /** Observação curta quando a medição achou o solo bem diferente da conta (≥ 5 mm). */
  function notaMedicao(um) {
      const d = um.diferencaMm;
      if (d === undefined || d === null || Math.abs(d) < 5)
          return "";
      return d > 0 ? ` — solo ${n1(d)} mm mais úmido do que a conta: provável irrigação ou chuva não lançada` : ` — solo ${n1(-d)} mm mais seco do que a conta`;
  }
  function resumoDoDia(itens) {
      const cont = { ruim: 0, atencao: 0, bom: 0, sem: 0 };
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
  function linhaCiclo(c) {
      const gd = `${n0(c.grausDia)} GD` + (c.grausDiaCiclo ? ` de ${n0(c.grausDiaCiclo)} (${n0((c.fracaoGrausDia ?? 0) * 100)}%)` : c.tBaseC !== null ? ` (base ${c.tBaseC} °C)` : "");
      const luz = `luz ${n1(c.fotoperiodoHojeH)} h/dia (${n0(c.fotoperiodoAcumH)} h acum.)` + (c.horasSolAcumH !== null ? ` · sol ${n0(c.horasSolAcumH)} h` : "");
      return `Ciclo ${c.dias} d: ${gd} · ${luz} · chuva ${n1(c.chuvaMm)} mm em ${c.diasComChuva} d · ET₀ ${n0(c.et0Mm)} mm · ${n0(c.tminAbs)}–${n0(c.tmaxAbs)} °C` +
          (c.diasQuentes ? ` · ${c.diasQuentes} d > 32 °C` : "") + (c.diasFrios ? ` · ${c.diasFrios} d < 10 °C` : "") + (c.faltamDias >= 0 ? ` · faltam ${c.faltamDias} d` : ` · ciclo encerrado há ${-c.faltamDias} d`);
  }
  const SEM_RES = { ruim: "🔴", atencao: "🟡", bom: "🟢", sem: "⚫" };
  /** Frases do reservatório para o relatório: volume, reposição, consumo e dias de irrigação. */
  function linhasReservatorio(b) {
      const l = [];
      const vol = b.volumeM3 === null ? "nível não lançado" : `${n0(b.volumeM3)} m³ (${n0(b.pct ?? 0)}% de ${n0(b.volumeUtilM3)} m³)`;
      l.push(`${SEM_RES[b.semaforo]} *${b.nome}* — ${vol}${b.nivel ? ` · nível ${n0(b.nivel.pct)}% lançado ${br(b.nivel.data)}` : ""}`);
      l.push(`   Entra ${n0(b.reposicaoDiaM3)} m³/dia na bomba · ${b.pivos.length ? `${b.pivos.join(", ")} ${b.pivos.length === 1 ? "consome" : "consomem"} ${n0(b.demandaDiaM3)} m³/dia` : "nenhum pivô ligado"}` +
          (b.pedidoHojeM3 > 0 ? ` · hoje pedem ${n0(b.pedidoHojeM3)} m³` : ""));
      if (b.volumeM3 !== null) {
          if (b.cobreHoje === false)
              l.push(`   ⚠️ Falta ${n0(b.faltaHojeM3)} m³ pra irrigação de hoje${b.horasParaCobrir !== null ? ` (${n1(b.horasParaCobrir)} h de bomba)` : ""}`);
          if (b.diasAutonomia !== null)
              l.push(`   💧 Água pra *${n1(b.diasAutonomia)} dias* de irrigação com a reposição (reserva de ${n0(b.reservaMinM3)} m³ fora)`);
          else
              l.push(`   💧 A reposição cobre o consumo${b.diasAteEncher !== null ? ` · enche em ${n1(b.diasAteEncher)} dias` : " · cheio"}`);
      }
      l.push(`   Hoje: saiu ${n0(b.saidaHojeM3)} m³ · entrou ${n0(b.entradaHojeM3)} m³ · saldo ${b.saldoHojeM3 >= 0 ? "+" : "−"}${n0(Math.abs(b.saldoHojeM3))} m³`);
      if (b.projecao.length)
          l.push(`   Previsão: ${b.projecao.slice(0, 5).map((d) => `${br(d.data)} −${n0(d.consumoM3)}${d.volumeM3 !== null ? ` (${n0(d.volumeM3)} m³)` : ""}`).join(" · ")}${b.chegaNaReservaEm ? ` · ⚠️ reserva em ${br(b.chegaNaReservaEm)}` : ""}`);
      if (b.sugestao)
          l.push(`   💡 ${b.sugestao}`);
      for (const a of b.alertas.filter((a) => !/^Falta água|^Água pra/.test(a)))
          l.push(`   ⚠️ ${a}`);
      return l;
  }
  /** Plano de várias voltas: quantas, quanto tempo rodando direto, custo total e se o pivô vence o consumo. */
  function textoPlano(r) {
      const base = `${r.voltas} voltas de ${n1(r.laminaBrutaMm)} mm a ${n0(r.percentimetroPct)}% (${horas(r.tempoVoltaH)} cada), rodando direto ${n1(r.tempoTotalH / 24)} dias, R$ ${n0(r.custoTotalRs)} no total`;
      const dia = `; o pivô aplica ${n1(r.capacidadeDiaLiquidaMm)} mm/dia líquidos`;
      if (r.saldoDiaMm === null)
          return base + dia + ".";
      if (r.diasParaRepor === null)
          return base + dia + `, menos que o consumo: rodando direto ele só acompanha, o déficit não baixa.`;
      return base + dia + `, sobra ${n1(r.saldoDiaMm)} mm/dia sobre o consumo: déficit zera em ≈ ${n0(Math.ceil(r.diasParaRepor))} dias.`;
  }
  /** Frase da conta "com chuva" da projeção, só quando a chuva prevista que conta muda o dia da próxima irrigação. */
  function textoComChuva(pj) {
      const chuva = pj.dias.find((d) => d.chuvaConta > 0);
      if (!chuva || pj.proximaComChuva === pj.proximaIrrigacao)
          return null;
      return pj.proximaComChuva
          ? `Com a chuva prevista pra ${br(chuva.data)}, aguenta até ${br(pj.proximaComChuva)} (em ${pj.emDiasComChuva} dia${pj.emDiasComChuva === 1 ? "" : "s"})`
          : `Com a chuva prevista pra ${br(chuva.data)}, não precisa irrigar nos próximos ${pj.horizonte} dias`;
  }
  /** A partir de quantas horas sem leitura o relatório avisa que a estação parou. */
  const ESTACAO_PARADA_H = 3;
  /**
   * Aviso de estação parada: a janela do dia fecha às 18h; se a última leitura gravada é de mais de
   * `ESTACAO_PARADA_H` horas antes disso (ou não há leitura nenhuma), o clima do dia saiu estimado.
   * Só avisa quando quem chamou informou `ultimaLeitura` (undefined = não sabe). Hora local × hora local,
   * sem fuso: a diferença é a mesma.
   */
  function avisoEstacaoParada(data, clima) {
      if (clima.ultimaLeitura === undefined)
          return null;
      if (!clima.ultimaLeitura)
          return "Estação parada: nenhuma leitura gravada. O clima deste dia é estimado — veja Wi‑Fi e energia da estação e o LOG.";
      const fim = Date.parse(`${data}T18:00:00Z`), ult = Date.parse(`${clima.ultimaLeitura.slice(0, 16)}:00Z`);
      if (!Number.isFinite(ult))
          return null;
      const horas = (fim - ult) / 3600000;
      if (horas < ESTACAO_PARADA_H)
          return null;
      const quando = `${clima.ultimaLeitura.slice(11, 16)} de ${br(clima.ultimaLeitura.slice(0, 10))}`;
      const ha = horas >= 48 ? `${Math.round(horas / 24)} dias` : `${Math.round(horas)} h`;
      return `Estação parada: sem leitura há ${ha} (última ${quando}). O clima deste dia saiu estimado — veja Wi‑Fi e energia da estação e o LOG.`;
  }
  /**
   * Alertas do pivô que valem repetir no relatório: tira os de cobertura ("Só N leituras", "Clima estimado") e
   * o que o próprio relatório já disse em outra linha — déficit acima da AFD quando a decisão é IRRIGAR
   * (a linha 🚿 traz o % da AFD) e os avisos de voltas/capacidade quando a linha 📋 Plano aparece.
   */
  function alertasSemRepetir(x) {
      const irrigar = x.decisao === "IRRIGAR", comPlano = irrigar && !!x.recomendacao?.limitadoPelaLaminaMax;
      return x.alertas.filter((a) => !a.startsWith("Só ") && !a.startsWith("Clima estimado") &&
          !(irrigar && / passou da AFD /.test(a)) &&
          !(comPlano && (/^Déficit maior do que uma volta repõe/.test(a) || /só acompanha, o déficit não baixa/.test(a))));
  }
  /** Linhas do boletim em PDF (Rural Clima) no relatório: veranico e chuva dos próximos 15/45 dias. */
  function linhasBoletim(b) {
      if (!b || !b.diasRestantes)
          return [];
      const l = [];
      if (b.veranico)
          l.push(`📄 Boletim ${br(b.rodada)} (${b.cidade}): ${b.veranico.emCurso ? "veranico em curso, " : ""}${b.veranico.dias} dias sem chuva de ${br(b.veranico.de)} a ${br(b.veranico.ate)}.`);
      l.push(`📄 Boletim ${br(b.rodada)}${b.veranico ? "" : ` (${b.cidade})`}: ${n0(b.chuva15Mm)} mm em 15 dias · ${n0(b.chuvaMm)} mm até ${br(b.ate)}${b.velho ? ` · ⚠️ rodada com ${b.idadeDias} dias, importe o boletim novo` : ""}.`);
      return l;
  }
  function montarMensagem(data, clima, itens, previsao = [], nomeFazenda = "", reservatorios = [], boletim = null) {
      const irrigar = itens.filter((i) => i.linha?.decisao === "IRRIGAR").length;
      const assunto = `Manejo ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}: ${irrigar ? `irrigar ${irrigar} pivô(s)` : "nenhum pivô para irrigar"}`;
      const rs = resumoDoDia(itens);
      const l = [
          `💧 *Manejo de irrigação — ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}*`,
          `Janela ${br(diaAnterior(data))} 18h → ${br(data)} 18h`,
          `🔴 ${rs.cont.ruim} irrigar · 🟡 ${rs.cont.atencao} atenção · 🟢 ${rs.cont.bom} ok${rs.cont.sem ? ` · ⚫ ${rs.cont.sem} sem dados` : ""}`,
      ];
      if (rs.ha > 0)
          l.push(`Hoje: ${n0(rs.aguaM3)} m³ de água em ${n1(rs.ha)} ha · ${n0(rs.kwh)} kWh · R$ ${n2(rs.custo)}`);
      l.push(`ET₀ ${n1(clima.et0)} mm · chuva ${n1(clima.chuva)} mm · ${n0(clima.tmin)}–${n0(clima.tmax)} °C · UR ${n0(clima.ur)}% · vento ${n1(clima.vento)} m/s` +
          (clima.horasSol !== undefined ? ` · sol ${n1(clima.horasSol)} h` : "") + ` · ${clima.n} de 144 leituras`);
      if (clima.estimados?.length)
          l.push(`⚠️ Estação sem dado de ${clima.estimados.join(", ")}: valores do dia vizinho.`);
      const parada = avisoEstacaoParada(data, clima);
      if (parada)
          l.push(`🔴 ${parada}`);
      const prox = previsao.filter((d) => d.data > data).slice(0, 3);
      if (prox.length) {
          const p = chuvaPrevista(previsao, data, 2);
          l.push(`🌧 Previsão: ${prox.map((d) => `${br(d.data)} ${d.chuvaMm === null ? "?" : n1(d.chuvaMm)} mm${d.probPct === null ? "" : ` (${n0(d.probPct)}%)`}`).join(" · ")}` +
              ` — ${n1(p.mm)} mm em 2 dias`);
          const r = prox[0]?.resumo;
          if (r)
              l.push(`   INMET amanhã: ${r}`);
          const f = prox[0]?.faixaChuva;
          if (f)
              l.push(`   Modelos amanhã: ${textoFaixaModelos(f)}`);
          const t = prox[0]?.tendencia;
          if (t && t.emissoes >= 2)
              l.push(`   Tendência amanhã: ${t.texto} · confiança ${t.nivel} (${t.confianca})`);
          const sa = prox[0]?.sinalEstacao;
          if (sa && sa.probModelosPct !== null && prox[0].probPct !== null)
              l.push(`   Sinal da estação: ${textoSinalAplicado(sa)} → chance de amanhã ${n0(sa.probModelosPct)}% → ${n0(prox[0].probPct)}%`);
          const r7 = resumoPrevisao(previsao, data, 7);
          if (r7.et0Mm !== null && r7.dias >= 3)
              l.push(`   ${r7.dias} dias: chuva ${n1(r7.chuvaMm)} mm · ET₀ ${n1(r7.et0Mm)} mm · saldo ${r7.saldoMm >= 0 ? "+" : ""}${n1(r7.saldoMm)} mm`);
      }
      l.push(...linhasBoletim(boletim));
      for (const b of reservatorios) {
          l.push("");
          l.push(...linhasReservatorio(b));
      }
      for (const it of itens) {
          l.push("");
          const x = it.linha;
          if (!x) {
              l.push(`${it.pivo.semBalanco ? "🌱" : "⚫"} *${it.pivo.nome}* — ${it.pivo.cultura.nome}${it.pivo.semBalanco ? " (talhão)" : ""} — ${it.aviso ?? "sem cálculo"}`);
              if (it.ciclo)
                  l.push(`   ${linhaCiclo(it.ciclo)}`);
              continue;
          }
          const sem = semaforoDoItem(it);
          const fim = it.fimCicloDas !== undefined ? it.fimCicloDas - x.das : null;
          l.push(`${SEM_EMOJI[sem]} *${it.pivo.nome}* — ${it.pivo.cultura.nome} ${x.estadio}, ${x.das} DAS${fim !== null ? (fim >= 0 ? ` (faltam ${fim} d do ciclo)` : ` (ciclo encerrado há ${-fim} d)`) : ""}`);
          const pctAfd = x.afdMm > 0 ? Math.round((x.deficit / x.afdMm) * 100) : 0;
          if (x.decisao === "IRRIGAR") {
              l.push(`🚿 *IRRIGAR* — repor ${n1(x.deficit)} mm (${pctAfd}% da AFD de ${n1(x.afdMm)} mm)`);
              const chuva = avisoChuva(x.deficit, previsao, data);
              if (chuva)
                  l.push(`   🌧 ${chuva}`);
              const r = x.recomendacao;
              if (r) {
                  l.push(`   Percentímetro *${n0(r.percentimetroPct)}%* · volta ${horas(r.tempoVoltaH)} · ${n1(r.laminaBrutaMm)} mm brutos (${n0(r.laminaBrutaMm * areaHa(it.pivo.equipamento) * 10)} m³)`);
                  if (r.ponta)
                      l.push(`   Ligar às *${r.ponta.inicioSugerido}* (fora da ponta): ${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)} — no começo da ponta sairia R$ ${n2(r.ponta.custoPiorRs)}`);
                  else
                      l.push(`   Energia ${n0(r.energiaKwh)} kWh · R$ ${n2(r.custoRs)}`);
                  if (x.projecao?.deficitFimVoltaMm !== undefined)
                      l.push(`   Déficit ao fim da volta ≈ ${n1(x.projecao.deficitFimVoltaMm)} mm`);
                  if (r.limitadoPelaLaminaMax)
                      l.push(`   📋 Plano: ${textoPlano(r)}`);
              }
              else {
                  l.push("   (cadastre o equipamento para ter percentímetro, tempo e custo)");
              }
          }
          else if (x.decisao === "SEM DADOS") {
              l.push(`⛔ *SEM DADOS* — estação com poucas leituras; déficit estimado ${n1(x.deficit)} mm`);
          }
          else {
              l.push(`✅ NÃO IRRIGAR — déficit ${n1(x.deficit)} mm (${pctAfd}% da AFD; lâmina mínima ${n1(it.pivo.laminaMinimaMm ?? 0)} mm)`);
              const pj = x.projecao;
              if (pj && pj.horizonte > 0) {
                  l.push(pj.proximaIrrigacao
                      ? `   Próxima irrigação prevista: ${br(pj.proximaIrrigacao)} (em ${pj.emDias} dia${pj.emDias === 1 ? "" : "s"}, sem chuva)`
                      : `   Sem irrigação prevista nos próximos ${pj.horizonte} dias (sem chuva)`);
                  const cc = textoComChuva(pj);
                  if (cc)
                      l.push(`   ${cc}`);
              }
          }
          l.push(`   ETc ${n1(x.etc)} mm (Kc ${n2(x.kc)}) · raiz ${n0(x.raizCm)} cm · CAD ${n1(x.cadMm)} mm${x.irrigacao ? ` · irrigado hoje ${n1(x.irrigacao)} mm` : ""}${x.chuva ? ` · chuva ${n1(x.chuva)} mm` : ""}${it.pivo.fonte ? ` · água do ${it.pivo.fonte}` : ""}`);
          const ui = it.ultimaIrrigacao, um = it.ultimaMedicao;
          if (ui || um)
              l.push(`   ${ui ? `Última irrigação ${br(ui.data)} (${n1(ui.mm)} mm)` : "Sem irrigação lançada"}${um ? ` · última medição ${br(um.data)} (${n0(um.umidadeRaizPct)}%)${notaMedicao(um)}` : ""}`);
          if (it.historico && it.historico.length > 1) {
              l.push(`   Déficit (mm) nos últimos dias: ${it.historico.map((h) => `${br(h.data)} ${n0(h.deficit)}`).join(" · ")}`);
          }
          if (it.ciclo)
              l.push(`   ${linhaCiclo(it.ciclo)}`);
          for (const a of alertasSemRepetir(x))
              l.push(`   ⚠️ ${a}`);
          if (it.diasIncertos)
              l.push(`   ℹ️ ${it.diasIncertos} dia(s) do balanço com clima estimado ou incompleto.`);
      }
      l.push("", "Legenda: 🔴 irrigar · 🟡 déficit chegando na lâmina mínima · 🟢 ok · ⚫ sem dados. Chuva prevista não entra no balanço: só avisa.");
      return { assunto, texto: l.join("\n") };
  }
  const h = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  /** Versão em HTML do mesmo relatório, para o e-mail (cores do semáforo e tabelinha por pivô). */
  function montarMensagemHtml(data, clima, itens, previsao = [], linkApp = "", nomeFazenda = "", reservatorios = [], boletim = null) {
      const rs = resumoDoDia(itens);
      const prox = previsao.filter((d) => d.data > data).slice(0, 3);
      const p2 = chuvaPrevista(previsao, data, 2);
      const chip = (txt, cor) => `<span style="display:inline-block;background:${cor};color:#fff;border-radius:999px;padding:3px 10px;font-weight:700;font-size:12px;margin-right:4px">${txt}</span>`;
      const linha = (rot, val) => `<tr><td style="padding:3px 8px 3px 0;color:#64757d;white-space:nowrap">${rot}</td><td style="padding:3px 0">${val}</td></tr>`;
      let html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#33474f;max-width:640px;font-size:14px;line-height:1.45">`;
      html += `<h2 style="color:#16404d;margin:0 0 4px">💧 Manejo de irrigação — ${h(br(data))}${nomeFazenda ? ` · ${h(nomeFazenda)}` : ""}</h2>`;
      html += `<div style="color:#64757d;font-size:13px;margin-bottom:10px">Janela ${h(br(diaAnterior(data)))} 18h → ${h(br(data))} 18h</div>`;
      html += `<div style="margin-bottom:10px">${chip(`${rs.cont.ruim} irrigar`, SEM_COR.ruim)}${chip(`${rs.cont.atencao} atenção`, SEM_COR.atencao)}${chip(`${rs.cont.bom} ok`, SEM_COR.bom)}${rs.cont.sem ? chip(`${rs.cont.sem} sem dados`, SEM_COR.sem) : ""}</div>`;
      if (rs.ha > 0)
          html += `<div style="margin-bottom:6px"><b>Hoje:</b> ${n0(rs.aguaM3)} m³ de água em ${n1(rs.ha)} ha · ${n0(rs.kwh)} kWh · R$ ${n2(rs.custo)}</div>`;
      html += `<div style="background:#f4f6f8;border-radius:10px;padding:8px 12px;margin-bottom:10px">ET₀ <b>${n1(clima.et0)}</b> mm · chuva <b>${n1(clima.chuva)}</b> mm · ${n0(clima.tmin)}–${n0(clima.tmax)} °C · UR ${n0(clima.ur)}% · vento ${n1(clima.vento)} m/s · ${clima.n}/144 leituras`;
      if (clima.estimados?.length)
          html += `<br><span style="color:#b7791f">⚠️ Estação sem dado de ${h(clima.estimados.join(", "))}: valores do dia vizinho.</span>`;
      const parada = avisoEstacaoParada(data, clima);
      if (parada)
          html += `<br><span style="color:#b00020;font-weight:600">🔴 ${h(parada)}</span>`;
      if (prox.length)
          html += `<br>🌧 Previsão: ${prox.map((d) => `${h(br(d.data))} <b>${d.chuvaMm === null ? "?" : n1(d.chuvaMm)}</b> mm${d.probPct === null ? "" : ` (${n0(d.probPct)}%)`}`).join(" · ")} — ${n1(p2.mm)} mm em 2 dias${prox[0]?.resumo ? `<br><span style="color:#64757d">INMET amanhã: ${h(prox[0].resumo)}</span>` : ""}`;
      const f1 = prox[0]?.faixaChuva;
      if (f1)
          html += `<br><span style="color:#64757d">Modelos amanhã: ${h(textoFaixaModelos(f1))}</span>`;
      const t1 = prox[0]?.tendencia;
      if (t1 && t1.emissoes >= 2)
          html += `<br><span style="color:#64757d">Tendência amanhã: ${h(t1.texto)} · confiança ${t1.nivel} (${t1.confianca})</span>`;
      const sa1 = prox[0]?.sinalEstacao;
      if (sa1 && sa1.probModelosPct !== null && prox[0].probPct !== null)
          html += `<br><span style="color:#64757d">Sinal da estação: ${h(textoSinalAplicado(sa1))} → chance de amanhã ${n0(sa1.probModelosPct)}% → <b>${n0(prox[0].probPct)}%</b></span>`;
      const r7 = resumoPrevisao(previsao, data, 7);
      if (r7.et0Mm !== null && r7.dias >= 3)
          html += `<br><span style="color:#64757d">${r7.dias} dias: chuva ${n1(r7.chuvaMm)} mm · ET₀ ${n1(r7.et0Mm)} mm · saldo ${r7.saldoMm >= 0 ? "+" : ""}${n1(r7.saldoMm)} mm</span>`;
      for (const lb of linhasBoletim(boletim))
          html += `<br><span style="${/sem chuva/.test(lb) ? "color:#b7791f;font-weight:600" : "color:#64757d"}">${h(lb)}</span>`;
      html += `</div>`;
      for (const b of reservatorios) {
          const cor = SEM_COR[b.semaforo];
          const [titulo, ...resto] = linhasReservatorio(b).map((t) => t.replace(/^\s+/, "").replace(/^(🔴|🟡|🟢|⚫) /u, "").replace(/\*/g, ""));
          html += `<div style="border:1px solid #e2e8ec;border-left:5px solid ${cor};border-radius:10px;padding:10px 12px;margin-bottom:10px;background:#f7fbfc">`;
          html += `<div style="display:flex;justify-content:space-between"><b style="font-size:15px;color:#16404d">🏞 ${h(titulo)}</b>${b.pct !== null ? chip(`${n0(b.pct)}%`, cor) : ""}</div>`;
          if (b.pct !== null)
              html += `<div style="height:10px;background:#eef2f4;border-radius:6px;overflow:hidden;margin:6px 0"><div style="width:${Math.min(100, b.pct).toFixed(0)}%;height:10px;background:#2e7d8c"></div></div>`;
          for (const t of resto)
              html += `<div style="font-size:13px;margin-top:3px">${h(t)}</div>`;
          html += `</div>`;
      }
      for (const it of itens) {
          const x = it.linha, sem = semaforoDoItem(it);
          html += `<div style="border:1px solid #e2e8ec;border-left:5px solid ${SEM_COR[sem]};border-radius:10px;padding:10px 12px;margin-bottom:10px">`;
          const fim = it.fimCicloDas !== undefined && x ? it.fimCicloDas - x.das : null;
          html += `<div style="display:flex;justify-content:space-between"><b style="font-size:15px;color:#16404d">${h(it.pivo.nome)}</b>${x ? chip(x.decisao, SEM_COR[sem]) : ""}</div>`;
          if (!x) {
              html += `<div style="color:#64757d">${h(it.pivo.cultura.nome)}${it.pivo.semBalanco ? " · talhão" : ""} — ${h(it.aviso ?? "sem cálculo")}</div>`;
              if (it.ciclo)
                  html += `<div style="font-size:13px;margin-top:6px">${h(linhaCiclo(it.ciclo))}</div>`;
              html += `</div>`;
              continue;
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
              if (x.projecao?.deficitFimVoltaMm !== undefined)
                  html += linha("Fim da volta", `déficit ≈ ${n1(x.projecao.deficitFimVoltaMm)} mm`);
              if (r.limitadoPelaLaminaMax)
                  html += linha("Plano", h(textoPlano(r)));
              const chuva = avisoChuva(x.deficit, previsao, data);
              if (chuva)
                  html += linha("Chuva", `🌧 ${h(chuva)}`);
          }
          else if (x.decisao === "IRRIGAR")
              html += linha("Ajuste", "cadastre o equipamento para ter percentímetro, tempo e custo");
          else if (x.projecao && x.projecao.horizonte > 0)
              html += linha("Próxima", x.projecao.proximaIrrigacao ? `${h(br(x.projecao.proximaIrrigacao))} (em ${x.projecao.emDias} dia${x.projecao.emDias === 1 ? "" : "s"}, sem chuva)` : `sem irrigação prevista em ${x.projecao.horizonte} dias (sem chuva)`);
          if (x.decisao !== "IRRIGAR" && x.projecao && textoComChuva(x.projecao))
              html += linha("Com a chuva", h(textoComChuva(x.projecao)));
          html += linha("Hoje", `ETc ${n1(x.etc)} mm (Kc ${n2(x.kc)}) · raiz ${n0(x.raizCm)} cm · CAD ${n1(x.cadMm)} mm${x.irrigacao ? ` · irrigado ${n1(x.irrigacao)} mm` : ""}${x.chuva ? ` · chuva ${n1(x.chuva)} mm` : ""}${it.pivo.fonte ? ` · água do ${h(it.pivo.fonte)}` : ""}`);
          if (it.ultimaIrrigacao || it.ultimaMedicao)
              html += linha("Lançamentos", `${it.ultimaIrrigacao ? `última irrigação ${h(br(it.ultimaIrrigacao.data))} (${n1(it.ultimaIrrigacao.mm)} mm)` : "sem irrigação lançada"}${it.ultimaMedicao ? ` · última medição ${h(br(it.ultimaMedicao.data))} (${n0(it.ultimaMedicao.umidadeRaizPct)}%)${h(notaMedicao(it.ultimaMedicao))}` : ""}`);
          if (it.historico && it.historico.length > 1)
              html += linha("Déficit (mm)", it.historico.map((d) => `${h(br(d.data))} <b>${n0(d.deficit)}</b>`).join(" · "));
          if (it.ciclo)
              html += linha("Ciclo", h(linhaCiclo(it.ciclo)).replace(/^Ciclo \d+ d: /, ""));
          html += `</table>`;
          const alertas = alertasSemRepetir(x);
          if (alertas.length)
              html += `<div style="margin-top:6px">${alertas.map((a) => `<div style="background:#fff2cc;color:#7a5200;border-radius:8px;padding:5px 9px;font-size:13px;margin-top:4px">⚠️ ${h(a)}</div>`).join("")}</div>`;
          if (it.diasIncertos)
              html += `<div style="color:#64757d;font-size:12px;margin-top:4px">ℹ️ ${it.diasIncertos} dia(s) do balanço com clima estimado ou incompleto.</div>`;
          html += `</div>`;
      }
      html += `<div style="color:#64757d;font-size:12px">Legenda: vermelho irrigar · amarelo déficit chegando na lâmina mínima · verde ok · cinza sem dados. Chuva prevista não entra no balanço: só avisa.${linkApp ? ` <a href="${h(linkApp)}" style="color:#2e7d8c">Abrir o app</a>` : ""}</div></div>`;
      return html;
  }
  /**
   * Alerta curto para o celular (Telegram): só o que precisa de ação hoje. Negrito no estilo do
   * Telegram (*texto*). Sem nada para irrigar, uma linha só.
   */
  function montarAlerta(data, itens, reservatorios = [], nomeFazenda = "", linkApp = "") {
      const rs = resumoDoDia(itens);
      const l = [`💧 *Manejo ${br(data)}${nomeFazenda ? ` · ${nomeFazenda}` : ""}*`];
      const irrigar = itens.filter((it) => it.linha?.decisao === "IRRIGAR");
      if (irrigar.length) {
          l.push(`🚿 *IRRIGAR ${irrigar.length === 1 ? "1 pivô" : `${irrigar.length} pivôs`}* · ${n0(rs.aguaM3)} m³ · R$ ${n2(rs.custo)}`);
          for (const it of irrigar) {
              const x = it.linha, r = x.recomendacao;
              l.push(`• *${it.pivo.nome}*: ${n1(x.deficit)} mm de déficit` + (r ? ` → percentímetro *${n0(r.percentimetroPct)}%*, volta ${horas(r.tempoVoltaH)}` + (r.ponta ? `, ligar às *${r.ponta.inicioSugerido}*` : "") : ""));
          }
      }
      else
          l.push(`✅ Nenhum pivô para irrigar hoje${rs.cont.atencao ? ` · 🟡 ${rs.cont.atencao} em atenção` : ""}`);
      const estresse = itens.filter((it) => it.linha && it.linha.afdMm > 0 && it.linha.deficit >= it.linha.afdMm);
      if (estresse.length)
          l.push(`⚠️ Em estresse (déficit ≥ AFD): ${estresse.map((it) => it.pivo.nome).join(", ")}`);
      if (rs.cont.sem)
          l.push(`⚫ ${rs.cont.sem} sem dados da estação`);
      for (const b of reservatorios) {
          if (b.semaforo === "ruim")
              l.push(`🏞 *${b.nome}*: ${b.alertas[0] ?? "água no limite"}`);
          else if (b.semaforo === "atencao" && b.diasAutonomia !== null)
              l.push(`🏞 ${b.nome}: água pra ${n1(b.diasAutonomia)} dias`);
      }
      if (linkApp)
          l.push(`App: ${linkApp}`);
      return l.join("\n");
  }

  // No Apps Script, a hora local vem do Utilities (independe do suporte a Intl).
  if (typeof Utilities !== "undefined") {
    paraLocal = function (ms, fuso) {
      return Utilities.formatDate(new Date(ms), fuso, "yyyy-MM-dd'T'HH:mm:ss");
    };
  }

  return { numero, UnidadeDesconhecida, paraCelsius, paraMm, paraMs, paraWm2, paraSI, wm2ParaMJDia, HORA_FECHAMENTO, diaAnterior, somarDias, agregarDia, RAD_SOL_WM2, horasDeSol, fatiasCobertas, proximoDia, datasEntre, climaCompleto, eSat, diaDoAno, radiacaoExtraterrestre, fotoperiodoH, ventoA2m, et0PenmanMonteith, et0Hargreaves, LIMITE_DIVERGENCIA_HS, divergenciaHargreaves, SOJA, SOJA_PRECOCE, MILHO, SORGO, FEIJAO, FEIJAO_PD, TRIGO, ALGODAO, das, comCiclo, fimDoCicloDas, curvaKc, dae, fracaoCiclo, grausDiaDoDia, estadioPorDas, kcDoDia, CULTURAS, profundidadeRaiz, cad, fatorDeplecaoPorEt0, fatorDeplecao, deficitDaUmidade, capacidade, vazaoM3h, VOLTA_MAX_PADRAO_H, PONTA_PADRAO, horasNaPonta, laminaDoPercentimetro, recomendar, CHUVA_MINIMA_EFETIVA_MM, MIN_LEITURAS, RAD_SUSPEITA_MJ, DIAS_MEDICAO_VELHA, MEDICAO_DIFERENCA_AVISO_MM, PROB_CHUVA_CONTA, chuvaEfetiva, simularBalanco, projetar, DATA, validarCadastro, paraLocal, deLocal, minutosEntre, somarMinutos, MODELOS_PREVISAO, INMET_URL, urlOpenMeteo, urlOpenMeteoEnsemble, lerEnsemble, aplicarEnsemble, faixaChuva, descricaoTempo, iconeTempo, resumoPrevisao, lerOpenMeteo, lerInmet, juntarPrevisao, chuvaPrevista, avisoChuva, urlOpenMeteoHoras, lerOpenMeteoHoras, bulboUmido, deltaT, FAIXAS_APLICACAO, condicoesAplicacao, aplicacaoPorHora, janelasBoas, horaMenosRuim, tendenciaPrevisao, urlOpenMeteoSazonal, lerSazonal, montarLongoPrazo, luzDoDia, marcadorDeLuz, calcularPesos, consensoPonderado, aplicarPesos, CHANCE_SECO_PCT, CHANCE_CHUVA_PCT, CHUVA_CONTA_MM, vereditoPrevisao, INMET_ESTACOES_URL, lerEstacoesInmet, distanciaKm, estacoesProximas, urlInmetEstacao, lerInmetEstacao, juntarObservacoes, LIMIARES_SINAIS, setorDoVento, sinalDoDia, temOeste, temNorte, temPressaoCaindo, aprenderSinais, completarChuvaDepois, aplicarSinais, textoSinalHoje, textoAprendizado, TEMP_DIA_QUENTE, TEMP_DIA_FRIO, resumoCiclo, DIAS_NIVEL_VELHO, DIAS_AUTONOMIA_ATENCAO, retiradaM3, balancoReservatorio, MODELO_BOLETIM, VERANICO_MIN_DIAS, VERANICO_LIMIAR_MM, BOLETIM_VELHO_DIAS, validarBoletim, veranicoBoletim, juntarBoletim, montarLongoPrazoComBoletim, resumoBoletim, naCurva, bytesParaBigInt, bigIntParaBytes, chavePublica, chavePrivadaDe, assinar, base64url, deBase64url, utf8, origemDe, cabecalhoVapid, URL_BASE, ErroEcowitt, MINUTOS_DO_CICLO, cicloParaIdade, leituraDoTempoReal, extrasDoTempoReal, leiturasDoHistorico, ClienteEcowitt, encontrarLacunas, VELOCIDADE_MAX_PADRAO_GRAUS_H, HORA_VIRADA_DIA, abasDoXlsx, linhasDaPlanilha, dataHoraIrricontrol, lerResumoIrricontrol, grausPercorridos, grausDaVolta, diaDaVolta, irrigacoesPorDia, chavePivoIrricontrol, idIrrigacaoIrricontrol, semaforoDoItem, resumoDoDia, linhaCiclo, linhasReservatorio, textoPlano, ESTACAO_PARADA_H, avisoEstacaoParada, alertasSemRepetir, linhasBoletim, montarMensagem, montarMensagemHtml, montarAlerta };
})();
