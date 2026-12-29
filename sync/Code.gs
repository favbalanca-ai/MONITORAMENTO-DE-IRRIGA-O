/************************************************************************
 * MANEJO DE IRRIGAÇÃO — FAZENDA ÁGUA VIVA
 *
 * Planilha + Apps Script. O cálculo está em Motor.gs (gerado a partir do
 * código testado — não edite lá). Este arquivo liga o motor à planilha:
 * abas, coleta da Ecowitt, relatório das 18h, e-mail e backup no Drive.
 *
 * Primeira vez: menu 💧 Manejo → "1. Instalar / atualizar" e depois
 * "2. Configurar chaves Ecowitt".
 ************************************************************************/

var ABA = {
  PAINEL: "PAINEL",
  PIVOS: "PIVOS",
  ESTACAO: "ESTACAO",
  IRRIGACOES: "IRRIGACOES",
  UMIDADE: "UMIDADE",
  BALANCO: "BALANCO",
  CLIMA: "CLIMA",
  LEITURAS: "LEITURAS",
  LOG: "LOG",
  PREVISAO: "PREVISAO",
  PREVISAO_HIST: "PREVISAO HISTORICO",
  PREVISAO_60: "PREVISAO 60 DIAS",
  BOLETIM: "BOLETIM",
  PREVISAO_MODELOS: "PREVISAO MODELOS",
  CLIMA_INMET: "CLIMA INMET",
  SINAIS: "SINAIS ESTACAO",
  PESOS: "PESOS MODELOS",
  FAZENDAS: "FAZENDAS",
  RESERVATORIOS: "RESERVATORIOS",
  NIVEIS: "NIVEL RESERVATORIO",
  PUSH: "PUSH",
  CACHE: "CACHE",
  USUARIOS: "USUÁRIOS APP",
  CONFIG_APP: "CONFIG APP",
};

/** Acha uma coluna pelo cabeçalho sem se importar com espaços, maiúsculas e acentos (célula editada à mão). */
function colunaPorCabecalho_(cab, nome) {
  var norm = function (t) { return String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase(); };
  var alvo = norm(nome);
  for (var i = 0; i < cab.length; i++) if (norm(cab[i]) === alvo) return i;
  return -1;
}

/** Nome da fazenda quando a planilha veio de antes das fazendas (aba ESTACAO só). */
var FAZENDA_PADRAO = "Água Viva";

/** Colunas da aba FAZENDAS: uma linha por fazenda, com a estação dela. */
var COLUNAS_FAZENDAS = [
  ["nome", "Fazenda"],
  ["mac", "MAC da estação Ecowitt (vazio = sem estação)"],
  ["latitude", "Latitude"],
  ["longitude", "Longitude"],
  ["altitude", "Altitude (m)"],
  ["alturaAnemometro", "Altura do anemômetro (m)"],
  ["fuso", "Fuso horário"],
  ["grupoChuva", "Pluviômetro (rainfall/rainfall_piezo)"],
  ["emails", "E-mails do relatório"],
  ["telegram", "Telegram (chat ID)"],
  ["ibge", "Município (código IBGE)"],
  ["chuvaMinima", "Chuva mínima que conta (mm)"],
  ["pontaInicio", "Ponta — início (h)"],
  ["pontaFim", "Ponta — fim (h)"],
  ["inmet", "Estação INMET (código, ex.: A036)"],
];

var PASTA_BACKUP = "BACKUP";
var PASTA_RELATORIOS = "RELATORIOS";
var PASTA_IRRICONTROL = "IRRICONTROL";
var BACKUPS_MANTIDOS = 30;
var LIMITE_EXECUCAO_MS = 4.5 * 60 * 1000; // o Apps Script corta em 6 min

/** Campos da aba ESTACAO, na ordem das linhas. */
var CAMPOS_ESTACAO = [
  ["latitude", "Latitude (graus, negativo no sul)", -14.74, "Confirmar a posição real da estação."],
  ["longitude", "Longitude (graus, negativo no oeste)", -46.24, "Confirmar. Usada na previsão de chuva (Open-Meteo)."],
  ["altitude", "Altitude (m)", 900, "Confirmar."],
  ["alturaAnemometro", "Altura do anemômetro (m)", 2, "Confirmar. Se não for 2 m, o vento é corrigido."],
  ["fuso", "Fuso horário", "America/Sao_Paulo", "Mato Grosso: America/Cuiaba."],
  ["grupoChuva", "Pluviômetro", "rainfall", "rainfall (báscula) ou rainfall_piezo (WS90)."],
  ["emails", "E-mails do relatório (separe por vírgula)", "", "Quem recebe o relatório das 18h."],
  ["ibge", "Município (código IBGE) p/ previsão do INMET", 3126208, "Formoso-MG = 3126208. Vazio = sem a previsão do INMET."],
  ["chuvaMinima", "Chuva mínima que conta no balanço (mm)", 2, "Chuva menor que isso fica na folha e evapora (Embrapa). 0 = conta tudo."],
  ["pontaInicio", "Horário de ponta — início (hora)", 18, "Da sua distribuidora. Usado no custo e na hora sugerida de ligar."],
  ["pontaFim", "Horário de ponta — fim (hora)", 21, ""],
];

var COLUNAS_PIVOS = [
  ["nome", "Pivô"],
  ["ativo", "Ativo (SIM/NÃO)"],
  ["cultura", "Cultura"],
  ["cicloDias", "Ciclo (dias, vazio = padrão)", true],
  ["plantio", "Plantio"],
  ["inicioBalanco", "Início do balanço"],
  ["palhada", "Plantio direto na palha (SIM/NÃO)"],
  ["umidadeInicialPct", "Umidade no início (%)"],
  ["cc", "Capacidade de campo (%)"],
  ["pmp", "Ponto de murcha (%)"],
  ["raizIniCm", "Raiz no plantio (cm)"],
  ["raizMaxCm", "Raiz máxima (cm)"],
  ["diasRaiz", "Dias até raiz máxima"],
  ["fatorFixo", "Fator de depleção fixo (vazio = variável)"],
  ["laminaMinimaMm", "Lâmina mínima p/ irrigar (mm)"],
  ["tensaoIrrigarKpa", "Tensão p/ irrigar (kPa)"],
  ["raioM", "Raio (m)"],
  ["anguloGraus", "Ângulo (°)"],
  ["vazaoM3h", "Vazão (m³/h)"],
  ["velocidadeUltimaTorreMMin", "Velocidade última torre a 100% (m/min)"],
  ["percentimetroMinPct", "Percentímetro mínimo (%)"],
  ["eficienciaPct", "Eficiência (%)"],
  ["potenciaKw", "Potência (kW)"],
  ["tarifaRsKwh", "Tarifa (R$/kWh)"],
  // opcionais (3º item = true): criadas no fim da aba quando faltam
  ["latitude", "Latitude (centro)", true],
  ["longitude", "Longitude (centro)", true],
  ["contorno", "Contorno (do KMZ)", true],
  ["tarifaPontaRsKwh", "Tarifa na ponta (R$/kWh, vazio = única)", true],
  ["grausDiaCiclo", "Graus-dia do ciclo (vazio = dias corridos)", true],
  ["sensorSolo", "Sensor de solo da estação (canal 1-8)", true],
  ["fazenda", "Fazenda", true],
  ["tipo", "Tipo (pivô/talhão)", true],
  ["fonte", "Fonte de água (vazio = direto)", true],
  ["textura", "Textura do solo", true],
  ["lamina100Mm", "Lâmina bruta a 100% (mm, da placa — opcional)", true],
  ["tempoVolta100H", "Tempo da volta a 100% (h)", true],
  ["voltaMaxH", "Volta máxima (h, vazio = 36)", true],
  ["densidade", "Densidade do solo (g/cm³)", true],
];

/** Colunas da aba RESERVATORIOS: um piscinão por linha; a bomba de reposição liga `horasBombaDia` por dia. */
var COLUNAS_RESERVATORIOS = [
  ["fazenda", "Fazenda"],
  ["nome", "Reservatório"],
  ["volumeUtilM3", "Volume útil (m³)"],
  ["bombaM3h", "Bomba de reposição (m³/h)"],
  ["horasBombaDia", "Horas de bomba por dia"],
  ["reservaMinM3", "Reserva mínima (m³)"],
  ["obs", "Obs."],
];

/** Valores de EXEMPLO (CONTEXT.md seção 6) — não são medições da fazenda. */
var PIVO_EXEMPLO = ["Pivô 2", "SIM", "soja", "", "2025-11-25", "2026-01-20", "SIM", 30, 32, 18, 10, 50, 55, "", 5, -70,
  400, 360, 200, 3, 10, 85, 55, 0.5];

var CABECALHOS = {
  IRRIGACOES: ["Data", "Pivô", "Lâmina líquida aplicada (mm)", "Obs.", "Por", "ID"],
  UMIDADE: ["Data", "Pivô", "Umidade na raiz (%)", "Umidade camada profunda (%)", "Tensão (kPa)", "Fonte", "Por", "ID"],
  NIVEIS: ["Data", "Reservatório", "Nível (%)", "Obs.", "Por", "ID", "Fazenda"],
  PUSH: ["Endpoint", "p256dh", "auth", "Login", "Criado em", "Último envio", "Falhas"],
  PREVISAO_MODELOS: ["Fazenda", "Emitida em", "Dia previsto", "Modelo", "Chuva (mm)", "Tmax", "Tmin"],
  CLIMA_INMET: ["Data", "Chuva (mm)", "Tmax", "Tmin", "Horas medidas", "Estação", "Fazenda", "Baixado em"],
  SINAIS: ["Fazenda", "Data", "Vento oeste (% do dia)", "Direção predominante", "Pressão média (hPa)", "Pressão 24 h (hPa)", "Leituras", "Chuva 2 dias depois (mm)", "Vento norte (% do dia)"],
  PESOS: ["Fazenda", "Modelo", "Peso (%)", "Erro chuva (mm)", "Erro temperatura (°C)", "Acerto chove/não chove (%)", "Comparações", "Dias comparados", "Calculado em", "Vale?"],
  PREVISAO_60: ["Data", "Fonte", "Chuva (mm)", "Chance (%)", "Tmin", "Tmax", "Radiação (MJ/m²)", "Atualizado em", "Fazenda"],
  BOLETIM: ["Fazenda", "Fonte", "Cidade", "Rodada", "Data", "Chuva (mm)", "Tmin", "Tmax", "Importado em", "Por"],
  PREVISAO_HIST: ["Fazenda", "Emitida em", "Dia previsto", "Chuva prevista (mm)", "Probabilidade (%)", "Modelos com chuva", "Modelos", "Chuva mín. modelos (mm)", "Chuva máx. modelos (mm)", "Tmin", "Tmax", "ET₀ (mm)", "Probabilidade modelos (%)"],
  LEITURAS: ["Quando (hora local)", "Chuva acum. dia (mm)", "Temp (°C)", "UR (%)", "Radiação (W/m²)", "Vento (m/s)", "Intervalo (min)", "Fonte", "Extras (JSON)", "Fazenda"],
  CLIMA: ["Data", "Tmax", "Tmin", "Tmed", "UR", "Vento", "Radiação (MJ/m²)", "Chuva (mm)", "Leituras (eq. 10 min)", "Estimado", "ET0 PM (mm)", "ET0 Hargreaves (mm)", "Horas de sol", "Fotoperíodo (h)", "Fazenda"],
  BALANCO: ["Pivô", "Data", "DAS", "Estádio", "Kc", "ET0", "ETc", "Chuva", "Irrigação", "Raiz (cm)", "CAD (mm)", "f", "AFD (mm)", "Déficit (mm)", "Medição", "Decisão", "Alertas", "Fazenda"],
  LOG: ["Quando", "Ação", "Status", "Detalhe", "Dia do relatório"],
  PREVISAO: ["Data", "Chuva prevista (mm)", "Probabilidade (%)", "Tmin", "Tmax", "INMET", "Atualizado em", "Fontes", "Fazenda",
    "Tempo", "Chuva mín. modelos (mm)", "Chuva máx. modelos (mm)", "Modelos com chuva", "Modelos", "UR média (%)", "Vento máx. (km/h)", "Rajada (km/h)", "ET₀ (mm)", "Radiação (MJ/m²)", "Sol (h)", "UV máx.",
    "Ensemble p10 (mm)", "Ensemble p50 (mm)", "Ensemble p90 (mm)", "Ensemble rodadas", "Chance do modelo (%)", "Melhor ajuste (mm)"],
};
var N_COLS_LEITURAS = 10;

/* =========================== MENU E INSTALAÇÃO =========================== */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("💧 Manejo")
    .addItem("1. Instalar / atualizar", "instalar")
    .addItem("2. Configurar chaves Ecowitt", "configurarChaves")
    .addSeparator()
    .addItem("Calcular agora (sem enviar)", "menuCalcular")
    .addItem("Enviar relatório agora", "menuEnviar")
    .addSeparator()
    .addItem("Coletar leitura agora", "menuColetar")
    .addItem("Testar conexão Ecowitt", "testarEcowitt")
    .addItem("Recuperar buracos (período)", "menuRecuperarPeriodo")
    .addItem("Importar METEO de outra planilha", "menuImportarMeteo")
    .addItem("⬇ Importar irrigações da Irricontrol (pasta IRRICONTROL)", "menuIrricontrol")
    .addItem("🌧 Atualizar previsão do tempo", "menuPrevisao")
    .addItem("🌧 Estações INMET próximas", "menuEstacoesInmet")
    .addItem("🌧 Baixar medições do INMET", "menuClimaInmet")
    .addItem("🌧 Sinais da estação (vento de oeste, pressão)", "menuSinais")
    .addItem("📄 Relatório de hoje em PDF", "menuPdf")
    .addSeparator()
    .addItem("📲 Telegram: configurar bot", "menuTelegramToken")
    .addItem("📲 Telegram: descobrir chat ID", "menuTelegramChats")
    .addItem("📲 Telegram: enviar teste", "menuTelegramTeste")
    .addSeparator()
    .addItem("📱 Endereço para o app", "menuLinkApp")
    .addItem("👤 Criar administrador do app", "menuCriarAdmin")
    .addToUi();
}

/** Cria as abas que faltam, as pastas no Drive e os gatilhos. Pode rodar de novo sem perder dados. */
function instalar() {
  var ss = SpreadsheetApp.getActive();
  criarAbaSeFaltar_(ss, ABA.PAINEL, null);

  var est = criarAbaSeFaltar_(ss, ABA.ESTACAO, ["Campo", "Valor", "Observação"]);
  if (est.getLastRow() < 2) {
    est.getRange(2, 1, CAMPOS_ESTACAO.length, 3).setValues(CAMPOS_ESTACAO.map(function (c) { return [c[1], c[2], c[3]]; }));
  } else {
    // planilha de versão anterior: acrescenta os campos novos no fim
    var atuais = est.getRange(2, 1, est.getLastRow() - 1, 1).getValues().map(function (l) { return String(l[0]).trim(); });
    CAMPOS_ESTACAO.forEach(function (c) {
      if (atuais.indexOf(c[1]) < 0) est.appendRow([c[1], c[2], c[3]]);
    });
  }

  garantirFazendas_();

  var piv = criarAbaSeFaltar_(ss, ABA.PIVOS, COLUNAS_PIVOS.map(function (c) { return c[1]; }));
  if (piv.getLastRow() < 2) {
    piv.getRange(2, 1, 1, PIVO_EXEMPLO.length).setValues([PIVO_EXEMPLO]);
    piv.getRange(2, 5, 1, 2).setNumberFormat("@");
  }
  garantirColunasPivos_();

  criarAbaSeFaltar_(ss, ABA.IRRIGACOES, CABECALHOS.IRRIGACOES);
  criarAbaSeFaltar_(ss, ABA.UMIDADE, CABECALHOS.UMIDADE);
  criarAbaSeFaltar_(ss, ABA.RESERVATORIOS, COLUNAS_RESERVATORIOS.map(function (c) { return c[1]; }));
  criarAbaSeFaltar_(ss, ABA.NIVEIS, CABECALHOS.NIVEIS);
  criarAbaSeFaltar_(ss, ABA.PUSH, CABECALHOS.PUSH).hideSheet();
  criarAbaSeFaltar_(ss, ABA.BALANCO, CABECALHOS.BALANCO);
  criarAbaSeFaltar_(ss, ABA.CLIMA, CABECALHOS.CLIMA);
  var lei = criarAbaSeFaltar_(ss, ABA.LEITURAS, CABECALHOS.LEITURAS);
  lei.getRange("A:A").setNumberFormat("@"); // texto: não deixa o Sheets converter a hora
  criarAbaSeFaltar_(ss, ABA.LOG, CABECALHOS.LOG);
  criarAbaSeFaltar_(ss, ABA.PREVISAO, CABECALHOS.PREVISAO);
  criarAbaSeFaltar_(ss, ABA.PREVISAO_HIST, CABECALHOS.PREVISAO_HIST);
  criarAbaSeFaltar_(ss, ABA.PREVISAO_60, CABECALHOS.PREVISAO_60);
  criarAbaSeFaltar_(ss, ABA.BOLETIM, CABECALHOS.BOLETIM);
  criarAbaSeFaltar_(ss, ABA.PREVISAO_MODELOS, CABECALHOS.PREVISAO_MODELOS);
  criarAbaSeFaltar_(ss, ABA.PESOS, CABECALHOS.PESOS);
  criarAbaSeFaltar_(ss, ABA.CLIMA_INMET, CABECALHOS.CLIMA_INMET);
  criarAbaSeFaltar_(ss, ABA.SINAIS, CABECALHOS.SINAIS);
  var cache = criarAbaSeFaltar_(ss, ABA.CACHE, null);
  cache.hideSheet();
  abaUsuarios_();
  abaConfigApp_();
  garantirColunaId_(ABA.IRRIGACOES);
  garantirColunaId_(ABA.UMIDADE);
  garantirColunaId_(ABA.NIVEIS);

  var cfg = lerEstacao_();
  ss.setSpreadsheetTimeZone(cfg.fuso);
  pastaDoApp_(PASTA_BACKUP);
  pastaDoApp_(PASTA_RELATORIOS);
  pastaIrricontrol_(true);
  recriarGatilhos_(cfg.fuso);
  log_("instalar", "ok", "Abas, pastas e gatilhos prontos.");
  aviso_("Instalado. Agora: menu 💧 Manejo → 2. Configurar chaves Ecowitt. Depois revise as abas ESTACAO e PIVOS.");
}

function criarAbaSeFaltar_(ss, nome, cabecalho) {
  var aba = ss.getSheetByName(nome);
  if (!aba) aba = ss.insertSheet(nome);
  if (cabecalho && aba.getLastRow() === 0) {
    aba.getRange(1, 1, 1, cabecalho.length).setValues([cabecalho]).setFontWeight("bold");
    aba.setFrozenRows(1);
  }
  return aba;
}

function recriarGatilhos_(fuso) {
  var nossos = ["coletar", "recuperarRecentes", "relatorioDiario", "backupDiario", "continuarRecuperacao", "atualizarPrevisao", "importarIrricontrol"];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (nossos.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("coletar").timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger("recuperarRecentes").timeBased().everyHours(1).create();
  // nearMinute(20): roda entre 18:05 e 18:35, depois que a janela do dia fecha às 18h.
  ScriptApp.newTrigger("relatorioDiario").timeBased().atHour(18).nearMinute(20).everyDays(1).inTimezone(fuso).create();
  ScriptApp.newTrigger("backupDiario").timeBased().atHour(4).everyDays(1).inTimezone(fuso).create();
  ScriptApp.newTrigger("atualizarPrevisao").timeBased().everyHours(3).create();
  ScriptApp.newTrigger("importarIrricontrol").timeBased().everyHours(1).create();
}

/** Tira espaços, quebras de linha e caracteres invisíveis que vêm junto ao copiar. */
function limparChave_(v) {
  return String(v || "").replace(/[^A-Za-z0-9:\-]/g, "");
}

/** Formatos usuais: Application Key = 32 letras/números; API Key = com hífens (UUID). */
function tipoChave_(v) {
  if (/^[0-9A-Fa-f]{32}$/.test(v)) return "application";
  if (/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(v)) return "api";
  return "desconhecido";
}

/** Grava as chaves limpas; se estiverem trocadas (formato de uma no lugar da outra), desfaz a troca. */
function guardarChaves_(app, api, mac) {
  var props = PropertiesService.getScriptProperties();
  var atual = function (k) { return props.getProperty(k) || ""; };
  app = limparChave_(app) || atual("ECOWITT_APPLICATION_KEY");
  api = limparChave_(api) || atual("ECOWITT_API_KEY");
  mac = limparChave_(mac).toUpperCase() || atual("ECOWITT_MAC");
  var trocadas = tipoChave_(app) === "api" && tipoChave_(api) === "application";
  if (trocadas) {
    var t = app;
    app = api;
    api = t;
  }
  props.setProperty("ECOWITT_APPLICATION_KEY", app);
  props.setProperty("ECOWITT_API_KEY", api);
  props.setProperty("ECOWITT_MAC", mac);
  return { trocadas: trocadas, app: tipoChave_(app), api: tipoChave_(api) };
}

/** As chaves ficam nas propriedades do script — não aparecem na planilha nem nos backups. */
function configurarChaves() {
  var ui = SpreadsheetApp.getUi();
  var perguntas = [
    "Application Key (32 letras e números, sem hífen)",
    "API Key (formato com hífens, ex.: 0000aaaa-1111-...)",
    "MAC da estação (ex.: AA:BB:CC:DD:EE:FF)",
  ];
  var respostas = [];
  for (var i = 0; i < perguntas.length; i++) {
    var r = ui.prompt("Chaves Ecowitt", perguntas[i] + "\n(deixe em branco para manter a atual)", ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return;
    respostas.push(r.getResponseText());
  }
  var g = guardarChaves_(respostas[0], respostas[1], respostas[2]);
  var msg = "Chaves guardadas.";
  if (g.trocadas) msg += "\n\n⚠️ As duas chaves estavam trocadas — já acertei.";
  if (g.app !== "application") msg += "\n\n⚠️ A Application Key não tem o formato esperado (32 letras/números). Confira.";
  if (g.api !== "api") msg += "\n\n⚠️ A API Key não tem o formato esperado (com hífens). Confira.";
  aviso_(msg + "\n\nTeste com 💧 Manejo → Testar conexão Ecowitt.");
}

/* =============================== CONFIGURAÇÃO =============================== */

/** Aba ESTACAO (versão antiga, um só lugar) — hoje serve de padrão para a primeira fazenda. */
function lerEstacaoAba_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.ESTACAO);
  var cfg = {};
  CAMPOS_ESTACAO.forEach(function (c) { cfg[c[0]] = c[2]; });
  if (aba && aba.getLastRow() >= 2) {
    var vals = aba.getRange(2, 1, aba.getLastRow() - 1, 2).getValues();
    CAMPOS_ESTACAO.forEach(function (c) {
      for (var i = 0; i < vals.length; i++) if (String(vals[i][0]).trim() === c[1] && vals[i][1] !== "") cfg[c[0]] = vals[i][1];
    });
  }
  return cfg;
}

/** Chave da fazenda: sem acento, minúscula ("Água Viva" → "agua viva"). */
function chaveFazenda_(nome) { return chaveCultura_(nome); }

function normalizarCfg_(cfg) {
  cfg.latitudeBruta = cfg.latitude; cfg.longitudeBruta = cfg.longitude;   // o que estava na célula, pro diagnóstico
  ["latitude", "longitude", "altitude", "alturaAnemometro", "ibge", "chuvaMinima", "pontaInicio", "pontaFim"].forEach(function (k) { cfg[k] = Motor.numero(cfg[k]); });
  if (cfg.chuvaMinima === null) cfg.chuvaMinima = Motor.CHUVA_MINIMA_EFETIVA_MM;
  cfg.ponta = { inicioH: cfg.pontaInicio === null ? 18 : cfg.pontaInicio, fimH: cfg.pontaFim === null ? 21 : cfg.pontaFim };
  cfg.fuso = String(cfg.fuso || "America/Sao_Paulo").trim();
  cfg.grupoChuva = String(cfg.grupoChuva || "").trim() || "rainfall";
  cfg.inmet = String(cfg.inmet || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  cfg.emails = String(cfg.emails || "").split(/[,;\s]+/).filter(function (e) { return e.indexOf("@") > 0; });
  cfg.telegram = String(cfg.telegram == null ? "" : cfg.telegram).split(/[,;\s]+/).filter(function (t) { return /^-?\d{5,}$/.test(t); });
  cfg.nome = String(cfg.nome || FAZENDA_PADRAO).trim() || FAZENDA_PADRAO;
  cfg.chave = chaveFazenda_(cfg.nome);
  cfg.mac = limparChave_(cfg.mac || "").toUpperCase();
  cfg.temEstacao = !!cfg.mac;
  return cfg;
}

/**
 * Fazendas cadastradas (aba FAZENDAS). Sem a aba, a planilha funciona como antes: uma fazenda só,
 * com a aba ESTACAO e o MAC das propriedades do script.
 */
/**
 * Memória de UM pedido: cada execução do Apps Script começa do zero, então o que for lido aqui vale só
 * dentro do mesmo doGet/doPost/gatilho. Evita reler a mesma aba várias vezes num pedido (FAZENDAS, CONFIG APP,
 * CACHE e as últimas LEITURAS eram lidas de 2 a 6 vezes por "dados").
 */
var MEMO_ = {};
function limparMemo_(chave) { if (chave) delete MEMO_[chave]; else MEMO_ = {}; }

function lerFazendas_() {
  if (MEMO_.fazendas) return MEMO_.fazendas.map(function (f) { return Object.assign({}, f); });
  var lista = lerFazendasDaAba_();
  MEMO_.fazendas = lista;
  return lista.map(function (f) { return Object.assign({}, f); });
}
function lerFazendasDaAba_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.FAZENDAS);
  var lista = [];
  if (aba && aba.getLastRow() >= 2) {
    var vals = aba.getRange(1, 1, aba.getLastRow(), aba.getLastColumn()).getValues();
    var col = {};
    COLUNAS_FAZENDAS.forEach(function (c) { col[c[0]] = colunaPorCabecalho_(vals[0], c[1]); });
    vals.slice(1).forEach(function (l) {
      if (col.nome < 0 || String(l[col.nome]).trim() === "") return;
      var cfg = {};
      COLUNAS_FAZENDAS.forEach(function (c) { cfg[c[0]] = col[c[0]] < 0 ? "" : l[col[c[0]]]; });
      lista.push(normalizarCfg_(cfg));
    });
  }
  if (!lista.length) {
    var cfg0 = lerEstacaoAba_();
    cfg0.nome = FAZENDA_PADRAO;
    cfg0.mac = PropertiesService.getScriptProperties().getProperty("ECOWITT_MAC") || "";
    lista.push(normalizarCfg_(cfg0));
  }
  return lista;
}

/** Cria a aba FAZENDAS a partir da ESTACAO (planilha de versão anterior) e completa colunas que faltem. */
function garantirFazendas_() {
  limparMemo_("fazendas");
  var ss = SpreadsheetApp.getActive();
  var aba = ss.getSheetByName(ABA.FAZENDAS);
  if (!aba) {
    aba = criarAbaSeFaltar_(ss, ABA.FAZENDAS, COLUNAS_FAZENDAS.map(function (c) { return c[1]; }));
    var f = lerFazendas_()[0];
    aba.getRange(2, 1, 1, COLUNAS_FAZENDAS.length).setValues([COLUNAS_FAZENDAS.map(function (c) {
      var v = f[c[0]];
      if (c[0] === "emails") return (v || []).join(", ");
      return v === null || v === undefined ? "" : v;
    })]);
    return;
  }
  var cab = aba.getLastColumn() ? aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0] : [];
  COLUNAS_FAZENDAS.forEach(function (c) {
    if (colunaPorCabecalho_(cab, c[1]) < 0) { aba.getRange(1, cab.length + 1).setValue(c[1]).setFontWeight("bold"); cab.push(c[1]); }
  });
}

function fazendaPorChave_(chave) {
  var fs = lerFazendas_();
  return fs.filter(function (f) { return f.chave === chaveFazenda_(chave); })[0] || null;
}

/** A primeira fazenda — para quem precisa de um fuso ou um padrão geral. */
function lerEstacao_() { return lerFazendas_()[0]; }

/**
 * Fazenda sem latitude/longitude na aba FAZENDAS: usa o centro médio dos pivôs dela (do KMZ ou do GPS).
 * Devolve a própria cfg quando já tem coordenadas ou quando nenhum pivô tem posição.
 */
function comCoordenadas_(cfg) {
  if (cfg.latitude !== null && cfg.longitude !== null) return cfg;
  var pts = [];
  try {
    lerPivos_(cfg).forEach(function (p) { if (p.chaveFazenda === cfg.chave && p.latitude !== null && p.longitude !== null) pts.push([p.latitude, p.longitude]); });
  } catch (e) { return cfg; }
  if (!pts.length) return cfg;
  var lat = pts.reduce(function (t, q) { return t + q[0]; }, 0) / pts.length, lon = pts.reduce(function (t, q) { return t + q[1]; }, 0) / pts.length;
  return Object.assign({}, cfg, { latitude: Math.round(lat * 1e5) / 1e5, longitude: Math.round(lon * 1e5) / 1e5, coordenadasDosPivos: true });
}

/** Reservatórios (piscinões) da aba RESERVATORIOS, com a fazenda resolvida. */
function lerReservatorios_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.RESERVATORIOS);
  if (!aba || aba.getLastRow() < 2) return [];
  var vals = aba.getRange(1, 1, aba.getLastRow(), aba.getLastColumn()).getValues();
  var col = {};
  COLUNAS_RESERVATORIOS.forEach(function (c) { col[c[0]] = colunaPorCabecalho_(vals[0], c[1]); });
  if (col.nome < 0) throw new Error("Aba RESERVATORIOS sem a coluna \"Reservatório\".");
  var fazendas = lerFazendas_();
  var n = function (l, k) { return col[k] < 0 ? null : Motor.numero(l[col[k]]); };
  return vals.slice(1).filter(function (l) { return String(l[col.nome]).trim() !== ""; }).map(function (l) {
    var faz = (col.fazenda >= 0 && fazendaPorChave_(l[col.fazenda])) || fazendas[0];
    var nome = String(l[col.nome]).trim();
    return {
      nome: nome, chave: chaveCultura_(nome), fazenda: faz.nome, chaveFazenda: faz.chave,
      volumeUtilM3: n(l, "volumeUtilM3") || 0, bombaM3h: n(l, "bombaM3h") || 0, horasBombaDia: n(l, "horasBombaDia") || 0,
      reservaMinM3: n(l, "reservaMinM3") || 0, obs: col.obs < 0 ? "" : String(l[col.obs] || ""),
    };
  });
}

/** Reservatório pelo nome dentro de uma fazenda (ou em qualquer uma, se a chave da fazenda vier vazia). */
function reservatorioPorNome_(nome, chaveFazenda) {
  var k = chaveCultura_(nome);
  return lerReservatorios_().filter(function (r) { return r.chave === k && (!chaveFazenda || r.chaveFazenda === chaveFazenda); });
}

function configEcowitt_(cfg) {
  var p = PropertiesService.getScriptProperties();
  var app = limparChave_(p.getProperty("ECOWITT_APPLICATION_KEY"));
  var api = limparChave_(p.getProperty("ECOWITT_API_KEY"));
  var mac = cfg.mac || limparChave_(p.getProperty("ECOWITT_MAC"));
  if (!app || !api) throw new Error("Chaves da Ecowitt não configuradas (menu 💧 Manejo → 2. Configurar chaves Ecowitt).");
  if (!mac) throw new Error("A fazenda " + cfg.nome + " não tem estação Ecowitt (MAC) cadastrada na aba FAZENDAS.");
  return { applicationKey: app, apiKey: api, mac: mac, fuso: cfg.fuso, grupoChuva: cfg.grupoChuva };
}

function simNao_(v) {
  if (v === true || v === false) return v;
  var s = String(v).trim().toUpperCase();
  return s === "SIM" || s === "S" || s === "TRUE" || s === "1" || s === "X";
}

/** Data de célula (Date, "AAAA-MM-DD" ou "DD/MM/AAAA") → "AAAA-MM-DD". */
function dataIso_(v, fuso) {
  if (v instanceof Date) return Utilities.formatDate(v, fuso, "yyyy-MM-dd");
  var s = String(v).trim();
  var m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
  return s;
}

/** "Feijão PD" → "feijao pd": sem acento, minúsculo, espaços simples (chave do Motor.CULTURAS). */
function chaveCultura_(v) {
  return String(v == null ? "" : v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Acrescenta no fim da aba PIVOS as colunas opcionais (3º item = true) que ainda não existem. */
function garantirColunasPivos_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PIVOS);
  if (!aba) return;
  var cab = aba.getLastColumn() ? aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0] : [];
  COLUNAS_PIVOS.forEach(function (c) {
    if (c[2] && colunaPorCabecalho_(cab, c[1]) < 0) {
      aba.getRange(1, cab.length + 1).setValue(c[1]).setFontWeight("bold");
      cab.push(c[1]);
    }
  });
}

function lerPivos_(cfg) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PIVOS);
  if (!aba || aba.getLastRow() < 2) return [];
  var vals = aba.getRange(1, 1, aba.getLastRow(), aba.getLastColumn()).getValues();
  var col = {};
  COLUNAS_PIVOS.forEach(function (c) { col[c[0]] = colunaPorCabecalho_(vals[0], c[1]); });
  var faltando = COLUNAS_PIVOS.filter(function (c) { return col[c[0]] < 0 && !c[2]; }).map(function (c) { return c[1]; });
  if (faltando.length) throw new Error("Aba PIVOS sem as colunas: " + faltando.join(", "));
  var n = function (linha, k) { return col[k] < 0 ? null : Motor.numero(linha[col[k]]); };
  var t = function (linha, k) { return col[k] < 0 ? "" : String(linha[col[k]] == null ? "" : linha[col[k]]).trim(); };
  var fazendas = lerFazendas_();
  return vals.slice(1).filter(function (l) { return String(l[col.nome]).trim() !== ""; }).map(function (l) {
    // equipamento = raio + (tempo da volta a 100% ou velocidade da torre) + (vazão ou lâmina a 100%)
    var temEquip = n(l, "raioM") !== null && (n(l, "tempoVolta100H") !== null || n(l, "velocidadeUltimaTorreMMin") !== null) && (n(l, "vazaoM3h") !== null || n(l, "lamina100Mm") !== null);
    var faz = fazendaPorChave_(t(l, "fazenda")) || fazendas[0];
    var tipo = /^t/i.test(chaveCultura_(t(l, "tipo"))) ? "talhao" : "pivo";
    var temSolo = n(l, "cc") !== null && n(l, "pmp") !== null;
    return {
      nome: String(l[col.nome]).trim(),
      fazenda: faz.nome,
      chaveFazenda: faz.chave,
      tipo: tipo,
      /** Talhão sem solo cadastrado: só o relatório do ciclo, sem balanço hídrico. */
      semBalanco: tipo === "talhao" && !temSolo,
      ativo: simNao_(l[col.ativo]),
      cultura: chaveCultura_(l[col.cultura]),
      cicloDias: n(l, "cicloDias"),
      plantio: dataIso_(l[col.plantio], cfg.fuso),
      inicioBalanco: l[col.inicioBalanco] === "" ? undefined : dataIso_(l[col.inicioBalanco], cfg.fuso),
      plantioDiretoPalhada: simNao_(l[col.palhada]),
      umidadeInicialPct: n(l, "umidadeInicialPct"),
      solo: {
        cc: n(l, "cc"), pmp: n(l, "pmp"), raizIniCm: n(l, "raizIniCm"), raizMaxCm: n(l, "raizMaxCm"),
        diasRaiz: n(l, "diasRaiz"), fatorDeplecaoFixo: n(l, "fatorFixo"),
      },
      laminaMinimaMm: n(l, "laminaMinimaMm"),
      tensaoIrrigarKpa: n(l, "tensaoIrrigarKpa"),
      latitude: n(l, "latitude"),
      longitude: n(l, "longitude"),
      contorno: contornoLido_(col.contorno < 0 ? "" : l[col.contorno]),
      equipamento: temEquip ? {
        raioM: n(l, "raioM"), anguloGraus: n(l, "anguloGraus"), vazaoM3h: n(l, "vazaoM3h"),
        velocidadeUltimaTorreMMin: n(l, "velocidadeUltimaTorreMMin"), percentimetroMinPct: n(l, "percentimetroMinPct"),
        eficienciaPct: n(l, "eficienciaPct"), potenciaKw: n(l, "potenciaKw"), tarifaRsKwh: n(l, "tarifaRsKwh"),
        tarifaPontaRsKwh: n(l, "tarifaPontaRsKwh"),
        lamina100Mm: n(l, "lamina100Mm"), tempoVolta100H: n(l, "tempoVolta100H"),
        voltaMaxH: col.voltaMaxH < 0 ? null : n(l, "voltaMaxH"),
      } : undefined,
      grausDiaCiclo: n(l, "grausDiaCiclo"),
      sensorSolo: n(l, "sensorSolo"),
      /** Reservatório que abastece o pivô (vazio = abastecimento direto). */
      fonte: t(l, "fonte"),
    };
  });
}

/** Contorno do pivô gravado como JSON [[lat,lon],…]; qualquer coisa estranha vira "sem contorno". */
function contornoLido_(v) {
  try {
    var c = JSON.parse(String(v || ""));
    return Array.isArray(c) && c.length >= 3 ? c : undefined;
  } catch (e) {
    return undefined;
  }
}

function fusoValido_(fuso) {
  try {
    Utilities.formatDate(new Date(), fuso, "yyyy");
    return true;
  } catch (e) {
    return false;
  }
}

/** Cadastro validado pelo motor; erros viram exceção com a lista em português. */
function cadastroValidado_() {
  var fazendas = lerFazendas_();
  var cfg = fazendas[0];
  var pivos = lerPivos_(cfg);
  var erros = [];
  fazendas.forEach(function (f) {
    var dessa = pivos.filter(function (p) { return p.chaveFazenda === f.chave; });
    var fc = comCoordenadas_(f);   // fazenda sem latitude na aba: vale o centro dos pivôs dela
    var cad = {
      estacao: { latitude: fc.latitude, altitude: f.altitude, alturaAnemometro: f.alturaAnemometro, fuso: f.fuso },
      pivos: dessa.filter(function (p) { return !p.semBalanco; }),
    };
    Motor.validarCadastro(cad, fusoValido_).forEach(function (e) { erros.push((fazendas.length > 1 ? f.nome + ": " : "") + e); });
    dessa.filter(function (p) { return p.semBalanco; }).forEach(function (p) {
      if (!Motor.CULTURAS[p.cultura]) erros.push(p.nome + ": cultura \"" + p.cultura + "\" não cadastrada");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.plantio || "")) erros.push(p.nome + ": plantio deve ser AAAA-MM-DD");
    });
  });
  var nomes = {};
  pivos.forEach(function (p) { var k = p.chaveFazenda + "|" + p.nome.toLowerCase(); if (nomes[k]) erros.push(p.nome + ": nome repetido na fazenda " + p.fazenda); nomes[k] = true; });
  var reservatorios = lerReservatorios_();
  reservatorios.forEach(function (r) {
    if (!(r.volumeUtilM3 > 0)) erros.push(r.nome + ": informe o volume útil (m³) na aba RESERVATORIOS");
  });
  pivos.forEach(function (p) {
    if (!p.fonte) return;
    var r = reservatorios.filter(function (x) { return x.chaveFazenda === p.chaveFazenda && x.chave === chaveCultura_(p.fonte); })[0];
    if (!r) erros.push(p.nome + ": fonte de água \"" + p.fonte + "\" não está na aba RESERVATORIOS" + (fazendas.length > 1 ? " da fazenda " + p.fazenda : ""));
    else p.fonte = r.nome;
  });
  if (erros.length) throw new Error("Cadastro com problemas:\n- " + erros.join("\n- "));
  return { cfg: cfg, fazendas: fazendas, pivos: pivos, reservatorios: reservatorios };
}

/* ================================ LEITURAS ================================ */

function abaLeituras_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.LEITURAS);
  // planilha de versão anterior: a 9ª coluna (extras da estação) entra pelo cabeçalho
  if (aba && aba.getLastRow() >= 1) {
    for (var c = aba.getLastColumn() + 1; c <= N_COLS_LEITURAS; c++) aba.getRange(1, c).setValue(CABECALHOS.LEITURAS[c - 1]).setFontWeight("bold");
  }
  return aba;
}

function linhaParaLeitura_(l) {
  var extras;
  try { extras = l[8] ? JSON.parse(String(l[8])) : undefined; } catch (e) { extras = undefined; }
  return {
    quando: String(l[0]),
    chuvaAcumDia: Motor.numero(l[1]),
    tempC: Motor.numero(l[2]),
    urPct: Motor.numero(l[3]),
    radWm2: Motor.numero(l[4]),
    ventoMs: Motor.numero(l[5]),
    intervaloMin: Motor.numero(l[6]) === null ? undefined : Motor.numero(l[6]),
    fonte: l[7] === "" ? undefined : String(l[7]),
    extras: extras,
    fazenda: l[9] ? chaveFazenda_(l[9]) : "",
  };
}

function leituraParaLinha_(x) {
  var v = function (n) { return n === null || n === undefined ? "" : n; };
  return [x.quando, v(x.chuvaAcumDia), v(x.tempC), v(x.urPct), v(x.radWm2), v(x.ventoMs), v(x.intervaloMin), v(x.fonte),
    x.extras && Object.keys(x.extras).length ? JSON.stringify(x.extras) : "", x.fazenda || ""];
}

/** A fazenda de uma linha de leitura: vazia = a primeira (planilha de antes das fazendas). */
function fazendaDaLeitura_(l, primeira) { return l.fazenda || primeira; }

/** Leituras com ini <= quando <= fim, de uma fazenda (chave). Sem fazenda: da primeira. */
function lerLeituras_(ini, fim, fazenda) {
  var aba = abaLeituras_();
  if (aba.getLastRow() < 2) return [];
  var primeira = lerFazendas_()[0].chave;
  var alvo = fazenda ? chaveFazenda_(fazenda) : primeira;
  return aba.getRange(2, 1, aba.getLastRow() - 1, N_COLS_LEITURAS).getValues()
    .filter(function (l) { var q = String(l[0]); return q >= ini && q <= fim && (l[9] ? chaveFazenda_(l[9]) : primeira) === alvo; })
    .map(linhaParaLeitura_);
}

/** Grava sem duplicar (mesmo horário + mesma fazenda) e mantém a aba em ordem. Devolve quantas entraram. */
function gravarLeituras_(leituras, fazenda) {
  if (!leituras.length) return 0;
  limparMemo_("ultimasLeituras");
  var aba = abaLeituras_();
  var primeira = lerFazendas_()[0].chave;
  var chave = fazenda ? chaveFazenda_(fazenda) : primeira;
  var ultima = aba.getLastRow();
  var existentes = {};
  var maiorExistente = "";
  if (ultima >= 2) {
    aba.getRange(2, 1, ultima - 1, N_COLS_LEITURAS).getValues().forEach(function (l) {
      var q = String(l[0]);
      existentes[q + "|" + (l[9] ? chaveFazenda_(l[9]) : primeira)] = true;
      if (q > maiorExistente) maiorExistente = q;
    });
  }
  var novas = leituras.filter(function (l) {
    var k = l.quando + "|" + chave;
    if (existentes[k]) return false;
    existentes[k] = true;
    l.fazenda = chave === primeira ? "" : chave;
    return true;
  });
  if (!novas.length) return 0;
  novas.sort(function (a, b) { return a.quando < b.quando ? -1 : 1; });
  aba.getRange(ultima + 1, 1, novas.length, N_COLS_LEITURAS).setValues(novas.map(leituraParaLinha_));
  if (novas[0].quando < maiorExistente) aba.getRange(2, 1, ultima - 1 + novas.length, N_COLS_LEITURAS).sort({ column: 1, ascending: true });
  return novas.length;
}

/* ================================= ECOWITT ================================= */

function chamarEcowitt_(caminho, params) {
  var qs = Object.keys(params).map(function (k) { return k + "=" + encodeURIComponent(params[k]); }).join("&");
  var resp = UrlFetchApp.fetch(Motor.URL_BASE + caminho + "?" + qs, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) throw new Error("HTTP " + resp.getResponseCode() + " da Ecowitt");
  var corpo = JSON.parse(resp.getContentText());
  if (corpo.code !== 0) throw new Error("Ecowitt recusou: " + corpo.msg + " (code " + corpo.code + ")");
  return corpo.data;
}

function paramsEcowitt_(eco) {
  return {
    application_key: eco.applicationKey, api_key: eco.apiKey, mac: eco.mac,
    temp_unitid: "1", wind_speed_unitid: "7", rainfall_unitid: "12", solar_irradiance_unitid: "16",
  };
}

/** Fazendas que têm estação Ecowitt própria. */
function fazendasComEstacao_() {
  var fs = lerFazendas_().filter(function (f) { return f.temEstacao; });
  if (!fs.length) {
    // planilha antiga: MAC nas propriedades vale para a primeira fazenda
    var f0 = lerFazendas_()[0];
    if (configEcowittOuNull_(f0)) fs = [f0];
  }
  return fs;
}
function configEcowittOuNull_(cfg) { try { return configEcowitt_(cfg); } catch (e) { return null; } }

/** Lê a estação de uma fazenda agora e grava. Devolve a leitura e se ela era nova. */
function coletarAgora_(cfg) {
  cfg = cfg || fazendasComEstacao_()[0] || lerEstacao_();
  var eco = configEcowitt_(cfg);
  var p = paramsEcowitt_(eco);
  p.call_back = "all";
  var leitura = Motor.leituraDoTempoReal(chamarEcowitt_("/device/real_time", p), eco);
  return { fazenda: cfg.nome, leitura: leitura, gravada: gravarLeituras_([leitura], cfg.chave) > 0 };
}

/** Gatilho a cada 10 min: uma leitura ao vivo de cada estação. */
function coletar() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var fs = fazendasComEstacao_();
    if (!fs.length) { log_("coletar", "erro", "Nenhuma fazenda com estação (MAC) cadastrada."); return; }
    fs.forEach(function (f) {
      try {
        var r = coletarAgora_(f);
        if (!r.gravada) log_("coletar", "repetida", f.nome + ": estação sem dado novo desde " + r.leitura.quando);
      } catch (e) {
        log_("coletar", "erro", f.nome + ": " + e.message);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/** Menu: coleta e mostra o resultado (ou o erro) na tela. */
function menuColetar() {
  try {
    var r = coletarAgora_();
    var l = r.leitura;
    var f = function (x, u) { return x === null || x === undefined ? "sem dado" : (Math.round(x * 10) / 10) + " " + u; };
    log_("coletar", r.gravada ? "ok" : "repetida", l.quando);
    aviso_((r.gravada ? "✅ Leitura gravada na aba LEITURAS" : "ℹ️ A estação ainda não mandou leitura nova (a última já estava gravada)") + " — " + r.fazenda +
      "\n\nMedida em: " + l.quando.replace("T", " ") +
      "\nTemperatura: " + f(l.tempC, "°C") + "\nUmidade: " + f(l.urPct, "%") +
      "\nRadiação: " + f(l.radWm2, "W/m²") + "\nVento: " + f(l.ventoMs, "m/s") + "\nChuva do dia: " + f(l.chuvaAcumDia, "mm"));
  } catch (e) {
    log_("coletar", "erro", e.message);
    aviso_("❌ Não coletou:\n\n" + e.message + "\n\nSe não entender o erro, use 💧 Manejo → Testar conexão Ecowitt e me mande o que aparecer.");
  }
}

/** Menu: mostra o que a Ecowitt responde, sem revelar as chaves. Serve para diagnosticar. */
function testarEcowitt() {
  var linhas = [];
  try {
    var props = PropertiesService.getScriptProperties();
    var mascara = function (k) {
      var bruto = props.getProperty(k);
      var v = limparChave_(bruto);
      if (!v) return "NÃO CONFIGURADA";
      var tipo = tipoChave_(v);
      var esperado = k === "ECOWITT_APPLICATION_KEY" ? "application" : "api";
      return v.slice(0, 4) + "…" + v.slice(-2) + " (" + v.length + " caracteres" +
        (bruto.length !== v.length ? ", tinha " + (bruto.length - v.length) + " caractere(s) invisível(is)" : "") + ") — " +
        (tipo === esperado ? "formato OK" : tipo === "desconhecido" ? "FORMATO ESTRANHO" : "PARECE A OUTRA CHAVE (trocadas?)");
    };
    linhas.push("Application Key: " + mascara("ECOWITT_APPLICATION_KEY"));
    linhas.push("API Key: " + mascara("ECOWITT_API_KEY"));
    linhas.push("MAC: " + (props.getProperty("ECOWITT_MAC") || "NÃO CONFIGURADO"));
    var cfg = lerEstacao_();
    linhas.push("Fuso: " + cfg.fuso + " · Pluviômetro: " + cfg.grupoChuva);
    var eco = configEcowitt_(cfg);
    var p = paramsEcowitt_(eco);
    p.call_back = "all";
    var qs = Object.keys(p).map(function (k) { return k + "=" + encodeURIComponent(p[k]); }).join("&");
    var resp = UrlFetchApp.fetch(Motor.URL_BASE + "/device/real_time?" + qs, { muteHttpExceptions: true });
    linhas.push("HTTP: " + resp.getResponseCode());
    var corpo = JSON.parse(resp.getContentText());
    linhas.push("Resposta: code " + corpo.code + " — " + corpo.msg);
    var d = corpo.data;
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      linhas.push("Dados: vazios" + (Array.isArray(d) ? " (lista vazia — estação offline ou MAC errado?)" : ""));
    } else {
      linhas.push("Grupos recebidos: " + Object.keys(d).join(", "));
      [["outdoor", "temperature"], ["outdoor", "humidity"], ["solar_and_uvi", "solar"], [cfg.grupoChuva, "daily"], ["wind", "wind_speed"]]
        .forEach(function (c) {
          var v = d[c[0]] && d[c[0]][c[1]];
          linhas.push("• " + c.join(".") + ": " + (v ? v.value + " " + v.unit + " (medido " +
            (v.time ? Motor.paraLocal(Number(v.time) * 1000, cfg.fuso).replace("T", " ") : "sem hora") + ")" : "NÃO VEIO"));
        });
    }
  } catch (e) {
    linhas.push("ERRO: " + e.message);
  }
  log_("testar Ecowitt", "diagnóstico", linhas.join(" | "));
  aviso_(linhas.join("\n"));
  return linhas;
}

function historicoEcowitt_(eco, a, b, ciclo) {
  var p = paramsEcowitt_(eco);
  p.start_date = a.replace("T", " ");
  p.end_date = b.replace("T", " ");
  p.cycle_type = ciclo;
  p.call_back = ["outdoor", "solar_and_uvi", eco.grupoChuva || "rainfall", "wind"].join(",");
  return Motor.leiturasDoHistorico(chamarEcowitt_("/device/history", p), eco, ciclo);
}

/**
 * Preenche buracos entre `ini` e `fim` pelo histórico do ecowitt.net, em blocos de 1 dia com 12 h de folga.
 * Para antes do limite de tempo do Apps Script e devolve até onde chegou (ou null se terminou).
 */
function recuperar_(ini, fim, inicioMs, cfg) {
  cfg = cfg || fazendasComEstacao_()[0] || lerEstacao_();
  var eco = configEcowitt_(cfg);
  var agora = Motor.paraLocal(Date.now(), cfg.fuso);
  var fimUtil = [fim, Motor.somarMinutos(agora, -15)].sort()[0];
  var lacunas = Motor.encontrarLacunas(lerLeituras_(ini, fimUtil, cfg.chave), ini, fimUtil);
  var res = { lacunas: lacunas.length, gravadas: 0, erros: [], parouEm: null };
  for (var i = 0; i < lacunas.length; i++) {
    var lac = lacunas[i];
    var ciclo = Motor.cicloParaIdade(Motor.minutosEntre(lac.de, agora) / 1440);
    var a = Motor.somarMinutos(lac.de, -720);
    var z = Motor.somarMinutos(lac.ate, 720);
    while (a < z) {
      if (Date.now() - inicioMs > LIMITE_EXECUCAO_MS) {
        res.parouEm = [lac.de, a].sort()[1];
        return res;
      }
      var b = [Motor.somarMinutos(a, 1440), z].sort()[0];
      try {
        var dentro = historicoEcowitt_(eco, a, b, ciclo).filter(function (l) { return l.quando > lac.de && l.quando < lac.ate; });
        res.gravadas += gravarLeituras_(dentro, cfg.chave);
      } catch (e) {
        res.erros.push(a + " → " + b + ": " + e.message);
      }
      Utilities.sleep(1100);
      a = b;
    }
  }
  return res;
}

/** Gatilho de hora em hora: tapa buracos dos últimos 2 dias. */
function recuperarRecentes() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    fazendasComEstacao_().forEach(function (cfg) {
      try {
        var agora = Motor.paraLocal(Date.now(), cfg.fuso);
        var r = recuperar_(Motor.somarMinutos(agora, -2880), agora, Date.now(), cfg);
        if (r.lacunas) log_("recuperar", r.erros.length ? "erro" : "ok", cfg.nome + ": " + r.lacunas + " lacuna(s), " + r.gravadas + " leitura(s). " + r.erros.join(" | "));
      } catch (e) {
        log_("recuperar", "erro", cfg.nome + ": " + e.message);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/** Recuperação longa (ex.: meses parados): continua sozinha em novas execuções até terminar. */
function recuperarPeriodo(deData, ateData) {
  PropertiesService.getScriptProperties().setProperty("RECUPERACAO", JSON.stringify({ de: deData + "T00:00:00", ate: ateData + "T23:59:59" }));
  continuarRecuperacao();
}

function continuarRecuperacao() {
  var props = PropertiesService.getScriptProperties();
  var estado = JSON.parse(props.getProperty("RECUPERACAO") || "null");
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "continuarRecuperacao") ScriptApp.deleteTrigger(t);
  });
  if (!estado) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    ScriptApp.newTrigger("continuarRecuperacao").timeBased().after(60 * 1000).create();
    return;
  }
  try {
    var r = recuperar_(estado.de, estado.ate, Date.now());
    log_("recuperar período", r.erros.length ? "erro" : "ok",
      "Desde " + estado.de + ": " + r.lacunas + " lacuna(s), " + r.gravadas + " leitura(s)" +
      (r.parouEm ? ", continua em " + r.parouEm : ", terminado") + ". " + r.erros.slice(0, 5).join(" | "));
    if (r.parouEm) {
      props.setProperty("RECUPERACAO", JSON.stringify({ de: r.parouEm, ate: estado.ate }));
      ScriptApp.newTrigger("continuarRecuperacao").timeBased().after(60 * 1000).create();
    } else {
      props.deleteProperty("RECUPERACAO");
    }
  } catch (e) {
    log_("recuperar período", "erro", e.message);
  } finally {
    lock.releaseLock();
  }
}

/* =========================== CÁLCULO E RELATÓRIO =========================== */

function ultimoDiaFechado_(fuso) {
  var agora = Motor.paraLocal(Date.now(), fuso);
  return agora.slice(11) >= Motor.HORA_FECHAMENTO ? agora.slice(0, 10) : Motor.diaAnterior(agora.slice(0, 10));
}

function lancamentos_(aba, fuso) {
  var a = SpreadsheetApp.getActive().getSheetByName(aba);
  if (!a || a.getLastRow() < 2) return [];
  var cab = a.getRange(1, 1, 1, a.getLastColumn()).getValues()[0].map(String);
  var cf = cab.indexOf("Fazenda");
  return a.getRange(2, 1, a.getLastRow() - 1, a.getLastColumn()).getValues()
    .filter(function (l) { return l[0] !== "" && String(l[1]).trim() !== ""; })
    .map(function (l) { return { data: dataIso_(l[0], fuso), area: String(l[1]).trim().toLowerCase(), fazenda: cf >= 0 && l[cf] ? chaveFazenda_(l[cf]) : "", l: l }; });
}

/** Clima diário de uma fazenda SEM estação: Open-Meteo (até 92 dias passados), com ET₀ e chuva do modelo. */
function climaOpenMeteo_(cfg, ini, fim) {
  var url = "https://api.open-meteo.com/v1/forecast?latitude=" + cfg.latitude + "&longitude=" + cfg.longitude +
    "&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,relative_humidity_2m_mean,wind_speed_10m_mean,shortwave_radiation_sum,precipitation_sum,et0_fao_evapotranspiration,sunshine_duration" +
    "&wind_speed_unit=ms&timezone=" + encodeURIComponent(cfg.fuso) + "&past_days=92&forecast_days=1";
  var d = buscarJson_(url).daily;
  if (!d || !d.time) throw new Error("Open-Meteo sem série diária para " + cfg.nome + ".");
  var num = function (v) { var x = Number(v); return isFinite(x) ? x : NaN; };
  var dias = [];
  for (var i = 0; i < d.time.length; i++) {
    var data = String(d.time[i]).slice(0, 10);
    if (data < ini || data > fim) continue;
    dias.push({
      data: data, tmax: num(d.temperature_2m_max[i]), tmin: num(d.temperature_2m_min[i]), tmed: num(d.temperature_2m_mean[i]),
      ur: num(d.relative_humidity_2m_mean[i]), vento: num(d.wind_speed_10m_mean[i]), rad: num(d.shortwave_radiation_sum[i]),
      chuva: num(d.precipitation_sum[i]) || 0, n: 0, et0Externa: num(d.et0_fao_evapotranspiration[i]),
      horasSol: isFinite(num(d.sunshine_duration[i])) ? Math.round((num(d.sunshine_duration[i]) / 3600) * 10) / 10 : undefined,
      estimados: ["Open-Meteo (fazenda sem estação)"],
    });
  }
  return dias;
}

/** Clima de uma fazenda entre `ini` e `dia`: da estação dela, ou do Open-Meteo quando não tem estação. */
function climaDaFazenda_(cfg, ini, dia) {
  cfg = comCoordenadas_(cfg);
  // leituras da estação (ou importadas) da fazenda valem sempre; o Open-Meteo entra só quando não há nenhuma
  var leituras = lerLeituras_(Motor.diaAnterior(ini) + "T" + Motor.HORA_FECHAMENTO, dia + "T" + Motor.HORA_FECHAMENTO, cfg.chave);
  var clima = Motor.climaCompleto(leituras, ini, dia);
  if (clima.length) return clima;
  if (cfg.temEstacao) throw new Error(cfg.nome + ": Nenhuma leitura da estação entre " + ini + " e " + dia + ".");
  if (cfg.latitude === null || cfg.longitude === null) throw new Error(cfg.nome + ": Nenhuma leitura da estação e sem latitude/longitude para usar o Open-Meteo.");
  try {
    return climaOpenMeteo_(cfg, ini, dia);
  } catch (e) {
    throw new Error(cfg.nome + ": Nenhuma leitura da estação entre " + ini + " e " + dia + ", e o Open-Meteo não respondeu (" + e.message + ").");
  }
}

/** Calcula uma fazenda: clima, balanço de cada área, relatório do ciclo. */
/** Diferença (mm) entre a conta e a medição de umidade no dia dela: + = solo mais úmido do que o balanço dizia. null se o dia não está no balanço. */
function diferencaDaMedicao_(linhas, data) {
  var l = linhas.filter(function (x) { return x.data === data && x.ajustado; })[0];
  return l && l.medicaoDiferencaMm !== undefined ? Math.round(l.medicaoDiferencaMm * 10) / 10 : null;
}
function calcularFazenda_(cfg, areas, dia, previsao, irrig, umid, reservatorios, niveis) {
  var estacao = { latitude: cfg.latitude, altitude: cfg.altitude, alturaAnemometro: cfg.alturaAnemometro };
  areas.forEach(function (p) { p.cultura = Motor.comCiclo(Motor.CULTURAS[p.cultura], p.cicloDias); });
  var inicio = function (p) { return p.inicioBalanco || p.plantio; };
  var iniGeral = areas.map(inicio).filter(function (d) { return d <= dia; }).sort()[0] || dia;
  var iniCiclo = areas.map(function (p) { return p.plantio; }).filter(function (d) { return d <= dia; }).sort()[0] || iniGeral;
  var climaTudo = climaDaFazenda_(cfg, [iniGeral, iniCiclo].sort()[0], dia);
  // balanço e aba CLIMA: do início do balanço em diante; ciclo: só dias em que a estação mediu de verdade
  var clima = climaTudo.filter(function (d) { return d.data >= iniGeral; });
  var climaCiclo = climaTudo.filter(function (d) { return !(d.estimados || []).some(function (e) { return /^(tmax|tmin|tmed)$/.test(e); }); });
  var diasPrev = previsao ? previsao.dias : [];
  // dia em que a estação ficou sem leituras: a ET₀ do Open-Meteo (dias passados) segura a decisão
  clima.forEach(function (d) {
    if (d.n >= Motor.MIN_LEITURAS || d.et0Externa !== undefined) return;
    var p = diasPrev.filter(function (x) { return x.data === d.data && x.et0Mm !== null && x.et0Mm !== undefined; })[0];
    if (p) d.et0Externa = p.et0Mm;
  });
  // A chuva do balanço é sempre a da estação (decisão da dona). Num dia que ela não mediu, só avisa o que o INMET do
  // município (dia bem medido) ou o Open-Meteo registraram, para conferir no campo.
  var inmetDias = lerClimaInmet_(cfg);
  clima.forEach(function (d) {
    if (d.n >= Motor.MIN_LEITURAS) return;
    var im = inmetDias.filter(function (x) { return x.data === d.data && x.horas >= 20 && x.chuvaMm !== null; })[0];
    if (im) { d.chuvaExterna = { mm: im.chuvaMm, fonte: "INMET" }; return; }
    var pc = diasPrev.filter(function (x) { return x.data === d.data && x.chuvaMm !== null && x.chuvaMm !== undefined; })[0];
    if (pc) d.chuvaExterna = { mm: pc.chuvaMm, fonte: "Open-Meteo" };
  });
  var et0De = function (d) { return d.et0Externa !== undefined ? d.et0Externa : Motor.et0PenmanMonteith(d, estacao); };
  var et0PorDia = new Map(clima.map(function (d) { return [d.data, et0De(d)]; }));
  var et0PorDiaCiclo = new Map(climaCiclo.map(function (d) { return [d.data, et0De(d)]; }));
  var linhasClima = clima.map(function (d) {
    return [d.data, d.tmax, d.tmin, d.tmed, d.ur, d.vento, d.rad, d.chuva, d.n, (d.estimados || []).join(", "),
      et0De(d), isFinite(d.tmax) ? Motor.et0Hargreaves(d, estacao) : "", d.horasSol === undefined ? "" : d.horasSol,
      Math.round(Motor.fotoperiodoH(cfg.latitude, d.data) * 100) / 100, cfg.nome];
  });
  var linhasBalanco = [];
  var itens = areas.map(function (pivo) {
    var chaveArea = pivo.nome.toLowerCase();
    var minhasIrrig = irrig.filter(function (x) { return x.area === chaveArea && (!x.fazenda || x.fazenda === cfg.chave); });
    var minhasUmid = umid.filter(function (x) { return x.area === chaveArea && (!x.fazenda || x.fazenda === cfg.chave); });
    var ciclo = Motor.resumoCiclo(pivo.cultura, pivo.plantio, dia, cfg.latitude, climaCiclo, et0PorDiaCiclo, pivo.grausDiaCiclo);
    if (pivo.semBalanco) return { pivo: pivo, aviso: "talhão sem balanço (só o relatório do ciclo)", ciclo: ciclo, fimCicloDas: Motor.fimDoCicloDas(pivo.cultura) };
    var ini = inicio(pivo);
    if (ini > dia) return { pivo: pivo, aviso: "balanço começa em " + ini, ciclo: ciclo, fimCicloDas: Motor.fimDoCicloDas(pivo.cultura) };
    var dias = clima.filter(function (d) { return d.data >= ini; });
    var linhas = Motor.simularBalanco({
      pivo: pivo,
      estacao: estacao,
      dias: dias,
      irrigacoes: minhasIrrig.map(function (x) { return { data: x.data, mm: Motor.numero(x.l[2]) || 0 }; }),
      ajustes: minhasUmid.filter(function (x) { return Motor.numero(x.l[2]) !== null; }).map(function (x) {
        return {
          data: x.data, umidadeRaizPct: Motor.numero(x.l[2]),
          umidadeProfundaPct: Motor.numero(x.l[3]) === null ? undefined : Motor.numero(x.l[3]),
          tensaoKpa: Motor.numero(x.l[4]) === null ? undefined : Motor.numero(x.l[4]),
          fonte: x.l[5] ? String(x.l[5]) : undefined,
        };
      }),
      chuvaMinimaMm: cfg.chuvaMinima,
      ponta: cfg.ponta,
      previsao: diasPrev,
    });
    linhas.forEach(function (l) {
      linhasBalanco.push([pivo.nome, l.data, l.das, l.estadio, l.kc, l.et0, l.etc, l.chuva, l.irrigacao, l.raizCm, l.cadMm,
        l.fatorDeplecao, l.afdMm, l.deficit, l.ajustado ? "SIM" : "", l.decisao, l.alertas.join(" | "), cfg.nome]);
    });
    var incertos = dias.filter(function (d) { return (d.estimados && d.estimados.length) || d.n < Motor.MIN_LEITURAS; }).length;
    var irrigDoPivo = minhasIrrig.filter(function (x) { return x.data <= dia; }).sort(function (a, b) { return a.data < b.data ? -1 : 1; });
    var umidDoPivo = minhasUmid.filter(function (x) { return x.data <= dia && Motor.numero(x.l[2]) !== null; }).sort(function (a, b) { return a.data < b.data ? -1 : 1; });
    var ui = irrigDoPivo[irrigDoPivo.length - 1], um = umidDoPivo[umidDoPivo.length - 1];
    return {
      pivo: pivo, linha: linhas[linhas.length - 1], diasIncertos: incertos,
      historico: linhas.slice(-7),
      ultimaIrrigacao: ui ? { data: ui.data, mm: Motor.numero(ui.l[2]) || 0 } : null,
      ultimaMedicao: um ? { data: um.data, umidadeRaizPct: Motor.numero(um.l[2]), diferencaMm: diferencaDaMedicao_(linhas, um.data) } : null,
      fimCicloDas: Motor.fimDoCicloDas(pivo.cultura),
      ciclo: ciclo,
    };
  });
  var climaDia = clima[clima.length - 1];
  var et0Dia = et0De(climaDia);
  var ultLeitura = ultimaLeitura_(cfg.chave);   // pro relatório avisar se a estação parou de mandar leitura
  var climaMsg = Object.assign({}, climaDia, { et0: et0Dia, ultimaLeitura: ultLeitura ? ultLeitura.quando : null });
  var balReservatorios = balancoReservatorios_(cfg, (reservatorios || []).filter(function (r) { return r.chaveFazenda === cfg.chave; }), itens, irrig, niveis || [], dia, diasPrev);
  var rotulo = lerFazendas_().length > 1 ? cfg.nome : "";   // com uma fazenda só, o nome não precisa aparecer
  var resumoBol = previsao && previsao.boletim && previsao.boletim.dias ? Motor.resumoBoletim(previsao.boletim, dia) : null;
  var msg = Motor.montarMensagem(dia, climaMsg, itens, diasPrev, rotulo, balReservatorios, resumoBol);
  var html = Motor.montarMensagemHtml(dia, climaMsg, itens, diasPrev, APP_URL, rotulo, balReservatorios, resumoBol);
  return { cfg: cfg, itens: itens, climaDia: climaDia, et0Dia: et0Dia, assunto: msg.assunto, texto: msg.texto, html: html,
    linhasClima: linhasClima, linhasBalanco: linhasBalanco, reservatorios: balReservatorios };
}

/**
 * Balanço de cada reservatório da fazenda: último nível lançado + bomba × dias − o que os pivôs
 * ligados a ele puxaram (lâmina líquida ÷ eficiência × área), consumo diário e dias de irrigação.
 */
function balancoReservatorios_(cfg, reservatorios, itens, irrig, niveis, dia, previsao) {
  return reservatorios.map(function (r) {
    var ligados = itens.filter(function (it) { return it.pivo.fonte && chaveCultura_(it.pivo.fonte) === r.chave && it.pivo.equipamento; });
    var areaDe = function (eq) { return (Math.PI * eq.raioM * eq.raioM * ((eq.anguloGraus || 360) / 360)) / 10000; };
    var pivos = ligados.map(function (it) {
      var l = it.linha, rec = l && l.recomendacao;
      return { nome: it.pivo.nome, areaHa: areaDe(it.pivo.equipamento), eficienciaPct: it.pivo.equipamento.eficienciaPct || 100,
        etcMm: l ? l.etc : 0, pedidoBrutoMm: l && l.decisao === "IRRIGAR" && rec ? rec.laminaBrutaMm : 0, kc: l ? l.kc : 0 };
    });
    var retiradas = [];
    ligados.forEach(function (it) {
      var p = pivos.filter(function (x) { return x.nome === it.pivo.nome; })[0];
      irrig.filter(function (x) { return x.area === it.pivo.nome.toLowerCase() && (!x.fazenda || x.fazenda === cfg.chave); }).forEach(function (x) {
        retiradas.push({ data: x.data, m3: Motor.retiradaM3(p, Motor.numero(x.l[2]) || 0) });
      });
    });
    var meus = niveis.filter(function (x) { return chaveCultura_(x.area) === r.chave && (!x.fazenda || x.fazenda === cfg.chave) && Motor.numero(x.l[2]) !== null; })
      .map(function (x) { return { data: x.data, pct: Motor.numero(x.l[2]) }; });
    return Motor.balancoReservatorio(r, meus, retiradas, pivos, dia, previsao || [], cfg.chuvaMinima);
  });
}

/** Recalcula clima e balanço de todas as áreas ativas de todas as fazendas até `dia` e escreve nas abas. */
function calcular_(dia) {
  var c = cadastroValidado_();
  var cfg = c.cfg;
  dia = dia || ultimoDiaFechado_(cfg.fuso);
  var ativas = c.pivos.filter(function (p) { return p.ativo; });
  if (!ativas.length) throw new Error("Nenhum pivô ativo na aba PIVOS.");
  var irrig = lancamentos_(ABA.IRRIGACOES, cfg.fuso);
  var umid = lancamentos_(ABA.UMIDADE, cfg.fuso);
  var niveis = lancamentos_(ABA.NIVEIS, cfg.fuso);
  var previsoes = lerPrevisoes_();
  var fazendas = [];
  var erros = [];
  c.fazendas.forEach(function (f) {
    var areas = ativas.filter(function (p) { return p.chaveFazenda === f.chave; });
    if (!areas.length) return;
    try {
      fazendas.push(calcularFazenda_(f, areas, dia, previsoes[f.chave] || null, irrig, umid, c.reservatorios, niveis));
    } catch (e) {
      erros.push(f.nome + ": " + e.message);
    }
  });
  if (!fazendas.length) throw new Error(erros.join(" | ") || "Nenhuma fazenda com área ativa.");
  if (erros.length) log_("calcular", "parcial", erros.join(" | "));
  var junta = function (k) { return fazendas.reduce(function (t, f) { return t.concat(f[k]); }, []); };
  escreverTabela_(ABA.CLIMA, CABECALHOS.CLIMA, junta("linhasClima"));
  escreverTabela_(ABA.BALANCO, CABECALHOS.BALANCO, junta("linhasBalanco"));
  var itens = junta("itens");
  escreverPainel_(dia, fazendas);
  salvarResumo_(dia, fazendas, previsoes);
  var f0 = fazendas[0];
  return { dia: dia, cfg: cfg, fazendas: fazendas, itens: itens, assunto: f0.assunto, texto: f0.texto, html: f0.html, erros: erros };
}

/** Resumo do último cálculo para o app abrir rápido (aba oculta CACHE, célula A1). */
function salvarResumo_(dia, fazendas, previsoes) {
  var r2 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100; };
  var climaDe = function (f) {
    var c = f.climaDia;
    return { et0: r2(f.et0Dia), chuva: r2(c.chuva), n: c.n, tmax: r2(c.tmax), tmin: r2(c.tmin), ur: r2(c.ur), horasSol: c.horasSol === undefined ? null : c.horasSol, estimados: c.estimados || [] };
  };
  var cicloDe = function (c) {
    if (!c) return null;
    return { dias: c.dias, grausDia: c.grausDia, grausDiaCiclo: c.grausDiaCiclo, fracaoGrausDia: c.fracaoGrausDia, tBaseC: c.tBaseC,
      fotoperiodoHojeH: c.fotoperiodoHojeH, fotoperiodoAcumH: c.fotoperiodoAcumH, horasSolAcumH: c.horasSolAcumH, horasSolHojeH: c.horasSolHojeH,
      chuvaMm: c.chuvaMm, diasComChuva: c.diasComChuva, et0Mm: c.et0Mm, tmaxAbs: r2(c.tmaxAbs), tminAbs: r2(c.tminAbs), tmedia: r2(c.tmedia),
      diasQuentes: c.diasQuentes, diasFrios: c.diasFrios, faltamDias: c.faltamDias, fimCicloDas: c.fimCicloDas, diasComClima: c.diasComClima };
  };
  var pivos = [];
  fazendas.forEach(function (f) {
    var ult = ultimaLeitura_(f.cfg.chave);
    var previsao = previsoes[f.cfg.chave] || null;
    f.itens.forEach(function (it) {
      var l = it.linha;
      var cult = it.pivo.cultura;
      var eq = it.pivo.equipamento;
      var p = {
        nome: it.pivo.nome, fazenda: f.cfg.nome, chaveFazenda: f.cfg.chave, tipo: it.pivo.tipo, semBalanco: !!it.pivo.semBalanco,
        cultura: cult.nome, laminaMinimaMm: it.pivo.laminaMinimaMm, aviso: it.aviso || "", fonte: it.pivo.fonte || "",
        latitude: it.pivo.latitude, longitude: it.pivo.longitude, contorno: it.pivo.contorno || null,
        raioM: eq ? eq.raioM : null, anguloGraus: eq ? eq.anguloGraus : null,
        plantio: it.pivo.plantio, ciclo: cicloDe(it.ciclo), fimCicloDas: Motor.fimDoCicloDas(cult),
        das: Motor.das(dia, it.pivo.plantio), emergenciaDias: cult.emergenciaDias || 0,
      };
      p.dae = Motor.dae(cult, p.das);
      p.curvaKc = Motor.curvaKc(cult, it.pivo.plantioDiretoPalhada);
      if (!l) { pivos.push(p); return; }
      p.sensorSolo = sensorSolo_(ult, it.pivo.sensorSolo);
      if (l.decisao === "IRRIGAR" && previsao) p.avisoChuva = Motor.avisoChuva(l.deficit, previsao.dias, dia);
      p.estadio = l.estadio;
      p.das = l.das;
      p.dae = Motor.dae(cult, l.das);
      p.decisao = l.decisao;
      p.deficit = r2(l.deficit);
      p.afd = r2(l.afdMm);
      p.cad = r2(l.cadMm);
      p.etc = r2(l.etc);
      p.kc = l.kc;
      p.irrigacao = r2(l.irrigacao);
      p.alertas = l.alertas;
      p.diasIncertos = it.diasIncertos || 0;
      p.ultimaIrrigacao = it.ultimaIrrigacao || null;
      p.ultimaMedicao = it.ultimaMedicao || null;
      var r = l.recomendacao;
      if (r) p.rec = {
        laminaBrutaMm: r2(r.laminaBrutaMm), percentimetroPct: Math.round(r.percentimetroPct), tempoVoltaH: r2(r.tempoVoltaH),
        energiaKwh: Math.round(r.energiaKwh), custoRs: r2(r.custoRs), limitado: r.limitadoPelaLaminaMax,
        voltas: r.voltas, tempoTotalH: r2(r.tempoTotalH), energiaTotalKwh: Math.round(r.energiaTotalKwh), custoTotalRs: r2(r.custoTotalRs),
        capacidadeDiaMm: r2(r.capacidadeDiaMm), capacidadeDiaLiquidaMm: r2(r.capacidadeDiaLiquidaMm),
        saldoDiaMm: r.saldoDiaMm === null ? null : r2(r.saldoDiaMm), diasParaRepor: r.diasParaRepor === null ? null : r2(r.diasParaRepor),
        ponta: r.ponta ? { inicioSugerido: r.ponta.inicioSugerido, horasNaPonta: r2(r.ponta.horasNaPonta), custoPiorRs: r2(r.ponta.custoPiorRs) } : null,
      };
      if (l.projecao) p.projecao = {
        proximaIrrigacao: l.projecao.proximaIrrigacao, emDias: l.projecao.emDias,
        deficitFimVoltaMm: l.projecao.deficitFimVoltaMm === undefined ? null : r2(l.projecao.deficitFimVoltaMm),
        proximaComChuva: l.projecao.proximaComChuva, emDiasComChuva: l.projecao.emDiasComChuva,
        dias: l.projecao.dias.map(function (x) {
          return { data: x.data, deficit: r2(x.deficit), chuvaMm: x.chuvaMm, probPct: x.probPct, chuvaConta: x.chuvaConta,
            deficitComChuva: x.deficitComChuva, acao: x.acao, irrigarMm: x.irrigarMm };
        }),
      };
      pivos.push(p);
    });
  });
  var resumo = {
    dia: dia,
    calculadoEm: Motor.paraLocal(Date.now(), fazendas[0].cfg.fuso),
    clima: climaDe(fazendas[0]),
    fazendas: fazendas.map(function (f) { return { nome: f.cfg.nome, chave: f.cfg.chave, temEstacao: !!f.cfg.temEstacao, clima: climaDe(f) }; }),
    pivos: pivos,
    reservatorios: fazendas.reduce(function (t, f) {
      return t.concat((f.reservatorios || []).map(function (b) { return Object.assign({ fazenda: f.cfg.nome, chaveFazenda: f.cfg.chave }, b); }));
    }, []),
  };
  gravarCache_(1, JSON.stringify(resumo));
  return resumo;
}

/** Uma célula do Sheets aceita no máximo 50.000 caracteres: o cache (JSON) vai em pedaços, coluna a coluna. */
var PEDACO_CACHE = 40000;
function gravarCache_(linha, texto) {
  limparMemo_("cache" + linha);
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CACHE) || SpreadsheetApp.getActive().insertSheet(ABA.CACHE);
  var pedacos = [];
  for (var i = 0; i < texto.length; i += PEDACO_CACHE) pedacos.push(texto.slice(i, i + PEDACO_CACHE));
  if (!pedacos.length) pedacos.push("");
  var largura = Math.max(pedacos.length, aba.getLastColumn(), 1);
  var valores = pedacos.concat(new Array(largura - pedacos.length).fill(""));
  aba.getRange(linha, 1, 1, largura).setValues([valores]);
}
function lerCache_(linha) {
  var k = "cache" + linha;
  if (MEMO_[k] !== undefined) return MEMO_[k];
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CACHE);
  var t = "";
  if (aba && aba.getLastRow() >= linha) {
    var n = Math.max(aba.getLastColumn(), 1);
    t = aba.getRange(linha, 1, 1, n).getValues()[0].map(function (x) { return x === null || x === undefined ? "" : String(x); }).join("");
  }
  MEMO_[k] = t;
  return t;
}

/* ------------------------------ previsão do tempo ------------------------------ */

/**
 * Busca a previsão de UMA fazenda: Open-Meteo com vários modelos (melhor ajuste + ECMWF, GFS, ICON, GEM,
 * Météo-France: mm, %, ET₀, tempo, vento, UR, sol, UV), horas (pulverização) e INMET (texto).
 * Se o pedido com vários modelos falhar, repete só com o melhor ajuste — a previsão nunca fica sem nada por isso.
 */
function previsaoDaFazenda_(cfg, fornecido) {
  cfg = comCoordenadas_(cfg);
  var fontes = [], erros = [], om = [], inmet = [], omOk = false;
  // `fornecido` = respostas do Open-Meteo que o app buscou no celular (o Open-Meteo bloqueia os endereços
  // compartilhados do Google com "HTTP 429"; do celular passa)
  var diarioDoApp = fornecido && fornecido.diario ? function () { return fornecido.diario; } : null;
  var horasDoApp = fornecido && fornecido.horas ? function () { return fornecido.horas; } : null;
  var ensembleDoApp = fornecido && fornecido.ensemble ? function () { return fornecido.ensemble; } : null;
  var sazonalDoApp = fornecido && fornecido.sazonal ? function () { return fornecido.sazonal; } : null;
  if (cfg.latitude !== null && cfg.longitude !== null) {
    try {
      try {
        om = Motor.lerOpenMeteo(diarioDoApp ? diarioDoApp() : buscarJson_(Motor.urlOpenMeteo(cfg.latitude, cfg.longitude, cfg.fuso)));
        var nModelos = om.length && om[om.length - 1].modelos ? om.reduce(function (t, d) { return Math.max(t, d.modelos ? d.modelos.length : 0); }, 0) : 0;
        fontes.push((nModelos > 1 ? "Open-Meteo (" + nModelos + " modelos)" : "Open-Meteo") + (diarioDoApp ? " via app" : ""));
        omOk = true;
      } catch (e1) {
        if (diarioDoApp) throw e1;
        om = Motor.lerOpenMeteo(buscarJson_(Motor.urlOpenMeteo(cfg.latitude, cfg.longitude, cfg.fuso, 14, 7, [])));
        fontes.push("Open-Meteo");
        omOk = true;
        erros.push("Open-Meteo modelos: " + e1.message + " (usei só o melhor ajuste)");
      }
    } catch (e) { erros.push("Open-Meteo: " + e.message); }
  } else erros.push("Open-Meteo: preencha Latitude e Longitude na linha da fazenda \"" + cfg.nome + "\" (aba FAZENDAS), ou cadastre a posição de um pivô dela. Lido: latitude=" + JSON.stringify(cfg.latitudeBruta === undefined ? cfg.latitude : cfg.latitudeBruta) + ", longitude=" + JSON.stringify(cfg.longitudeBruta === undefined ? cfg.longitude : cfg.longitudeBruta) + ".");
  if (cfg.ibge) {
    try {
      inmet = Motor.lerInmet(buscarJson_(Motor.INMET_URL + Math.round(cfg.ibge)));
      fontes.push("INMET");
    } catch (e) { erros.push("INMET: " + e.message); }
  }
  var dias = Motor.juntarPrevisao(om, inmet);
  if (!dias.length) return { previsao: null, erros: erros, omOk: omOk, inmet: inmet };
  // conjunto (ensemble) de 51 rodadas do ECMWF: a chance de chuva passa a ser contada nas rodadas.
  // Só quando o app manda (pelo Google daria "429" como o resto).
  if (omOk && ensembleDoApp) {
    try {
      dias = Motor.aplicarEnsemble(dias, Motor.lerEnsemble(ensembleDoApp()));
      fontes.push("ECMWF ensemble (51 rodadas) via app");
    } catch (e3) { erros.push("Ensemble: " + e3.message); }
  }
  // 60 dias: modelos até onde vão (14 dias) e depois a previsão sazonal do NCEP (CFSv2), só quando o app manda
  var longo = [], sazonalOk = false;
  // boletim da Rural Clima (PDF importado no app): entra como mais um modelo nos 14 dias e cobre o 15º ao 45º dia
  var boletim = lerBoletim_(cfg.chave), hojeB = Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10);
  if (boletim) {
    dias = Motor.juntarBoletim(dias, boletim.dias);
    fontes.push("boletim Rural Clima " + boletim.rodada.split("-").reverse().join("/"));
  }
  if (sazonalDoApp) {
    try {
      longo = Motor.montarLongoPrazoComBoletim(dias, Motor.lerSazonal(sazonalDoApp()), boletim ? boletim.dias : null, hojeB, 60);
      sazonalOk = true;
      fontes.push("NCEP CFSv2 sazonal via app");
    } catch (e4) { erros.push("Sazonal: " + e4.message); }
  } else if (boletim) longo = Motor.montarLongoPrazoComBoletim(dias, [], boletim.dias, hojeB, 60);
  var horas = [], luz = [];
  if (cfg.latitude !== null && cfg.longitude !== null) {
    try {
      // cada hora prevista ganha luz = true/false (primeira à última luz do dia): o avião só aplica com luz
      horas = Motor.aplicacaoPorHora(Motor.lerOpenMeteoHoras(horasDoApp ? horasDoApp() : buscarJson_(Motor.urlOpenMeteoHoras(cfg.latitude, cfg.longitude, cfg.fuso))), Motor.marcadorDeLuz(cfg.latitude, cfg.longitude, cfg.fuso));
    } catch (e) { erros.push("Open-Meteo horas: " + e.message); }
    try {
      var hoje = Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10);
      for (var i = 0; i < 4; i++) luz.push(Motor.luzDoDia(Motor.somarDias(hoje, i), cfg.latitude, cfg.longitude, cfg.fuso));
    } catch (e2) { erros.push("luz do dia: " + e2.message); }
  }
  var prev = { fazenda: cfg.nome, atualizadoEm: Motor.paraLocal(Date.now(), cfg.fuso), dias: dias, fontes: fontes, horas: horas, luz: luz, longo: longo };
  if (boletim) prev.boletim = boletimParaPrevisao_(boletim, hojeB);
  return { previsao: prev, erros: erros, omOk: omOk, inmet: inmet, sazonalOk: sazonalOk };
}

/**
 * Gatilho (a cada 3 h), menu e app: previsão de todas as fazendas → aba PREVISAO + CACHE. Devolve a da primeira.
 * `fornecidos` (opcional): { chaveDaFazenda: { diario, horas } } com as respostas do Open-Meteo buscadas pelo app;
 * com ele, só essas fazendas são atualizadas (as outras ficam como estão).
 */
function atualizarPrevisao(fornecidos) {
  var fazendas = lerFazendas_();
  if (fornecidos) fazendas = fazendas.filter(function (f) { return !!fornecidos[f.chave]; });
  if (!fazendas.length) throw new Error("Fazenda não encontrada.");
  var mapa = lerPrevisoes_();
  var linhas = [], resumoLog = [], falhou = false;
  fazendas.forEach(function (cfg) {
    // medições do INMET do município: baixa uma vez por dia (antes da comparação dos modelos)
    if (cfg.inmet) {
      var ultimoInmet = lerClimaInmet_(cfg).length ? inmetBaixadoEm_(cfg) : "";
      if (ultimoInmet.slice(0, 10) !== Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10)) {
        try { climaInmet_(cfg); } catch (eI) { resumoLog.push(cfg.nome + " INMET: " + eI.message); }
      }
    }
    var r = previsaoDaFazenda_(cfg, fornecidos ? fornecidos[cfg.chave] : null);
    var anterior = mapa[cfg.chave];
    // Open-Meteo falhou nesta rodada (429…): uma previsão boa anterior vale mais que só o texto do INMET
    if (!r.omOk && anterior && anterior.dias && anterior.dias.some(function (d) { return d.chuvaMm !== null && d.chuvaMm !== undefined; })) {
      var diasAnt = anterior.dias.filter(function (d) { return d.chuvaMm !== null && d.chuvaMm !== undefined; });
      var dias2 = Motor.juntarPrevisao(diasAnt, r.inmet || []);
      r.previsao = r.previsao || { fazenda: cfg.nome, atualizadoEm: Motor.paraLocal(Date.now(), cfg.fuso), fontes: [], horas: [], luz: [] };
      r.previsao.dias = dias2;
      r.previsao.diasDe = anterior.diasDe || anterior.atualizadoEm;
      r.previsao.fontes = (anterior.fontes || []).filter(function (f) { return /Open-Meteo/.test(f); }).concat(r.previsao.fontes.filter(function (f) { return !/Open-Meteo/.test(f); }));
      r.erros.push("previsão diária: mantive a da rodada " + String(r.previsao.diasDe).replace("T", " ").slice(0, 16));
    }
    if (!r.previsao) { resumoLog.push(cfg.nome + ": ERRO " + r.erros.join(" | ")); falhou = true; return; }
    if (r.erros.length) falhou = true;
    // horas (48 h) ou luz do dia que falharam nesta rodada: fica a rodada anterior, avisando
    if (anterior && (!r.previsao.horas || !r.previsao.horas.length) && anterior.horas && anterior.horas.length) {
      r.previsao.horas = anterior.horas;
      r.previsao.horasDe = anterior.horasDe || anterior.atualizadoEm;
      r.erros.push("48 h: mantive as horas da rodada " + String(r.previsao.horasDe).slice(11, 16));
    }
    if (anterior && (!r.previsao.luz || !r.previsao.luz.length) && anterior.luz && anterior.luz.length) r.previsao.luz = anterior.luz;
    // 60 dias: sem sazonal nesta rodada, os dias dos modelos se renovam e o resto fica da rodada anterior
    if (!r.sazonalOk && anterior && anterior.longo && anterior.longo.length) {
      var hojeL = String(r.previsao.atualizadoEm).slice(0, 10);
      var sazAnt = anterior.longo.filter(function (d) { return d.fonte === "sazonal"; }).map(function (d) { return { data: d.data, chuvaMm: d.chuvaMm, tmax: d.tmax, tmin: d.tmin, radiacaoMJ: d.radiacaoMJ, membros: 0 }; });
      r.previsao.longo = Motor.montarLongoPrazoComBoletim(r.previsao.dias, sazAnt, r.previsao.boletim ? r.previsao.boletim.dias : null, hojeL, 60);
      r.previsao.longoDe = anterior.longoDe || anterior.atualizadoEm;
    }
    // placar dos modelos: guarda o que cada modelo previu, compara com a estação e pondera a previsão
    try {
      var pesos = placarModelos_(cfg, r.previsao);
      r.previsao.pesos = pesos;
      if (pesos && pesos.suficiente) { r.previsao.dias = Motor.aplicarPesos(r.previsao.dias, pesos); if (r.previsao.fontes.indexOf("consenso ponderado") < 0) r.previsao.fontes.push("consenso ponderado"); }
    } catch (eP) { r.erros.push("placar: " + eP.message); }
    // sinais da estação (vento de oeste, pressão caindo): o que ela aprendeu corrige a chance de amanhã e depois
    try {
      var sin = sinaisEstacao_(cfg);
      if (sin) {
        r.previsao.sinais = sin;
        var antes = r.previsao.dias;
        r.previsao.dias = Motor.aplicarSinais(antes, sin.hoje, sin.aprendizado, String(r.previsao.atualizadoEm).slice(0, 10), Motor.somarDias);
        if (r.previsao.dias !== antes && r.previsao.fontes.indexOf("sinal da estação") < 0) r.previsao.fontes.push("sinal da estação");
      }
    } catch (eS) { r.erros.push("sinais: " + eS.message); }
    mapa[cfg.chave] = r.previsao;
    resumoLog.push(cfg.nome + ": " + r.previsao.fontes.join(", ") + (r.erros.length ? " | " + r.erros.join(" | ") : ""));
    var v = function (x) { return x === null || x === undefined ? "" : x; };
    r.previsao.dias.forEach(function (d) {
      var f = d.faixaChuva;
      linhas.push([d.data, v(d.chuvaMm), v(d.probPct), v(d.tmin), v(d.tmax), d.resumo || "", r.previsao.atualizadoEm, r.previsao.fontes.join(", "), cfg.nome,
        d.tempo || "", f ? f.minMm : "", f ? f.maxMm : "", f ? f.comChuva : "", f ? f.modelos : "",
        v(d.urPct), v(d.ventoKmh), v(d.rajadaKmh), v(d.et0Mm), v(d.radiacaoMJ), v(d.solH), v(d.uvMax),
        d.ensemble ? d.ensemble.p10Mm : "", d.ensemble ? d.ensemble.p50Mm : "", d.ensemble ? d.ensemble.p90Mm : "", d.ensemble ? d.ensemble.membros : "", v(d.probModeloPct), v(d.modeloMm)]);
    });
  });
  var algum = fazendas.some(function (f) { return mapa[f.chave]; });
  if (!algum) { log_("previsão", "erro", resumoLog.join(" / ")); return null; }
  try { guardarHistoricoPrevisao_(fazendas, mapa); } catch (e) { resumoLog.push("histórico: " + e.message); falhou = true; }
  // aba PREVISAO: todas as fazendas (as que não entraram nesta rodada, com o que já tinham)
  var v2 = function (x) { return x === null || x === undefined ? "" : x; };
  var nestaRodada = fazendas.map(function (f) { return f.chave; });
  lerFazendas_().forEach(function (cfg) {
    if (nestaRodada.indexOf(cfg.chave) >= 0 || !mapa[cfg.chave]) return;
    var p = mapa[cfg.chave];
    (p.dias || []).forEach(function (d) {
      var f = d.faixaChuva;
      linhas.push([d.data, v2(d.chuvaMm), v2(d.probPct), v2(d.tmin), v2(d.tmax), d.resumo || "", p.atualizadoEm, (p.fontes || []).join(", "), cfg.nome,
        d.tempo || "", f ? f.minMm : "", f ? f.maxMm : "", f ? f.comChuva : "", f ? f.modelos : "",
        v2(d.urPct), v2(d.ventoKmh), v2(d.rajadaKmh), v2(d.et0Mm), v2(d.radiacaoMJ), v2(d.solH), v2(d.uvMax),
        d.ensemble ? d.ensemble.p10Mm : "", d.ensemble ? d.ensemble.p50Mm : "", d.ensemble ? d.ensemble.p90Mm : "", d.ensemble ? d.ensemble.membros : "", v2(d.probModeloPct), v2(d.modeloMm)]);
    });
  });
  criarAbaSeFaltar_(SpreadsheetApp.getActive(), ABA.PREVISAO, CABECALHOS.PREVISAO);
  escreverTabela_(ABA.PREVISAO, CABECALHOS.PREVISAO, linhas);
  var l60 = [];
  lerFazendas_().forEach(function (cfg) {
    var p = mapa[cfg.chave];
    if (!p || !p.longo) return;
    p.longo.forEach(function (d) { l60.push([d.data, d.fonte === "sazonal" ? "sazonal (CFSv2)" : d.fonte === "boletim" ? "boletim (Rural Clima)" : "modelos", v2(d.chuvaMm), v2(d.probPct), v2(d.tmin), v2(d.tmax), v2(d.radiacaoMJ), p.atualizadoEm, cfg.nome]); });
  });
  criarAbaSeFaltar_(SpreadsheetApp.getActive(), ABA.PREVISAO_60, CABECALHOS.PREVISAO_60);
  escreverTabela_(ABA.PREVISAO_60, CABECALHOS.PREVISAO_60, l60);
  gravarCache_(2, JSON.stringify({ porFazenda: mapa }));
  log_("previsão", falhou ? "parcial" : "ok", resumoLog.join(" / "));
  return mapa[fazendas[0].chave] || null;
}

/* ------------------------------ Boletim de previsão (PDF da Rural Clima importado no app) ------------------------------ */

/** Boletim guardado na aba BOLETIM para a fazenda (chave), ou null. Um boletim por fazenda. */
function lerBoletim_(chave) {
  var memo = MEMO_.boletim || (MEMO_.boletim = {});
  if (memo[chave] !== undefined) return memo[chave];
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.BOLETIM);
  var b = null;
  if (aba && aba.getLastRow() >= 2) {
    var fuso = (fazendaPorChave_(chave) || lerFazendas_()[0]).fuso;
    var dataTxt = function (v) { return v instanceof Date ? dataIso_(v, fuso) : String(v || "").slice(0, 10); };
    var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
    aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.BOLETIM.length).getValues().forEach(function (l) {
      if (!l[0] || !l[4] || chaveFazenda_(String(l[0])) !== chave) return;
      if (!b) b = { fonte: String(l[1] || ""), cidade: String(l[2] || ""), rodada: dataTxt(l[3]), importadoEm: String(l[8] || ""), dias: [] };
      b.dias.push({ data: dataTxt(l[4]), chuvaMm: n(l[5]), tmin: n(l[6]), tmax: n(l[7]) });
    });
    if (b) { try { b = Motor.validarBoletim(b, b.importadoEm); } catch (e) { b = null; } }
  }
  memo[chave] = b;
  return b;
}

/** O que vai na previsão (cache e app): o boletim inteiro mais o resumo contado de hoje. */
function boletimParaPrevisao_(b, hoje) {
  return { fonte: b.fonte, cidade: b.cidade, rodada: b.rodada, importadoEm: b.importadoEm, dias: b.dias, resumo: Motor.resumoBoletim(b, hoje) };
}

/**
 * doPost {__boletim}: grava o boletim de uma fazenda (substitui o anterior dela) e já o aplica na previsão guardada,
 * sem esperar a próxima rodada do Open-Meteo.
 */
function gravarBoletim_(d, u) {
  var cfg = fazendaPorChave_(String(d.fazenda || "")) || null;
  if (!cfg) throw new Error("Fazenda não encontrada.");
  if (JSON.stringify(d).length > 200000) throw new Error("Boletim grande demais.");
  var agora = Motor.paraLocal(Date.now(), cfg.fuso), hoje = agora.slice(0, 10);
  var b = Motor.validarBoletim({ fonte: String(d.fonte || "Rural Clima").slice(0, 60), cidade: d.cidade, rodada: d.rodada, dias: d.dias }, agora);
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.BOLETIM, CABECALHOS.BOLETIM);
  var outras = [];
  if (aba.getLastRow() >= 2) {
    aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.BOLETIM.length).getValues().forEach(function (l) {
      if (l[0] && chaveFazenda_(String(l[0])) !== cfg.chave) outras.push(l);
    });
  }
  var por = u ? u.nome : String(d.por || "");
  var linhas = b.dias.map(function (x) { return [cfg.nome, T_(b.fonte), T_(b.cidade), b.rodada, x.data, x.chuvaMm, x.tmin === null ? "" : x.tmin, x.tmax === null ? "" : x.tmax, agora, T_(por)]; });
  escreverTabela_(ABA.BOLETIM, CABECALHOS.BOLETIM, outras.concat(linhas));
  limparMemo_("boletim");
  // aplica na previsão que já está guardada
  var mapa = lerPrevisoes_(), p = mapa[cfg.chave];
  if (p && p.dias) {
    p.dias = Motor.juntarBoletim(p.dias, b.dias);
    var sazAnt = (p.longo || []).filter(function (x) { return x.fonte === "sazonal"; }).map(function (x) { return { data: x.data, chuvaMm: x.chuvaMm, tmax: x.tmax, tmin: x.tmin, radiacaoMJ: x.radiacaoMJ, membros: 0 }; });
    p.longo = Motor.montarLongoPrazoComBoletim(p.dias, sazAnt, b.dias, hoje, 60);
    p.boletim = boletimParaPrevisao_(b, hoje);
    p.fontes = (p.fontes || []).filter(function (f) { return !/^boletim Rural Clima/.test(f); });
    p.fontes.push("boletim Rural Clima " + b.rodada.split("-").reverse().join("/"));
    mapa[cfg.chave] = p;
    gravarCache_(2, JSON.stringify({ porFazenda: mapa }));
    var v2 = function (x) { return x === null || x === undefined ? "" : x; }, l60 = [];
    lerFazendas_().forEach(function (f) {
      var q = mapa[f.chave];
      if (!q || !q.longo) return;
      q.longo.forEach(function (x) { l60.push([x.data, x.fonte === "sazonal" ? "sazonal (CFSv2)" : x.fonte === "boletim" ? "boletim (Rural Clima)" : "modelos", v2(x.chuvaMm), v2(x.probPct), v2(x.tmin), v2(x.tmax), v2(x.radiacaoMJ), q.atualizadoEm, f.nome]); });
    });
    criarAbaSeFaltar_(ss, ABA.PREVISAO_60, CABECALHOS.PREVISAO_60);
    escreverTabela_(ABA.PREVISAO_60, CABECALHOS.PREVISAO_60, l60);
  }
  log_("boletim", "ok", cfg.nome + ": " + b.cidade + ", rodada " + b.rodada + ", " + b.dias.length + " dias, por " + (por || "?"));
  return { ok: true, boletim: boletimParaPrevisao_(b, hoje), hash: hashDados_() };
}

/* ------------------------------ Sentinel-2: estatísticas do índice dentro de um pivô (FIS) ------------------------------ */

var FIS_FORMULA = { ndvi: "(s.B08 - s.B04) / (s.B08 + s.B04)", ndmi: "(s.B08 - s.B11) / (s.B08 + s.B11)" };

/** Polígono do pivô em WKT (lon lat): contorno do KMZ ou círculo de 36 pontos com o raio. */
function poligonoWktPivo_(pv) {
  var cont = Array.isArray(pv.contorno) ? pv.contorno : contornoLido_(pv.contorno);   // no cadastro o contorno é JSON em texto
  var pts = cont && cont.length >= 3 ? cont.slice() : null;
  var lat = Motor.numero(pv.latitude), lon = Motor.numero(pv.longitude);
  if (!pts) {
    if (lat === null || lon === null) throw new Error("O pivô não tem posição.");
    var r = Motor.numero(pv.raioM) || 300, dLat = r / 111320, dLon = r / (111320 * Math.cos((lat * Math.PI) / 180));
    pts = [];
    for (var i = 0; i < 36; i++) { var a = (i / 36) * 2 * Math.PI; pts.push([lat + dLat * Math.sin(a), lon + dLon * Math.cos(a)]); }
  }
  if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push(pts[0]);
  return "POLYGON((" + pts.map(function (q) { return Number(q[1]).toFixed(6) + " " + Number(q[0]).toFixed(6); }).join(",") + "))";
}

/**
 * Estatísticas do índice (NDVI/NDMI) dentro do pivô por passagem do Sentinel-2, pelo FIS do Sentinel Hub
 * (Copernicus Data Space). O app tenta direto do celular; quando o navegador bloqueia, pede aqui.
 */
function estatisticasIndice_(nomePivo, indice, fim) {
  var instancia = configApp_("COPERNICUS INSTANCE ID").replace(/[^A-Za-z0-9_-]/g, "");
  if (!instancia) throw new Error("Sem Instance ID do Copernicus na CONFIG APP.");
  if (!FIS_FORMULA[indice]) throw new Error("Índice sem fórmula: " + indice);
  var pv = cadastroPivos_().pivos.filter(function (x) { return x.nome === nomePivo; })[0];
  if (!pv) throw new Error("Pivô não encontrado: " + nomePivo);
  var fimIso = /^\d{4}-\d{2}-\d{2}$/.test(fim) ? fim : hojeLocal_();
  var ini = Motor.somarDias(fimIso, -90);
  var camada = configApp_("COPERNICUS CAMADA NDVI") || "VEGETATION_INDEX";
  var evalscript = "//VERSION=3\nfunction setup(){return{input:[{bands:[\"B04\",\"B08\",\"B11\",\"dataMask\"]}],output:{bands:1,sampleType:\"FLOAT32\"}}}\nfunction evaluatePixel(s){if(!s.dataMask)return[NaN];return[" + FIS_FORMULA[indice] + "];}";
  var url = "https://sh.dataspace.copernicus.eu/ogc/fis/" + encodeURIComponent(instancia) +
    "?LAYER=" + encodeURIComponent(camada) + "&CRS=CRS:84&TIME=" + ini + "/" + fimIso + "&RESOLUTION=10m&MAXCC=60&BINS=20" +
    "&GEOMETRY=" + encodeURIComponent(poligonoWktPivo_(pv)) + "&EVALSCRIPT=" + encodeURIComponent(Utilities.base64Encode(evalscript, Utilities.Charset.UTF_8));
  return buscarJson_(url);
}

/* ------------------------------ estações automáticas do INMET ------------------------------ */

var DIAS_CLIMA_INMET = 40;

/** Menu: as 5 estações automáticas do INMET mais próximas de cada fazenda, para escolher o código. */
function menuEstacoesInmet() {
  var lista;
  try { lista = Motor.lerEstacoesInmet(buscarJson_(Motor.INMET_ESTACOES_URL)); }
  catch (e) { aviso_("Não consegui baixar a lista de estações do INMET: " + e.message); return; }
  var linhas = [];
  lerFazendas_().forEach(function (f) {
    var fc = comCoordenadas_(f);
    if (fc.latitude === null || fc.longitude === null) { linhas.push(f.nome + ": sem latitude/longitude."); return; }
    linhas.push(f.nome + (f.inmet ? " (hoje: " + f.inmet + ")" : "") + ":");
    Motor.estacoesProximas(lista, fc.latitude, fc.longitude, 5).forEach(function (e) {
      linhas.push("   " + e.codigo + " — " + e.nome + "/" + e.uf + " · " + e.distanciaKm + " km · " + e.situacao);
    });
  });
  linhas.push("", "Copie o código escolhido para a coluna \"Estação INMET (código)\" da aba FAZENDAS e rode \"Baixar medições do INMET\".");
  log_("INMET estações", "ok", linhas.join(" | "));
  aviso_(linhas.join("\n"));
}

/** Baixa as medições horárias da estação INMET da fazenda (últimos N dias) e grava por dia local na aba CLIMA INMET. */
function climaInmet_(cfg, dias) {
  if (!cfg.inmet) return [];
  var hoje = Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10);
  var ini = Motor.somarDias(hoje, -(dias || DIAS_CLIMA_INMET));
  // o INMET responde "HTTP 204" (sem conteúdo) quando a data final está no futuro ou o código não tem dados:
  // tenta até amanhã (madrugada UTC de amanhã ainda é hoje local), depois até hoje, depois até ontem
  var medidos = null, ultimoErro = null;
  [1, 0, -1].some(function (k) {
    try { medidos = Motor.lerInmetEstacao(buscarJson_(Motor.urlInmetEstacao(ini, Motor.somarDias(hoje, k), cfg.inmet)), cfg.fuso); return true; }
    catch (e) { ultimoErro = e; return false; }
  });
  if (!medidos) throw new Error(/204/.test(String(ultimoErro && ultimoErro.message)) ? "o INMET não devolveu medições para a estação " + cfg.inmet + " (HTTP 204): confira o código na lista de \"Estações INMET próximas\" ou a estação pode estar em pane" : (ultimoErro && ultimoErro.message) || "erro");
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.CLIMA_INMET, CABECALHOS.CLIMA_INMET);
  var cab = CABECALHOS.CLIMA_INMET;
  var outras = aba.getLastRow() < 2 ? [] : aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues().filter(function (l) { return l[0] && l[6] && chaveFazenda_(String(l[6])) !== cfg.chave; });
  var agora = Motor.paraLocal(Date.now(), cfg.fuso);
  var v = function (x) { return x === null || x === undefined ? "" : x; };
  var minhas = medidos.filter(function (d) { return d.data >= ini; }).map(function (d) { return [d.data, v(d.chuvaMm), v(d.tmax), v(d.tmin), d.horas, cfg.inmet, cfg.nome, agora]; });
  escreverTabela_(ABA.CLIMA_INMET, cab, outras.concat(minhas));
  limparMemo_("climaInmet");
  return medidos;
}

/** Quando a aba CLIMA INMET foi baixada pela última vez para a fazenda ("" = nunca). */
function inmetBaixadoEm_(cfg) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CLIMA_INMET);
  if (!aba || aba.getLastRow() < 2) return "";
  var vals = aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.CLIMA_INMET.length).getValues();
  var ult = "";
  vals.forEach(function (l) { if (l[6] && chaveFazenda_(String(l[6])) === cfg.chave && String(l[7]) > ult) ult = String(l[7]); });
  return ult;
}

/** Medições do INMET guardadas para a fazenda (aba CLIMA INMET). */
function lerClimaInmet_(cfg) {
  if (!cfg.inmet) return [];
  var memo = MEMO_.climaInmet || (MEMO_.climaInmet = {});
  if (memo[cfg.chave]) return memo[cfg.chave];
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CLIMA_INMET);
  var out = [];
  if (aba && aba.getLastRow() >= 2) {
    aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.CLIMA_INMET.length).getValues().forEach(function (l) {
      if (!l[0] || !l[6] || chaveFazenda_(String(l[6])) !== cfg.chave) return;
      var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
      out.push({ data: l[0] instanceof Date ? dataIso_(l[0], cfg.fuso) : String(l[0]).slice(0, 10), chuvaMm: n(l[1]), tmax: n(l[2]), tmin: n(l[3]), horas: Number(l[4]) || 0 });
    });
  }
  out.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  memo[cfg.chave] = out;
  return out;
}

/** Gatilho diário (junto da previsão) e menu: baixa o INMET de todas as fazendas que têm código. */
function atualizarClimaInmet() {
  var ok = [], erros = [];
  lerFazendas_().forEach(function (f) {
    if (!f.inmet) return;
    try { ok.push(f.nome + ": " + climaInmet_(f).length + " dias (" + f.inmet + ")"); }
    catch (e) { erros.push(f.nome + " (" + f.inmet + "): " + e.message); }
  });
  if (!ok.length && !erros.length) return null;
  log_("INMET medições", erros.length ? "parcial" : "ok", ok.concat(erros).join(" / "));
  return { ok: ok, erros: erros };
}
function menuClimaInmet() {
  var r = atualizarClimaInmet();
  if (!r) { aviso_("Nenhuma fazenda tem o código da estação INMET na aba FAZENDAS. Use \"Estações INMET próximas\" para escolher."); return; }
  aviso_(r.ok.concat(r.erros).join("\n"));
}

/* ------------------------------ sinais da estação ------------------------------ */

var DIAS_SINAIS = 120;         // quantos dias de leituras entram no aprendizado (e no preenchimento inicial)

function limiaresSinais_() {
  var n = function (chave, padrao) { var x = Motor.numero(configApp_(chave)); return x === null || x <= 0 ? padrao : x; };
  return { oesteMinPct: n("SINAL VENTO OESTE %", Motor.LIMIARES_SINAIS.oesteMinPct), norteMinPct: n("SINAL VENTO NORTE %", Motor.LIMIARES_SINAIS.norteMinPct), quedaPressaoHpa: n("SINAL QUEDA PRESSAO HPA", Motor.LIMIARES_SINAIS.quedaPressaoHpa), chuvaContaMm: Motor.LIMIARES_SINAIS.chuvaContaMm };
}
function leituraParaSinal_(l) {
  var e = l.extras || {};
  var dir = Motor.numero(e["wind.wind_direction"]), p = Motor.numero(e["pressure.relative"]);
  if (p === null) p = Motor.numero(e["pressure.absolute"]);
  return { quando: l.quando, ventoMs: l.ventoMs, direcaoGraus: dir, pressaoHpa: p };
}
/** Lê a aba SINAIS ESTACAO da fazenda (ordem por data). */
function lerSinais_(cfg) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.SINAIS);
  if (!aba || aba.getLastRow() < 2) return [];
  var iso = function (x) { return x instanceof Date ? Motor.paraLocal(x.getTime(), cfg.fuso).slice(0, 10) : String(x).slice(0, 10); };
  var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
  var out = [];
  aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.SINAIS.length).getValues().forEach(function (l) {
    if (!l[0] || !l[1] || chaveFazenda_(String(l[0])) !== cfg.chave) return;
    out.push({ data: iso(l[1]), oestePct: n(l[2]), nortePct: l.length > 8 ? n(l[8]) : null, direcao: l[3] ? String(l[3]) : null, pressaoMediaHpa: n(l[4]), pressao24hHpa: n(l[5]), leituras: n(l[6]) || 0, chuvaDepoisMm: n(l[7]) });
  });
  out.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  return out;
}
/**
 * Atualiza a aba SINAIS ESTACAO da fazenda: resume os dias que faltam a partir das leituras (direção do vento
 * e pressão ficam no JSON de extras) e preenche "chuva 2 dias depois" com a aba CLIMA. Devolve as linhas da fazenda.
 */
function atualizarSinais_(cfg) {
  var hoje = Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10);
  var atuais = lerSinais_(cfg);
  var tem = {};
  // dias gravados por uma versão sem a coluna "vento norte" entram de novo
  atuais.forEach(function (s) { if (s.nortePct !== null || s.oestePct === null) tem[s.data] = true; });
  var faltam = [];
  for (var i = DIAS_SINAIS; i >= 0; i--) { var d = Motor.somarDias(hoje, -i); if (!tem[d] || d === hoje) faltam.push(d); }
  if (faltam.length) {
    var ini = Motor.somarDias(faltam[0], -1) + "T00:00", fim = faltam[faltam.length - 1] + "T23:59";
    var porDia = {};
    lerLeituras_(ini, fim, cfg.chave).forEach(function (l) {
      if (!l.extras) return;
      var d = String(l.quando).slice(0, 10);
      (porDia[d] = porDia[d] || []).push(leituraParaSinal_(l));
    });
    faltam.forEach(function (d) {
      var ls = porDia[d] || [];
      if (!ls.length) return;
      var s = Motor.sinalDoDia(d, ls, porDia[Motor.somarDias(d, -1)] || []);
      if (!s.leituras) return;
      atuais = atuais.filter(function (x) { return x.data !== d; });
      atuais.push(s);
    });
    atuais.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  }
  // chuva dos 2 dias seguintes, pela aba CLIMA (só dias já fechados: até ontem)
  var chuva = new Map();
  climaHistorico_(DIAS_SINAIS + 3, cfg.fuso, cfg.chave).forEach(function (c) { if (c.data < hoje) chuva.set(c.data, c.chuva); });
  atuais = Motor.completarChuvaDepois(atuais, chuva, Motor.somarDias);
  // grava: as outras fazendas ficam como estão
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.SINAIS, CABECALHOS.SINAIS);
  var outras = aba.getLastRow() < 2 ? [] : aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.SINAIS.length).getValues().filter(function (l) { return l[0] && chaveFazenda_(String(l[0])) !== cfg.chave; });
  var v = function (x) { return x === null || x === undefined ? "" : x; };
  var minhas = atuais.map(function (s) { return [cfg.nome, s.data, v(s.oestePct), s.direcao || "", v(s.pressaoMediaHpa), v(s.pressao24hHpa), s.leituras, v(s.chuvaDepoisMm), v(s.nortePct)]; });
  escreverTabela_(ABA.SINAIS, CABECALHOS.SINAIS, outras.concat(minhas));
  MEMO_.sinais = null;
  return atuais;
}
/** Sinal de hoje + o que a estação aprendeu, para a previsão e para o app. `null` sem leitura com direção/pressão. */
function sinaisEstacao_(cfg) {
  var hist = atualizarSinais_(cfg);
  if (!hist || !hist.length) return null;
  var hoje = Motor.paraLocal(Date.now(), cfg.fuso).slice(0, 10);
  var lim = limiaresSinais_();
  var deHoje = hist.filter(function (s) { return s.data === hoje; })[0] || null;
  var ap = Motor.aprenderSinais(hist.filter(function (s) { return s.data < hoje; }), lim);
  return { hoje: deHoje, aprendizado: ap, texto: Motor.textoSinalHoje(deHoje, lim), aprendido: Motor.textoAprendizado(ap) };
}
function menuSinais() {
  var out = [];
  lerFazendas_().forEach(function (cfg) {
    var s = sinaisEstacao_(cfg);
    if (!s) { out.push(cfg.nome + ": nenhuma leitura com direção do vento ou pressão (só a coleta ao vivo grava isso)"); return; }
    var comDir = s.aprendizado.dias;
    out.push(cfg.nome + ": " + comDir + " dias com resultado conhecido · hoje: " + (s.texto || "sem sinal") + "\n  " + s.aprendido +
      "\n  fator vento de oeste ×" + s.aprendizado.oeste.fator + " · pressão caindo ×" + s.aprendizado.pressao.fator + " · vento norte ×" + s.aprendizado.norte.fator + (s.aprendizado.pesoDado < 1 ? " (palpite inicial ainda pesa " + Math.round((1 - s.aprendizado.pesoDado) * 100) + "%)" : ""));
  });
  aviso_(out.join("\n\n"));
}

/* ------------------------------ placar dos modelos ------------------------------ */

var DIAS_PLACAR = 30;          // quantos dias de comparação entram no placar
var ANTECEDENCIA_PLACAR = 7;   // antecedência máxima (dias) guardada por modelo

/**
 * Guarda na aba PREVISAO MODELOS o que cada modelo previu nesta rodada (1 a 7 dias à frente; a rodada mais
 * nova do dia substitui a anterior), compara com o que a estação mediu (aba CLIMA) e devolve os pesos.
 */
function placarModelos_(cfg, previsao) {
  if (!previsao || !previsao.dias || !previsao.dias.some(function (d) { return d.modelos && d.modelos.length; })) return null;
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.PREVISAO_MODELOS, CABECALHOS.PREVISAO_MODELOS);
  var cab = CABECALHOS.PREVISAO_MODELOS;
  var emissao = String(previsao.atualizadoEm).slice(0, 10);
  var limite = Motor.somarDias(emissao, -(DIAS_PLACAR + ANTECEDENCIA_PLACAR));
  var iso = function (x) { return x instanceof Date ? Motor.paraLocal(x.getTime(), cfg.fuso).slice(0, 10) : String(x).slice(0, 10); };
  var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
  var v = function (x) { return x === null || x === undefined ? "" : x; };
  var linhas = aba.getLastRow() < 2 ? [] : aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues();
  // linhas de outras fazendas e de outros dias de emissão ficam; as desta fazenda+emissão são regravadas
  var mantidas = [], registros = [];
  linhas.forEach(function (l) {
    if (!l[0] || !l[1] || !l[2]) return;
    var minha = chaveFazenda_(String(l[0])) === cfg.chave;
    var em = iso(l[1]);
    if (em < limite) return;
    if (minha && em === emissao) return;
    mantidas.push([l[0], em, iso(l[2]), String(l[3]), n(l[4]) === null ? "" : n(l[4]), n(l[5]) === null ? "" : n(l[5]), n(l[6]) === null ? "" : n(l[6])]);
    if (minha) registros.push({ emissao: em, alvo: iso(l[2]), modelo: String(l[3]), chuvaMm: n(l[4]), tmax: n(l[5]), tmin: n(l[6]) });
  });
  var hojeDias = 0;
  previsao.dias.forEach(function (d) {
    if (!d.modelos || d.data <= emissao) return;
    if (Motor.das(d.data, emissao) > ANTECEDENCIA_PLACAR) return;
    d.modelos.forEach(function (m) {
      if (m.chuvaMm === null && m.tmax === null) return;
      mantidas.push([cfg.nome, emissao, d.data, m.nome, v(m.chuvaMm), v(m.tmax), v(m.tmin)]);
      registros.push({ emissao: emissao, alvo: d.data, modelo: m.nome, chuvaMm: m.chuvaMm, tmax: m.tmax, tmin: m.tmin });
      hojeDias++;
    });
  });
  mantidas.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0; });
  escreverTabela_(ABA.PREVISAO_MODELOS, cab, mantidas);
  // o que a estação mediu (aba CLIMA, por fazenda)
  var obsEstacao = climaHistorico_(DIAS_PLACAR + 2, cfg.fuso, cfg.chave).map(function (c) { return { data: c.data, chuvaMm: c.chuva, tmax: c.tmax, tmin: c.tmin }; });
  // a estação da fazenda manda; dias que ela não tem vêm da estação INMET do município (aba CLIMA INMET)
  var obs = Motor.juntarObservacoes(obsEstacao, lerClimaInmet_(cfg));
  var pesos = Motor.calcularPesos(registros, obs, emissao, { janelaDias: DIAS_PLACAR, antecedenciaMax: ANTECEDENCIA_PLACAR });
  // aba PESOS MODELOS: todas as fazendas (as outras ficam como estavam)
  var abaP = criarAbaSeFaltar_(ss, ABA.PESOS, CABECALHOS.PESOS);
  var outras = abaP.getLastRow() < 2 ? [] : abaP.getRange(2, 1, abaP.getLastRow() - 1, CABECALHOS.PESOS.length).getValues().filter(function (l) { return l[0] && chaveFazenda_(String(l[0])) !== cfg.chave; });
  var minhas = pesos.modelos.map(function (m) {
    return [cfg.nome, m.modelo, Math.round(m.peso * 100), v(m.maeChuva), v(m.maeTemp), v(m.acertoChuvaPct), m.n, pesos.diasComparados, previsao.atualizadoEm, pesos.suficiente ? "SIM" : "ainda não (menos de 5 dias medidos)"];
  });
  escreverTabela_(ABA.PESOS, CABECALHOS.PESOS, outras.concat(minhas));
  return pesos;
}

/** Dias de rodadas guardados na aba PREVISAO HISTORICO. */
var DIAS_HISTORICO_PREVISAO = 45;

/**
 * Guarda o que a rodada de hoje disse sobre cada dia previsto (uma linha por fazenda × dia de emissão × dia
 * previsto; a rodada mais nova do dia substitui a anterior) e anexa a cada dia da previsão a TENDÊNCIA:
 * como a chance de chuva daquele dia mudou de uma rodada para outra (89% → 60% → 50%: caindo).
 */
function guardarHistoricoPrevisao_(fazendas, mapa) {
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.PREVISAO_HIST, CABECALHOS.PREVISAO_HIST);
  var cab = CABECALHOS.PREVISAO_HIST;
  var v = function (x) { return x === null || x === undefined ? "" : x; };
  var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
  var iso = function (x) { return x instanceof Date ? Motor.paraLocal(x.getTime(), fazendas[0].fuso).slice(0, 10) : String(x).slice(0, 10); };
  var antigas = aba.getLastRow() < 2 ? [] : aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues();
  var porChave = {}, ordem = [];
  antigas.forEach(function (l) {
    if (!l[0] || !l[1] || !l[2]) return;
    var k = chaveFazenda_(String(l[0])) + "|" + iso(l[1]) + "|" + iso(l[2]);
    if (!porChave[k]) ordem.push(k);
    porChave[k] = [String(l[0]), iso(l[1]), iso(l[2]), n(l[3]), n(l[4]), n(l[5]), n(l[6]), n(l[7]), n(l[8]), n(l[9]), n(l[10]), n(l[11]), l.length > 12 ? n(l[12]) : null];
  });
  var limite = null;
  fazendas.forEach(function (cfg) {
    var p = mapa[cfg.chave];
    if (!p || !p.dias) return;
    var emissao = String(p.atualizadoEm).slice(0, 10);
    if (!limite) limite = Motor.somarDias(emissao, -DIAS_HISTORICO_PREVISAO);
    p.dias.forEach(function (d) {
      if (d.data < emissao) return; // dias passados (ET₀ do Open-Meteo) não são previsão
      if (d.chuvaMm === null || d.chuvaMm === undefined) return; // só texto do INMET: não tem número pra acompanhar
      var f = d.faixaChuva || null;
      var k = cfg.chave + "|" + emissao + "|" + d.data;
      if (!porChave[k]) ordem.push(k);
      porChave[k] = [cfg.nome, emissao, d.data, v(d.chuvaMm), v(d.probPct), f ? f.comChuva : "", f ? f.modelos : "", f ? f.minMm : "", f ? f.maxMm : "", v(d.tmin), v(d.tmax), v(d.et0Mm), d.sinalEstacao ? v(d.sinalEstacao.probModelosPct) : ""];
    });
  });
  // tendência de cada dia: todas as rodadas guardadas daquele dia-alvo, da fazenda
  fazendas.forEach(function (cfg) {
    var p = mapa[cfg.chave];
    if (!p || !p.dias) return;
    p.dias.forEach(function (d) {
      var pontos = [];
      ordem.forEach(function (k) {
        var partes = k.split("|");
        if (partes[0] !== cfg.chave || partes[2] !== d.data) return;
        var l = porChave[k];
        pontos.push({ emissao: l[1], probPct: n(l[4]), chuvaMm: n(l[3]), comChuva: n(l[5]), modelos: n(l[6]) });
      });
      if (pontos.length && d.chuvaMm !== null && d.chuvaMm !== undefined) d.tendencia = Motor.tendenciaPrevisao(pontos);
    });
  });
  var linhas = ordem.filter(function (k) { return !limite || k.split("|")[1] >= limite; }).map(function (k) { return porChave[k]; });
  linhas.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0; });
  escreverTabela_(ABA.PREVISAO_HIST, cab, linhas);
}

/**
 * GET + JSON. Em "muitos pedidos" (429) ou serviço ocupado (5xx) espera e tenta de novo (até 3 vezes):
 * o Apps Script sai por endereços compartilhados do Google e o Open-Meteo limita por endereço.
 */
function buscarJson_(url) {
  var esperas = [1500, 3000], code = 0, resp;
  for (var i = 0; i <= esperas.length; i++) {
    resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    code = resp.getResponseCode();
    if (code === 200) return JSON.parse(resp.getContentText());
    if (code !== 429 && code < 500) break;
    if (i < esperas.length) Utilities.sleep(esperas[i]);
  }
  // o começo da resposta ajuda a entender o erro (o Sentinel Hub e o INMET explicam em texto)
  var corpo = "";
  try { corpo = String(resp.getContentText() || "").replace(/\s+/g, " ").trim().slice(0, 240); } catch (e) {}
  if (corpo === "{}" || corpo === "[]" || /^<!doctype|^<html/i.test(corpo)) corpo = "";
  throw new Error("HTTP " + code + (corpo ? " — " + corpo : ""));
}

/** Previsões guardadas, por chave da fazenda. Versão anterior (uma só) vira a da primeira fazenda. */
function lerPrevisoes_() {
  if (MEMO_.previsoes && MEMO_.previsoesTexto === lerCache_(2)) return JSON.parse(MEMO_.previsoes);
  var t = lerCache_(2);
  var o;
  try { o = t ? JSON.parse(t) : null; } catch (e) { o = null; }
  var mapa = {};
  if (o && o.porFazenda) mapa = o.porFazenda;
  else if (o && o.dias) mapa[lerFazendas_()[0].chave] = o;
  MEMO_.previsoesTexto = t; MEMO_.previsoes = JSON.stringify(mapa);
  return mapa;
}

/** Previsão de uma fazenda (chave); sem chave, da primeira. */
function lerPrevisao_(chave) {
  var fs = lerFazendas_();
  return lerPrevisoes_()[chave ? chaveFazenda_(chave) : fs[0].chave] || null;
}

function menuPdf() {
  try {
    var r = calcular_(null);
    var linhas = r.fazendas.map(function (f) { var pdf = relatorioPdf_(r, f); return pdf.arquivo.getName() + "\n" + pdf.arquivo.getUrl(); });
    aviso_("PDF salvo na pasta RELATORIOS:\n" + linhas.join("\n\n"));
  } catch (e) {
    aviso_("Não consegui gerar o PDF: " + e.message);
  }
}

function menuPrevisao() {
  var p = atualizarPrevisao();
  if (!p) { aviso_("Não consegui buscar a previsão. Veja a aba LOG."); return; }
  var n = lerFazendas_().length;
  if (n > 1) { aviso_("Previsão atualizada para " + n + " fazendas. Veja a aba PREVISAO."); return; }
  var prox = p.dias.slice(0, 4).map(function (d) {
    return d.data.split("-").reverse().slice(0, 2).join("/") + ": " + (d.chuvaMm === null ? "?" : d.chuvaMm) + " mm" + (d.probPct === null ? "" : " (" + d.probPct + "%)") + (d.resumo ? " — " + d.resumo : "");
  });
  aviso_("Previsão atualizada (" + p.fontes.join(", ") + "):\n" + prox.join("\n"));
}

function lerResumo_() {
  var t = lerCache_(1);
  return t ? JSON.parse(t) : null;
}

var APP_URL = "https://favbalanca-ai.github.io/MONITORAMENTO-DE-IRRIGA-O/";

/**
 * Mostra o endereço /exec para o app: campo com botão Copiar, link que já abre o app ligado a esta
 * planilha (?exec=…) e QR Code para abrir no celular apontando a câmera.
 */
function menuLinkApp() {
  var url = "";
  try {
    url = ScriptApp.getService().getUrl();
  } catch (e) {
    url = "";
  }
  if (!url) {
    aviso_("A ponte com o app ainda não foi publicada. No editor do Apps Script: Implantar → Nova implantação → App da Web → Executar como: Eu → Quem pode acessar: Qualquer pessoa → Implantar.");
    return;
  }
  var link = APP_URL + "?exec=" + encodeURIComponent(url);
  var esc = function (t) { return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"); };
  var html =
    '<div style="font:14px Arial,sans-serif;color:#16404d">' +
    '<p style="margin:0 0 6px"><b>1. No celular:</b> aponte a câmera para o QR Code. O app abre já ligado a esta planilha.</p>' +
    '<div id="qr" style="text-align:center;margin:8px 0"></div>' +
    '<p style="margin:10px 0 6px"><b>2. Ou</b> abra o app por este link:</p>' +
    '<p style="margin:0 0 10px"><a href="' + esc(link) + '" target="_blank" style="color:#2e7d8c;font-weight:bold">Abrir o app ligado a esta planilha ↗</a></p>' +
    '<p style="margin:10px 0 6px"><b>3. Ou</b> copie o endereço e cole em ⚙️ Ajustes no app:</p>' +
    '<input id="u" readonly value="' + esc(url) + '" style="width:100%;padding:8px;font-size:12px;box-sizing:border-box" onclick="this.select()">' +
    '<button id="c" style="margin-top:8px;padding:8px 14px;background:#2e7d8c;color:#fff;border:0;border-radius:6px;font-weight:bold;cursor:pointer">Copiar endereço</button>' +
    '<span id="ok" style="margin-left:8px;color:#2e7d32"></span>' +
    '</div>' +
    '<script src="https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js"></script>' +
    '<script>' +
    'try{var q=qrcode(0,"M");q.addData(' + JSON.stringify(link) + ');q.make();document.getElementById("qr").innerHTML=q.createImgTag(4,8);}catch(e){document.getElementById("qr").textContent="(QR Code indisponível — use o link)";}' +
    'document.getElementById("c").onclick=function(){var i=document.getElementById("u");i.select();' +
    'var feito=function(){document.getElementById("ok").textContent="Copiado ✓";};' +
    'try{navigator.clipboard.writeText(i.value).then(feito,function(){document.execCommand("copy");feito();});}catch(e){document.execCommand("copy");feito();}};' +
    '</script>';
  try {
    SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(460).setHeight(560), "📱 Ligar o app a esta planilha");
  } catch (e) {
    aviso_("Endereço da planilha para o app:\n\n" + url + "\n\nOu abra: " + link);
  }
}

function escreverTabela_(nome, cabecalho, linhas) {
  var aba = SpreadsheetApp.getActive().getSheetByName(nome);
  aba.clearContents();
  aba.getRange(1, 1, 1, cabecalho.length).setValues([cabecalho]).setFontWeight("bold");
  if (linhas.length) aba.getRange(2, 1, linhas.length, cabecalho.length).setValues(linhas);
}

function escreverPainel_(dia, fazendas) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PAINEL);
  aba.clearContents();
  var r1 = function (x) { return x === null || x === undefined || !isFinite(x) ? "" : Math.round(x * 10) / 10; };
  var vazio = function () { return ["", "", "", "", "", "", "", "", "", "", "", "", ""]; };
  var linhas = [["MANEJO DE IRRIGAÇÃO — " + dia.split("-").reverse().join("/")].concat(vazio().slice(1))];
  fazendas.forEach(function (f) {
    var clima = f.climaDia;
    linhas.push(vazio());
    linhas.push([f.cfg.nome.toUpperCase(), "ET0 (mm)", r1(f.et0Dia), "Chuva (mm)", r1(clima.chuva), "Leituras", clima.n + " de 144", "Horas de sol", clima.horasSol === undefined ? "" : clima.horasSol, "", "", "", ""]);
    linhas.push(["Área", "Cultura / estádio", "DAS", "Decisão", "Déficit (mm)", "AFD (mm)", "Lâmina bruta (mm)", "Percentímetro (%)",
      "Volta (h)", "Energia (kWh)", "Custo (R$)", "Graus-dia acum.", "Alertas"]);
    f.itens.forEach(function (it) {
      var l = it.linha, gd = it.ciclo ? it.ciclo.grausDia : "";
      if (!l) { linhas.push([it.pivo.nome, it.pivo.cultura.nome, Motor.das(dia, it.pivo.plantio), it.aviso || "", "", "", "", "", "", "", "", gd, ""]); return; }
      var r = l.recomendacao;
      linhas.push([it.pivo.nome, it.pivo.cultura.nome + " " + l.estadio, l.das, l.decisao, r1(l.deficit), r1(l.afdMm),
        r ? r1(r.laminaBrutaMm) : "", r ? Math.round(r.percentimetroPct) : "", r ? r1(r.tempoVoltaH) : "",
        r ? Math.round(r.energiaKwh) : "", r ? Math.round(r.custoRs * 100) / 100 : "", gd, l.alertas.join(" | ")]);
    });
    (f.reservatorios || []).forEach(function (b) {
      linhas.push(["🏞 " + b.nome, b.volumeM3 === null ? "nível não lançado" : b.volumeM3 + " m³ (" + b.pct + "%)", "Entra/dia (m³)", b.reposicaoDiaM3, "Consumo/dia (m³)", b.demandaDiaM3,
        "Pedem hoje (m³)", b.pedidoHojeM3, "Dias de irrigação", b.diasAutonomia === null ? (b.volumeM3 === null ? "" : "reposição cobre") : b.diasAutonomia, "Pivôs", b.pivos.join(", "), b.alertas.join(" | ")]);
    });
    linhas.push(vazio());
    linhas.push(["Mensagem enviada:", f.texto.replace(/\*/g, "")].concat(vazio().slice(2)));
  });
  aba.getRange(1, 1, linhas.length, 13).setValues(linhas);
  aba.getRange(1, 1).setFontWeight("bold");
}

function jaEnviado_(dia, canal) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.LOG);
  if (aba.getLastRow() < 2) return false;
  return aba.getRange(2, 1, aba.getLastRow() - 1, 5).getValues().some(function (l) {
    return l[1] === canal && l[2] === "enviado" && String(l[4]) === dia;
  });
}

/** Calcula e envia. Cada canal recebe uma vez por dia; `forcar` reenvia. */
/** Substitui (ou cria) um arquivo na pasta pelo nome. */
function salvarNaPasta_(pasta, nome, conteudoOuBlob) {
  var antigos = pasta.getFilesByName(nome);
  while (antigos.hasNext()) antigos.next().setTrashed(true);
  // Blob → createFile(blob) com UM argumento: com dois (blob, undefined) o Apps Script recusa ("Blob,null")
  if (conteudoOuBlob && typeof conteudoOuBlob === "object") return pasta.createFile(conteudoOuBlob.setName(nome));
  return pasta.createFile(nome, String(conteudoOuBlob === undefined || conteudoOuBlob === null ? "" : conteudoOuBlob));
}

/**
 * Relatório do dia em PDF: o mesmo HTML do e-mail + o balanço dos últimos 30 dias de cada pivô,
 * convertido pelo próprio Google (HTML → PDF). Fica em RELATORIOS/AAAA-MM-DD.pdf.
 */
function relatorioPdf_(r, f) {
  f = f || r.fazendas[0];
  var fuso = f.cfg.fuso;
  var varias = lerFazendas_().length > 1;
  var nomeArq = r.dia + (varias ? " " + f.cfg.nome : "");
  var partes = ['<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Manejo de irrigação ' + r.dia + ' ' + esc_(f.cfg.nome) + '</title>',
    '<style>body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#33474f;margin:18px}table.bal{border-collapse:collapse;width:100%;font-size:10.5px;margin:6px 0 14px}',
    'table.bal th,table.bal td{border:1px solid #dde3e6;padding:3px 5px;text-align:right}table.bal th{background:#eef3f5;color:#16404d}table.bal td:first-child,table.bal th:first-child{text-align:left}',
    'tr.irr td{background:#e3effc}tr.est td{color:#b00020}h3{color:#16404d;margin:16px 0 4px;page-break-before:auto}.rodape{color:#64757d;font-size:10px;margin-top:16px}</style></head><body>',
    f.html, '<h2 style="color:#16404d;margin-top:22px">Balanço dos últimos 30 dias</h2>'];
  f.itens.forEach(function (it) {
    var h = historico_(it.pivo.nome, 30, f.cfg.chave);
    if (!h.linhas.length) return;
    partes.push('<h3>' + esc_(it.pivo.nome) + ' — ' + esc_(it.pivo.cultura.nome) + '</h3>');
    partes.push('<table class="bal"><tr><th>Dia</th><th>DAS</th><th>Estádio</th><th>Kc</th><th>ET₀</th><th>ETc</th><th>Chuva</th><th>Irrig.</th><th>Raiz</th><th>CAD</th><th>AFD</th><th>Déficit</th><th>% AFD</th><th>Decisão</th></tr>');
    h.linhas.forEach(function (l) {
      var pct = l.afd > 0 ? Math.round((l.deficit / l.afd) * 100) : 0;
      var cls = l.afd > 0 && l.deficit >= l.afd ? "est" : l.decisao === "IRRIGAR" ? "irr" : "";
      var n1 = function (x) { return x === null || x === undefined ? "" : String(Math.round(x * 10) / 10).replace(".", ","); };
      partes.push('<tr class="' + cls + '"><td>' + l.data.split("-").reverse().join("/") + (l.medicao ? " 🌱" : "") + '</td><td>' + (l.das === null ? "" : l.das) + '</td><td style="text-align:left">' + esc_(l.estadio) + '</td><td>' + (l.kc === null ? "" : String(l.kc).replace(".", ",")) + '</td><td>' + n1(l.et0) + '</td><td>' + n1(l.etc) + '</td><td>' + n1(l.chuva) + '</td><td>' + n1(l.irrigacao) + '</td><td>' + n1(l.raiz) + '</td><td>' + n1(l.cad) + '</td><td>' + n1(l.afd) + '</td><td><b>' + n1(l.deficit) + '</b></td><td>' + pct + '%</td><td>' + esc_(l.decisao) + '</td></tr>');
    });
    partes.push('</table>');
  });
  partes.push('<div class="rodape">Gerado em ' + Motor.paraLocal(Date.now(), fuso).replace("T", " ") + ' · Fazenda Água Viva · ' + APP_URL + '</div></body></html>');
  var blob = Utilities.newBlob(partes.join("\n"), "text/html", nomeArq + ".html").getAs("application/pdf");
  var arquivo = salvarNaPasta_(pastaDoApp_(PASTA_RELATORIOS), nomeArq + ".pdf", blob);
  return { arquivo: arquivo, blob: blob, nome: nomeArq + ".pdf" };
}

function esc_(t) { return String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

function calcularEEnviar_(dia, forcar) {
  var r = calcular_(dia);
  var pasta = pastaDoApp_(PASTA_RELATORIOS);
  var varias = lerFazendas_().length > 1;
  r.fazendas.forEach(function (f) {
    var nome = r.dia + (varias ? " " + f.cfg.nome : "");
    var canal = "e-mail" + (varias ? " " + f.cfg.nome : "");
    salvarNaPasta_(pasta, nome + ".txt", f.assunto + "\n\n" + f.texto.replace(/\*/g, ""));
    var pdf = null;
    try {
      pdf = relatorioPdf_(r, f);
    } catch (e) {
      log_("pdf", "erro", f.cfg.nome + ": " + e.message, r.dia);
    }
    f.pdfUrl = pdf ? pdf.arquivo.getUrl() : null;
    if (!f.cfg.emails.length) {
      log_(canal, "sem destinatário", "Preencha os e-mails da fazenda " + f.cfg.nome + " na aba FAZENDAS.", r.dia);
    } else if (!forcar && jaEnviado_(r.dia, canal)) {
      log_(canal, "já enviado", "", r.dia);
    } else {
      try {
        var email = { to: f.cfg.emails.join(","), subject: f.assunto, body: f.texto.replace(/\*/g, ""), htmlBody: f.html };
        if (pdf) email.attachments = [pdf.blob];
        MailApp.sendEmail(email);
        log_(canal, "enviado", f.cfg.emails.join(", "), r.dia);
      } catch (e) {
        log_(canal, "erro", e.message, r.dia);
      }
    }
    // alerta curto no celular (Telegram), uma vez por dia por fazenda
    var canalTg = "telegram" + (varias ? " " + f.cfg.nome : "");
    if (f.cfg.telegram.length && telegramToken_()) {
      if (!forcar && jaEnviado_(r.dia, canalTg)) log_(canalTg, "já enviado", "", r.dia);
      else {
        var alerta = Motor.montarAlerta(r.dia, f.itens, f.reservatorios || [], varias ? f.cfg.nome : "", APP_URL);
        var res = telegramEnviar_(f.cfg.telegram, alerta);
        log_(canalTg, res.erros.length ? (res.ok ? "parcial" : "erro") : "enviado", res.erros.join(" | ") || f.cfg.telegram.join(", "), r.dia);
      }
    }
  });
  r.pdfUrl = r.fazendas[0].pdfUrl;
  // notificação no celular (Web Push), uma vez por dia, para todos os aparelhos inscritos
  if (!forcar && jaEnviado_(r.dia, "push")) log_("push", "já enviado", "", r.dia);
  else enviarPush_(r.dia);
  return r;
}

/** Gatilho das 18h. */
function relatorioDiario() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5 * 60 * 1000)) {
    log_("relatório", "erro", "Outra execução não liberou a planilha a tempo.");
    return;
  }
  try {
    var cfg = lerEstacao_();
    var agora = Motor.paraLocal(Date.now(), cfg.fuso);
    var alvos = fazendasComEstacao_();
    if (!alvos.length) alvos = [lerFazendas_()[0]];   // sem chaves: tenta mesmo assim, para o erro ir pro LOG
    alvos.forEach(function (f) {
      try {
        // Antes de decidir, tenta tapar buracos do dia (no máximo ~2 min, para sobrar tempo ao cálculo).
        recuperar_(Motor.somarMinutos(agora, -1440), agora, Date.now() - LIMITE_EXECUCAO_MS + 2 * 60 * 1000, f);
      } catch (e) {
        log_("recuperar", "erro", f.nome + ": " + e.message);
      }
    });
    calcularEEnviar_(null, false);
  } catch (e) {
    log_("relatório", "erro", e.message);
    avisarErroPorEmail_(e);
  } finally {
    lock.releaseLock();
  }
}

function avisarErroPorEmail_(e) {
  try {
    var emails = lerEstacao_().emails;
    if (emails.length) MailApp.sendEmail({ to: emails.join(","), subject: "⚠️ Manejo: relatório não saiu", body: e.message });
  } catch (ignorado) {
    // sem como avisar; fica no LOG
  }
}

/* ================================ MENU ================================ */

function menuCalcular() {
  var r = calcular_(perguntarData_());
  if (r) aviso_("Calculado para " + r.dia + ". Veja a aba PAINEL.");
}

function menuEnviar() {
  var dia = perguntarData_();
  var r = calcularEEnviar_(dia, true);
  aviso_("Relatório de " + r.dia + " processado. Veja a aba LOG.");
}

function perguntarData_() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt("Dia do relatório", "AAAA-MM-DD ou DD/MM/AAAA (em branco = último dia fechado às 18h)", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) throw new Error("Cancelado.");
  var t = r.getResponseText().trim();
  return t ? dataIso_(t, lerEstacao_().fuso) : null;
}

function menuRecuperarPeriodo() {
  var ui = SpreadsheetApp.getUi();
  var de = ui.prompt("Recuperar do histórico da Ecowitt", "Data inicial (AAAA-MM-DD ou DD/MM/AAAA)", ui.ButtonSet.OK_CANCEL);
  if (de.getSelectedButton() !== ui.Button.OK) return;
  var ate = ui.prompt("Recuperar do histórico da Ecowitt", "Data final (em branco = hoje)", ui.ButtonSet.OK_CANCEL);
  if (ate.getSelectedButton() !== ui.Button.OK) return;
  var fuso = lerEstacao_().fuso;
  var fim = ate.getResponseText().trim() ? dataIso_(ate.getResponseText(), fuso) : Motor.paraLocal(Date.now(), fuso).slice(0, 10);
  recuperarPeriodo(dataIso_(de.getResponseText(), fuso), fim);
  aviso_("Recuperação iniciada. Se for um período longo, ela continua sozinha a cada minuto — acompanhe na aba LOG.");
}

/**
 * Importa a aba METEO de uma planilha antiga (ex.: MANEJO_IRRIGACAO_MASTER).
 * Colunas: Data/hora, Chuva (mm), Temp, UR, Radiação, Vento (m/s).
 * Temperatura acima de 45 é tratada como °F; radiação até 5 como MJ/m² por leitura de 10 min, acima disso como W/m².
 */
function importarMeteo(urlOuId) {
  var cfg = lerEstacao_();
  var origem = /^https?:/.test(urlOuId) ? SpreadsheetApp.openByUrl(urlOuId) : SpreadsheetApp.openById(urlOuId);
  var aba = origem.getSheetByName("METEO");
  if (!aba) throw new Error("A planilha não tem aba METEO.");
  if (aba.getLastRow() < 2) return 0;
  var leituras = aba.getRange(2, 1, aba.getLastRow() - 1, 6).getValues()
    .filter(function (l) { return l[0] instanceof Date; })
    .map(function (l) {
      var temp = Motor.numero(l[2]);
      var rad = Motor.numero(l[4]);
      return {
        quando: Utilities.formatDate(l[0], cfg.fuso, "yyyy-MM-dd'T'HH:mm:ss"),
        chuvaAcumDia: Motor.numero(l[1]),
        tempC: temp !== null && temp > 45 ? Motor.paraCelsius(temp, "°F") : temp,
        urPct: Motor.numero(l[3]),
        radWm2: rad === null ? null : rad <= 5 ? (rad * 1e6) / 600 : rad,
        ventoMs: Motor.numero(l[5]),
        intervaloMin: 10,
        fonte: "planilha",
      };
    });
  var n = gravarLeituras_(leituras);
  log_("importar METEO", "ok", n + " de " + leituras.length + " leitura(s) de " + origem.getName());
  return n;
}

function menuImportarMeteo() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt("Importar METEO", "Link da planilha antiga (precisa ter a aba METEO)", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var n = importarMeteo(r.getResponseText().trim());
  aviso_(n + " leitura(s) importada(s).");
}


/* ============================ IRRICONTROL ============================ */
/*
 * A dona salva o Excel "Resumo de Operações" de cada pivô (botão EXCEL da Irricontrol) na pasta
 * IRRICONTROL do Drive. De hora em hora o script lê os arquivos novos ou alterados, converte as
 * voltas em irrigação por dia (Motor.irrigacoesPorDia: fração do círculo × lâmina × eficiência)
 * e grava na aba IRRIGACOES com id "irc-<pivô>-<AAAAMMDD>": reimportar regrava a mesma linha.
 */
var PROP_IRRICONTROL = "IRRICONTROL_IMPORTADOS";

/**
 * Pasta dos Excel: a da CONFIG APP → PASTA IRRICONTROL (link ou ID, pode ser pasta compartilhada de
 * outra conta); senão a pasta chamada IRRICONTROL que tiver .xlsx (ou a primeira que houver); senão,
 * se `criar`, nasce ao lado da planilha.
 */
function pastaIrricontrol_(criar) {
  var cfg = configApp_("PASTA IRRICONTROL");
  if (cfg) {
    var m = cfg.match(/\/folders\/([-\w]+)/) || (/^[-\w]+$/.test(cfg) ? [cfg, cfg] : null);
    if (!m) throw new Error("CONFIG APP → PASTA IRRICONTROL: cole o link da pasta do Drive (…/folders/ID).");
    try { return DriveApp.getFolderById(m[1]); } catch (e) { throw new Error("CONFIG APP → PASTA IRRICONTROL: não consegui abrir a pasta (compartilhe-a com a conta dona da planilha): " + e.message); }
  }
  var it = DriveApp.getFoldersByName(PASTA_IRRICONTROL);
  var primeira = null;
  while (it.hasNext()) {
    var pasta = it.next();
    if (!primeira) primeira = pasta;
    var fs = pasta.getFiles();
    while (fs.hasNext()) if (ehExcel_(fs.next())) return pasta;
  }
  if (primeira) return primeira;
  return criar ? pastaDoApp_(PASTA_IRRICONTROL) : null;
}

function ehExcel_(arquivo) {
  return /\.xlsx$/i.test(arquivo.getName()) || /spreadsheetml/.test(String(arquivo.getMimeType() || ""));
}

/** Pivô da aba PIVOS com o mesmo nome do arquivo da Irricontrol ("Pivô 120" = "PIVO 120" = "P120"). */
function pivoDaIrricontrol_(pivos, nomePivo, nomeFazenda) {
  var chave = Motor.chavePivoIrricontrol(nomePivo);
  if (!chave) return null;
  var c = pivos.filter(function (p) { return Motor.chavePivoIrricontrol(p.nome) === chave; });
  if (c.length > 1 && nomeFazenda) {
    var cf = chaveFazenda_(nomeFazenda);
    var daFazenda = c.filter(function (p) { return cf.indexOf(p.chaveFazenda) >= 0 || p.chaveFazenda.indexOf(cf) >= 0; });
    if (daFazenda.length) c = daFazenda;
  }
  return c[0] || null;
}

/** Um arquivo da Irricontrol → linhas na aba IRRIGACOES. Devolve o resumo do que entrou. */
function importarArquivoIrricontrol_(arquivo, pivos, hoje) {
  var partes = Utilities.unzip(arquivo.getBlob().setContentType("application/zip"));
  var r = Motor.lerResumoIrricontrol(partes.map(function (b) { return { nome: b.getName(), texto: b.getDataAsString() }; }));
  var nomePivo = r.pivo || arquivo.getName().replace(/\.xlsx$/i, "").replace(/^resumo\s*/i, "");
  var p = pivoDaIrricontrol_(pivos, nomePivo, r.fazenda);
  if (!p) throw new Error("pivô \"" + nomePivo + "\" do arquivo não está na aba PIVOS (o nome precisa ser parecido, ex.: PIVO 120).");
  if (p.semBalanco) throw new Error(p.nome + " é um talhão sem balanço: não recebe irrigação.");
  var eq = p.equipamento || {};
  var dias = Motor.irrigacoesPorDia(r.voltas, { eficienciaPct: eq.eficienciaPct, anguloPivoGraus: eq.anguloGraus, tempoVolta100H: eq.tempoVolta100H })
    .filter(function (d) { return d.data <= hoje; });

  var g = linhasLancamento_(ABA.IRRIGACOES);
  var porId = {}, manuais = {};
  g.linhas.forEach(function (l, i) {
    var id = String(l[g.g.id - 1]);
    porId[id] = i;
    if (id.indexOf("irc-") !== 0 && String(l[1]).trim().toLowerCase() === p.nome.toLowerCase()) manuais[dataIso_(l[0], lerEstacao_().fuso)] = true;
  });
  var novas = [], regravadas = 0, total = 0, comManual = [];
  dias.forEach(function (d) {
    var id = Motor.idIrrigacaoIrricontrol(p.nome, d.data);
    var obs = "Irricontrol: " + d.voltas + " volta(s), " + d.horas + " h, " + d.grausPercorridos + "° do círculo, " + d.brutaMm + " mm brutos";
    var linha = [d.data, p.nome, d.liquidaMm, T_(obs)];
    while (linha.length < g.g.cab.length) linha.push("");
    linha[g.g.por - 1] = "Irricontrol";
    linha[g.g.id - 1] = id;
    if (g.g.fazenda > 0) linha[g.g.fazenda - 1] = p.fazenda;
    total += d.liquidaMm;
    if (manuais[d.data]) comManual.push(d.data);
    if (porId[id] !== undefined) {
      var atual = g.linhas[porId[id]];
      if (Number(atual[2]) !== d.liquidaMm || String(atual[3]) !== obs) { g.g.aba.getRange(porId[id] + 2, 1, 1, linha.length).setValues([linha]); regravadas++; }
    } else {
      novas.push(linha);
    }
  });
  if (novas.length) g.g.aba.getRange(g.g.aba.getLastRow() + 1, 1, novas.length, g.g.cab.length).setValues(novas);
  return { arquivo: arquivo.getName(), pivo: p.nome, periodo: r.periodo, voltas: r.voltas.length, dias: dias.length, novas: novas.length, regravadas: regravadas,
    mmLiquidos: Math.round(total * 10) / 10, comManual: comManual };
}

/**
 * Gatilho de hora em hora (e menu/app com `forcar`): importa os Excel novos ou alterados da pasta
 * IRRICONTROL. Arquivo já importado (mesmo nome e data de alteração) é pulado, salvo com `forcar`.
 */
function importarIrricontrol(forcar) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, erro: "Planilha ocupada; tente de novo em instantes." };
  try {
    var pasta = pastaIrricontrol_(true);
    var props = PropertiesService.getScriptProperties();
    var vistos = {};
    try { vistos = JSON.parse(props.getProperty(PROP_IRRICONTROL) || "{}"); } catch (e) { vistos = {}; }
    var pivos = lerPivos_(lerEstacao_());
    var hoje = hojeLocal_();
    var res = { ok: true, pasta: pasta.getName(), arquivos: 0, importados: [], erros: [], pulados: 0 };
    var it = pasta.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (!ehExcel_(f)) continue;
      res.arquivos++;
      var marca = f.getName() + "|" + f.getLastUpdated().getTime();
      if (!forcar && vistos[f.getId()] === marca) { res.pulados++; continue; }
      try {
        var r = importarArquivoIrricontrol_(f, pivos, hoje);
        res.importados.push(r);
        vistos[f.getId()] = marca;
        log_("irricontrol", "ok", r.arquivo + " → " + r.pivo + ": " + r.dias + " dia(s), " + r.mmLiquidos + " mm líquidos (" + r.novas + " novo(s), " + r.regravadas + " regravado(s))" +
          (r.comManual.length ? "; já tinham lançamento manual: " + r.comManual.join(", ") : ""));
      } catch (e) {
        res.erros.push({ arquivo: f.getName(), erro: e.message });
        vistos[f.getId()] = marca;   // não insiste a cada hora; o menu/app (forçar) tenta de novo
        log_("irricontrol", "erro", f.getName() + ": " + e.message);
      }
    }
    props.setProperty(PROP_IRRICONTROL, JSON.stringify(vistos));
    if (res.importados.some(function (r) { return r.novas || r.regravadas; })) {
      try { calcular_(null); } catch (e2) { log_("irricontrol", "erro", "recalculo: " + e2.message); res.avisoRecalculo = e2.message; }
    }
    return res;
  } finally {
    lock.releaseLock();
  }
}

/** Menu: importa tudo de novo e mostra o resultado. */
function menuIrricontrol() {
  var r = importarIrricontrol(true);
  if (!r.ok) { aviso_("❌ " + r.erro); return; }
  var linhas = r.importados.map(function (x) {
    return "✅ " + x.arquivo + " → " + x.pivo + ": " + x.dias + " dia(s), " + x.mmLiquidos + " mm líquidos" + (x.comManual.length ? "\n   ⚠️ já tinham lançamento manual: " + x.comManual.join(", ") : "");
  }).concat(r.erros.map(function (x) { return "❌ " + x.arquivo + ": " + x.erro; }));
  aviso_(r.arquivos ? linhas.join("\n") : "A pasta IRRICONTROL não tem nenhum arquivo .xlsx.\n\nNa Irricontrol: Resumo de Operações → EXCEL, e salve o arquivo na pasta IRRICONTROL do Drive.");
}

/* ============================ DRIVE E UTILIDADES ============================ */

/** Subpasta dentro da pasta onde está esta planilha (cria se não existir). */
function pastaDoApp_(nome) {
  var arquivo = DriveApp.getFileById(SpreadsheetApp.getActive().getId());
  var pais = arquivo.getParents();
  var pai = pais.hasNext() ? pais.next() : DriveApp.getRootFolder();
  var it = pai.getFoldersByName(nome);
  return it.hasNext() ? it.next() : pai.createFolder(nome);
}

/** Gatilho das 4h: cópia da planilha na pasta BACKUP, mantendo as últimas 30. */
function backupDiario() {
  try {
    var ss = SpreadsheetApp.getActive();
    var fuso = lerEstacao_().fuso;
    var pasta = pastaDoApp_(PASTA_BACKUP);
    DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + "_BACKUP_" + Utilities.formatDate(new Date(), fuso, "yyyy-MM-dd"), pasta);
    var copias = [];
    var it = pasta.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (f.getName().indexOf(ss.getName() + "_BACKUP_") === 0) copias.push(f);
    }
    copias.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
    copias.slice(BACKUPS_MANTIDOS).forEach(function (f) { f.setTrashed(true); });
  } catch (e) {
    log_("backup", "erro", e.message);
  }
}

/** Última linha do LOG de uma ação (pra mostrar no app por que algo não aconteceu). */
function ultimoLog_(acao) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.LOG);
  if (!aba || aba.getLastRow() < 2) return null;
  var n = aba.getLastRow(), ini = Math.max(2, n - 300);
  var vals = aba.getRange(ini, 1, n - ini + 1, 4).getValues();
  for (var i = vals.length - 1; i >= 0; i--) if (String(vals[i][1]) === acao) return { quando: String(vals[i][0]), status: String(vals[i][2]), detalhe: String(vals[i][3]).slice(0, 400) };
  return null;
}

function log_(acao, status, detalhe, dia) {
  try {
    var aba = SpreadsheetApp.getActive().getSheetByName(ABA.LOG);
    if (!aba) return;
    var fuso = lerEstacao_().fuso;
    aba.appendRow([Motor.paraLocal(Date.now(), fuso).replace("T", " "), acao, status, String(detalhe || "").slice(0, 2000), dia || ""]);
    if (aba.getLastRow() > 5000) aba.deleteRows(2, 1000);
  } catch (e) {
    console.log(acao + " " + status + " " + detalhe);
  }
}

function aviso_(texto) {
  try {
    SpreadsheetApp.getUi().alert(texto);
  } catch (e) {
    console.log(texto); // rodando por gatilho, sem tela
  }
}

/* ===================================================================================
 * APP NO CELULAR (GitHub Pages) ↔ PLANILHA
 *
 * Mesmo modelo do Planejamento: a planilha é a fonte da verdade, o app puxa (doGet) e
 * envia (doPost). Publicar: Implantar → Nova implantação → App da Web →
 *   Executar como: Eu · Quem pode acessar: Qualquer pessoa.
 * O endereço /exec vai na tela ⚙️ Sincronizar do app (nunca no GitHub).
 *
 * doGet  ?acao=dados | hash | historico&pivo=&dias= | usuarios     (&s=<sessão>)
 * doPost {__login} {__lancamento} {__apagar} {__recalcular} {__previsao} {__previsaoDados} {__boletim} {__pivo} {__reservatorio} {__usuario} {__trocarPin} {__push} {__pushSair} {__irricontrol}
 *        — um tipo por pedido, com a sessão em "s". Content-Type text/plain (sem preflight).
 * =================================================================================== */

var VERSAO_SERVIDOR = "2026.10.16-34";
var LOGIN_TENTATIVAS = 5;
var LOGIN_BLOQUEIO_MIN = 10;
var SESSAO_DIAS = 30;
var COLS_USUARIOS = ["NOME", "LOGIN", "PERFIL", "PIN NOVO", "PIN", "ATIVO", "VERSÃO", "ÚLTIMO ACESSO", "FAZENDAS"];

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  limparMemo_();
  try {
    return json_(doGet_((e && e.parameter) || {}));
  } catch (err) {
    return json_({ ok: false, erro: err.message });
  }
}

function doGet_(p) {
  var acao = p.acao || "dados";
  if (acao === "alerta") return alertaPush_(String(p.endpoint || ""));   // chamado pelo service worker, sem sessão: o endpoint é a chave
  var u = usuarioDaSessao_(p.s);
  if (u && u.erro) return { login: true, erro: u.erro };
  if (!u && loginExigido_()) return { login: true, erro: "Entre com seu login e PIN." };
  if (acao === "dados") return dadosApp_(u);
  if (acao === "hash") return { ok: true, hash: hashDados_() };
  var faz = p.fazenda ? chaveFazenda_(p.fazenda) : (fazendasDoUsuario_(u) || [lerFazendas_()[0].chave])[0];
  if (acao === "historico") {
    var h = historico_(p.pivo, Number(p.dias) || 30, p.fazenda ? faz : null);
    if (h.fazenda) exigirFazenda_(u, h.fazenda, h.fazenda);
    return { ok: true, historico: h };
  }
  if (acao === "rosa") { exigirFazenda_(u, faz, faz); return { ok: true, rosa: rosaVentosPeriodo_(String(p.de || ""), String(p.ate || ""), faz, String(p.hDe || ""), String(p.hAte || "")) }; }
  if (acao === "fis") {
    try { return { ok: true, fis: estatisticasIndice_(String(p.pivo || ""), String(p.indice || "ndvi"), String(p.fim || "")) }; }
    catch (eF) { log_("satélite FIS", "erro", String(p.pivo || "") + " / " + String(p.indice || "ndvi") + ": " + eF.message); throw eF; }
  }
  if (acao === "pdf") {
    // relatório do último dia calculado (ou de um dia pedido) em PDF, em base64, para o app baixar
    exigirFazenda_(u, faz, faz);
    var r = calcular_(p.dia ? dataIso_(p.dia, lerEstacao_().fuso) : null);
    var f = r.fazendas.filter(function (x) { return x.cfg.chave === faz; })[0] || r.fazendas[0];
    var pdf = relatorioPdf_(r, f);
    return { ok: true, nome: pdf.nome, url: pdf.arquivo.getUrl(), base64: Utilities.base64Encode(pdf.blob.getBytes()) };
  }
  if (acao === "usuarios") {
    exigirAdmin_(u);
    return { ok: true, usuarios: listarUsuarios_() };
  }
  throw new Error("Ação desconhecida: " + acao);
}

function doPost(e) {
  limparMemo_();
  var corpo;
  try {
    corpo = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json_({ ok: false, erro: "Pedido inválido (JSON)." });
  }
  var tipos = Object.keys(corpo).filter(function (k) { return k.indexOf("__") === 0; });
  if (tipos.length !== 1) return json_({ ok: false, erro: "Mande um tipo de gravação por pedido." });
  var tipo = tipos[0];
  if (tipo === "__login") {
    try {
      return json_(loginFaz_(corpo.__login || {}));
    } catch (err) {
      return json_({ ok: false, erro: err.message });
    }
  }
  var u = usuarioDaSessao_(corpo.s);
  if (u && u.erro) return json_({ ok: false, login: true, erro: u.erro });
  if (!u && loginExigido_()) return json_({ ok: false, login: true, erro: "Entre com seu login e PIN." });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(45000)) return json_({ ok: false, ocupado: true, erro: "Planilha ocupada. Tente de novo em instantes." });
  try {
    var d = corpo[tipo] || {};
    if (tipo === "__lancamento") return json_(gravarLancamento_(d, u));
    if (tipo === "__apagar") return json_(apagarLancamento_(d.id, u));
    if (tipo === "__recalcular") return json_(recalcularApp_());
    if (tipo === "__push") return json_(inscreverPush_(d.inscricao || {}, u));
    if (tipo === "__pushSair") return json_(sairPush_(String(d.endpoint || "")));
    if (tipo === "__previsao") {
      exigirAdmin_(u);
      var okPrev = atualizarPrevisao();
      var lg = ultimoLog_("previsão");
      return json_({ ok: true, atualizou: !!okPrev, log: lg, hash: hashDados_() });
    }
    if (tipo === "__previsaoDados") {
      // o app buscou o Open-Meteo no celular e manda as respostas; qualquer usuário logado pode (é só previsão)
      var chaveF = chaveFazenda_(String(d.fazenda || ""));
      if (!lerFazendas_().some(function (f) { return f.chave === chaveF; })) return json_({ ok: false, erro: "Fazenda não encontrada." });
      if (JSON.stringify(d).length > 2500000) return json_({ ok: false, erro: "Previsão grande demais." });
      if (!d.diario || typeof d.diario !== "object" || !d.diario.daily) return json_({ ok: false, erro: "Resposta diária do Open-Meteo inválida." });
      try { Motor.lerOpenMeteo(d.diario); } catch (eV) { return json_({ ok: false, erro: eV.message }); }
      var forn = {}; forn[chaveF] = { diario: d.diario, horas: d.horas && typeof d.horas === "object" && d.horas.hourly ? d.horas : null,
        ensemble: d.ensemble && typeof d.ensemble === "object" && (d.ensemble.hourly || d.ensemble.daily) ? d.ensemble : null,
        sazonal: d.sazonal && typeof d.sazonal === "object" && d.sazonal.daily ? d.sazonal : null };
      var okPD = atualizarPrevisao(forn);
      return json_({ ok: true, atualizou: !!okPD, log: ultimoLog_("previsão"), hash: hashDados_() });
    }
    if (tipo === "__boletim") {
      // boletim de previsão (PDF lido no celular); qualquer usuário logado pode (é só previsão)
      try { return json_(gravarBoletim_(d, u)); } catch (eB) { return json_({ ok: false, erro: eB.message }); }
    }
    if (tipo === "__pivo") {
      exigirAdmin_(u);
      return json_({ ok: true, cadastro: salvarPivo_(d.dados || {}, d.original || null), recalculo: recalcularApp_() });
    }
    if (tipo === "__reservatorio") {
      exigirAdmin_(u);
      if (d.apagar) return json_({ ok: true, cadastro: apagarReservatorio_(d.nome, d.fazenda), recalculo: recalcularApp_() });
      return json_({ ok: true, cadastro: salvarReservatorio_(d.dados || {}, d.original || null), recalculo: recalcularApp_() });
    }
    if (tipo === "__usuario") {
      exigirAdmin_(u);
      return json_(gravarUsuario_(d));
    }
    if (tipo === "__trocarPin") return json_(trocarPin_(u, d.atual, d.novo));
    if (tipo === "__irricontrol") {
      exigirAdmin_(u);
      var ri = importarIrricontrol(true);
      return json_({ ok: true, importacao: ri, resumo: lerResumo_(), hash: hashDados_() });
    }
    return json_({ ok: false, erro: "Tipo de gravação desconhecido: " + tipo });
  } catch (err) {
    return json_({ ok: false, erro: err.message });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------- dados para o app ------------------------------- */

function hojeLocal_() {
  return Motor.paraLocal(Date.now(), lerEstacao_().fuso).slice(0, 10);
}

/** Última leitura ao vivo com tudo que a estação mandou + tendência da pressão (3 h). */
/** As últimas `n` linhas de LEITURAS de uma fazenda (chave; sem chave = a primeira). */
function ultimasLeituras_(n, chave) {
  var primeira0 = lerFazendas_()[0].chave;
  var alvo0 = chave ? chaveFazenda_(chave) : primeira0;
  var memo = MEMO_.ultimasLeituras || (MEMO_.ultimasLeituras = {});
  if (memo[alvo0] && memo[alvo0].n >= n) return memo[alvo0].lista.slice(-n);
  var lista = ultimasLeiturasDaAba_(Math.max(n, 200), alvo0, primeira0);
  memo[alvo0] = { n: Math.max(n, 200), lista: lista };
  return lista.slice(-n);
}
function ultimasLeiturasDaAba_(n, alvo, primeira) {
  var aba = abaLeituras_();
  if (!aba || aba.getLastRow() < 2) return [];
  var total = aba.getLastRow() - 1;
  var saida = [];
  // lê em blocos de trás pra frente até juntar n linhas da fazenda
  for (var fim = total; fim >= 1 && saida.length < n; fim -= 400) {
    var ini = Math.max(1, fim - 399);
    var bloco = aba.getRange(ini + 1, 1, fim - ini + 1, N_COLS_LEITURAS).getValues().map(linhaParaLeitura_)
      .filter(function (l) { return fazendaDaLeitura_(l, primeira) === alvo; });
    saida = bloco.concat(saida);
    if (ini === 1) break;
  }
  return saida.slice(-n);
}

function ultimaLeitura_(chave) {
  var ls = ultimasLeituras_(40, chave);
  if (!ls.length) return null;
  var l = ls[ls.length - 1];
  // extras só existem na coleta ao vivo; se a última linha veio do histórico, usa os extras mais recentes
  var comExtras = ls.filter(function (x) { return x.extras && Object.keys(x.extras).length; }).pop();
  var r = { quando: l.quando, tempC: l.tempC, urPct: l.urPct, radWm2: l.radWm2, ventoMs: l.ventoMs, chuvaAcumDia: l.chuvaAcumDia,
    extras: comExtras ? comExtras.extras : {}, extrasQuando: comExtras ? comExtras.quando : null };
  // mínima e máxima do dia local da última leitura (para o mostrador de temperatura do app)
  var diaLocal = String(l.quando).slice(0, 10);
  var doDia = ls.filter(function (x) { return String(x.quando).slice(0, 10) === diaLocal && x.tempC !== null && x.tempC !== undefined; }).map(function (x) { return x.tempC; });
  if (doDia.length) { r.tminDia = Math.min.apply(null, doDia); r.tmaxDia = Math.max.apply(null, doDia); }
  var pAgora = r.extras["pressure.relative"];
  if (pAgora !== undefined) {
    var limite = Motor.somarMinutos(l.quando, -180);
    var antiga = ls.filter(function (x) { return x.extras && x.extras["pressure.relative"] !== undefined && x.quando <= limite; }).pop();
    if (antiga) r.pressaoTendencia3h = Math.round((pAgora - antiga.extras["pressure.relative"]) * 10) / 10;
  }
  return r;
}

/**
 * Rosa dos ventos das últimas 24 h: 16 setores de 22,5°, cada um com quantas leituras vieram daquela
 * direção, separadas por faixa de velocidade (km/h: < 3 calmaria, 3–10, 10–20, > 20), e a média.
 * Usa a direção gravada nos extras (coleta ao vivo); leituras sem direção não entram.
 */
function rosaVentos24h_(chave) {
  var ls = ultimasLeituras_(200, chave);
  if (!ls.length) return null;
  var fim = ls[ls.length - 1].quando;
  return rosaVentos_(ls, Motor.somarMinutos(fim, -1440), fim);
}

/** Rosa dos ventos de um período escolhido no app (datas AAAA-MM-DD, no máximo 120 dias). */
/**
 * Rosa dos ventos de um período; `hDe`/`hAte` (HH:MM) limitam a hora do dia, todo dia — "das 06:00 às 18:00"
 * pega só o dia; "das 18:00 às 06:00" pega a noite (vira a meia-noite).
 */
function rosaVentosPeriodo_(de, ate, chave, hDe, hAte) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) throw new Error("Datas no formato AAAA-MM-DD.");
  if (ate < de) throw new Error("A data final vem antes da inicial.");
  if (Motor.das(ate, de) > 120) throw new Error("Período de no máximo 120 dias.");
  var ini = de + "T00:00:00", fim = ate + "T23:59:59";
  var ls = lerLeituras_(ini, fim, chave);
  if (hDe || hAte) {
    if (!/^\d{2}:\d{2}$/.test(hDe || "") || !/^\d{2}:\d{2}$/.test(hAte || "")) throw new Error("Horas no formato HH:MM (as duas).");
    ls = ls.filter(function (l) {
      var h = String(l.quando).slice(11, 16);
      return hDe <= hAte ? h >= hDe && h <= hAte : h >= hDe || h <= hAte;
    });
  }
  var r = rosaVentos_(ls, ini, fim);
  if (hDe || hAte) { r.hDe = hDe; r.hAte = hAte; }
  return r;
}

function rosaVentos_(ls, ini, fim) {
  var setores = [];
  for (var i = 0; i < 16; i++) setores.push({ n: 0, faixas: [0, 0, 0, 0], soma: 0 });
  var total = 0, calmaria = 0;
  ls.forEach(function (l) {
    if (l.quando < ini || !l.extras || l.extras["wind.wind_direction"] === undefined) return;
    var kmh = (l.ventoMs || 0) * 3.6;
    total++;
    if (kmh < 3) { calmaria++; return; } // sem vento a direção não significa nada
    var s = Math.round((((l.extras["wind.wind_direction"] % 360) + 360) % 360) / 22.5) % 16;
    var f = kmh < 10 ? 1 : kmh < 20 ? 2 : 3;
    setores[s].n++; setores[s].faixas[f]++; setores[s].soma += kmh;
  });
  var maior = 0, idx = -1;
  setores.forEach(function (s, i) { s.mediaKmh = s.n ? Math.round(s.soma / s.n) : 0; delete s.soma; if (s.n > maior) { maior = s.n; idx = i; } });
  if (!total) return { de: ini, ate: fim, total: 0, calmaria: 0, setores: setores, predominante: -1 };
  return { de: ini, ate: fim, total: total, calmaria: calmaria, setores: setores, predominante: idx };
}

/** Umidade/temperatura do sensor de solo de um canal, da última leitura. */
function sensorSolo_(ult, canal) {
  if (!ult || !canal || !ult.extras) return null;
  var c = Math.round(canal);
  var um = ult.extras["soil_ch" + c + ".soilmoisture"];
  if (um === undefined) return null;
  var t = ult.extras["temp_ch" + c + ".temperature"];
  return { canal: c, umidadePct: um, tempC: t === undefined ? null : t, quando: ult.extrasQuando || ult.quando };
}

function dadosApp_(u) {
  var resumo = lerResumo_();
  var erroCalculo = "";
  if (!resumo) {
    try {
      calcular_(null);
      resumo = lerResumo_();
    } catch (e) {
      erroCalculo = e.message;
    }
  }
  var permitidas = fazendasDoUsuario_(u);
  var fazendas = lerFazendas_().filter(function (f) { return !permitidas || permitidas.indexOf(f.chave) >= 0; });
  if (!fazendas.length) fazendas = [lerFazendas_()[0]];
  var chaves = fazendas.map(function (f) { return f.chave; });
  var minha = function (chave) { return chaves.indexOf(chave) >= 0; };
  if (resumo) {
    resumo = JSON.parse(JSON.stringify(resumo));
    resumo.pivos = (resumo.pivos || []).filter(function (p) { return minha(p.chaveFazenda || chaves[0]); });
    resumo.reservatorios = (resumo.reservatorios || []).filter(function (b) { return minha(b.chaveFazenda); });
    resumo.fazendas = (resumo.fazendas || []).filter(function (f) { return minha(f.chave); });
    if (resumo.fazendas.length) resumo.clima = resumo.fazendas[0].clima;
  }
  var cadastro = cadastroPivos_();
  cadastro.pivos = cadastro.pivos.filter(function (p) { return minha(chaveFazenda_(p.fazenda || fazendas[0].nome)); });
  cadastro.reservatorios = cadastro.reservatorios.filter(function (r) { return minha(r.chaveFazenda); });
  var previsoes = lerPrevisoes_();
  var estacoes = {};
  fazendas.forEach(function (f) {
    var fc = comCoordenadas_(f);
    estacoes[f.chave] = { nome: f.nome, temEstacao: !!f.temEstacao, latitude: f.latitude, longitude: f.longitude,
      ultimaLeitura: ultimaLeitura_(f.chave), vento24h: rosaVentos24h_(f.chave), previsao: previsaoParaApp_(previsoes[f.chave] || null, fc),
      inmet: f.inmet ? { codigo: f.inmet, dias: lerClimaInmet_(f).slice(-8) } : null,
      // o app busca o Open-Meteo por aqui (do celular não dá "429") e manda com __previsaoDados
      previsaoUrls: fc.latitude !== null && fc.longitude !== null ? { diario: Motor.urlOpenMeteo(fc.latitude, fc.longitude, fc.fuso), diarioSimples: Motor.urlOpenMeteo(fc.latitude, fc.longitude, fc.fuso, 14, 7, []), horas: Motor.urlOpenMeteoHoras(fc.latitude, fc.longitude, fc.fuso), ensemble: Motor.urlOpenMeteoEnsemble(fc.latitude, fc.longitude, fc.fuso), sazonal: Motor.urlOpenMeteoSazonal(fc.latitude, fc.longitude, fc.fuso) } : null };
  });
  var f0 = estacoes[chaves[0]];
  return {
    ok: true,
    versao: VERSAO_SERVIDOR,
    hoje: hojeLocal_(),
    usuario: u ? usuarioPublico_(u) : null,
    exigido: loginExigido_(),
    fazendas: fazendas.map(function (f) { return { nome: f.nome, chave: f.chave, temEstacao: !!f.temEstacao }; }),
    estacoes: estacoes,
    copernicus: { instancia: configApp_("COPERNICUS INSTANCE ID").replace(/[^A-Za-z0-9_-]/g, ""), camada: configApp_("COPERNICUS CAMADA NDVI") || "VEGETATION_INDEX",
      camadas: { ndvi: configApp_("COPERNICUS CAMADA NDVI") || "VEGETATION_INDEX", ndmi: configApp_("COPERNICUS CAMADA NDMI") || "MOISTURE_INDEX",
        cir: configApp_("COPERNICUS CAMADA INFRAVERMELHO") || "COLOR_INFRARED", cor: configApp_("COPERNICUS CAMADA COR NATURAL") || "TRUE_COLOR" } },
    logPrevisao: ultimoLog_("previsão"),
    push: { publica: vapidPublica_() },
    resumo: resumo,
    previsao: f0.previsao,
    vento24h: f0.vento24h,
    erroCalculo: erroCalculo,
    ultimaLeitura: f0.ultimaLeitura,
    cadastro: cadastro,
    lancamentos: lancamentosApp_(30).filter(function (l) { return minha(l.chaveFazenda || chaves[0]); }),
    hash: hashDados_(),
  };
}

/**
 * Só o que o app mostra: dias de ontem em diante, 10 dias de "modelos", as últimas 8 rodadas da tendência,
 * as 50 horas a partir da hora atual, sem os 60 dias (ficam na aba PREVISAO 60 DIAS). Corta a resposta a
 * uma fração do tamanho, e tamanho é o que mais pesa no celular.
 */
function previsaoParaApp_(p, cfg) {
  if (!p) return null;
  var fuso = cfg.fuso;
  var agora = Motor.paraLocal(Date.now(), fuso);
  var ontem = Motor.somarDias(agora.slice(0, 10), -1);
  var horaCorte = agora.slice(0, 13) + ":00";
  var q = {};
  Object.keys(p).forEach(function (k) { if (k !== "longo" && k !== "dias" && k !== "horas") q[k] = p[k]; });
  var nModelos = 0;
  q.dias = (p.dias || []).filter(function (d) { return d.data >= ontem; }).map(function (d) {
    var e = {};
    Object.keys(d).forEach(function (k) { e[k] = d[k]; });
    if (e.modelos) { nModelos++; if (nModelos > 10) delete e.modelos; }
    if (e.tendencia && e.tendencia.pontos && e.tendencia.pontos.length > 8) {
      var t = {}; Object.keys(e.tendencia).forEach(function (k) { t[k] = e.tendencia[k]; });
      t.pontos = e.tendencia.pontos.slice(-8); e.tendencia = t;
    }
    return e;
  });
  q.horas = (p.horas || []).filter(function (h) { return h.quando >= horaCorte; }).slice(0, 50);
  // chuva útil: o app calcula com a chuva mínima da fazenda (abaixo dela a chuva fica na folha)
  q.chuvaMinimaMm = cfg.chuvaMinima;
  // "ontem, previsto × medido": a conferência diária do acerto, em linguagem simples
  try { q.ontem = conferenciaOntem_(cfg, ontem); } catch (e) { q.ontem = null; }
  // placar dos últimos 7 dias: o veredito de cada dia, da véspera contra o medido
  try { q.placarSemana = placarSemana_(cfg, ontem, 7); } catch (e2) { q.placarSemana = null; }
  return q;
}

/** Vereditos dos últimos `n` dias (até ontem) e a contagem. Dias sem previsão ou sem medição ficam de fora. */
function placarSemana_(cfg, ontem, n) {
  var dias = [], cont = { acertou: 0, parcial: 0, errou: 0, indefinida: 0 };
  for (var i = n - 1; i >= 0; i--) {
    var data = Motor.somarDias(ontem, -i);
    var c = conferenciaOntem_(cfg, data);
    if (!c) { dias.push({ data: data, veredito: null }); continue; }
    dias.push({ data: data, veredito: c.veredito, texto: c.texto, previstoMm: c.previstoMm, probPct: c.probPct, medidoMm: c.medidoMm, disseChuva: c.disseChuva, indefinida: c.indefinida });
    if (cont[c.veredito] !== undefined) cont[c.veredito]++;
  }
  return { dias: dias, acertou: cont.acertou, parcial: cont.parcial, errou: cont.errou, indefinida: cont.indefinida, conferidos: cont.acertou + cont.parcial + cont.errou + cont.indefinida };
}

/**
 * O que a previsão dizia ONTEM para ontem (rodada da véspera, aba PREVISAO HISTORICO) e o que a estação mediu
 * (aba CLIMA; sem ela, o INMET do município). `null` quando falta um dos dois lados.
 */
function linhasHistoricoFazenda_(cfg) {
  var memo = MEMO_.histPrev || (MEMO_.histPrev = {});
  if (memo[cfg.chave]) return memo[cfg.chave];
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PREVISAO_HIST);
  var iso = function (x) { return x instanceof Date ? Motor.paraLocal(x.getTime(), cfg.fuso).slice(0, 10) : String(x).slice(0, 10); };
  var n = function (x) { return x === "" || x === null || x === undefined ? null : Number(x); };
  var out = [];
  if (aba && aba.getLastRow() >= 2) {
    aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.PREVISAO_HIST.length).getValues().forEach(function (l) {
      if (!l[0] || chaveFazenda_(String(l[0])) !== cfg.chave) return;
      out.push({ emissao: iso(l[1]), alvo: iso(l[2]), previstoMm: n(l[3]), probPct: n(l[4]), probModelosPct: l.length > 12 ? n(l[12]) : null });
    });
  }
  memo[cfg.chave] = out;
  return out;
}
function conferenciaOntem_(cfg, ontem) {
  var melhor = null;   // a rodada mais recente ANTES do dia (a da véspera): é a previsão que valia
  linhasHistoricoFazenda_(cfg).forEach(function (l) {
    if (l.alvo !== ontem || l.emissao >= ontem) return;
    if (!melhor || l.emissao > melhor.emissao) melhor = l;
  });
  if (!melhor || melhor.previstoMm === null) return null;
  var medido = null, fonte = "";
  var clima = climaHistorico_(10, cfg.fuso, cfg.chave).filter(function (c) { return c.data === ontem; })[0];
  if (clima && clima.chuva !== null && clima.chuva !== undefined) { medido = clima.chuva; fonte = "estação"; }
  else {
    var inm = lerClimaInmet_(cfg).filter(function (d) { return d.data === ontem && d.horas >= 20; })[0];
    if (inm && inm.chuvaMm !== null) { medido = inm.chuvaMm; fonte = "INMET"; }
  }
  if (medido === null) return null;
  return Object.assign({ data: ontem, emissao: melhor.emissao, fonte: fonte }, Motor.vereditoPrevisao(melhor.previstoMm, melhor.probPct, medido));
}

/** Muda quando há cálculo novo, leitura nova ou lançamento novo: o app só baixa tudo se mudou. */
function hashDados_() {
  var r = lerResumo_();
  var ss = SpreadsheetApp.getActive();
  var n = function (nome) { var a = ss.getSheetByName(nome); return a ? a.getLastRow() : 0; };
  var prev = lerPrevisao_();
  return [r ? r.calculadoEm : "", n(ABA.IRRIGACOES), n(ABA.UMIDADE), n(ABA.PIVOS), n(ABA.LEITURAS), prev ? prev.atualizadoEm : "", n(ABA.NIVEIS), n(ABA.RESERVATORIOS)].join("|");
}

function recalcularApp_() {
  try {
    calcular_(null);
    return { ok: true, resumo: lerResumo_(), hash: hashDados_() };
  } catch (e) {
    return { ok: true, resumo: lerResumo_(), aviso: "Gravado, mas o recálculo falhou: " + e.message, hash: hashDados_() };
  }
}

function historico_(nome, dias, chave) {
  var alvo = String(nome || "").toLowerCase();
  var faz = chave ? chaveFazenda_(chave) : "";
  var bal = SpreadsheetApp.getActive().getSheetByName(ABA.BALANCO);
  if (!bal || bal.getLastRow() < 2) return { pivo: nome, linhas: [] };
  var cab = bal.getRange(1, 1, 1, bal.getLastColumn()).getValues()[0];
  var col = function (h) { return cab.indexOf(h); };
  var fuso = lerEstacao_().fuso;
  var linhas = bal.getRange(2, 1, bal.getLastRow() - 1, cab.length).getValues()
    .filter(function (l) { return String(l[col("Pivô")]).toLowerCase() === alvo && (!faz || col("Fazenda") < 0 || chaveFazenda_(l[col("Fazenda")]) === faz); })
    .map(function (l) {
      var n = function (h) { var x = Motor.numero(l[col(h)]); return x === null ? null : Math.round(x * 100) / 100; };
      return {
        data: dataIso_(l[col("Data")], fuso), deficit: n("Déficit (mm)"), afd: n("AFD (mm)"), chuva: n("Chuva"),
        irrigacao: n("Irrigação"), et0: n("ET0"), etc: n("ETc"), estadio: String(l[col("Estádio")]),
        decisao: String(l[col("Decisão")]), medicao: l[col("Medição")] === "SIM",
        das: n("DAS"), kc: n("Kc"), cad: n("CAD (mm)"), raiz: n("Raiz (cm)"), f: n("f"),
        alertas: String(l[col("Alertas")] || "").split(" | ").filter(function (a) { return a; }),
      };
    });
  var p = lerPivos_(lerEstacao_()).filter(function (x) { return x.nome.toLowerCase() === alvo && (!faz || x.chaveFazenda === faz); })[0];
  if (p) faz = p.chaveFazenda;
  var eq = p && p.equipamento;
  var areaHa = eq ? (Math.PI * eq.raioM * eq.raioM * (eq.anguloGraus / 360)) / 10000 : null;
  return { pivo: nome, laminaMinimaMm: p ? p.laminaMinimaMm : null, areaHa: areaHa, eficienciaPct: eq ? eq.eficienciaPct : null,
    cultura: p ? Motor.CULTURAS[p.cultura] && Motor.CULTURAS[p.cultura].nome : null, plantio: p ? p.plantio : null,
    fazenda: p ? p.fazenda : null, tipo: p ? p.tipo : null, semBalanco: p ? !!p.semBalanco : false,
    linhas: linhas.slice(-dias), clima: climaHistorico_(dias, fuso, faz) };
}

/** Série diária da estação (aba CLIMA) para o gráfico do Histórico. */
function climaHistorico_(dias, fuso, chave) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CLIMA);
  if (!aba || aba.getLastRow() < 2) return [];
  var cab = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0];
  var col = function (h) { return cab.indexOf(h); };
  var faz = chave ? chaveFazenda_(chave) : lerFazendas_()[0].chave;
  return aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues()
    .filter(function (l) { return col("Fazenda") < 0 || !l[col("Fazenda")] || chaveFazenda_(l[col("Fazenda")]) === faz; })
    .slice(-dias).map(function (l) {
      var n = function (h) { var x = Motor.numero(l[col(h)]); return x === null ? null : Math.round(x * 10) / 10; };
      return { data: dataIso_(l[col("Data")], fuso), tmax: n("Tmax"), tmin: n("Tmin"), ur: n("UR"), chuva: n("Chuva (mm)"), et0: n("ET0 PM (mm)"), vento: n("Vento"), rad: n("Radiação (MJ/m²)"),
        horasSol: col("Horas de sol") < 0 ? null : n("Horas de sol"), fotoperiodo: col("Fotoperíodo (h)") < 0 ? null : n("Fotoperíodo (h)") };
    });
}

function cadastroPivos_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PIVOS);
  var fuso = lerEstacao_().fuso;
  var pivos = [];
  if (aba && aba.getLastRow() >= 2) {
    var vals = aba.getRange(1, 1, aba.getLastRow(), aba.getLastColumn()).getValues();
    pivos = vals.slice(1).filter(function (l) { return String(l[0]).trim() !== ""; }).map(function (l) {
      var o = {};
      COLUNAS_PIVOS.forEach(function (c) {
        var i = colunaPorCabecalho_(vals[0], c[1]);
        var x = i < 0 ? "" : l[i];
        o[c[0]] = x instanceof Date ? dataIso_(x, fuso) : x === undefined ? "" : x;
      });
      return o;
    });
  }
  var fazendas = lerFazendas_();
  pivos.forEach(function (p) { if (!p.fazenda) p.fazenda = fazendas[0].nome; if (!p.tipo) p.tipo = "pivô"; });
  return { colunas: COLUNAS_PIVOS, pivos: pivos, culturas: catalogoCulturas_(), fazendas: fazendas.map(function (f) { return { nome: f.nome, chave: f.chave, temEstacao: !!f.temEstacao }; }),
    reservatorios: lerReservatorios_().map(function (r) { return { nome: r.nome, fazenda: r.fazenda, chaveFazenda: r.chaveFazenda, volumeUtilM3: r.volumeUtilM3, bombaM3h: r.bombaM3h, horasBombaDia: r.horasBombaDia, reservaMinM3: r.reservaMinM3 }; }) };
}

/** Catálogo de culturas para o app: nome, ciclo, curva de Kc (sem palhada), sugestões e fonte. */
function catalogoCulturas_() {
  return Object.keys(Motor.CULTURAS).map(function (k) {
    var c = Motor.CULTURAS[k];
    return {
      chave: k, nome: c.nome, cicloDias: c.cicloDias, emergenciaDias: c.emergenciaDias || 0,
      estadios: c.estadios.map(function (e) { return { nome: e.nome, ateFracao: e.ateFracao }; }),
      curvaKc: Motor.curvaKc(c, false), sugestao: c.sugestao || null, fonte: c.fonte || "",
    };
  });
}

/* --------------------------------- lançamentos --------------------------------- */

/** Garante as colunas "Por" e "ID" (achadas pelo cabeçalho) e devolve os índices (1-based). */
function garantirColunaId_(nome) {
  var aba = SpreadsheetApp.getActive().getSheetByName(nome);
  var ultCol = Math.max(1, aba.getLastColumn());
  var cab = aba.getRange(1, 1, 1, ultCol).getValues()[0].map(String);
  ["Por", "ID", "Fazenda"].forEach(function (h) {
    if (cab.indexOf(h) < 0) {
      cab.push(h);
      aba.getRange(1, cab.length).setValue(h);
    }
  });
  return { aba: aba, cab: cab, por: cab.indexOf("Por") + 1, id: cab.indexOf("ID") + 1, fazenda: cab.indexOf("Fazenda") + 1 };
}

function novoId_() {
  return "P" + Utilities.getUuid().replace(/-/g, "").slice(0, 10);
}

/** Linhas de um tipo com id; linhas lançadas à mão na planilha ganham id aqui. */
function linhasLancamento_(nome) {
  var g = garantirColunaId_(nome);
  var n = g.aba.getLastRow();
  if (n < 2) return { g: g, linhas: [] };
  var vals = g.aba.getRange(2, 1, n - 1, g.cab.length).getValues();
  var semId = false;
  vals.forEach(function (l) {
    if (String(l[0]) !== "" && String(l[1]).trim() !== "" && !String(l[g.id - 1]).trim()) {
      l[g.id - 1] = novoId_();
      semId = true;
    }
  });
  if (semId) g.aba.getRange(2, g.id, vals.length, 1).setValues(vals.map(function (l) { return [l[g.id - 1]]; }));
  return { g: g, linhas: vals };
}

function lancamentosApp_(limite) {
  var fuso = lerEstacao_().fuso;
  var ler = function (nome, tipo, nValores) {
    var r = linhasLancamento_(nome);
    return r.linhas.filter(function (l) { return String(l[0]) !== "" && String(l[1]).trim() !== ""; }).map(function (l) {
      var v = function (x) { return x === "" || x === null ? "" : x instanceof Date ? dataIso_(x, fuso) : x; };
      var cf = r.g.cab.indexOf("Fazenda");
      return {
        id: String(l[r.g.id - 1]), tipo: tipo, data: dataIso_(l[0], fuso), pivo: String(l[1]),
        valores: l.slice(2, 2 + nValores).map(v), por: String(l[r.g.por - 1] || ""), fazenda: cf >= 0 && l[cf] ? chaveFazenda_(l[cf]) : "",
      };
    });
  };
  var areas = lerPivos_(lerEstacao_());
  var reservatorios = lerReservatorios_();
  var todos = ler(ABA.IRRIGACOES, "irrigacao", 2).concat(ler(ABA.UMIDADE, "umidade", 4)).concat(ler(ABA.NIVEIS, "nivel", 2));
  todos.forEach(function (l) {
    var lista = l.tipo === "nivel" ? reservatorios : areas;
    var a = lista.filter(function (x) { return x.nome.toLowerCase() === String(l.pivo).trim().toLowerCase() && (!l.fazenda || x.chaveFazenda === l.fazenda); })[0];
    l.chaveFazenda = a ? a.chaveFazenda : (l.fazenda || "");
    l.fazenda = a ? a.fazenda : "";
  });
  todos.sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : a.id < b.id ? 1 : -1; });
  return todos.slice(0, limite || 30);
}

function numeroEntre_(v, nome, min, max) {
  var n = Motor.numero(v);
  if (n === null || n < min || n > max) throw new Error(nome + " deve ser um número entre " + min + " e " + max + ".");
  return n;
}

/**
 * Grava (ou regrava, pelo id) uma irrigação ou medição de umidade e recalcula.
 * Reenviar o mesmo id não duplica — é o que permite a fila sem internet no celular.
 */
function gravarLancamento_(d, u) {
  var id = String(d.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  if (!id) throw new Error("Lançamento sem id.");
  var tipo = d.tipo === "umidade" ? "umidade" : d.tipo === "irrigacao" ? "irrigacao" : d.tipo === "nivel" ? "nivel" : null;
  if (!tipo) throw new Error("Tipo de lançamento desconhecido.");
  if (tipo === "nivel") return gravarNivel_(d, id, u);
  var alvo = String(d.pivo || "").trim().toLowerCase();
  var fazPedida = d.fazenda ? chaveFazenda_(d.fazenda) : "";
  var candidatas = lerPivos_(lerEstacao_()).filter(function (x) { return x.nome.toLowerCase() === alvo && (!fazPedida || x.chaveFazenda === fazPedida); });
  if (candidatas.length > 1) throw new Error("Há mais de uma área chamada \"" + d.pivo + "\": informe a fazenda.");
  var p = candidatas[0];
  if (!p) throw new Error("Pivô \"" + d.pivo + "\" não está na aba PIVOS.");
  exigirFazenda_(u, p.chaveFazenda, p.fazenda);
  if (p.semBalanco && tipo === "irrigacao") throw new Error(p.nome + " é um talhão sem balanço: não recebe irrigação.");
  var data = dataIso_(d.data, lerEstacao_().fuso);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) throw new Error("Data inválida: " + d.data);
  if (data > hojeLocal_()) throw new Error("A data não pode ser no futuro.");
  var por = u ? u.nome : String(d.por || "");

  var valores;
  if (tipo === "irrigacao") {
    var mm = d.mm, obs = String(d.obs || "");
    if ((mm === "" || mm == null) && d.percentimetro !== "" && d.percentimetro != null) {
      // lançado pelo percentímetro: a lâmina líquida sai do equipamento cadastrado
      if (!p.equipamento) throw new Error("Para lançar pelo percentímetro, cadastre o equipamento do " + p.nome + ".");
      var pct = numeroEntre_(d.percentimetro, "O percentímetro", p.equipamento.percentimetroMinPct, 100);
      var lam = Motor.laminaDoPercentimetro(p.equipamento, pct);
      mm = Math.round(lam.liquidaMm * 10) / 10;
      obs = ("percentímetro " + Math.round(pct) + "% (" + (Math.round(lam.brutaMm * 10) / 10) + " mm brutos)" + (obs ? " · " + obs : "")).slice(0, 200);
    }
    valores = [numeroEntre_(mm, "A lâmina", 0.1, 100), T_(obs)];
  } else {
    var opc = function (v, nome, min, max) { return v === "" || v == null ? "" : numeroEntre_(v, nome, min, max); };
    valores = [numeroEntre_(d.umidadeRaiz, "A umidade na raiz", 0, 100), opc(d.umidadeProfunda, "A umidade profunda", 0, 100),
      opc(d.tensao, "A tensão", -1500, 0), T_(d.fonte)];
  }

  // um id só pode existir em um dos tipos: se mudou de tipo, sai do outro
  apagarPorId_(tipo === "irrigacao" ? ABA.UMIDADE : ABA.IRRIGACOES, id);
  apagarPorId_(ABA.NIVEIS, id);
  var r = linhasLancamento_(tipo === "irrigacao" ? ABA.IRRIGACOES : ABA.UMIDADE);
  var linha = [data, p.nome].concat(valores);
  while (linha.length < r.g.cab.length) linha.push("");
  linha[r.g.por - 1] = T_(por);
  linha[r.g.id - 1] = id;
  if (r.g.fazenda > 0) linha[r.g.fazenda - 1] = p.fazenda;
  var idx = -1;
  r.linhas.forEach(function (l, i) { if (String(l[r.g.id - 1]) === id) idx = i; });
  var nLinha = idx >= 0 ? idx + 2 : r.g.aba.getLastRow() + 1;
  r.g.aba.getRange(nLinha, 1, 1, linha.length).setValues([linha]);
  log_("app", idx >= 0 ? "regravado" : "lançado", tipo + " " + p.nome + " " + data + " por " + (por || "?"));
  var res = recalcularApp_();
  res.id = id;
  return res;
}

/** Nível do reservatório (% do volume útil) lançado pelo operador; vale no fim do dia. */
function gravarNivel_(d, id, u) {
  var fazPedida = d.fazenda ? chaveFazenda_(d.fazenda) : "";
  var candidatos = reservatorioPorNome_(d.pivo || d.reservatorio, fazPedida);
  if (candidatos.length > 1) throw new Error("Há mais de um reservatório chamado \"" + (d.pivo || d.reservatorio) + "\": informe a fazenda.");
  var r = candidatos[0];
  if (!r) throw new Error("Reservatório \"" + (d.pivo || d.reservatorio) + "\" não está na aba RESERVATORIOS.");
  exigirFazenda_(u, r.chaveFazenda, r.fazenda);
  var data = dataIso_(d.data, lerEstacao_().fuso);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) throw new Error("Data inválida: " + d.data);
  if (data > hojeLocal_()) throw new Error("A data não pode ser no futuro.");
  var por = u ? u.nome : String(d.por || "");
  var valores = [numeroEntre_(d.nivel, "O nível", 0, 100), T_(d.obs || "")];
  apagarPorId_(ABA.IRRIGACOES, id); apagarPorId_(ABA.UMIDADE, id);
  var g = linhasLancamento_(ABA.NIVEIS);
  var linha = [data, r.nome].concat(valores);
  while (linha.length < g.g.cab.length) linha.push("");
  linha[g.g.por - 1] = T_(por);
  linha[g.g.id - 1] = id;
  if (g.g.fazenda > 0) linha[g.g.fazenda - 1] = r.fazenda;
  var idx = -1;
  g.linhas.forEach(function (l, i) { if (String(l[g.g.id - 1]) === id) idx = i; });
  var nLinha = idx >= 0 ? idx + 2 : g.g.aba.getLastRow() + 1;
  g.g.aba.getRange(nLinha, 1, 1, linha.length).setValues([linha]);
  log_("app", idx >= 0 ? "regravado" : "lançado", "nível " + r.nome + " " + data + " " + valores[0] + "% por " + (por || "?"));
  var res = recalcularApp_();
  res.id = id;
  return res;
}

function apagarPorId_(nome, id) {
  var r = linhasLancamento_(nome);
  for (var i = r.linhas.length - 1; i >= 0; i--) {
    if (String(r.linhas[i][r.g.id - 1]) === id) {
      r.g.aba.deleteRows(i + 2, 1);
      return true;
    }
  }
  return false;
}

function apagarLancamento_(id, u) {
  id = String(id || "");
  var achou = apagarPorId_(ABA.IRRIGACOES, id) || apagarPorId_(ABA.UMIDADE, id) || apagarPorId_(ABA.NIVEIS, id);
  if (!achou) return { ok: true, jaApagado: true, hash: hashDados_() };   // apagar de novo não é erro
  log_("app", "apagado", id + " por " + (u ? u.nome : "?"));
  return recalcularApp_();
}

/** Texto do usuário nunca vira fórmula na planilha. */
function T_(v) {
  var s = String(v == null ? "" : v).slice(0, 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/* ------------------------------------ pivôs ------------------------------------ */

/** Cria ou atualiza um pivô (pelo nome original). Valida o cadastro inteiro antes de gravar. */
function salvarPivo_(dados, nomeOriginal) {
  garantirColunasPivos_();
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PIVOS);
  var cab = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0];
  var nome = String(dados.nome || "").trim();
  if (!nome) throw new Error("Dê um nome ao pivô.");
  var colFaz = cab.indexOf("Fazenda");
  var fazendas = lerFazendas_();
  var fazNome = dados.fazenda ? (fazendaPorChave_(dados.fazenda) || {}).nome : null;
  if (dados.fazenda && !fazNome) throw new Error("Fazenda \"" + dados.fazenda + "\" não está na aba FAZENDAS.");
  var chaveLinha = function (l) { return chaveFazenda_(colFaz >= 0 && l[colFaz] ? l[colFaz] : fazendas[0].nome) + "|" + String(l[0]).trim().toLowerCase(); };
  var linhasAtuais = aba.getLastRow() >= 2 ? aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues() : [];
  var chaves = linhasAtuais.map(chaveLinha);
  var fazOriginal = dados.fazendaOriginal ? chaveFazenda_(dados.fazendaOriginal) : chaveFazenda_(fazNome || fazendas[0].nome);
  var idxOriginal = nomeOriginal ? chaves.indexOf(fazOriginal + "|" + String(nomeOriginal).trim().toLowerCase()) : -1;
  if (nomeOriginal && idxOriginal < 0) idxOriginal = linhasAtuais.map(function (l) { return String(l[0]).trim().toLowerCase(); }).indexOf(String(nomeOriginal).trim().toLowerCase());
  var idxNome = chaves.indexOf(chaveFazenda_(fazNome || fazendas[0].nome) + "|" + nome.toLowerCase());
  if (idxNome >= 0 && idxNome !== idxOriginal) throw new Error("Já existe uma área chamada " + nome + " nessa fazenda.");
  var linha = idxOriginal >= 0 ? idxOriginal + 2 : aba.getLastRow() + 1;
  var antiga = linha <= aba.getLastRow() ? aba.getRange(linha, 1, 1, cab.length).getValues()[0] : cab.map(function () { return ""; });
  var nova = cab.map(function (h, i) {
    var c = COLUNAS_PIVOS.filter(function (x) { return x[1] === h; })[0];
    if (!c || !(c[0] in dados)) return antiga[i];
    var v = dados[c[0]];
    if (c[0] === "ativo" || c[0] === "palhada") return v === true || String(v).toUpperCase() === "SIM" ? "SIM" : "NÃO";
    if (c[0] === "nome" || c[0] === "cultura" || c[0] === "plantio" || c[0] === "inicioBalanco") return T_(String(v == null ? "" : v).trim());
    if (c[0] === "fazenda") return T_(fazNome || "");
    if (c[0] === "tipo") return /^t/i.test(chaveCultura_(String(v || ""))) ? "talhão" : "pivô";
    if (c[0] === "fonte" || c[0] === "textura") return T_(String(v == null ? "" : v).trim());
    if (c[0] === "contorno") return T_(contornoLido_(typeof v === "string" ? v : JSON.stringify(v)) ? (typeof v === "string" ? v : JSON.stringify(v)) : "");
    var n = Motor.numero(v);
    return n === null ? "" : n;
  });
  // datas como texto AAAA-MM-DD (formatar antes de escrever, senão o Sheets converte)
  [cab.indexOf("Plantio") + 1, cab.indexOf("Início do balanço") + 1].forEach(function (c) {
    if (c > 0) aba.getRange(linha, c).setNumberFormat("@");
  });
  aba.getRange(linha, 1, 1, cab.length).setValues([nova]);
  try {
    cadastroValidado_();
  } catch (e) {
    aba.getRange(linha, 1, 1, cab.length).setValues([antiga]);
    if (idxOriginal < 0) aba.deleteRows(linha, 1);
    throw e;
  }
  log_("app", "pivô salvo", nome);
  return cadastroPivos_();
}

/* ---------------------------------- reservatórios ---------------------------------- */

function abaReservatorios_() {
  var ss = SpreadsheetApp.getActive();
  var aba = criarAbaSeFaltar_(ss, ABA.RESERVATORIOS, COLUNAS_RESERVATORIOS.map(function (c) { return c[1]; }));
  var cab = aba.getLastColumn() ? aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(String) : [];
  COLUNAS_RESERVATORIOS.forEach(function (c) {
    if (colunaPorCabecalho_(cab, c[1]) < 0) { aba.getRange(1, cab.length + 1).setValue(c[1]).setFontWeight("bold"); cab.push(c[1]); }
  });
  return { aba: aba, cab: cab };
}

/** Cria ou atualiza um piscinão (pelo nome original dentro da fazenda). */
function salvarReservatorio_(dados, nomeOriginal) {
  var r = abaReservatorios_();
  var nome = String(dados.nome || "").trim();
  if (!nome) throw new Error("Dê um nome ao piscinão.");
  var fazendas = lerFazendas_();
  var faz = dados.fazenda ? fazendaPorChave_(dados.fazenda) : fazendas[0];
  if (!faz) throw new Error("Fazenda \"" + dados.fazenda + "\" não está na aba FAZENDAS.");
  var volume = numeroEntre_(dados.volumeUtilM3, "O volume útil", 1, 1e9);
  var bomba = dados.bombaM3h === "" || dados.bombaM3h == null ? 0 : numeroEntre_(dados.bombaM3h, "A vazão da bomba", 0, 1e6);
  var horas = dados.horasBombaDia === "" || dados.horasBombaDia == null ? 0 : numeroEntre_(dados.horasBombaDia, "As horas de bomba por dia", 0, 24);
  var reserva = dados.reservaMinM3 === "" || dados.reservaMinM3 == null ? 0 : numeroEntre_(dados.reservaMinM3, "A reserva mínima", 0, volume);
  var n = r.aba.getLastRow();
  var linhas = n >= 2 ? r.aba.getRange(2, 1, n - 1, r.cab.length).getValues() : [];
  var cNome = r.cab.indexOf("Reservatório"), cFaz = r.cab.indexOf("Fazenda");
  var chave = function (l) { return chaveFazenda_(cFaz >= 0 && l[cFaz] ? l[cFaz] : fazendas[0].nome) + "|" + chaveCultura_(l[cNome]); };
  var chaves = linhas.map(chave);
  var fazOrig = dados.fazendaOriginal ? chaveFazenda_(dados.fazendaOriginal) : faz.chave;
  var idxOrig = nomeOriginal ? chaves.indexOf(fazOrig + "|" + chaveCultura_(nomeOriginal)) : -1;
  var idxNome = chaves.indexOf(faz.chave + "|" + chaveCultura_(nome));
  if (idxNome >= 0 && idxNome !== idxOrig) throw new Error("Já existe um piscinão chamado " + nome + " nessa fazenda.");
  var valores = { fazenda: faz.nome, nome: T_(nome), volumeUtilM3: volume, bombaM3h: bomba, horasBombaDia: horas, reservaMinM3: reserva, obs: T_(String(dados.obs || "")) };
  var linha = r.cab.map(function (h) {
    var c = COLUNAS_RESERVATORIOS.filter(function (x) { return x[1] === h; })[0];
    return c ? valores[c[0]] : "";
  });
  var nLinha = idxOrig >= 0 ? idxOrig + 2 : n + 1;
  r.aba.getRange(nLinha, 1, 1, linha.length).setValues([linha]);
  // pivôs que apontavam para o nome antigo seguem o novo
  if (idxOrig >= 0 && nomeOriginal && chaveCultura_(nomeOriginal) !== chaveCultura_(nome)) renomearFonte_(fazOrig, nomeOriginal, nome);
  log_("app", "piscinão salvo", nome);
  return cadastroPivos_();
}

function renomearFonte_(chaveFazenda, de, para) {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.PIVOS);
  if (!aba || aba.getLastRow() < 2) return;
  var cab = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(String);
  var cF = cab.indexOf("Fonte de água (vazio = direto)"), cZ = cab.indexOf("Fazenda");
  if (cF < 0) return;
  var fazendas = lerFazendas_();
  var vals = aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues();
  vals.forEach(function (l, i) {
    var fz = chaveFazenda_(cZ >= 0 && l[cZ] ? l[cZ] : fazendas[0].nome);
    if (fz === chaveFazenda && chaveCultura_(l[cF]) === chaveCultura_(de)) aba.getRange(i + 2, cF + 1).setValue(para);
  });
}

/** Apaga um piscinão que nenhum pivô usa. */
function apagarReservatorio_(nome, fazenda) {
  var r = abaReservatorios_();
  var faz = fazenda ? fazendaPorChave_(fazenda) : lerFazendas_()[0];
  var alvo = reservatorioPorNome_(nome, faz ? faz.chave : "")[0];
  if (!alvo) throw new Error("Piscinão \"" + nome + "\" não encontrado.");
  var usam = lerPivos_(lerEstacao_()).filter(function (p) { return p.chaveFazenda === alvo.chaveFazenda && chaveCultura_(p.fonte) === alvo.chave; });
  if (usam.length) throw new Error("Tire o piscinão dos pivôs " + usam.map(function (p) { return p.nome; }).join(", ") + " antes de apagar.");
  var n = r.aba.getLastRow();
  var linhas = r.aba.getRange(2, 1, n - 1, r.cab.length).getValues();
  var cNome = r.cab.indexOf("Reservatório"), cFaz = r.cab.indexOf("Fazenda");
  var fazendas = lerFazendas_();
  for (var i = linhas.length - 1; i >= 0; i--) {
    var fz = chaveFazenda_(cFaz >= 0 && linhas[i][cFaz] ? linhas[i][cFaz] : fazendas[0].nome);
    if (fz === alvo.chaveFazenda && chaveCultura_(linhas[i][cNome]) === alvo.chave) r.aba.deleteRows(i + 2, 1);
  }
  log_("app", "piscinão apagado", alvo.nome);
  return cadastroPivos_();
}

/* ----------------------------------- Web Push ----------------------------------- */
/*
 * Notificação direto no app (celular), com o app fechado: a planilha é o "servidor de push".
 * Cada aparelho se inscreve no app (aba PUSH guarda o endpoint); às 18h a planilha manda um push
 * vazio assinado com VAPID (chave ES256 gerada aqui, nas propriedades do script); o service worker
 * do app acorda, busca `?acao=alerta&endpoint=…` e mostra o aviso do dia.
 */
function bytesDe_(arr) { var u = new Uint8Array(arr.length); for (var i = 0; i < arr.length; i++) u[i] = arr[i] & 255; return u; }
function hmacSha256_(chave, dados) { return bytesDe_(Utilities.computeHmacSha256Signature(Array.from(dados), Array.from(chave))); }
function sha256_(dados) { return bytesDe_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Array.from(dados))); }

/** Chave privada VAPID (32 bytes), criada uma vez e guardada fora da planilha. */
function vapidPrivada_() {
  var p = PropertiesService.getScriptProperties();
  var t = p.getProperty("VAPID_PRIVADA");
  if (!t) {
    var semente = sha256_(Motor.utf8(Utilities.getUuid() + Utilities.getUuid() + Date.now() + Math.random()));
    t = Motor.base64url(Motor.chavePrivadaDe(semente));
    p.setProperty("VAPID_PRIVADA", t);
  }
  return Motor.deBase64url(t);
}
function vapidPublica_() {
  try { return Motor.base64url(Motor.chavePublica(vapidPrivada_())); } catch (e) { return ""; }
}

function abaPush_() { return criarAbaSeFaltar_(SpreadsheetApp.getActive(), ABA.PUSH, CABECALHOS.PUSH); }
function linhasPush_() {
  var aba = abaPush_();
  if (aba.getLastRow() < 2) return [];
  return aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.PUSH.length).getValues().map(function (l, i) {
    return { linha: i + 2, endpoint: String(l[0]), p256dh: String(l[1]), auth: String(l[2]), login: String(l[3]), criadoEm: String(l[4]), ultimoEnvio: String(l[5]), falhas: Number(l[6]) || 0 };
  });
}

/** Guarda (ou atualiza) a inscrição de um aparelho. */
function inscreverPush_(ins, u) {
  var endpoint = String(ins.endpoint || "");
  if (!/^https:\/\/[^\s]{10,}$/.test(endpoint)) throw new Error("Inscrição de push inválida.");
  var keys = ins.keys || {};
  var aba = abaPush_();
  var atual = linhasPush_().filter(function (l) { return l.endpoint === endpoint; })[0];
  var agora = Motor.paraLocal(Date.now(), lerEstacao_().fuso);
  var linha = [endpoint, String(keys.p256dh || ""), String(keys.auth || ""), u ? u.login : "", atual ? atual.criadoEm : agora, atual ? atual.ultimoEnvio : "", 0];
  aba.getRange(atual ? atual.linha : aba.getLastRow() + 1, 1, 1, linha.length).setValues([linha]);
  log_("push", "inscrito", (u ? u.login : "?") + " · " + endpoint.slice(0, 60) + "…");
  return { ok: true, inscrito: true };
}
function sairPush_(endpoint) {
  var aba = abaPush_();
  linhasPush_().filter(function (l) { return l.endpoint === endpoint; }).reverse().forEach(function (l) { aba.deleteRows(l.linha, 1); });
  return { ok: true, inscrito: false };
}

/** O que o service worker mostra: resumo do último cálculo para as fazendas do usuário daquele aparelho. */
function alertaPush_(endpoint) {
  var ins = linhasPush_().filter(function (l) { return l.endpoint === endpoint; })[0];
  if (!ins) return { ok: false, erro: "Aparelho não inscrito." };
  var u = ins.login ? usuarios_().filter(function (x) { return x.login === ins.login; })[0] : null;
  var permitidas = fazendasDoUsuario_(u);
  var r = lerResumo_();
  if (!r) return { ok: true, titulo: "💧 Manejo de irrigação", corpo: "Abra o app para ver o manejo de hoje.", url: APP_URL };
  var pivos = (r.pivos || []).filter(function (p) { return !permitidas || permitidas.indexOf(p.chaveFazenda) >= 0; });
  var irrigar = pivos.filter(function (p) { return p.decisao === "IRRIGAR"; });
  var res = (r.reservatorios || []).filter(function (b) { return (!permitidas || permitidas.indexOf(b.chaveFazenda) >= 0) && b.semaforo === "ruim"; });
  var varias = lerFazendas_().length > 1;
  var dia = String(r.dia).split("-").reverse().slice(0, 2).join("/");
  var linhas = irrigar.map(function (p) { return (varias ? p.fazenda + ": " : "") + p.nome + (p.rec ? " " + Math.round(p.rec.percentimetroPct) + "%" : "") + " (" + Math.round(p.deficit) + " mm)"; });
  res.forEach(function (b) { linhas.push("🏞 " + b.nome + ": " + (b.alertas && b.alertas[0] ? b.alertas[0] : "água no limite")); });
  var atencao = pivos.filter(function (p) { return p.decisao !== "IRRIGAR" && p.laminaMinimaMm > 0 && p.deficit / p.laminaMinimaMm >= 0.7; }).length;
  var titulo = irrigar.length ? "🚿 Irrigar " + (irrigar.length === 1 ? "1 pivô" : irrigar.length + " pivôs") + " · " + dia
    : res.length ? "🏞 Piscinão no limite · " + dia : "✅ Nenhum pivô pra irrigar · " + dia;
  if (!irrigar.length && !res.length) linhas.push(atencao ? atencao + " em atenção (déficit chegando na lâmina mínima)." : "Balanço em dia. Toque pra ver os detalhes.");
  return { ok: true, titulo: titulo, corpo: linhas.join("\n"), url: APP_URL, tag: "manejo-" + r.dia };
}

/** Manda o push (sem conteúdo, assinado) para cada aparelho inscrito. Endpoint morto (404/410) é apagado. */
function enviarPush_(dia) {
  var lista = linhasPush_();
  if (!lista.length) return;
  var priv;
  try { priv = vapidPrivada_(); } catch (e) { log_("push", "erro", "chave VAPID: " + e.message, dia); return; }
  var emails = lerEstacao_().emails, assunto = emails.length ? "mailto:" + emails[0] : "mailto:fazenda@exemplo.com";
  var aba = abaPush_(), ok = 0, erros = [], mortos = [];
  lista.forEach(function (ins) {
    try {
      var cab = Motor.cabecalhoVapid(ins.endpoint, assunto, priv, hmacSha256_, sha256_, Date.now());
      var resp = UrlFetchApp.fetch(ins.endpoint, { method: "post", headers: { Authorization: cab.Authorization, TTL: "86400", Urgency: "high", "Content-Length": "0" }, payload: "", muteHttpExceptions: true });
      var code = resp.getResponseCode();
      if (code === 201 || code === 200 || code === 202) { ok++; aba.getRange(ins.linha, 6, 1, 2).setValues([[Motor.paraLocal(Date.now(), lerEstacao_().fuso), 0]]); }
      else if (code === 404 || code === 410) mortos.push(ins);
      else { erros.push("HTTP " + code + " " + String(resp.getContentText()).slice(0, 80)); aba.getRange(ins.linha, 7).setValue(ins.falhas + 1); }
    } catch (e) { erros.push(e.message); }
  });
  mortos.reverse().forEach(function (ins) { aba.deleteRows(ins.linha, 1); });
  log_("push", erros.length ? (ok ? "parcial" : "erro") : "enviado", ok + " aparelho(s)" + (mortos.length ? ", " + mortos.length + " removido(s)" : "") + (erros.length ? " | " + erros.join(" | ") : ""), dia);
}

/* ----------------------------------- Telegram ----------------------------------- */

function telegramToken_() { return PropertiesService.getScriptProperties().getProperty("TELEGRAM_BOT_TOKEN") || ""; }

/** Chamada à API do Bot. Nunca escreve o token em log. */
function telegramApi_(metodo, payload) {
  var token = telegramToken_();
  if (!token) throw new Error("Bot do Telegram não configurado (menu 💧 Manejo → 📲 Telegram: configurar bot).");
  var resp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/" + metodo, {
    method: "post", contentType: "application/json", payload: JSON.stringify(payload || {}), muteHttpExceptions: true,
  });
  var corpo;
  try { corpo = JSON.parse(resp.getContentText()); } catch (e) { corpo = {}; }
  if (resp.getResponseCode() !== 200 || !corpo.ok) throw new Error("Telegram " + metodo + ": " + (corpo.description || ("HTTP " + resp.getResponseCode())));
  return corpo.result;
}

/** Manda o texto (com *negrito*) para cada chat. Se o Markdown falhar, manda sem formatação. */
function telegramEnviar_(chats, texto) {
  var erros = [], ok = false;
  chats.forEach(function (chat) {
    try {
      telegramApi_("sendMessage", { chat_id: chat, text: texto, parse_mode: "Markdown", disable_web_page_preview: true });
      ok = true;
    } catch (e1) {
      try {
        telegramApi_("sendMessage", { chat_id: chat, text: texto.replace(/\*/g, ""), disable_web_page_preview: true });
        ok = true;
      } catch (e2) { erros.push(chat + ": " + e2.message); }
    }
  });
  return { ok: ok, erros: erros };
}

/** Só para os testes: o texto do alerta do dia (primeira fazenda). */
function montarAlertaTeste_(dia) {
  var r = calcular_(dia), f = r.fazendas[0];
  return Motor.montarAlerta(r.dia, f.itens, f.reservatorios || [], "", APP_URL);
}

function menuTelegramToken() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt("Telegram — token do bot", "Cole o token que o @BotFather deu (formato 123456789:AAAA...).\n(deixe em branco para manter o atual)", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var t = limparChave_(r.getResponseText());
  if (t) {
    if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(t)) { aviso_("Isso não parece um token do BotFather (formato 123456789:AAAA...). Nada foi gravado."); return; }
    PropertiesService.getScriptProperties().setProperty("TELEGRAM_BOT_TOKEN", t);
  }
  try {
    var me = telegramApi_("getMe", {});
    aviso_("Bot configurado: @" + me.username + ".\n\nAgora: 1) no Telegram, abra o bot e mande qualquer mensagem (ou coloque o bot num grupo e mande uma mensagem lá); 2) menu 📲 Telegram: descobrir chat ID; 3) cole o chat ID na coluna \"Telegram (chat ID)\" da aba FAZENDAS.");
  } catch (e) { aviso_("Token guardado, mas o Telegram não respondeu: " + e.message); }
}

/** Lista os chats que já falaram com o bot (getUpdates), para copiar o chat ID. */
function menuTelegramChats() {
  try {
    var ups = telegramApi_("getUpdates", { limit: 100 });
    var vistos = {}, linhas = [];
    ups.forEach(function (u) {
      var m = u.message || u.channel_post || u.my_chat_member && { chat: u.my_chat_member.chat };
      if (!m || !m.chat || vistos[m.chat.id]) return;
      vistos[m.chat.id] = true;
      linhas.push(String(m.chat.id) + "  →  " + (m.chat.title || ((m.chat.first_name || "") + " " + (m.chat.last_name || "")).trim() || m.chat.username || m.chat.type));
    });
    aviso_(linhas.length ? "Chats que falaram com o bot (ID → nome):\n\n" + linhas.join("\n") + "\n\nCopie o ID para a coluna \"Telegram (chat ID)\" da aba FAZENDAS (vários: separe por vírgula). Grupo tem ID negativo."
      : "Nenhuma conversa ainda. No Telegram, abra o bot e mande \"oi\" (ou mande uma mensagem no grupo onde ele está) e tente de novo.");
  } catch (e) { aviso_("Não consegui listar: " + e.message); }
}

function menuTelegramTeste() {
  var fazendas = lerFazendas_(), res = [];
  fazendas.forEach(function (f) {
    if (!f.telegram.length) { res.push(f.nome + ": sem chat ID na aba FAZENDAS"); return; }
    var r = telegramEnviar_(f.telegram, "✅ Teste do manejo de irrigação — " + f.nome + ". Os alertas chegam aqui todo dia depois das 18h.");
    res.push(f.nome + ": " + (r.erros.length ? r.erros.join(" | ") : "enviado para " + f.telegram.join(", ")));
  });
  aviso_(res.join("\n"));
}

/* ------------------------------ login (PIN) e usuários ------------------------------ */

function abaUsuarios_() {
  var ss = SpreadsheetApp.getActive();
  var aba = ss.getSheetByName(ABA.USUARIOS) || ss.insertSheet(ABA.USUARIOS);
  if (aba.getLastRow() === 0) {
    aba.getRange(1, 1, 1, COLS_USUARIOS.length).setValues([COLS_USUARIOS]).setFontWeight("bold");
    aba.setFrozenRows(1);
  } else {
    var cab = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toUpperCase(); });
    COLS_USUARIOS.forEach(function (h) { if (cab.indexOf(h) < 0) { aba.getRange(1, cab.length + 1).setValue(h).setFontWeight("bold"); cab.push(h); } });
  }
  return aba;
}

/** Fazendas que o usuário vê: null = todas (coluna FAZENDAS vazia, ou sem login exigido). */
function fazendasDoUsuario_(u) {
  if (!u || !u.fazendas || !u.fazendas.length) return null;
  return u.fazendas;
}
function podeVerFazenda_(u, chave) {
  var fs = fazendasDoUsuario_(u);
  return !fs || fs.indexOf(chaveFazenda_(chave)) >= 0;
}
function exigirFazenda_(u, chave, oque) {
  if (!podeVerFazenda_(u, chave)) throw new Error("Você não tem acesso à fazenda " + oque + ".");
}

function abaConfigApp_() {
  var ss = SpreadsheetApp.getActive();
  var aba = ss.getSheetByName(ABA.CONFIG_APP) || ss.insertSheet(ABA.CONFIG_APP);
  if (aba.getLastRow() === 0) {
    aba.getRange(1, 1, 2, 3).setValues([
      ["CONFIG", "VALOR", "OBSERVAÇÃO"],
      ["EXIGIR LOGIN", "SIM", "SIM = o app só mostra e grava com login e PIN (aba USUÁRIOS APP)."],
    ]);
    aba.getRange(1, 1, 1, 3).setFontWeight("bold");
  }
  // chaves novas entram no fim (planilha de versão anterior)
  var atuais = aba.getLastRow() >= 2 ? aba.getRange(2, 1, aba.getLastRow() - 1, 1).getValues().map(function (l) { return String(l[0]).trim().toUpperCase(); }) : [];
  CONFIG_APP_PADRAO.forEach(function (c) { if (atuais.indexOf(c[0]) < 0) aba.appendRow(c); });
  return aba;
}

/** Chaves opcionais da CONFIG APP (criadas vazias no Instalar). */
var CONFIG_APP_PADRAO = [
  ["COPERNICUS INSTANCE ID", "", "NDVI Sentinel-2 (10 m) no mapa do app: Instance ID de uma configuração do Sentinel Hub no dataspace.copernicus.eu (conta gratuita). Vazio = só o NDVI MODIS da NASA."],
  ["COPERNICUS CAMADA NDVI", "VEGETATION_INDEX", "Nome (ID) da camada NDVI dentro dessa configuração."],
  ["COPERNICUS CAMADA NDMI", "MOISTURE_INDEX", "ID da camada de umidade da vegetação (NDMI)."],
  ["COPERNICUS CAMADA INFRAVERMELHO", "COLOR_INFRARED", "ID da camada infravermelho colorido (vegetação em vermelho)."],
  ["COPERNICUS CAMADA COR NATURAL", "TRUE_COLOR", "ID da camada de cor natural."],
  ["SINAL VENTO OESTE %", "40", "Sinais da estação: a partir de quantos % do dia com vento de oeste (SW a NW) o dia conta como \"vento de oeste\"."],
  ["SINAL QUEDA PRESSAO HPA", "2", "Sinais da estação: queda mínima da pressão em 24 h (hPa) para contar como \"pressão caindo\"."],
  ["PASTA IRRICONTROL", "", "Link (ou ID) da pasta do Drive onde ficam os Excel da Irricontrol, se ela estiver em outra conta ou tiver outro nome. Vazio = a pasta chamada IRRICONTROL que tiver arquivos .xlsx (senão, a que fica ao lado desta planilha)."],
  ["SINAL VENTO NORTE %", "40", "Sinais da estação: a partir de quantos % do dia com vento do norte (NNW a NNE) o dia conta como \"vento norte\" (sinal de seca)."],
];

/** Valor de uma chave da CONFIG APP (texto, "" se não existe). */
function configApp_(chave) {
  if (!MEMO_.configApp) {
    var mapa = {};
    var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CONFIG_APP);
    if (aba && aba.getLastRow() >= 2) {
      aba.getRange(2, 1, aba.getLastRow() - 1, 2).getValues().forEach(function (l) {
        var k = String(l[0]).trim().toUpperCase();
        if (k && !(k in mapa)) mapa[k] = String(l[1] == null ? "" : l[1]).trim();
      });
    }
    MEMO_.configApp = mapa;
  }
  return MEMO_.configApp[chave] || "";
}

function loginExigido_() {
  var aba = SpreadsheetApp.getActive().getSheetByName(ABA.CONFIG_APP);
  if (!aba || aba.getLastRow() < 2) return true;
  var vals = aba.getRange(2, 1, aba.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < vals.length; i++) if (String(vals[i][0]).trim().toUpperCase() === "EXIGIR LOGIN") return String(vals[i][1]).trim().toUpperCase() !== "NÃO";
  return true;
}

function segredo_(nome) {
  var p = PropertiesService.getScriptProperties();
  var s = p.getProperty(nome);
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    p.setProperty(nome, s);
  }
  return s;
}

function hashPin_(login, pin) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, segredo_("SAL_PIN") + ":" + login + ":" + pin, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(bytes);
}

function assinar_(texto) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(texto, segredo_("SEGREDO_SESSAO")));
}

function cab_(aba) {
  return aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toUpperCase(); });
}

/** Usuários como objetos, com a linha (para regravar). */
function usuarios_() {
  var aba = abaUsuarios_();
  var cab = cab_(aba);
  var c = function (h) { return cab.indexOf(h); };
  if (aba.getLastRow() < 2) return [];
  return aba.getRange(2, 1, aba.getLastRow() - 1, cab.length).getValues().map(function (l, i) {
    return {
      linha: i + 2, nome: String(l[c("NOME")]).trim(), login: String(l[c("LOGIN")]).trim().toLowerCase(),
      perfil: String(l[c("PERFIL")]).trim().toUpperCase() === "ADMIN" ? "ADMIN" : "OPERADOR",
      pinNovo: String(l[c("PIN NOVO")]).trim(), pin: String(l[c("PIN")]).trim(),
      ativo: String(l[c("ATIVO")]).trim().toUpperCase() !== "NÃO", versao: Number(l[c("VERSÃO")]) || 1,
      fazendas: c("FAZENDAS") < 0 ? [] : String(l[c("FAZENDAS")] || "").split(/[,;]+/).map(function (f) { return chaveFazenda_(f); }).filter(function (f) { return f; }),
    };
  }).filter(function (x) { return x.login; });
}

function gravarCampoUsuario_(linha, campos) {
  var aba = abaUsuarios_();
  var cab = cab_(aba);
  Object.keys(campos).forEach(function (h) {
    var col = cab.indexOf(h);
    if (col >= 0) aba.getRange(linha, col + 1).setValue(campos[h]);
  });
}

function usuarioPublico_(u) {
  return { nome: u.nome, login: u.login, perfil: u.perfil, fazendas: u.fazendas || [] };
}

function pinValido_(pin) {
  return /^\d{4,6}$/.test(String(pin || ""));
}

function loginFaz_(d) {
  var login = String(d.login || "").trim().toLowerCase();
  var pin = String(d.pin || "").trim();
  var props = PropertiesService.getScriptProperties();
  var chave = "TENTATIVAS_" + login;
  var t = JSON.parse(props.getProperty(chave) || '{"n":0,"ate":0}');
  if (t.ate > Date.now()) return { ok: false, erro: "Muitas tentativas. Espere " + Math.ceil((t.ate - Date.now()) / 60000) + " min." };
  var u = usuarios_().filter(function (x) { return x.login === login; })[0];
  var certo = false;
  if (u && u.ativo) {
    if (u.pinNovo && pin === u.pinNovo && pinValido_(pin)) {
      gravarCampoUsuario_(u.linha, { "PIN": hashPin_(login, pin), "PIN NOVO": "" });   // o PIN some da planilha
      certo = true;
    } else if (u.pin && hashPin_(login, pin) === u.pin) {
      certo = true;
    }
  }
  if (!certo) {
    t.n += 1;
    if (t.n >= LOGIN_TENTATIVAS) t = { n: 0, ate: Date.now() + LOGIN_BLOQUEIO_MIN * 60000 };
    props.setProperty(chave, JSON.stringify(t));
    return { ok: false, erro: "Login ou PIN errado." };
  }
  props.deleteProperty(chave);
  gravarCampoUsuario_(u.linha, { "ÚLTIMO ACESSO": Motor.paraLocal(Date.now(), lerEstacao_().fuso).replace("T", " ") });
  return { ok: true, token: criarSessao_(u), usuario: usuarioPublico_(u), exigido: loginExigido_() };
}

function criarSessao_(u) {
  var corpo = [u.login, u.versao, Date.now() + SESSAO_DIAS * 86400000].join("|");
  return Utilities.base64EncodeWebSafe(corpo) + "." + assinar_(corpo);
}

/** null = sem sessão; {erro} = sessão inválida/vencida; senão o usuário. */
function usuarioDaSessao_(token) {
  if (!token) return null;
  var partes = String(token).split(".");
  if (partes.length !== 2) return { erro: "Sessão inválida. Entre de novo." };
  var corpo;
  try {
    corpo = Utilities.newBlob(Utilities.base64DecodeWebSafe(partes[0])).getDataAsString();
  } catch (e) {
    return { erro: "Sessão inválida. Entre de novo." };
  }
  if (assinar_(corpo) !== partes[1]) return { erro: "Sessão inválida. Entre de novo." };
  var c = corpo.split("|");
  if (Number(c[2]) < Date.now()) return { erro: "Sessão vencida. Entre de novo." };
  var u = usuarios_().filter(function (x) { return x.login === c[0]; })[0];
  if (!u || !u.ativo || String(u.versao) !== c[1]) return { erro: "Seu acesso mudou. Entre de novo." };
  return u;
}

function exigirAdmin_(u) {
  if (!u || u.perfil !== "ADMIN") {
    if (!u && !loginExigido_()) return;   // sem login exigido, quem não entrou age como antes
    throw new Error("Só o administrador pode fazer isso.");
  }
}

function listarUsuarios_() {
  return usuarios_().map(function (x) {
    return { nome: x.nome, login: x.login, perfil: x.perfil, ativo: x.ativo, temPin: !!(x.pin || x.pinNovo), fazendas: x.fazendas || [] };
  });
}

/** {salvar:{nome, login, perfil, ativo, pin?}} ou {excluir: login}. Sempre sobra 1 admin ativo. */
function gravarUsuario_(d) {
  var lista = usuarios_();
  if (d.excluir) {
    var alvo = String(d.excluir).toLowerCase();
    var x = lista.filter(function (y) { return y.login === alvo; })[0];
    if (!x) return { ok: true, usuarios: listarUsuarios_() };
    var admins = lista.filter(function (y) { return y.perfil === "ADMIN" && y.ativo && y.login !== alvo; });
    if (x.perfil === "ADMIN" && !admins.length) throw new Error("Precisa sobrar pelo menos um administrador ativo.");
    abaUsuarios_().deleteRows(x.linha, 1);
    return { ok: true, usuarios: listarUsuarios_() };
  }
  var s = d.salvar || {};
  var login = String(s.login || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!/^[a-z0-9._-]{2,30}$/.test(login)) throw new Error("Login: de 2 a 30 letras, números, ponto ou traço.");
  if (!String(s.nome || "").trim()) throw new Error("Informe o nome.");
  if (s.pin && !pinValido_(s.pin)) throw new Error("O PIN tem de ter de 4 a 6 números.");
  var perfil = String(s.perfil).toUpperCase() === "ADMIN" ? "ADMIN" : "OPERADOR";
  var ativo = s.ativo === false || String(s.ativo).toUpperCase() === "NÃO" ? "NÃO" : "SIM";
  var atual = lista.filter(function (y) { return y.login === login; })[0];
  if (atual && (perfil !== "ADMIN" || ativo === "NÃO") && atual.perfil === "ADMIN") {
    var outros = lista.filter(function (y) { return y.perfil === "ADMIN" && y.ativo && y.login !== login; });
    if (!outros.length) throw new Error("Precisa sobrar pelo menos um administrador ativo.");
  }
  var aba = abaUsuarios_();
  var linha = atual ? atual.linha : aba.getLastRow() + 1;
  var versao = atual ? atual.versao + (s.pin || ativo === "NÃO" || perfil !== atual.perfil ? 1 : 0) : 1;
  var campos = { "NOME": T_(String(s.nome).trim()), "LOGIN": login, "PERFIL": perfil, "ATIVO": ativo, "VERSÃO": versao };
  if ("fazendas" in s) {
    var lista = Array.isArray(s.fazendas) ? s.fazendas : String(s.fazendas || "").split(/[,;]+/);
    var validas = lerFazendas_().filter(function (f) { return lista.map(chaveFazenda_).indexOf(f.chave) >= 0; }).map(function (f) { return f.nome; });
    campos["FAZENDAS"] = T_(validas.join(", "));
  }
  if (s.pin) {
    campos["PIN"] = hashPin_(login, String(s.pin));
    campos["PIN NOVO"] = "";
  }
  if (!atual) aba.getRange(linha, 1).setValue(login);   // reserva a linha
  gravarCampoUsuario_(linha, campos);
  return { ok: true, usuarios: listarUsuarios_() };
}

function trocarPin_(u, atual, novo) {
  if (!u) throw new Error("Entre primeiro.");
  if (hashPin_(u.login, String(atual || "")) !== u.pin) throw new Error("PIN atual errado.");
  if (!pinValido_(novo)) throw new Error("O PIN novo tem de ter de 4 a 6 números.");
  var versao = u.versao + 1;
  gravarCampoUsuario_(u.linha, { "PIN": hashPin_(u.login, String(novo)), "VERSÃO": versao });
  u.versao = versao;
  return { ok: true, token: criarSessao_(u) };
}

/** Menu: cria (ou redefine) o administrador sem precisar mexer na aba USUÁRIOS APP. */
function menuCriarAdmin() {
  var ui = SpreadsheetApp.getUi();
  var pergunta = function (t) {
    var r = ui.prompt("Administrador do app", t, ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) throw new Error("Cancelado.");
    return r.getResponseText().trim();
  };
  var nome = pergunta("Nome (ex.: Fabiana)");
  var login = pergunta("Login (sem espaços, ex.: fabiana)");
  var pin = pergunta("PIN de 4 a 6 números");
  gravarUsuario_({ salvar: { nome: nome, login: login, perfil: "ADMIN", ativo: "SIM", pin: pin } });
  aviso_("Administrador " + login + " criado. Entre no app com esse login e PIN.");
}
