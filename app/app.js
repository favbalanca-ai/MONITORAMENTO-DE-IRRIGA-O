/* Manejo de Irrigação — app estático (sem backend), mesmo modelo do Planejamento.
   A planilha é a fonte da verdade: o app puxa dela (doGet) e envia lançamentos (doPost).
   O que precisa aparecer em outros aparelhos sobe para a planilha; aqui fica só cache e fila. */
'use strict';

const APP_VERSION = '2026.10.16-51';   // mostrado no rodapé; ajuda a confirmar se a atualização chegou
const SYNC_KEY = 'irrigacao_sync_url';     // endereço /exec do Apps Script (nunca no GitHub)
const SESS_KEY = 'irrigacao_sessao';       // {token, usuario}
const DADOS_KEY = 'irrigacao_dados';       // última leitura da planilha (abre rápido e sem internet)
const FILA_KEY = 'irrigacao_fila';         // lançamentos/exclusões esperando internet
const LOG_KEY = 'irrigacao_log';           // últimas conversas com a planilha
const HIST_KEY = 'irrigacao_hist_pref';    // pivô e período escolhidos no Histórico
const FAZ_KEY = 'irrigacao_fazenda';       // fazenda escolhida no app (quando o usuário vê mais de uma)

/* ================= utilidades ================= */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function ler(k, padrao) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? padrao : v; } catch (e) { return padrao; } }
function grava(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
/** Número brasileiro (1.234,5) sem depender do Intl. */
function br(x, casas) {
  if (x === null || x === undefined || x === '' || isNaN(x)) return '–';
  const p = Math.abs(Number(x)).toFixed(casas).split('.');
  const s = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (p[1] ? ',' + p[1] : '');
  return (Number(x) < 0 && Number(Number(x).toFixed(casas)) !== 0 ? '-' : '') + s;
}
/** "2,5" e "2.5" = 2,5; vazio = null. */
function numBR(v) { const t = String(v == null ? '' : v).trim().replace(',', '.'); if (t === '') return null; const n = Number(t); return isFinite(n) ? n : NaN; }
const dataBr = (iso) => (iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '');
const dataBrAno = (iso) => (iso ? dataBr(iso) + '/' + iso.slice(0, 4) : '');
function horas(h) { const t = Math.round(h * 60); return Math.floor(t / 60) + 'h' + String(t % 60).padStart(2, '0'); }
function hojeIso() {
  if (DADOS && DADOS.hoje) return DADOS.hoje;
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function novoId() { return 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
let toastTimer;
function toast(msg, erro) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, erro ? 6000 : 3000);
}

/* ================= sessão (login com PIN) ================= */
function sessao() { return ler(SESS_KEY, null); }
function sessToken() { const s = sessao(); return (s && s.token) || ''; }
function sessUsuario() { const s = sessao(); return (s && s.usuario) || null; }
function ehAdmin() { const u = sessUsuario(); return !!(u && u.perfil === 'ADMIN') || (!!DADOS && DADOS.exigido === false && !u); }

/* ================= conversa com a planilha ================= */
let DADOS = ler(DADOS_KEY, null);
let ocupado = false;
let estado = { st: '', msg: '' };
function syncUrl() { return ler(SYNC_KEY, '') || ''; }

function logAdd(ok, oque, det) {
  const l = ler(LOG_KEY, []);
  l.unshift({ t: new Date().toLocaleString('pt-BR'), ok, oque, det: String(det || '').slice(0, 300) });
  grava(LOG_KEY, l.slice(0, 80));
}

function setStatus(st, msg) {
  estado = { st, msg: msg || '' };
  const el = $('#sync-status'); if (!el) return;
  el.className = 'sync-status ' + st;
  const n = fila().length;
  el.querySelector('.sync-status-txt').textContent =
    st === 'busy' ? 'Sincronizando…' : st === 'err' ? (msg || 'Erro') : st === 'ok' ? (n ? n + ' na fila' : 'Sincronizado') : (syncUrl() ? 'Sem conexão' : 'Configurar');
  barraFila();
}

async function chamar(metodo, params, corpo) {
  const url = syncUrl();
  if (!url) throw new Error('Configure o endereço da planilha em ⚙️ Ajustes.');
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    let r;
    if (metodo === 'GET') {
      const qs = new URLSearchParams(Object.assign({}, params, { s: sessToken(), t: Date.now() })).toString();
      r = await fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + qs, { method: 'GET', cache: 'no-store', redirect: 'follow', signal: ctrl.signal });
    } else {
      r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ s: sessToken() }, corpo)), redirect: 'follow', signal: ctrl.signal });
    }
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('A planilha respondeu algo inesperado. Confira o endereço em Ajustes.'); }
    if (j && j.login) { precisaEntrar(j.erro); }
    return j;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('A planilha demorou demais para responder.');
    if (navigator.onLine === false) throw new Error('Sem internet.');
    if (e instanceof TypeError) throw new Error('Não consegui falar com a planilha. No Apps Script, confira em Implantar → Gerenciar implantações: "Quem pode acessar" = Qualquer pessoa e Versão = Nova versão. Teste abrindo o endereço /exec?acao=hash no navegador.');
    throw e;
  } finally { clearTimeout(timer); }
}

function precisaEntrar(msg) {
  const atual = (location.hash || '').replace('#/', '');
  if (atual !== 'login') { grava(SESS_KEY, null); toast(msg || 'Entre com seu login e PIN.'); location.hash = '#/login'; }
}

/** Puxa tudo da planilha. Sem `forcar`, primeiro pergunta só o "hash" e só baixa se mudou. */
async function puxar(forcar) {
  if (!syncUrl() || ocupado) return false;
  ocupado = true; setStatus('busy');
  try {
    if (!forcar && DADOS && DADOS.hash) {
      const h = await chamar('GET', { acao: 'hash' });
      if (h && h.ok && h.hash === DADOS.hash) { ocupado = false; setStatus('ok'); return true; }
    }
    const d = await chamar('GET', { acao: 'dados' });
    if (!d || d.login) { ocupado = false; setStatus('err', 'Entrar'); return false; }
    if (!d.ok) throw new Error(d.erro || 'erro da planilha');
    DADOS = d; grava(DADOS_KEY, d);
    if (d.usuario) { const s = sessao(); if (s) { s.usuario = d.usuario; grava(SESS_KEY, s); } }
    avisarSePrecisa();
    logAdd(true, 'Puxar planilha', d.resumo ? 'dia ' + d.resumo.dia : (d.erroCalculo || 'sem cálculo'));
    ocupado = false; setStatus('ok');
    if (!editando()) route({ manterRolagem: true });
    setTimeout(previsaoAutomatica, 1500);   // previsão velha? o celular busca o Open-Meteo e manda pra planilha
    return true;
  } catch (e) {
    ocupado = false; setStatus('err', navigator.onLine === false ? 'Sem internet' : 'Erro');
    logAdd(false, 'Puxar planilha', e.message);
    if (forcar) toast(e.message, true);
    return false;
  }
}

/* ================= fila (lançamentos feitos sem internet) ================= */
function fila() { return ler(FILA_KEY, []); }
function salvaFila(f) { grava(FILA_KEY, f); barraFila(); }
function barraFila() {
  const f = fila(), b = $('#fila-bar'); if (!b) return;
  const comErro = f.filter((x) => x.erro).length;
  b.hidden = !f.length;
  b.textContent = f.length ? (comErro ? `⚠️ ${comErro} lançamento(s) recusado(s) pela planilha — veja em Lançar.` : `⏳ ${f.length} lançamento(s) esperando internet para subir para a planilha.`) : '';
}

let enviando = false;
async function enviarFila() {
  if (enviando || !syncUrl() || !fila().some((x) => !x.erro)) return;
  enviando = true; let enviou = false, falhou = false;
  try {
    for (const item of fila()) {
      if (item.erro) continue;
      let r;
      try {
        r = await chamar('POST', null, item.op === 'apagar' ? { __apagar: { id: item.id } } : { __lancamento: item.d });
      } catch (e) { logAdd(false, 'Enviar ' + item.op, e.message); falhou = true; break; }   // sem internet: tenta depois
      if (r && r.ok) {
        salvaFila(fila().filter((x) => x.id !== item.id || x.op !== item.op)); enviou = true;
        logAdd(true, item.op === 'apagar' ? 'Apagar lançamento' : 'Lançar ' + item.d.tipo, item.op === 'apagar' ? item.id : item.d.pivo + ' ' + item.d.data);
        if (r.resumo && DADOS) { DADOS.resumo = r.resumo; DADOS.hash = ''; grava(DADOS_KEY, DADOS); }
        if (r.aviso) toast(r.aviso, true);
      } else if (r && (r.ocupado || r.login)) { break; }                      // ocupada ou sem login: tenta depois
      else {
        const f = fila(); const i = f.findIndex((x) => x.id === item.id && x.op === item.op);
        if (i >= 0) { f[i].erro = (r && r.erro) || 'recusado'; salvaFila(f); }
        logAdd(false, 'Lançar', (r && r.erro) || 'recusado');
        toast('A planilha recusou: ' + ((r && r.erro) || ''), true);
      }
    }
  } finally { enviando = false; }
  if (enviou) await puxar(true);
  else setStatus(falhou ? 'err' : estado.st, falhou ? (navigator.onLine === false ? 'Sem internet' : 'Sem conexão') : estado.msg);
}

/* ================= navegação ================= */
const V = {};
const TITULOS = { hoje: 'Hoje', lancar: 'Lançar', clima: 'Clima', historico: 'Histórico', mapa: 'Mapa', pivos: 'Pivôs', piscinao: 'Piscinão', sync: 'Ajustes', login: 'Entrar', conta: 'Minha conta', usuarios: 'Usuários' };
function editando() { const a = document.activeElement; return !!a && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && !!a.value; }

function route(opts) {
  opts = opts || {};
  const [view, arg] = (location.hash || '#/hoje').replace('#/', '').split('/');
  let v = V[view] ? view : 'hoje';
  if (v !== 'login' && v !== 'sync' && syncUrl() && DADOS && DADOS.exigido !== false && !sessToken()) v = 'login';
  document.body.dataset.view = v;
  $('#page-title').textContent = TITULOS[v] || '';
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === v || (v === 'usuarios' || v === 'conta') && a.dataset.view === 'sync' || v === 'piscinao' && a.dataset.view === 'pivos'));
  const u = sessUsuario(); const chip = $('#user-chip');
  chip.hidden = !u; if (u) chip.textContent = '👤 ' + u.nome;
  const y = window.scrollY;
  barraFazendas();
  $('#content').innerHTML = V[v](arg);
  if (V[v + '_depois']) V[v + '_depois'](arg);
  window.scrollTo(0, opts.manterRolagem ? y : 0);
  setStatus(estado.st || (syncUrl() ? '' : ''), estado.msg);
}
window.addEventListener('hashchange', () => route());
// Teclado do celular: a barra de baixo é fixa e "sobe" junto com o teclado, tampando o campo. Enquanto um
// campo de texto está em edição, a barra fica escondida (classe no body); volta ao sair do campo.
document.addEventListener('focusin', (ev) => { const t = ev.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !/^(checkbox|radio|button|submit|range)$/.test(t.type || '')) document.body.classList.add('teclado'); });
document.addEventListener('focusout', () => { setTimeout(() => { const a = document.activeElement; if (!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { document.body.classList.remove('teclado'); reancorarBarra(); } }, 150); });
// Safari do iPhone: depois que o teclado ou o seletor de data fecha, elementos fixos (a barra de baixo) ficam
// deslocados no meio da tela até a página rolar. Um empurrão de 1 px no scroll faz o navegador reposicionar.
function reancorarBarra() {
  try {
    const y = window.scrollY;
    window.scrollTo(0, y + 1); window.scrollTo(0, y);
    const sb = document.querySelector('.sidebar'); if (sb) { sb.style.transform = 'translateZ(0) translateY(0.01px)'; setTimeout(() => { sb.style.transform = ''; }, 50); }
  } catch (e) {}
}
if (window.visualViewport) {
  let tecladoAberto = false;
  const vv = window.visualViewport;
  const checa = () => {
    // teclado aberto = a área visível ficou bem menor que a janela
    const aberto = window.innerHeight - vv.height > 120;
    if (aberto !== tecladoAberto) {
      tecladoAberto = aberto;
      document.body.classList.toggle('teclado', aberto);
      if (!aberto) setTimeout(reancorarBarra, 60);
    }
  };
  vv.addEventListener('resize', checa);
  vv.addEventListener('scroll', checa);
}
window.addEventListener('orientationchange', () => setTimeout(reancorarBarra, 300));

function semDados() {
  if (!syncUrl()) return '<div class="card vazio"><p>Para começar, cole o endereço da planilha em <b>⚙️ Ajustes</b>.</p><p class="muted">Na planilha: menu 💧 Manejo → 📱 Endereço para o app.</p><a class="btn btn-primary" style="margin-top:12px" href="#/sync">Abrir Ajustes</a></div>';
  return '<div class="card vazio">Carregando os dados da planilha…</div>';
}


/* ================= fazendas (o app mostra uma por vez) ================= */
function fazendas() { return (DADOS && DADOS.fazendas) || []; }
function fazendaAtual() {
  const fs = fazendas(); if (!fs.length) return null;
  const pref = ler(FAZ_KEY, '');
  return fs.find((f) => f.chave === pref) || fs[0];
}
const chaveAtual = () => { const f = fazendaAtual(); return f ? f.chave : ''; };
const daFazenda = (p) => !fazendas().length || !p.chaveFazenda || p.chaveFazenda === chaveAtual();
/** Áreas do resumo (decisão do dia) da fazenda escolhida. */
function pivosResumo() { const r = DADOS && DADOS.resumo; return r && r.pivos ? r.pivos.filter(daFazenda) : []; }
/** Áreas do cadastro da fazenda escolhida (com a chave da fazenda resolvida). */
function pivosCadastro() {
  const c = DADOS && DADOS.cadastro; if (!c) return [];
  const fs = fazendas();
  return c.pivos.map((p, i) => Object.assign({ __i: i, chaveFazenda: (fs.find((f) => f.nome === p.fazenda) || fs[0] || {}).chave }, p)).filter(daFazenda);
}
/** Reservatórios (piscinões) da fazenda escolhida: do cadastro (nomes) e do último cálculo (balanço). */
function reservatoriosCadastro() { return ((DADOS && DADOS.cadastro && DADOS.cadastro.reservatorios) || []).map((r, i) => Object.assign({ __i: i }, r)).filter((r) => !fazendas().length || !r.chaveFazenda || r.chaveFazenda === chaveAtual()); }
function reservatoriosResumo() { const r = DADOS && DADOS.resumo; return r && r.reservatorios ? r.reservatorios.filter((b) => !fazendas().length || !b.chaveFazenda || b.chaveFazenda === chaveAtual()) : []; }
function lancs() { return ((DADOS && DADOS.lancamentos) || []).filter((l) => !fazendas().length || !l.chaveFazenda || l.chaveFazenda === chaveAtual()); }
/** Estação, previsão e rosa da fazenda escolhida (planilha nova) — ou os campos antigos (planilha anterior). */
function estacao() {
  const e = DADOS && DADOS.estacoes && DADOS.estacoes[chaveAtual()];
  return e || { ultimaLeitura: DADOS && DADOS.ultimaLeitura, previsao: DADOS && DADOS.previsao, vento24h: DADOS && DADOS.vento24h, temEstacao: true };
}
const climaResumo = () => { const r = DADOS && DADOS.resumo; if (!r) return null; const f = (r.fazendas || []).find((x) => x.chave === chaveAtual()); return f ? f.clima : r.clima; };
function barraFazendas() {
  const fs = fazendas(); const el = $('#faz-bar'); if (!el) return;
  if (fs.length < 2) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '<label for="faz-sel" class="faz-rot">' + ico('mapa2') + ' Fazenda</label><select id="faz-sel">' + fs.map((f) => '<option value="' + esc(f.chave) + '"' + (f.chave === chaveAtual() ? ' selected' : '') + '>' + esc(f.nome) + (f.temEstacao ? '' : ' (sem estação)') + '</option>').join('') + '</select>';
}
document.addEventListener('change', (ev) => { if (ev.target.id === 'faz-sel') { grava(FAZ_KEY, ev.target.value); HIST = null; CLIMA = null; ROSA = null; route(); } });

/* ================= ícones (SVG inline, traço 2px) ================= */
const ICO = {
  agua: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9 14a3 3 0 0 0 3 3"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  folha: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 20 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z"/><path d="M2 21c0-3 1.9-5.5 5-7"/>',
  hoje: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 13h6M9 17h4"/>',
  lancar: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  historico: '<path d="M3 3v18h18"/><path d="m7 15 4-5 3 3 5-7"/>',
  mapa: '<path d="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2-6-2Z"/><path d="M9 4v14M15 6v14"/>',
  pivos: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>',
  sync: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  gota: '<path d="M12 2.7 6.3 9.6a7 7 0 1 0 11.4 0Z"/>',
  chuveiro: '<path d="M4 4 2 6l5 5"/><path d="M8 8c3-3 7-3 10 0l1 1-7 7-1-1c-3-3-3-7 0-10Z"/><path d="M9 16v3M12 18v3M15 16v3M6 18v3"/>',
  alerta: '<path d="m10.3 3.9-8.5 14.6A2 2 0 0 0 3.5 21.5h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 5-5"/>',
  bloq: '<circle cx="12" cy="12" r="9"/><path d="m5.5 5.5 13 13"/>',
  vento: '<path d="M9.6 4.6A2 2 0 1 1 11 8H2M12.6 19.4A2 2 0 1 0 14 16H2M17.7 7.7A2.5 2.5 0 1 1 19.5 12H2"/>',
  sol: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  chuva: '<path d="M17 17a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1A3.5 3.5 0 0 0 6 17h11Z"/><path d="M8 19v2M12 19v3M16 19v2"/>',
  termo: '<path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z"/>',
  gauge: '<path d="M12 15a2 2 0 1 0 0 .1Z"/><path d="m14 13 3-5"/><path d="M4 18a9 9 0 1 1 16 0"/>',
  raio: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  solo: '<path d="M12 3c-3 4-6 7-6 10.5a6 6 0 0 0 12 0C18 10 15 7 12 3Z"/><path d="M4 21h16"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
  seta: '<path d="M12 3v18M6 9l6-6 6 6"/>',
  calendario: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  mapa2: '<path d="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2-6-2Z"/><path d="M9 4v14M15 6v14"/>',
};
function ico(nome, cls) { return '<svg class="svg' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICO[nome] || '') + '</svg>'; }
$$('[data-ico]').forEach((el) => { el.innerHTML = ico(el.dataset.ico); });

/* ================= estação agora (última leitura + extras) ================= */
const DIRECOES = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
const pontoCardeal = (g) => DIRECOES[Math.round(((g % 360) + 360) % 360 / 45) % 8];
function faixaUv(u) { return u < 3 ? ['Baixo', '#2e7d32'] : u < 6 ? ['Moderado', '#f0b429'] : u < 8 ? ['Alto', '#ef6c00'] : u < 11 ? ['Muito alto', '#c62828'] : ['Extremo', '#6a1b9a']; }
/** Temperatura de bulbo úmido (°C) a partir de T e UR — fórmula de Stull (2011), boa de 5 a 99 % de UR. */
function bulboUmido(t, ur) {
  return t * Math.atan(0.151977 * Math.sqrt(ur + 8.313659)) + Math.atan(t + ur) - Math.atan(ur - 1.676331) +
    0.00391838 * Math.pow(ur, 1.5) * Math.atan(0.023101 * ur) - 4.686035;
}
/**
 * Condições para pulverização com a última leitura — critérios usuais (Embrapa/ANDEF): Delta T 2–8 °C ideal
 * (até 10 com gota grossa), vento 3–10 km/h, UR > 55 %, temperatura < 30 °C, sem chuva. Pior item manda.
 */
function condicoesAplicacao(u, x) {
  if (u.tempC == null || u.urPct == null) return null;
  const deltaT = u.tempC - bulboUmido(u.tempC, u.urPct);
  const ventoKmh = u.ventoMs != null ? u.ventoMs * 3.6 : null;
  const rajadaKmh = x['wind.wind_gust'] != null ? x['wind.wind_gust'] * 3.6 : null;
  const chovendo = (x['rainfall.rain_rate'] || x['rainfall_piezo.rain_rate'] || 0) > 0;
  const NIVEL = { bom: 0, atencao: 1, ruim: 2 };
  const motivos = []; let pior = 'bom';
  const marca = (nivel, texto) => { motivos.push([nivel, texto]); if (NIVEL[nivel] > NIVEL[pior]) pior = nivel; };
  if (deltaT < 2) marca('ruim', 'Delta T ' + br(deltaT, 1) + ' °C: abaixo de 2 — gota não seca, risco de inversão térmica');
  else if (deltaT <= 8) marca('bom', 'Delta T ' + br(deltaT, 1) + ' °C: ideal (2 a 8)');
  else if (deltaT <= 10) marca('atencao', 'Delta T ' + br(deltaT, 1) + ' °C: alto — só com gota grossa');
  else marca('ruim', 'Delta T ' + br(deltaT, 1) + ' °C: acima de 10 — a gota evapora antes de chegar');
  if (ventoKmh != null) {
    if (ventoKmh < 3) marca('atencao', 'Vento ' + br(ventoKmh, 0) + ' km/h: calmaria — deriva imprevisível, inversão');
    else if (ventoKmh <= 10) marca('bom', 'Vento ' + br(ventoKmh, 0) + ' km/h: ideal (3 a 10)');
    else if (ventoKmh <= 15) marca('atencao', 'Vento ' + br(ventoKmh, 0) + ' km/h: no limite (10 a 15)');
    else marca('ruim', 'Vento ' + br(ventoKmh, 0) + ' km/h: acima de 15 — deriva');
    if (rajadaKmh != null && rajadaKmh > 15 && ventoKmh <= 15) marca('atencao', 'Rajadas de ' + br(rajadaKmh, 0) + ' km/h');
  }
  if (u.urPct < 50) marca('ruim', 'UR ' + br(u.urPct, 0) + '%: abaixo de 50');
  else if (u.urPct < 55) marca('atencao', 'UR ' + br(u.urPct, 0) + '%: entre 50 e 55');
  if (u.tempC > 35) marca('ruim', 'Temperatura ' + br(u.tempC, 0) + ' °C: acima de 35');
  else if (u.tempC > 30) marca('atencao', 'Temperatura ' + br(u.tempC, 0) + ' °C: acima de 30');
  if (chovendo) marca('ruim', 'Chovendo agora — lava o produto');
  return { deltaT, nivel: pior, motivos };
}
const APLIC_ROTULO = { bom: 'Boa', atencao: 'Atenção', ruim: 'Ruim' };
function blocoAplicacao(u, x) {
  const c = condicoesAplicacao(u, x); if (!c) return '';
  const pv = estacao().previsao, horas = pv && pv.horas ? pv.horas : [];
  const ruins = c.motivos.filter((m) => m[0] !== 'bom');
  return '<div class="aplic"><div class="aplic-top"><div class="est-rotulo">' + ico('gota') + ' Pulverização agora</div></div>' +
    '<div class="aplic-modal sem-' + c.nivel + '"><div class="aplic-cab"><b>Condição pra aplicar</b><span class="badge aplic-' + c.nivel + '">' + SEM_ICONE[c.nivel] + ' ' + APLIC_ROTULO[c.nivel] + '</span></div>' +
    '<ul>' + (ruins.length ? ruins.map((m) => '<li class="m-' + m[0] + '">' + esc(m[1]) + '</li>').join('') : '<li class="m-bom">Delta T, vento, UR e temperatura dentro da faixa.</li>') + '</ul></div>' +
    janelas48h(horas, pv && pv.luz) + '</div>';
}
/** Próximas 48 h hora a hora (previsão Open-Meteo) e as melhores janelas de cada modalidade. */
function janelasBoas(horas, apartirDe, minHoras, max, ateNivel) {
  const ORDEM = { bom: 0, atencao: 1, ruim: 2 }, lim = ORDEM[ateNivel || 'bom'];
  const out = []; let ini = null, n = 0, ult = '';
  const fecha = () => { if (ini && n >= minHoras) out.push({ inicio: ini, fim: ult, horas: n }); ini = null; n = 0; };
  // hora sem luz do dia (h.luz === false) fecha a janela: o avião só aplica da primeira à última luz
  for (const h of horas) { if (h.quando < apartirDe) continue; if (h.luz !== false && ORDEM[h.nivel] <= lim) { if (!ini) ini = h.quando; n++; ult = h.quando; } else fecha(); }
  fecha(); return out.slice(0, max);
}
function horaMenosRuim(horas, apartirDe) {
  let m = null;
  for (const h of horas) { if (h.quando < apartirDe || (h.chuvaMm || 0) >= 0.2 || h.luz === false) continue; if (!m || h.deltaT < m.deltaT || (h.deltaT === m.deltaT && (h.urPct || 0) > (m.urPct || 0))) m = h; }
  return m;
}
function janelas48h(horas, luz) {
  if (!horas || !horas.length) return '';
  const temLuz = horas.some((h) => h.luz === false);
  const agora = new Date(); agora.setMinutes(0, 0, 0);
  const ini = agora.getFullYear() + '-' + String(agora.getMonth() + 1).padStart(2, '0') + '-' + String(agora.getDate()).padStart(2, '0') + 'T' + String(agora.getHours()).padStart(2, '0') + ':00';
  const prox = horas.filter((h) => h.quando >= ini).slice(0, 48);
  if (!prox.length) return '';
  const hh = (q) => q.slice(11, 13) + 'h', dd = (q) => q.slice(8, 10) + '/' + q.slice(5, 7);
  const quando = (q) => (q.slice(0, 10) === ini.slice(0, 10) ? 'hoje' : q.slice(0, 10) === prox[prox.length - 1].quando.slice(0, 10) && prox[prox.length - 1].quando.slice(0, 10) !== ini.slice(0, 10) ? dd(q) : 'amanhã');
  const lista = (js) => js.map((j) => quando(j.inicio) + ' ' + hh(j.inicio) + '–' + String(Number(j.fim.slice(11, 13)) + 1).padStart(2, '0') + 'h (' + j.horas + ' h)').join(' · ');
  const texto = () => {
    const boas = janelasBoas(prox, ini, 2, 3);
    if (boas.length) return lista(boas);
    const atencao = janelasBoas(prox, ini, 2, 3, 'atencao');
    if (atencao.length) return 'nenhuma janela boa; com atenção (gota grossa, adjuvante): ' + lista(atencao);
    const m = horaMenosRuim(prox, ini);
    return m ? 'nenhuma janela boa nas 48 h' + (temLuz ? ' com luz' : '') + '. Menos ruim: ' + quando(m.quando) + ' ' + hh(m.quando) + ' (Delta T ' + br(m.deltaT, 1) + ', UR ' + br(m.urPct, 0) + '%' + (m.ventoKmh != null ? ', vento ' + m.ventoKmh + ' km/h' : '') + ') — converse com o agrônomo' : 'nenhuma janela' + (temLuz ? ' com luz do dia' : '') + ': chuva o tempo todo';
  };
  const faixa = () => '<div class="faixa48"><div class="horas48">' + prox.map((h) => '<i class="h-' + h.nivel + (h.luz === false ? ' h-noite' : '') + '" title="' + esc(dd(h.quando) + ' ' + hh(h.quando) + (h.luz === false ? ' · sem luz (avião não aplica)' : '') + ' · Delta T ' + br(h.deltaT, 1) + (h.ventoKmh != null ? ' · vento ' + h.ventoKmh + ' km/h' : '') + (h.chuvaMm ? ' · chuva ' + br(h.chuvaMm, 1) + ' mm' : '')) + '"></i>').join('') + '</div></div>';
  const luzHoje = luz && luz.length ? luz.find((l) => l.data === ini.slice(0, 10)) || luz[0] : null;
  // luz do dia e faixas de referência ficam curtas (o detalhe vai no título, ao tocar/passar o mouse)
  const luzTxt = luzHoje && luzHoje.primeiraLuz ? '<span class="j48-luz" title="Primeira luz ' + esc(luzHoje.primeiraLuz) + ' · sol ' + esc(luzHoje.nascer) + '–' + esc(luzHoje.por) + ' · última luz ' + esc(luzHoje.ultimaLuz) + '. Aplicação aérea só nesse período; as horas escuras na faixa ficam de fora.">' + ico('sol') + ' Luz ' + esc(luzHoje.primeiraLuz) + '–' + esc(luzHoje.ultimaLuz) + '</span>' : '';
  const faixasRef = '<span class="j48-ref" title="Faixas usuais (Embrapa/ANDEF): Delta T 2–8 °C, vento 3–10 km/h, UR acima de 55 %, temperatura abaixo de 30 °C, sem chuva. Confirme com o agrônomo e a bula.">ⓘ faixas usuais</span>';
  return '<div class="j48"><div class="est-rotulo" style="margin-top:12px">' + ico('calendario') + ' Próximas 48 h (previsão)' + (temLuz ? ' <span class="est-sub">· avião, da primeira à última luz</span>' : '') + '</div>' + faixa() +
    '<div class="horas48-rotulos">' + prox.filter((h, i) => i % 6 === 0).map((h) => '<span>' + hh(h.quando) + '</span>').join('') + '</div>' +
    '<p class="j48-txt"><b>Melhor hora:</b> ' + esc(texto()) + '</p><p class="muted j48-rodape">' + [luzTxt, faixasRef].filter(Boolean).join(' · ') + '</p></div>';
}

/**
 * Rosa dos ventos: 8 pontos, marcas a cada 10°, seta no sentido em que o vento SOPRA (sai da direção de
 * origem e atravessa o centro — convenção dos mapas de vento) e, no centro, a velocidade e de onde vem.
 */
function rosaDosVentos(dirGraus, ventoMs, rajadaMs) {
  const d = ((dirGraus % 360) + 360) % 360, R = 60, c = 70;
  const pt = (ang, r) => [c + r * Math.sin((ang * Math.PI) / 180), c - r * Math.cos((ang * Math.PI) / 180)];
  let s = '<svg viewBox="0 0 140 140" role="img" aria-label="Vento de ' + esc(pontoCardeal(d)) + ', ' + d + ' graus">';
  s += '<circle cx="' + c + '" cy="' + c + '" r="' + R + '" fill="rgba(255,255,255,.12)" stroke="currentColor" stroke-opacity=".5"/>';
  for (let a = 0; a < 360; a += 10) { const g = a % 90 === 0 ? 9 : a % 45 === 0 ? 7 : 4; const [x1, y1] = pt(a, R), [x2, y2] = pt(a, R - g); s += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="currentColor" stroke-opacity="' + (a % 45 === 0 ? '.9' : '.4') + '" stroke-width="' + (a % 90 === 0 ? 2 : 1) + '"/>'; }
  DIRECOES.forEach((n, i) => { const [x, y] = pt(i * 45, R - 17); s += '<text x="' + x.toFixed(1) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="middle" class="' + (i % 2 ? 'sec' : 'pri') + '">' + n + '</text>'; });
  // seta: nasce na borda, na direção de ORIGEM, e aponta para onde o vento vai
  const [ox, oy] = pt(d, R - 2), [fx, fy] = pt(d + 180, R - 22), [hx, hy] = pt(d + 180, R - 12);
  const [l1x, l1y] = pt(d + 180 - 14, R - 30), [l2x, l2y] = pt(d + 180 + 14, R - 30);
  s += '<line x1="' + ox.toFixed(1) + '" y1="' + oy.toFixed(1) + '" x2="' + fx.toFixed(1) + '" y2="' + fy.toFixed(1) + '" stroke="#ffd166" stroke-width="3" stroke-linecap="round"/>';
  s += '<path d="M' + hx.toFixed(1) + ' ' + hy.toFixed(1) + ' L' + l1x.toFixed(1) + ' ' + l1y.toFixed(1) + ' L' + l2x.toFixed(1) + ' ' + l2y.toFixed(1) + ' Z" fill="#ffd166"/>';
  s += '<circle cx="' + ox.toFixed(1) + '" cy="' + oy.toFixed(1) + '" r="4" fill="#ffd166"/>';
  s += '<circle cx="' + c + '" cy="' + c + '" r="22" fill="rgba(0,0,0,.28)"/>';
  s += '<text x="' + c + '" y="' + (c - 1) + '" text-anchor="middle" class="vel">' + (ventoMs != null ? br(ventoMs * 3.6, 0) : '—') + '</text>';
  s += '<text x="' + c + '" y="' + (c + 10) + '" text-anchor="middle" class="uni">km/h</text></svg>';
  return '<div class="rosa">' + s + '<small>de <b>' + esc(pontoCardeal(d)) + '</b> (' + Math.round(d) + '°)' + (rajadaMs != null ? ' · rajada ' + br(rajadaMs * 3.6, 0) : '') + '</small></div>';
}

const DIR16 = ['N', 'NNE', 'NE', 'LNE', 'L', 'LSE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const FAIXAS_VENTO = [['3–10 km/h', '#9ad6e0'], ['10–20 km/h', '#3e9aaa'], ['> 20 km/h', '#16404d']];
/** Cartão "Vento nas últimas 24 h": rosa dos ventos com 16 setores empilhados por faixa de velocidade. */
let ROSA = null; // período escolhido pelo usuário: { de, ate, dados } (null = últimas 24 h da planilha)
function cardRosa24h() {
  const r = ROSA ? ROSA.dados : estacao().vento24h; if (!r) return '';
  const filtro = '<div class="rosa-filtro"><div class="grid2"><div><label for="r-de">De</label><input type="date" id="r-de" value="' + esc(ROSA ? ROSA.de : '') + '" max="' + hojeIso() + '"></div><div><label for="r-ate">Até</label><input type="date" id="r-ate" value="' + esc(ROSA ? ROSA.ate : '') + '" max="' + hojeIso() + '"></div></div>' +
    '<div class="grid2" style="margin-top:6px"><div><label for="r-hde">Das (hora, opcional)</label><input type="time" id="r-hde" value="' + esc(ROSA && ROSA.hDe ? ROSA.hDe : '') + '"></div><div><label for="r-hate">Às</label><input type="time" id="r-hate" value="' + esc(ROSA && ROSA.hAte ? ROSA.hAte : '') + '"></div></div>' +
    '<p class="muted" style="margin:4px 0 0;font-size:12px">A hora vale pra todo dia do período: das 06:00 às 18:00 pega só o dia; das 18:00 às 06:00, só a noite.</p>' +
    '<div class="toolbar" style="margin:8px 0 0"><button type="button" class="btn btn-outline btn-sm" data-act="rosa-periodo">Ver período</button>' + (ROSA ? '<button type="button" class="btn btn-outline btn-sm" data-act="rosa-24h">Últimas 24 h</button>' : '') + '</div></div>';
  const titulo = ROSA ? 'Vento de ' + dataBr(ROSA.de) + ' a ' + dataBr(ROSA.ate) + (ROSA.hDe ? ', das ' + ROSA.hDe + ' às ' + ROSA.hAte : '') : 'Vento nas últimas 24 h';
  if (!r.total) return '<div class="card rosa24"><div class="row"><h2>' + ico('vento') + ' ' + esc(titulo) + '</h2></div><p class="muted">Nenhuma leitura com direção do vento nesse período.</p>' + filtro + '</div>';
  const c = 110, R = 92, maxN = Math.max(1, ...r.setores.map((s) => s.n));
  const pt = (ang, rad) => [c + rad * Math.sin((ang * Math.PI) / 180), c - rad * Math.cos((ang * Math.PI) / 180)];
  const fatia = (i, r0, r1) => { const a0 = i * 22.5 - 10.5, a1 = i * 22.5 + 10.5; const [x0, y0] = pt(a0, r1), [x1, y1] = pt(a1, r1), [x2, y2] = pt(a1, r0), [x3, y3] = pt(a0, r0);
    return 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' A' + r1 + ' ' + r1 + ' 0 0 1 ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' L' + x2.toFixed(1) + ' ' + y2.toFixed(1) + ' A' + r0 + ' ' + r0 + ' 0 0 0 ' + x3.toFixed(1) + ' ' + y3.toFixed(1) + ' Z'; };
  let s = '<svg class="rosa24-svg" viewBox="0 0 220 220" role="img" aria-label="Rosa dos ventos das últimas 24 horas">';
  [0.25, 0.5, 0.75, 1].forEach((f) => { s += '<circle cx="' + c + '" cy="' + c + '" r="' + (R * f).toFixed(1) + '" fill="none" stroke="var(--line)"/>'; });
  for (let a = 0; a < 360; a += 45) { const [x, y] = pt(a, R); s += '<line x1="' + c + '" y1="' + c + '" x2="' + x.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="var(--line)"/>'; }
  r.setores.forEach((st, i) => {
    if (!st.n) return;
    let r0 = 0;
    [1, 2, 3].forEach((f) => { const n = st.faixas[f] || 0; if (!n) return; const r1 = r0 + (n / maxN) * R;
      s += '<path d="' + fatia(i, Math.max(r0, 0.01), r1) + '" fill="' + FAIXAS_VENTO[f - 1][1] + '" stroke="var(--card)" stroke-width="1"><title>' + DIR16[i] + ': ' + st.n + ' leitura(s) · média ' + st.mediaKmh + ' km/h</title></path>'; r0 = r1; });
  });
  DIR16.forEach((n, i) => { if (i % 2) return; const [x, y] = pt(i * 22.5, R + 11); s += '<text x="' + x.toFixed(1) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="middle" class="' + (i % 4 ? 'sec' : 'pri') + '">' + n + '</text>'; });
  s += '</svg>';
  const pct = (n) => Math.round((n / r.total) * 100);
  const pred = r.predominante >= 0 ? DIR16[r.predominante] : null;
  return '<div class="card rosa24"><div class="row"><h2>' + ico('vento') + ' ' + esc(titulo) + '</h2><span class="muted">' + r.total + ' leituras</span></div>' +
    '<div class="rosa24-corpo">' + s + '<div class="rosa24-info">' +
    (pred ? '<p>Predominante: <b>' + esc(pred) + '</b> (' + pct(r.setores[r.predominante].n) + '% do tempo, média ' + r.setores[r.predominante].mediaKmh + ' km/h)</p>' : '') +
    '<p>Calmaria (&lt; 3 km/h): <b>' + pct(r.calmaria) + '%</b> do tempo</p>' +
    '<div class="legenda" style="margin-top:6px">' + FAIXAS_VENTO.map((f) => '<span style="--c:' + f[1] + '">' + f[0] + '</span>').join('') + '</div>' +
    '<p class="muted">Cada fatia aponta de onde o vento veio; quanto mais comprida, mais vezes veio dali. Serve pra saber pra que lado a deriva vai e de onde a chuva costuma chegar.</p></div></div>' + filtro + '</div>';
}
async function rosaPeriodo(de, ate, hDe, hAte) {
  if (!de || !ate) return toast('Escolha as duas datas.', true);
  if (ate < de) return toast('A data final vem antes da inicial.', true);
  if ((hDe && !hAte) || (!hDe && hAte)) return toast('Pra filtrar por hora, preencha as duas horas.', true);
  const btn = $('[data-act="rosa-periodo"]'); if (btn) { btn.disabled = true; btn.textContent = 'Buscando…'; }
  try {
    const r = await chamar('GET', Object.assign({ acao: 'rosa', de, ate, fazenda: chaveAtual() }, hDe ? { hDe, hAte } : {}));
    if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
    ROSA = { de, ate, hDe: hDe || '', hAte: hAte || '', dados: r.rosa }; route({ manterRolagem: true });
  } catch (e) { toast(e.message, true); if (btn) { btn.disabled = false; btn.textContent = 'Ver período'; } }
}

/** Cartão "Estação agora": o que a estação mediu por último, com avisos pra quem vai ligar o pivô. */
/* ===== Mostradores da estação (SVG puro, sem biblioteca) ===== */
/** Arco de 240° (de 210° a 510°, no sentido horário) de raio r centrado em (cx, cy): trecho entre as frações f0 e f1 (0 a 1). */
function arcoSvg(cx, cy, r, f0, f1) {
  const ang = (f) => ((210 + 300 * f) * Math.PI) / 180;
  const a0 = ang(f0), a1 = ang(f1);
  const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0), x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  return 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' A' + r + ' ' + r + ' 0 ' + (f1 - f0 > 0.5 ? 1 : 0) + ' 1 ' + x1.toFixed(1) + ' ' + y1.toFixed(1);
}
/**
 * Mostrador em arco: faixas coloridas [[fração até, cor], …], valor dentro do intervalo [min, max] e um ponteiro (bolinha).
 * `valor` é o texto grande, `unidade` o pequeno embaixo.
 */
function gaugeSvg({ min, max, v, faixas, valor, unidade, rotulo }) {
  const W = 120, cx = 60, cy = 62, r = 48;
  const f = v == null ? null : Math.max(0, Math.min(1, (v - min) / (max - min)));
  let svg = '<svg viewBox="0 0 120 100" class="gauge" role="img" aria-label="' + esc(rotulo || '') + '">';
  let ini = 0;
  faixas.forEach(([ate, cor]) => { svg += '<path d="' + arcoSvg(cx, cy, r, ini, ate) + '" stroke="' + cor + '" stroke-width="9" fill="none" stroke-linecap="butt"/>'; ini = ate; });
  // riscos
  for (let i = 0; i <= 10; i++) { const a = ((210 + 30 * i) * Math.PI) / 180; svg += '<line x1="' + (cx + 40 * Math.cos(a)).toFixed(1) + '" y1="' + (cy + 40 * Math.sin(a)).toFixed(1) + '" x2="' + (cx + 36 * Math.cos(a)).toFixed(1) + '" y2="' + (cy + 36 * Math.sin(a)).toFixed(1) + '" class="g-risco"/>'; }
  if (f != null) { const a = ((210 + 300 * f) * Math.PI) / 180; svg += '<circle cx="' + (cx + r * Math.cos(a)).toFixed(1) + '" cy="' + (cy + r * Math.sin(a)).toFixed(1) + '" r="5" class="g-ponteiro"/>'; }
  svg += '<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" class="g-valor">' + valor + '</text>';
  if (unidade) svg += '<text x="' + cx + '" y="' + (cy + 20) + '" text-anchor="middle" class="g-uni">' + unidade + '</text>';
  return svg + '</svg>';
}
/** Um azulejo do painel: título, mostrador e linhas de apoio. */
function tileEst(titulo, miolo, linhas, cls) {
  return '<div class="est-tile' + (cls ? ' ' + cls : '') + '"><small>' + titulo + '</small>' + miolo + (linhas && linhas.length ? '<em>' + linhas.filter(Boolean).join('<br>') + '</em>' : '') + '</div>';
}
/** Barra do Delta T de 0 a 20 °C com as faixas: ruim (< 2), bom (2–8), arriscado (8–10), ruim (> 10). */
function barraDeltaT(dt, orvalho) {
  const pos = Math.max(0, Math.min(100, (dt / 20) * 100)).toFixed(1);
  const nivel = dt < 2 || dt > 10 ? 'ruim' : dt > 8 ? 'atencao' : 'bom';
  const rot = nivel === 'bom' ? 'ideal 2–8' : nivel === 'atencao' ? 'arriscado' : dt < 2 ? 'ruim (gota não seca)' : 'ruim (evapora)';
  return '<div class="est-tile dt-tile"><small>Delta T</small>' +
    '<div class="dt-val"><b>' + br(dt, 1) + ' °C</b> <span class="dt-nivel sem-' + nivel + '">' + rot + '</span>' + (orvalho != null ? ' <span class="dt-orv">· orvalho <b>' + br(orvalho, 1) + ' °C</b></span>' : '') + '</div>' +
    '<div class="dt-escala">' + [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20].map((n) => '<span>' + n + '</span>').join('') + '</div>' +
    '<div class="dt-barra"><i class="dt-seta" style="left:' + pos + '%"></i></div>' +
    '<div class="dt-legenda"><span class="l-bom">Bom</span><span class="l-atencao">Arriscado</span><span class="l-ruim">Ruim</span></div></div>';
}
/** Painel de instrumentos da estação, no estilo "mostradores": temperatura, vento, pressão, Delta T, UV, chuva, raios, solo. */
function painelEstacao(u, x, g) {
  const rajada = g('wind.wind_gust'), dir = g('wind.wind_direction'), taxa = g((DADOS.grupoChuva || 'rainfall') + '.rain_rate') ?? g('rainfall.rain_rate') ?? g('rainfall_piezo.rain_rate');
  const uv = g('solar_and_uvi.uvi'), pres = g('pressure.relative'), orv = g('outdoor.dew_point'), sens = g('outdoor.feels_like');
  const raios = g('lightning.count'), raioKm = g('lightning.distance');
  const t = u.tempC;
  const tiles = [];
  tiles.push(tileEst('Temperatura',
    gaugeSvg({ min: 0, max: 45, v: t, faixas: [[0.22, '#4fc3f7'], [0.45, '#7bd389'], [0.7, '#ffd166'], [1, '#ff8a80']], valor: t != null ? br(t, 1) : '—', unidade: '°C', rotulo: 'Temperatura' }),
    [u.tminDia != null && u.tmaxDia != null ? 'mín <b>' + br(u.tminDia, 0) + '°</b> · máx <b>' + br(u.tmaxDia, 0) + '°</b>' : '', (sens != null ? 'sens. ' + br(sens, 0) + '°' : '') + (u.urPct != null ? (sens != null ? ' · ' : '') + 'UR <b>' + br(u.urPct, 0) + '%</b>' : '')]));
  tiles.push('<div class="est-tile vento-tile"><small>Vento</small>' + (dir != null ? rosaDosVentos(dir, u.ventoMs, rajada) : '<div class="g-valor-so">' + (u.ventoMs != null ? br(u.ventoMs * 3.6, 0) + ' km/h' : '—') + '</div>') +
    '<em>' + (u.ventoMs != null ? br(u.ventoMs, 1) + ' m/s' : '') + (rajada != null ? ' · rajada <b>' + br(rajada * 3.6, 0) + ' km/h</b>' : '') + '</em></div>');
  if (pres != null) {
    const tend = u.pressaoTendencia3h;
    tiles.push(tileEst('Pressão',
      gaugeSvg({ min: 980, max: 1040, v: pres, faixas: [[0.33, '#ff8a80'], [0.66, '#7bd389'], [1, '#4fc3f7']], valor: String(Math.round(pres)), unidade: 'hPa', rotulo: 'Pressão' }),
      [tend != null ? (tend > 0.5 ? '↑ subindo' : tend < -0.5 ? '↓ caindo (chuva?)' : '→ estável') + ' ' + br(tend, 1) + ' hPa/3h' : '']));
  }
  if (uv != null || u.radWm2 != null) {
    const fx = uv != null ? faixaUv(uv) : null;
    tiles.push(tileEst('UV',
      gaugeSvg({ min: 0, max: 12, v: uv, faixas: [[0.25, '#2e7d32'], [0.5, '#f0b429'], [0.66, '#ef6c00'], [0.9, '#c62828'], [1, '#6a1b9a']], valor: uv != null ? br(uv, 0) : '—', unidade: fx ? fx[0] : 'UV', rotulo: 'Índice UV' }),
      [u.radWm2 != null ? 'radiação <b>' + br(u.radWm2, 0) + ' W/m²</b>' : '']));
  }
  tiles.push(tileEst('Chuva hoje', '<div class="g-valor-so">' + (u.chuvaAcumDia != null ? br(u.chuvaAcumDia, 1) + '<span> mm</span>' : '—') + '</div>',
    [taxa != null ? (taxa > 0 ? '<b>' + br(taxa, 1) + ' mm/h</b> agora' : 'sem chuva agora') : '']));
  if (raios != null) tiles.push(tileEst('Raios (última hora)', '<div class="g-valor-so' + (raios > 0 ? ' perigo' : '') + '">' + br(raios, 0) + '</div>', [raioKm != null ? 'a <b>' + br(raioKm, 0) + ' km</b>' : raios > 0 ? '' : 'nenhum']));
  Object.keys(x).filter((k) => /^soil_ch\d+\.soilmoisture$/.test(k)).sort().forEach((k) => {
    const c = k.match(/\d+/)[0], tc = x['temp_ch' + c + '.temperature'];
    const nome = (pivosCadastro().find((p) => String(p.sensorSolo) === c) || {}).nome;
    tiles.push(tileEst('Solo ' + c + (nome ? ' · ' + esc(nome) : ''), '<div class="g-valor-so">' + br(x[k], 0) + '<span>%</span></div>', [tc != null ? br(tc, 1) + ' °C' : '']));
  });
  const c = condicoesAplicacao(u, x);
  return '<div class="est-painel">' + tiles.join('') + '</div>' + (c ? barraDeltaT(c.deltaT, orv) : '');
}
function cardEstacao() {
  const u = estacao().ultimaLeitura; if (!u || !u.quando) return '';
  const x = u.extras || {}, g = (k) => (x[k] === undefined ? null : x[k]);
  const idadeMin = Math.round((Date.now() - Date.parse(u.quando)) / 60000);
  const velha = idadeMin > 45;
  const rajada = g('wind.wind_gust'), dir = g('wind.wind_direction'), taxa = g((DADOS.grupoChuva || 'rainfall') + '.rain_rate') ?? g('rainfall.rain_rate') ?? g('rainfall_piezo.rain_rate');
  const uv = g('solar_and_uvi.uvi'), pres = g('pressure.relative'), orv = g('outdoor.dew_point'), sens = g('outdoor.feels_like');
  const raios = g('lightning.count'), raioKm = g('lightning.distance');
  const avisos = [];
  if (velha) avisos.push(['alerta', 'Sem leitura nova há ' + (idadeMin >= 120 ? Math.round(idadeMin / 60) + ' h' : idadeMin + ' min') + ' — estação ou internet fora?']);
  if (taxa > 0) avisos.push(['chuva', 'Chovendo agora (' + br(taxa, 1) + ' mm/h): não ligue o pivô.']);
  if ((rajada != null ? rajada : u.ventoMs) >= 4) avisos.push(['vento', 'Vento forte (' + br(rajada != null ? rajada : u.ventoMs, 1) + ' m/s): a água do pivô deriva — se puder, espere acalmar.']);
  if (raios > 0) avisos.push(['raio', 'Raios detectados' + (raioKm != null ? ' a ' + br(raioKm, 0) + ' km' : '') + ' — cuidado com o pivô (estrutura metálica).']);
  return '<div class="card estacao' + (velha ? ' velha' : '') + '"><div class="est-rotulo">' + ico('termo') + ' Estação agora · ' + esc(dataBr(u.quando)) + ' ' + esc(u.quando.slice(11, 16)) + (velha ? ' · <span class="badge erro">parada</span>' : '') + '</div>' +
    painelEstacao(u, x, g) +
    (avisos.length ? '<ul class="alertas">' + avisos.map((a) => '<li>' + ico(a[0] === 'chuva' ? 'chuva' : a[0] === 'vento' ? 'vento' : a[0] === 'raio' ? 'raio' : 'alerta') + ' ' + esc(a[1]) + '</li>').join('') + '</ul>' : '') +
    blocoAplicacao(u, x) + '</div>';
}
function sensoresSolo(x) {
  return Object.keys(x).filter((k) => /^soil_ch\d+\.soilmoisture$/.test(k)).sort().map((k) => {
    const c = k.match(/\d+/)[0], t = x['temp_ch' + c + '.temperature'];
    const nome = (pivosCadastro().find((p) => String(p.sensorSolo) === c) || {}).nome;
    return '<div class="est-stat">' + ico('solo') + '<div><small>Solo ' + c + (nome ? ' · ' + esc(nome) : '') + '</small><b>' + br(x[k], 0) + '%</b>' + (t != null ? '<em>' + br(t, 1) + ' °C</em>' : '') + '</div></div>';
  }).join('');
}
/** Gráfico do clima diário da estação (Tmáx/Tmín, UR e chuva) para o Histórico. */
/**
 * Últimos 30 dias na estação: três painéis empilhados com o mesmo eixo de datas e um eixo por painel
 * (nada de dois eixos no mesmo gráfico): chuva × ET₀ (mm), temperatura (máxima/mínima com a faixa) e UR (%).
 * Cursor e balão ao passar o dedo (ligarHoverClima).
 */
let GCLIMA = null;
function graficoClima(cl) {
  if (!cl || cl.length < 2) return '';
  const W = 360, mE = 30, mD = 6, w = W - mE - mD, n = cl.length;
  const x = (i) => mE + ((i + 0.5) * w) / n, bw = Math.max(2, (w / n) * 0.6);
  const painel = (altura, desenha, ticks, fmt) => {
    const mT = 8, mB = 4, alt = altura - mT - mB;
    let g = '<svg class="gc" viewBox="0 0 ' + W + ' ' + altura + '" width="100%" preserveAspectRatio="none" aria-hidden="true">';
    ticks.forEach(([v, y]) => { g += '<line x1="' + mE + '" x2="' + (W - mD) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" class="gc-grade"/><text x="' + (mE - 5) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" class="gc-txt">' + fmt(v) + '</text>'; });
    g += desenha(mT, alt);
    return g + '</svg>';
  };
  const chuvaMax = Math.max(10, ...cl.map((d) => Math.max(d.chuva || 0, d.et0 || 0))) * 1.08;
  const pChuva = painel(110, (mT, alt) => {
    const y = (v) => mT + alt - (v / chuvaMax) * alt;
    let g = cl.map((d, i) => (d.chuva > 0 ? '<rect x="' + (x(i) - bw / 2).toFixed(1) + '" y="' + y(d.chuva).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (mT + alt - y(d.chuva)).toFixed(1) + '" rx="1.5" class="gc-chuva"/>' : '')).join('');
    g += '<path d="' + cl.map((d, i) => (d.et0 == null ? '' : (i && cl[i - 1].et0 != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(d.et0).toFixed(1))).join(' ') + '" class="gc-et0"/>';
    return g;
  }, [[chuvaMax / 1.08, 8 + (110 - 12) * (1 - 1 / 1.08)], [chuvaMax / 2, 8 + (110 - 12) * 0.5], [0, 8 + (110 - 12)]], (v) => br(v, 0));
  const tMin = Math.floor(Math.min(10, ...cl.map((d) => (d.tmin == null ? 99 : d.tmin))) / 5) * 5, tMax = Math.ceil(Math.max(35, ...cl.map((d) => d.tmax || 0)) / 5) * 5;
  const pTemp = painel(110, (mT, alt) => {
    const y = (v) => mT + alt - ((v - tMin) / (tMax - tMin)) * alt;
    const linha = (k) => cl.map((d, i) => (d[k] == null ? '' : (i && cl[i - 1][k] != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(d[k]).toFixed(1))).join(' ');
    const com = cl.filter((d) => d.tmax != null && d.tmin != null);
    const area = com.length > 1 ? 'M' + com.map((d) => x(cl.indexOf(d)).toFixed(1) + ' ' + y(d.tmax).toFixed(1)).join(' L') + ' L' + com.slice().reverse().map((d) => x(cl.indexOf(d)).toFixed(1) + ' ' + y(d.tmin).toFixed(1)).join(' L') + ' Z' : '';
    return (area ? '<path d="' + area + '" class="gc-faixa"/>' : '') + '<path d="' + linha('tmax') + '" class="gc-tmax"/><path d="' + linha('tmin') + '" class="gc-tmin"/>';
  }, [[tMax, 8], [(tMax + tMin) / 2, 8 + (110 - 12) / 2], [tMin, 8 + (110 - 12)]], (v) => br(v, 0) + '°');
  const pUr = painel(80, (mT, alt) => {
    const y = (v) => mT + alt - (v / 100) * alt;
    return '<rect x="' + mE + '" y="' + y(100).toFixed(1) + '" width="' + w + '" height="' + (y(55) - y(100)).toFixed(1) + '" class="gc-ur-ok"/><path d="' + cl.map((d, i) => (d.ur == null ? '' : (i && cl[i - 1].ur != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(d.ur).toFixed(1))).join(' ') + '" class="gc-ur"/>';
  }, [[100, 8], [55, 8 + (80 - 12) * 0.45], [0, 8 + (80 - 12)]], (v) => br(v, 0) + '%');
  let eixo = '<svg class="gc gc-eixo" viewBox="0 0 ' + W + ' 18" width="100%" preserveAspectRatio="none" aria-hidden="true">';
  const passo = Math.max(1, Math.ceil(n / 6));
  cl.forEach((d, i) => { if (i % passo === 0 || i === n - 1) eixo += '<text x="' + x(i).toFixed(1) + '" y="13" text-anchor="middle" class="gc-txt">' + esc(dataBr(d.data)) + '</text>'; });
  eixo += '</svg>';
  const soma = (k) => cl.reduce((t, d) => t + (d[k] || 0), 0);
  const diasChuva = cl.filter((d) => (d.chuva || 0) >= 1).length;
  GCLIMA = { cl, W, mE, mD };
  return '<div class="gc-resumo"><span><small>Chuva</small><b>' + br(soma('chuva'), 0) + ' mm</b><em>' + diasChuva + (diasChuva === 1 ? ' dia' : ' dias') + ' com chuva</em></span>' +
    '<span><small>ET₀</small><b>' + br(soma('et0'), 0) + ' mm</b><em>saldo ' + (soma('chuva') - soma('et0') >= 0 ? '+' : '') + br(soma('chuva') - soma('et0'), 0) + '</em></span>' +
    '<span><small>Temperatura</small><b>' + br(Math.min(...cl.map((d) => (d.tmin == null ? 99 : d.tmin))), 0) + '–' + br(Math.max(...cl.map((d) => d.tmax || 0)), 0) + '°</b><em>mínima · máxima</em></span></div>' +
    '<div class="gc-wrap">' +
    '<div class="gc-rotulo"><i class="l" style="--c:var(--g-chuva)"></i> Chuva (mm/dia) <i class="l ln" style="--c:var(--g-def);margin-left:10px"></i> ET₀ (mm/dia)</div>' + pChuva.replace('aria-hidden="true"', 'aria-label="Clima da estação" role="img"') +
    '<div class="gc-rotulo"><i class="l ln" style="--c:var(--g-def)"></i> Máxima <i class="l ln" style="--c:var(--g-lam);margin-left:10px"></i> Mínima (°C)</div>' + pTemp +
    '<div class="gc-rotulo"><i class="l ln" style="--c:var(--g-afd)"></i> Umidade do ar (%) <span class="muted">· faixa clara: acima de 55%</span></div>' + pUr + eixo +
    '<div class="gc-cursor" hidden></div><div class="gc-tip" hidden></div></div>';
}
/** Cursor + balão nos três painéis (mesmo eixo de datas). */
function ligarHoverClima() {
  const wrap = $('#grafico-clima .gc-wrap'); if (!wrap || !GCLIMA) return;
  const cursor = $('.gc-cursor', wrap), tip = $('.gc-tip', wrap);
  const mostrar = (clientX) => {
    const r = wrap.getBoundingClientRect(); const fx = ((clientX - r.left) / r.width) * GCLIMA.W;
    const n = GCLIMA.cl.length, i = Math.max(0, Math.min(n - 1, Math.floor(((fx - GCLIMA.mE) / (GCLIMA.W - GCLIMA.mE - GCLIMA.mD)) * n)));
    const d = GCLIMA.cl[i]; const px = ((GCLIMA.mE + ((i + 0.5) * (GCLIMA.W - GCLIMA.mE - GCLIMA.mD)) / n) / GCLIMA.W) * r.width;
    cursor.hidden = false; cursor.style.left = px + 'px';
    tip.hidden = false;
    tip.innerHTML = '<b>' + esc(diaSemana(d.data)) + ' ' + esc(dataBrAno(d.data)) + '</b><br>Chuva ' + br(d.chuva || 0, 1) + ' mm · ET₀ ' + (d.et0 == null ? '–' : br(d.et0, 1)) + ' mm<br>' + (d.tmin != null && d.tmax != null ? br(d.tmin, 0) + '–' + br(d.tmax, 0) + ' °C · ' : '') + (d.ur == null ? '' : 'UR ' + br(d.ur, 0) + '%') + (d.vento != null ? ' · vento ' + br(d.vento, 1) + ' m/s' : '');
    tip.style.left = Math.min(Math.max(0, px - 80), Math.max(0, r.width - 175)) + 'px';
  };
  wrap.addEventListener('mousemove', (ev) => mostrar(ev.clientX));
  wrap.addEventListener('touchstart', (ev) => mostrar(ev.touches[0].clientX), { passive: true });
  wrap.addEventListener('touchmove', (ev) => mostrar(ev.touches[0].clientX), { passive: true });
  wrap.addEventListener('mouseleave', () => { cursor.hidden = true; tip.hidden = true; });
}

/* ================= HOJE ================= */
const classeDec = (d) => (d === 'IRRIGAR' ? 'irrigar' : d === 'SEM DADOS' ? 'sem' : 'nao');

V.hoje = function () {
  if (!DADOS) return semDados();
  const r = DADOS.resumo;
  if (!r) return '<div class="card vazio">' + esc(DADOS.erroCalculo || 'A planilha ainda não calculou nenhum dia.') + '</div>';
  const c = climaResumo() || r.clima, ult = estacao().ultimaLeitura;
  const pivos = pivosResumo(), parada = avisoEstacaoParada(ult);
  // resumo do dia: quantos pivôs em cada estado + chuva prevista + próxima irrigação mais perto
  const cont = { ruim: 0, atencao: 0, bom: 0, sem: 0 }; pivos.forEach((p) => { cont[semaforo(p)]++; });
  const pv = estacao().previsao, prox2 = pv && pv.dias ? pv.dias.filter((d) => d.data > r.dia).slice(0, 2) : [];
  const chuva2 = prox2.reduce((t, d) => t + (d.chuvaMm || 0), 0);
  const proximas = pivos.filter((p) => p.projecao && p.projecao.proximaIrrigacao && p.decisao !== 'IRRIGAR').map((p) => p.projecao.emDias);
  const frase = cont.ruim ? cont.ruim + (cont.ruim === 1 ? ' pivô pra irrigar' : ' pivôs pra irrigar') : proximas.length ? (function (n) { return n === 0 ? 'Irrigação prevista para hoje' : 'Próxima irrigação em ' + n + (n === 1 ? ' dia' : ' dias'); })(Math.min.apply(null, proximas)) : pivos.length ? 'Nenhum pivô pra irrigar' : 'Nenhum pivô ativo';
  let h = '<div class="resumo card"><div class="resumo-top"><div><div class="resumo-dia">' + esc(dataBr(r.dia)) + ' · até 18h</div><h2>' + esc(frase) + '</h2></div>' +
    '<div class="toolbar" style="margin:0;gap:6px"><button class="btn btn-outline btn-sm" data-act="pdf" title="Relatório do dia em PDF">' + ico('hoje') + ' PDF</button><button class="btn btn-outline btn-sm" data-act="recalcular">' + ico('refresh') + ' Recalcular</button></div></div>' +
    '<div class="semaforos">' + ['ruim', 'atencao', 'bom', 'sem'].map((k) => '<div class="sem-chip sem-' + k + (cont[k] ? '' : ' vazio') + '"><span class="ico">' + SEM_ICONE[k] + '</span><b>' + cont[k] + '</b><small>' + SEM_ROTULO[k] + '</small></div>').join('') + '</div>' +
    '<div class="chips"><span class="chip">ET₀ <b>' + br(c.et0, 1) + '</b> mm</span><span class="chip">Chuva <b>' + br(c.chuva, 1) + '</b> mm</span>' +
    (prox2.length ? '<a class="chip" href="#/clima">' + ico('chuva') + ' prev. 2 dias <b>' + br(chuva2, 1) + '</b> mm</a>' : '') +
    (c.n < 144 ? '<span class="chip">Leituras <b>' + esc(c.n) + '</b>/144</span>' : '') + '</div>' +
    totaisHoje(pivos) +
    '<p class="muted" style="margin-top:8px">Calculado ' + esc(dataBr(r.calculadoEm)) + ' ' + esc((r.calculadoEm || '').slice(11, 16)) +
    (ult ? ' · estação ' + esc(ult.quando.slice(11, 16)) + (ult.tempC != null ? ' ' + br(ult.tempC, 0) + '°' : '') : '') + ' · <a href="#/clima">ver o clima</a></p>' +
    (c.estimados && c.estimados.length || parada ? '<ul class="alertas">' + (parada ? '<li class="grave">' + ico('alerta') + '<span>' + parada + '</span></li>' : '') +
      (c.estimados && c.estimados.length ? '<li>Estação sem dado de ' + esc(c.estimados.join(', ')) + ' — usado o dia vizinho.</li>' : '') + '</ul>' : '') + '</div>';
  const res = reservatoriosResumo();
  if (res.length) h += '<div class="cards">' + res.map(cardReservatorio).join('') + '</div>';
  h += tabelaRecomendacoes(pivos);
  const ordem = ordenarPivos(pivos);
  h += '<div class="cards">' + ordem.map((p, i) => cardPivo(p, cont.ruim > 1 && semaforo(p) === 'ruim' ? i + 1 : 0)).join('') + '</div>';
  return h || '<div class="card vazio">Nenhum pivô ativo.</div>';
};
/** A partir de quantos minutos sem leitura o cartão de cima grita que a estação parou. */
const ESTACAO_PARADA_MIN = 60;
/** Aviso vermelho (HTML) quando a estação está há mais de 1 h sem mandar leitura — o cálculo das 18h sai estimado. Null = tudo bem. */
function avisoEstacaoParada(ult) {
  if (!estacao().temEstacao && !ult) return null;
  if (!ult || !ult.quando) return 'Estação parada: nenhuma leitura chegou à planilha ainda. Veja Wi‑Fi e energia da estação e a aba LOG da planilha.';
  const min = Math.round((Date.now() - Date.parse(ult.quando)) / 60000);
  if (!(min > ESTACAO_PARADA_MIN)) return null;
  const ha = min >= 2880 ? Math.round(min / 1440) + ' dias' : min >= 120 ? Math.round(min / 60) + ' h' : min + ' min';
  return '<b>Estação parada:</b> sem leitura há ' + ha + ' (última ' + esc(dataBr(ult.quando)) + ' ' + esc(ult.quando.slice(11, 16)) + '). ' +
    'O cálculo das 18h sai estimado — veja Wi‑Fi e energia da estação, a tela <a href="#/clima">Clima</a> e a aba LOG da planilha.';
}
/** Pivôs em ordem de urgência: quem precisa irrigar primeiro (déficit maior em relação à AFD), depois atenção, bom, sem dados; talhões por último. */
function ordenarPivos(pivos) {
  const peso = { ruim: 0, atencao: 1, bom: 2, sem: 3 };
  const urg = (p) => (p.afd > 0 ? p.deficit / p.afd : 0);
  return pivos.slice().sort((a, b) => {
    const ta = !a.decisao ? 1 : 0, tb = !b.decisao ? 1 : 0;
    if (ta !== tb) return ta - tb;
    const sa = peso[semaforo(a)], sb = peso[semaforo(b)];
    if (sa !== sb) return sa - sb;
    return urg(b) - urg(a) || String(a.nome).localeCompare(String(b.nome));
  });
}
/** Totais do dia pra quem está em IRRIGAR: lâmina, m³, energia e custo da volta de hoje de cada pivô. */
const TAB_CHUVA_KEY = 'irrigacao_tabela_chuva';
/**
 * Tabela de recomendações: pivôs nas linhas, hoje + até 6 dias nas colunas, a lâmina (déficit em mm) que cada pivô
 * pede no dia se nada for irrigado até lá. Verde abaixo da lâmina mínima, amarelo pede irrigação, vermelho passou da AFD.
 * "E se chover?" desconta a chuva prevista com chance ≥ 50 % (a decisão oficial continua sem contar chuva).
 */
function tabelaRecomendacoes(pivos) {
  const com = pivos.filter((p) => p.decisao && p.decisao !== 'SEM DADOS' && p.projecao && p.projecao.dias && p.projecao.dias.length);
  if (!com.length) return '';
  const comChuva = !!ler(TAB_CHUVA_KEY, false);
  const n = Math.min(6, Math.max.apply(null, com.map((p) => p.projecao.dias.length)));
  const hoje = DADOS && DADOS.resumo ? DADOS.resumo.dia : hojeIso();
  const datas = [hoje].concat(com[0].projecao.dias.slice(0, n).map((d) => d.data));
  // chuva prevista por dia (a maior entre os pivôs da fazenda, normalmente igual pra todos)
  const chuva = datas.map((dt, i) => {
    if (!i) return null;
    let m = null;
    com.forEach((p) => { const d = p.projecao.dias.find((x) => x.data === dt); if (d && (d.chuvaMm || 0) > 0 && (!m || d.chuvaMm > m.mm)) m = { mm: d.chuvaMm, prob: d.probPct, conta: d.chuvaConta }; });
    return m;
  });
  const cab = '<tr><th class="tr-pivo">Pivô</th>' + datas.map((dt, i) => '<th' + (i ? '' : ' class="tr-hoje"') + '><small>' + esc(diaSemana(dt)) + '</small>' + esc(dataBr(dt)) +
    (i ? (chuva[i] ? '<i class="tr-chuva">🌧 ' + br(chuva[i].mm, 0) + ' mm' + (chuva[i].prob != null ? ' · ' + br(chuva[i].prob, 0) + '%' : '') + '</i>' : '<i class="tr-chuva tr-sol">☀</i>') : '<i class="tr-chuva">hoje</i>') + '</th>').join('') + '</tr>';
  const linhas = com.map((p) => {
    const ds = p.projecao.dias;
    const vals = [p.deficit];
    let def = p.deficit;
    for (let i = 0; i < n; i++) {
      const d = ds[i]; if (!d) { vals.push(null); continue; }
      if (!comChuva) { vals.push(d.deficit); continue; }
      // ETc do dia = quanto o déficit "sem chuva" subiu; com chuva, desconta o que a previsão conta
      const etc = Math.max(0, d.deficit - (i ? ds[i - 1].deficit : p.deficit));
      def = Math.max(0, Math.min(p.cad || Infinity, def + etc - (d.chuvaConta || 0)));
      vals.push(def);
    }
    const cls = (v) => v == null ? '' : v >= p.afd ? 'tr-ruim' : p.laminaMinimaMm != null && v >= p.laminaMinimaMm ? 'tr-irrigar' : 'tr-ok';
    return '<tr><td class="tr-pivo"><b>' + esc(p.nome) + '</b><small>' + esc(p.cultura) + (p.laminaMinimaMm != null ? ' · mín. ' + br(p.laminaMinimaMm, 0) : '') + '</small></td>' +
      vals.map((v, i) => '<td' + (i ? '' : ' class="tr-hoje"') + '>' + (v == null ? '' : '<span class="tr-cel ' + cls(v) + '">' + br(v, 0) + ' mm</span>') + '</td>').join('') + '</tr>';
  }).join('');
  return '<div class="card tab-rec"><div class="row"><h2>' + ico('calendario') + ' Recomendações · ' + (n + 1) + ' dias</h2>' +
    '<label class="tr-toggle"><input type="checkbox" data-act="tab-chuva"' + (comChuva ? ' checked' : '') + '> E se chover?</label></div>' +
    '<div class="tab-rolagem"><table class="tabela-rec">' + cab + linhas + '</table></div>' +
    '<p class="muted tr-nota">Lâmina (mm) que o solo pede em cada dia se nada for irrigado até lá' + (comChuva ? ', descontando a chuva prevista com chance ≥ 50%' : '; a chuva prevista fica só no cabeçalho') + '. Verde: abaixo da lâmina mínima · amarelo: irrigar · vermelho: passou da AFD.</p></div>';
}
function totaisHoje(pivos) {
  const irr = pivos.filter((p) => p.decisao === 'IRRIGAR');
  if (!irr.length) return '';
  let mm = 0, m3 = 0, kwh = 0, rs = 0, semEq = 0, temM3 = false;
  irr.forEach((p) => {
    if (!p.rec) { semEq++; return; }
    mm += p.rec.laminaBrutaMm; kwh += p.rec.energiaKwh; rs += p.rec.custoRs;
    const area = p.raioM > 0 ? (Math.PI * p.raioM * p.raioM * ((p.anguloGraus || 360) / 360)) / 10000 : null;
    if (area) { m3 += p.rec.laminaBrutaMm * area * 10; temM3 = true; }
  });
  const ordem = ordenarPivos(irr);
  return '<div class="totais-hoje"><span class="tot-rot">Pra hoje</span>' +
    '<span class="chip">' + irr.length + ' pivô' + (irr.length > 1 ? 's' : '') + '</span>' +
    (mm ? '<span class="chip"><b>' + br(mm, 0) + '</b> mm brutos</span>' : '') +
    (temM3 ? '<span class="chip"><b>' + br(m3, 0) + '</b> m³</span>' : '') +
    (kwh ? '<span class="chip"><b>' + br(kwh, 0) + '</b> kWh</span><span class="chip">R$ <b>' + br(rs, 0) + '</b></span>' : '') +
    (semEq ? '<span class="chip">' + semEq + ' sem equipamento</span>' : '') +
    (irr.length > 1 ? '<span class="tot-ordem">Ordem: ' + ordem.map((p, i) => (i + 1) + 'º ' + esc(p.nome) + ' <small>(' + br(p.afd > 0 ? (p.deficit / p.afd) * 100 : 0, 0) + '% da AFD)</small>').join(' · ') + '</span>' : '') +
    '</div>';
}
/** Cartões da tela Hoje ficam recolhidos; o toque no cabeçalho abre. Guarda quais estão abertos. */
const ABERTOS = new Set(ler('irrigacao_abertos', []));
function cardAberto(chave) { return ABERTOS.has(chave); }
function alternarCard(chave) { if (ABERTOS.has(chave)) ABERTOS.delete(chave); else ABERTOS.add(chave); grava('irrigacao_abertos', Array.from(ABERTOS)); }
/** Monta o cartão recolhível: `cab` sempre visível (com a seta), `corpo` só quando aberto. */
function cardRecolhivel(cls, chave, cab, corpo) {
  const ab = cardAberto(chave);
  return '<div class="card recolhivel ' + cls + (ab ? ' aberto' : '') + '"><div class="card-cab" data-act="abrir-card" data-chave="' + esc(chave) + '" role="button" aria-expanded="' + (ab ? 'true' : 'false') + '">' + cab +
    '<span class="seta">' + ico('chevron') + '</span></div><div class="card-corpo"' + (ab ? '' : ' hidden') + '>' + corpo + '</div></div>';
}
/** Painel do piscinão: volume atual, movimento do dia, consumo previsto com a previsão do tempo e sugestão. */
function cardReservatorio(b) {
  const st = b.semaforo || 'sem';
  const temVol = b.volumeM3 != null;
  const pct = temVol ? Math.max(0, Math.min(100, b.pct)) : 0;
  const reserva = b.volumeUtilM3 > 0 ? Math.min(100, (b.reservaMinM3 / b.volumeUtilM3) * 100) : 0;
  const saldo = b.saldoHojeM3 || 0;
  const dias = b.diasAutonomia != null ? '<b>' + br(b.diasAutonomia, 1) + '</b><em>dias de irrigação</em>' : temVol ? '<b>cobre</b><em>' + (b.diasAteEncher != null ? 'enche em ' + br(b.diasAteEncher, 1) + ' d' : 'reposição ≥ consumo') + '</em>' : '<b>—</b><em>lance o nível</em>';
  const proj = b.projecao || [];
  const maxVol = Math.max(b.volumeUtilM3 || 0, 1);
  const grafico = proj.length ? '<div class="res-proj"><small>Próximos dias (previsão do tempo)</small><div class="res-barras">' + proj.map((d) => {
    const hv = d.volumeM3 != null ? Math.max(2, (d.volumeM3 / maxVol) * 100) : 0;
    const ruim = d.volumeM3 != null && d.volumeM3 <= b.reservaMinM3;
    return '<div class="res-dia" title="' + esc(dataBr(d.data)) + ': sai ' + br(d.consumoM3, 0) + ' m³, entra ' + br(d.entradaM3, 0) + ' m³' + (d.chuvaMm ? ', chuva ' + br(d.chuvaMm, 1) + ' mm' : '') + '"><div class="res-col">' + (d.volumeM3 != null ? '<span class="' + (ruim ? 'ruim' : '') + '" style="height:' + hv.toFixed(0) + '%"></span>' : '') + '</div>' +
      '<b>−' + br(d.consumoM3 / 1000, 1) + '</b><small>' + esc(dataBr(d.data).slice(0, 5)) + (d.chuvaMm >= 2 ? ' ' + ico('chuva') : '') + '</small></div>';
  }).join('') + '</div><small class="muted">Barras: volume previsto ao fim do dia (mil m³ de consumo embaixo). Consumo = Kc × ET₀ prevista, descontada a chuva prevista.' + (b.chegaNaReservaEm ? ' <b style="color:var(--red)">Chega na reserva em ' + esc(dataBr(b.chegaNaReservaEm)) + '.</b>' : '') + '</small></div>' : '';
  const cab = '<div class="row"><div><h2>' + ico('agua') + ' ' + esc(b.nome) + '</h2><div class="tags"><span class="tag">piscinão</span>' +
    (b.pivos && b.pivos.length ? '<span class="tag">' + esc(b.pivos.join(', ')) + '</span>' : '<span class="tag">sem pivô ligado</span>') + '</div></div>' +
    '<span class="badge ' + (st === 'ruim' ? 'irrigar' : st === 'atencao' ? 'atencao' : st === 'bom' ? 'nao' : 'sem') + '">' + (temVol ? br(b.pct, 0) + '%' : 'sem nível') + '</span></div>' +
    '<div class="bar agua" title="Volume em relação ao útil"><span style="width:' + pct.toFixed(1) + '%"></span>' + (reserva > 0 ? '<i style="left:' + reserva.toFixed(1) + '%"></i>' : '') + '</div>' +
    '<div class="bar-rotulos"><span>' + (temVol ? 'Atual <b>' + br(b.volumeM3, 0) + ' m³</b>' : 'nível não lançado') + '</span><span>útil ' + br(b.volumeUtilM3, 0) + (b.reservaMinM3 ? ' · reserva ' + br(b.reservaMinM3, 0) : '') + ' m³</span></div>' +
    '<p class="linha-resumo">' + (temVol ? 'Hoje: saiu <b>' + br(b.saidaHojeM3, 0) + '</b> · entrou <b>' + br(b.entradaHojeM3, 0) + '</b> · saldo <b class="' + (saldo < 0 ? 'neg' : 'pos') + '">' + (saldo >= 0 ? '+' : '−') + br(Math.abs(saldo), 0) + ' m³</b>' + (b.diasAutonomia != null ? ' · água pra <b>' + br(b.diasAutonomia, 1) + ' d</b>' : '') : 'Lance o nível pra ver volume, saldo e autonomia') + '</p>';
  const corpo = '<div class="kpis res-dia-kpis"><div><small>Saída hoje</small><b>' + br(b.saidaHojeM3, 0) + '</b><em>m³ irrigados</em></div><div><small>Entrada hoje</small><b>' + br(b.entradaHojeM3, 0) + '</b><em>m³ da bomba</em></div>' +
    '<div class="' + (saldo < 0 ? 'neg' : 'pos') + '"><small>Saldo do dia</small><b>' + (saldo >= 0 ? '+' : '−') + br(Math.abs(saldo), 0) + '</b><em>m³</em></div><div><small>Água pra</small>' + dias + '</div></div>' +
    '<div class="kpis"><div><small>Pivôs puxam</small><b>' + br(b.demandaDiaM3, 0) + '</b><em>m³/dia (ETc de hoje)</em></div><div><small>Consumo previsto</small><b>' + (b.consumoPrevistoDiaM3 != null ? br(b.consumoPrevistoDiaM3, 0) : '—') + '</b><em>m³/dia, próx. ' + (proj.length || 0) + ' d</em></div>' +
    '<div><small>Pedem hoje</small><b>' + br(b.pedidoHojeM3, 0) + '</b><em>m³' + (b.cobreHoje === false ? ' · faltam ' + br(b.faltaHojeM3, 0) : '') + '</em></div><div><small>Bomba sugerida</small><b>' + (b.horasBombaSugeridas != null ? br(b.horasBombaSugeridas, 1) + ' h' : '—') + '</b><em>por dia</em></div></div>' +
    grafico +
    (b.sugestao ? '<p class="sugestao-res">' + ico('ok') + ' ' + esc(b.sugestao) + '</p>' : '') +
    (b.alertas && b.alertas.length ? '<ul class="alertas">' + b.alertas.map((a) => '<li>' + ico('alerta') + ' ' + esc(a) + '</li>').join('') + '</ul>' : '') +
    '<p class="muted" style="margin-top:8px">' + (b.nivel ? 'Nível <b>' + br(b.nivel.pct, 0) + '%</b> lançado ' + esc(dataBr(b.nivel.data)) + (b.diasDesdeNivel ? ' (há ' + b.diasDesdeNivel + ' d: + ' + br(b.reposicaoDesdeNivelM3, 0) + ' m³ de bomba − ' + br(b.retiradoDesdeNivelM3, 0) + ' m³ puxados)' : '') : 'Lance o nível em Lançar → Nível do piscinão.') +
    ' · <a href="#/lancar" data-act="lancar-nivel">lançar nível</a></p>';
  return cardRecolhivel('reservatorio sem-' + st, 'res:' + b.nome, cab, corpo);
}
/* ================= CLIMA (estação agora, previsão, histórico do tempo) ================= */
let CLIMA = null;
V.clima = function () {
  if (!DADOS) return semDados();
  const r = DADOS.resumo || {};
  return (cardEstacao() || '<div class="card vazio">A estação ainda não mandou nenhuma leitura.</div>') +
    cardRosa24h() +
    (cardPrevisao(r.dia) || cardSemPrevisao()) +
    cardBoletim(r.dia) +
    '<div id="card-inmet">' + cardInmet() + '</div>' +
    '<div class="card"><div class="row"><h2>Últimos 30 dias na estação</h2><span class="muted">toque pra ver o dia</span></div><div id="grafico-clima">' + (CLIMA ? graficoClima(CLIMA) : '<div class="esqueleto"><div class="sk sk-t"></div><div class="sk"></div><div class="sk sk-c"></div></div>') + '</div></div>';
};
let CLIMA_DE = '';   // fazenda + hora da última busca do histórico de 30 dias (reaproveitado por 10 min)
V.clima_depois = async function () {
  if (V.hoje_depois) V.hoje_depois();
  const arq = $('#bol-arquivo'); if (arq) arq.addEventListener('change', () => { if (arq.files && arq.files[0]) importarBoletim(arq.files[0]); arq.value = ''; });
  ligarHoverClima();   // gráfico já desenhado do cache
  const ps = pivosCadastro();
  if (!ps.length || !syncUrl()) return;
  // o histórico de 30 dias muda uma vez por dia (18h): não precisa buscar de novo a cada entrada na tela
  const chave = chaveAtual() + '|' + (DADOS && DADOS.resumo ? DADOS.resumo.calculadoEm : '');
  if (CLIMA && CLIMA_DE.startsWith(chave + '|') && Date.now() - Number(CLIMA_DE.split('|').pop()) < 10 * 60 * 1000) return;
  try {
    const r = await chamar('GET', { acao: 'historico', pivo: ps[0].nome, dias: 30, fazenda: chaveAtual() });
    if (r && r.ok && r.historico) { CLIMA = r.historico.clima || []; CLIMA_DE = chave + '|' + Date.now(); const el = $('#grafico-clima'); if (el) { el.innerHTML = graficoClima(CLIMA) || '<div class="vazio">Sem dias calculados ainda.</div>'; ligarHoverClima(); } const ci = $('#card-inmet'); if (ci) ci.innerHTML = cardInmet(); }
  } catch (e) { const el = $('#grafico-clima'); if (el) el.innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; }
};
/** Cartão de um pivô na tela Hoje: o essencial em cima, o resto em "detalhes". */
/** Relatório meteorológico do ciclo (graus-dia, luz, sol, chuva, ET₀, extremos) em chips. */
function blocoCiclo(c, compacto) {
  if (!c) return '';
  const gd = '<div><small>Graus-dia</small><b>' + br(c.grausDia, 0) + '</b><em>' + (c.grausDiaCiclo ? br((c.fracaoGrausDia || 0) * 100, 0) + '% de ' + br(c.grausDiaCiclo, 0) : c.tBaseC != null ? 'base ' + c.tBaseC + ' °C' : '') + '</em></div>';
  const luz = '<div><small>Luz (fotoperíodo)</small><b>' + br(c.fotoperiodoHojeH, 1) + '<em style="display:inline"> h/dia</em></b><em>' + br(c.fotoperiodoAcumH, 0) + ' h no ciclo</em></div>';
  const sol = c.horasSolAcumH != null ? '<div><small>Horas de sol</small><b>' + br(c.horasSolAcumH, 0) + '</b><em>' + (c.horasSolHojeH != null ? br(c.horasSolHojeH, 1) + ' h hoje' : 'pela estação') + '</em></div>' : '';
  const chuva = '<div><small>Chuva no ciclo</small><b>' + br(c.chuvaMm, 0) + '<em style="display:inline"> mm</em></b><em>' + c.diasComChuva + ' dia' + (c.diasComChuva === 1 ? '' : 's') + ' · ET₀ ' + br(c.et0Mm, 0) + ' mm</em></div>';
  return '<div class="kpis kpis-ciclo">' + gd + luz + sol + chuva + '</div>' +
    (compacto ? '' : '<div class="chips"><span class="chip">' + (c.dias - 1) + ' dias desde o plantio' + (c.faltamDias >= 0 ? ' · faltam <b>' + c.faltamDias + '</b>' : ' · <b>ciclo encerrado</b> há ' + (-c.faltamDias) + ' d') + '</span>' +
      (c.tminAbs != null ? '<span class="chip">Extremos <b>' + br(c.tminAbs, 0) + '–' + br(c.tmaxAbs, 0) + ' °C</b> · média ' + br(c.tmedia, 1) + '</span>' : '') +
      (c.diasQuentes ? '<span class="chip chip-ruim"><b>' + c.diasQuentes + '</b> dia' + (c.diasQuentes === 1 ? '' : 's') + ' acima de 32 °C</span>' : '') +
      (c.diasFrios ? '<span class="chip"><b>' + c.diasFrios + '</b> dia' + (c.diasFrios === 1 ? '' : 's') + ' abaixo de 10 °C</span>' : '') +
      (c.diasComClima < c.dias ? '<span class="chip">clima de <b>' + c.diasComClima + '</b> dos ' + c.dias + ' dias</span>' : '') + '</div>');
}
/** Linha do ciclo no cartão: dia do ciclo sobre o total, com barrinha. */
function linhaCiclo(p) {
  if (p.das == null || !(p.fimCicloDas > 0)) return '';
  const frac = Math.max(0, Math.min(1, p.das / p.fimCicloDas));
  const faltam = p.fimCicloDas - p.das;
  return '<div class="ciclo-linha"><span>Ciclo</span><div class="ciclo-tr"><i style="width:' + (frac * 100).toFixed(1) + '%"></i></div><span class="num"><b>' + esc(p.das) + '</b>/' + esc(p.fimCicloDas) + (faltam >= 0 ? ' · faltam ' + faltam + ' d' : ' · encerrado') + '</span></div>';
}
/**
 * Água no solo em % da CAD, com as quatro faixas (déficit · irrigar · adequado · saturado) e a seta onde o pivô está.
 * Vermelho até a AFD (estresse), amarelo da AFD até a lâmina mínima (pede irrigação), verde adequado, azul quase cheio.
 */
function barraAgua(p) {
  const cad = p.cad > 0 ? p.cad : 0;
  if (!cad) return '<div class="bar-rotulos"><span>Déficit <b>' + br(p.deficit, 1) + ' mm</b></span><span>AFD ' + br(p.afd, 1) + ' mm</span></div>';
  const cl = (x) => Math.max(0, Math.min(100, x));
  const pct = cl(((cad - p.deficit) / cad) * 100);
  const limAfd = cl(((cad - p.afd) / cad) * 100);
  const limMin = p.laminaMinimaMm != null ? cl(((cad - p.laminaMinimaMm) / cad) * 100) : limAfd;
  const a = limAfd, b = Math.max(limAfd, limMin), c = 96;
  const zona = p.decisao === 'IRRIGAR' ? (p.deficit >= p.afd ? 'deficit' : 'irrigar') : pct >= c ? 'saturado' : p.deficit >= p.afd ? 'deficit' : 'adequado';
  const nome = { deficit: 'déficit', irrigar: 'irrigar', adequado: 'adequado', saturado: 'saturado' }[zona];
  // marcas em mm em cima da barra: 0 (murcha) à esquerda, CAD à direita e o risco da AFD onde ela cai; perto das pontas o rótulo encosta nelas
  const posAfd = a < 18 ? 'perto-esq' : a > 80 ? 'perto-dir' : '';
  return '<div class="agua" title="Água disponível no solo: ' + br(pct, 0) + '% da CAD de ' + br(cad, 1) + ' mm">' +
    '<div class="agua-marcas"><span class="m-esq">murcha 0</span><span class="m-afd ' + posAfd + '" style="left:' + a.toFixed(1) + '%">AFD ' + br(p.afd, 0) + ' mm</span><span class="m-dir">CAD ' + br(cad, 0) + ' mm</span></div>' +
    '<div class="agua-trilho" style="background:linear-gradient(90deg,var(--red) 0 ' + a.toFixed(1) + '%,var(--amber) ' + a.toFixed(1) + '% ' + b.toFixed(1) + '%,var(--green) ' + b.toFixed(1) + '% ' + c + '%,var(--blue) ' + c + '% 100%)">' +
    '<i class="agua-tick" style="left:' + a.toFixed(1) + '%"></i>' + (b > a + 1 ? '<i class="agua-tick fina" style="left:' + b.toFixed(1) + '%"></i>' : '') +
    '<i class="agua-seta" style="left:' + pct.toFixed(1) + '%"></i></div>' +
    '<div class="agua-rotulo"><span><b>' + br(pct, 0) + '%</b> <em class="zona zona-' + zona + '">' + nome + '</em></span><span class="muted">Déficit <b>' + br(p.deficit, 1) + ' mm</b> · AFD ' + br(p.afd, 1) + (p.laminaMinimaMm != null ? ' · mín. ' + br(p.laminaMinimaMm, 0) : '') + ' mm</span></div></div>';
}
/** Faixa de 5 dias do pivô: hoje + 4 dias da projeção "com chuva" (✓ aguenta · 💧 irrigar · 🌧 chuva que segura). */
/** Projeção com os campos novos ("com chuva"); planilha antiga só manda `deficit`: completa pelo déficit sem chuva. */
function projecaoCompleta(p) {
  const pj = p.projecao;
  if (!pj || !pj.dias || !pj.dias.length) return null;
  if (pj.dias[0].acao) return Object.assign({ horizonte: pj.dias.length }, pj);
  const lam = p.laminaMinimaMm;
  const dias = pj.dias.map((d) => ({ data: d.data, deficit: d.deficit, chuvaMm: 0, probPct: null, chuvaConta: 0, deficitComChuva: d.deficit, acao: lam != null && d.deficit >= lam ? 'irrigar' : 'ok', irrigarMm: lam != null && d.deficit >= lam ? d.deficit : null }));
  return Object.assign({}, pj, { dias, horizonte: dias.length, proximaComChuva: pj.proximaIrrigacao, emDiasComChuva: pj.emDias, antiga: true });
}
function faixaDias(p) {
  const pj = projecaoCompleta(p);
  if (!pj) return '';
  const hojeIso = DADOS && DADOS.resumo ? DADOS.resumo.dia : '';
  const rot = (iso) => '<small>' + esc(diaSemana(iso)) + ' ' + esc(String(Number(iso.slice(8, 10)))) + '</small>';
  const tiles = [];
  if (p.decisao === 'IRRIGAR') tiles.push('<div class="dia irriga hoje" title="Hoje: irrigar">' + rot(hojeIso) + '<b>💧 ' + br(p.rec ? p.rec.laminaBrutaMm : p.deficit, 0) + '</b><em>' + (p.rec ? br(p.rec.percentimetroPct, 0) + '% · ' + (p.rec.voltas > 1 ? p.rec.voltas + ' voltas' : horas(p.rec.tempoVoltaH)) : 'irrigar') + '</em></div>');
  else if (p.decisao === 'SEM DADOS') tiles.push('<div class="dia sem hoje" title="Hoje: sem dados">' + rot(hojeIso) + '<b>?</b><em>sem dados</em></div>');
  else tiles.push('<div class="dia ok hoje" title="Hoje: não irriga">' + rot(hojeIso) + '<b>✓</b><em>' + br(p.deficit, 0) + ' mm</em></div>');
  pj.dias.slice(0, 4).forEach((d) => {
    const tt = esc(dataBr(d.data)) + ': déficit ' + br(d.deficitComChuva, 1) + ' mm' + (d.chuvaMm ? ' · chuva prevista ' + br(d.chuvaMm, 1) + ' mm' + (d.probPct != null ? ' (' + br(d.probPct, 0) + '%)' : '') + (d.chuvaConta ? '' : ', não conta') : '');
    if (d.acao === 'irrigar') tiles.push('<div class="dia irriga" title="' + tt + '">' + rot(d.data) + '<b>💧 ' + br(d.irrigarMm, 0) + '</b><em>irrigar</em></div>');
    else if (d.acao === 'chuva') tiles.push('<div class="dia chuva" title="' + tt + '">' + rot(d.data) + '<b>🌧 ' + br(d.chuvaMm, 0) + '</b><em>' + (d.probPct != null ? br(d.probPct, 0) + '%' : 'chuva') + '</em></div>');
    else tiles.push('<div class="dia ok" title="' + tt + '">' + rot(d.data) + '<b>✓</b><em>' + br(d.deficitComChuva, 0) + ' mm' + (d.chuvaMm >= 1 ? ' 🌧' : '') + '</em></div>');
  });
  return '<div class="faixa-dias">' + tiles.join('') + '</div>' + fraseFaixa(p, pj) + fraseCenario(p, pj) +
    (pj.antiga ? '<p class="muted" style="margin-top:4px">Planilha antiga: a faixa não conta a chuva prevista. Cole o Code.gs/Motor.gs novos.</p>' : '');
}
/** Frase embaixo da faixa: quando vai precisar, com e sem a chuva prevista. */
function fraseFaixa(p, pj) {
  const dia = (iso) => '<b>' + esc(diaSemana(iso)) + ' ' + esc(dataBr(iso).slice(0, 5)) + '</b>';
  const chuva = pj.dias.find((d) => d.chuvaConta > 0);
  const sem = pj.proximaIrrigacao && pj.proximaIrrigacao !== (DADOS && DADOS.resumo ? DADOS.resumo.dia : '') ? pj.proximaIrrigacao : null;
  const com = pj.proximaComChuva;
  let t;
  if (p.decisao === 'IRRIGAR') t = com ? 'Irrigando hoje, a próxima fica pra ' + dia(com) + (chuva ? ' (já contando a chuva de ' + esc(diaSemana(chuva.data)) + ')' : '') + '.' : 'Irrigando hoje, não precisa de novo nos próximos ' + pj.horizonte + ' dias' + (chuva ? ', contando a chuva de ' + esc(diaSemana(chuva.data)) : '') + '.';
  else if (!chuva) t = sem ? 'Próxima irrigação ' + dia(sem) + ', sem chuva pelo caminho.' : 'Sem irrigação nos próximos ' + pj.horizonte + ' dias.';
  else if (com === sem) t = sem ? 'A chuva de ' + esc(diaSemana(chuva.data)) + ' não muda nada: irriga ' + dia(sem) + '.' : 'Sem irrigação nos próximos ' + pj.horizonte + ' dias, com ou sem a chuva de ' + esc(diaSemana(chuva.data)) + '.';
  else if (com) t = 'Com a chuva de ' + esc(diaSemana(chuva.data)) + ', aguenta até ' + dia(com) + '.' + (sem ? ' Sem ela, irriga ' + dia(sem) + '.' : '');
  else t = 'Com a chuva de ' + esc(diaSemana(chuva.data)) + ', não irriga nos próximos ' + pj.horizonte + ' dias.' + (sem ? ' Sem ela, irriga ' + dia(sem) + '.' : '');
  return '<p class="faixa-frase">' + t + '</p>';
}
/** Plano de reposição quando o déficit não cabe numa volta: N voltas iguais rodando direto, capacidade diária e dias pra zerar. */
function blocoPlano(r) {
  if (!r || !(r.voltas > 1) && r.diasParaRepor !== null) return '';
  if (!r.voltas) return '';
  const venc = r.saldoDiaMm == null ? '' : r.diasParaRepor == null
    ? '<li class="ruim">' + ico('alerta') + ' O pivô aplica <b>' + br(r.capacidadeDiaLiquidaMm, 1) + ' mm/dia</b> líquidos e a cultura consome mais: rodando direto ele só acompanha, o déficit não baixa. Veja se vale a pena chuva/replantio ou aceitar o estresse.</li>'
    : '<li>Aplica <b>' + br(r.capacidadeDiaLiquidaMm, 1) + ' mm/dia</b> líquidos; sobra <b>' + br(r.saldoDiaMm, 1) + ' mm/dia</b> sobre o consumo → déficit zera em <b>≈ ' + Math.ceil(r.diasParaRepor) + ' dias</b> rodando direto.</li>';
  if (!(r.voltas > 1)) return venc ? '<ul class="plano">' + venc + '</ul>' : '';
  return '<div class="plano-card"><b>📋 Plano: ' + r.voltas + ' voltas de ' + br(r.laminaBrutaMm, 1) + ' mm a ' + br(r.percentimetroPct, 0) + '%</b>, uma atrás da outra (' + horas(r.tempoVoltaH) + ' cada)' +
    '<ul class="plano"><li>Rodando direto: <b>' + br(r.tempoTotalH / 24, 1) + ' dias</b> · ' + br(r.energiaTotalKwh, 0) + ' kWh · <b>R$ ' + br(r.custoTotalRs, 0) + '</b> no total.</li>' + venc + '</ul>' +
    '<small class="muted">O percentímetro não muda quanto o pivô aplica por dia, só a lâmina de cada passada. Cada volta vale uma irrigação lançada.</small></div>';
}
/** Irrigação já lançada hoje neste pivô (na planilha ou na fila), em mm líquidos; null se nenhuma. */
function lancadoHoje(nome) {
  const hoje = hojeIso();
  let mm = 0, tem = false;
  fila().filter((x) => x.op === 'lancar' && x.d.tipo === 'irrigacao' && x.d.pivo === nome && x.d.data === hoje).forEach((x) => { tem = true; const v = itemDeFila(x).valores[0]; if (isFinite(v)) mm += v; });
  lancs().filter((l) => l.tipo === 'irrigacao' && l.pivo === nome && l.data === hoje).forEach((l) => { tem = true; mm += Number(l.valores[0]) || 0; });
  return tem ? mm : null;
}
/** Botão "Lancei a volta": registra a irrigação de hoje com o percentímetro recomendado, sem sair do cartão. */
function blocoLancei(p) {
  if (!p.rec) return '';
  const feito = lancadoHoje(p.nome);
  if (feito != null) return '<p class="lancei-feito">' + ico('ok') + ' Lançado hoje: <b>' + br(feito, 1) + ' mm</b> líquidos · <a href="#/lancar">ver lançamentos</a></p>';
  const l = laminaDoPct(p.nome, Math.round(p.rec.percentimetroPct));
  const liq = l ? l.liquidaMm : p.rec.laminaBrutaMm * ((numBR((pivosCadastro().find((x) => x.nome === p.nome) || {}).eficienciaPct) || 85) / 100);
  return '<div class="lancei" data-pivo="' + esc(p.nome) + '"><button type="button" class="btn btn-primary btn-block" data-act="lancei">' + ico('ok') + ' Lancei a volta de hoje</button>' +
    '<div class="lancei-conf" hidden><p>Registrar irrigação de <b>' + esc(dataBr(hojeIso())) + '</b> no <b>' + esc(p.nome) + '</b>: percentímetro <b>' + br(p.rec.percentimetroPct, 0) + '%</b> ≈ <b>' + br(liq, 1) + ' mm</b> líquidos' + (p.rec.voltas > 1 ? ' (1 das ' + p.rec.voltas + ' voltas do plano)' : '') + '.</p>' +
    '<div class="toolbar" style="margin:0"><button type="button" class="btn btn-primary btn-sm" data-act="lancei-ok" data-pct="' + Math.round(p.rec.percentimetroPct) + '" data-mm="' + (l ? '' : liq.toFixed(1)) + '">Confirmar</button><button type="button" class="btn btn-outline btn-sm" data-act="lancei-nao">Cancelar</button><a class="muted" href="#/lancar" style="margin-left:auto;font-size:12px">outro valor</a></div></div></div>';
}
/** Soma dias a uma data ISO. */
function somarDiasIso(iso, n) { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
/** Dias corridos entre duas datas ISO (b − a). */
function diasEntreIso(a, b) { return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5); }
const MEDICAO_DIFERENCA_AVISO_MM = 5, MEDICAO_AVISO_DIAS = 30;
/** Já existe irrigação lançada "pela medição" dessa data neste pivô (na planilha ou na fila)? */
function lancadoPelaMedicao(nome, dataMed) {
  const marca = 'pela medição de ' + dataBr(dataMed);
  return fila().some((x) => x.op === 'lancar' && x.d.tipo === 'irrigacao' && x.d.pivo === nome && (x.d.obs || '').indexOf(marca) >= 0) ||
    lancs().some((l) => l.tipo === 'irrigacao' && l.pivo === nome && String((l.valores || [])[1] || '').indexOf(marca) >= 0);
}
/** Solo do pivô numa linha: CC, PMP, raiz de hoje, CAD, AFD e déficit — tudo em números, sem barra. */
function linhaSolo(p) {
  const c = pivosCadastro().find((x) => x.nome === p.nome) || {};
  const cc = numBR(c.cc), pmp = numBR(c.pmp);
  const temSolo = cc != null && pmp != null && cc > pmp;
  const raiz = temSolo && p.cad > 0 ? p.cad / ((cc - pmp) / 10) : null;
  return '<div class="solo-linha">' + (temSolo ? '<span>CC <b>' + br(cc, 0) + '%</b></span><span>PMP <b>' + br(pmp, 0) + '%</b></span>' : '') +
    (raiz ? '<span>Raiz <b>' + br(raiz, 0) + ' cm</b></span>' : '') + '<span>CAD <b>' + br(p.cad, 0) + ' mm</b></span><span>AFD <b>' + br(p.afd, 0) + ' mm</b></span>' +
    '<span>Déficit <b>' + br(p.deficit, 1) + ' mm</b></span>' + (p.laminaMinimaMm != null ? '<span>Mín. <b>' + br(p.laminaMinimaMm, 0) + ' mm</b></span>' : '') + '</div>';
}
/** O outro cenário, em uma frase: se não irrigar hoje, quanto cada dia vai pedir (déficit sem irrigação e sem chuva); se irrigar hoje, quanto cai. */
function fraseCenario(p, pj) {
  if (!pj || !pj.dias || !pj.dias.length) return '';
  const ds = pj.dias.slice(0, 3);
  const dia = (iso) => esc(diaSemana(iso));
  if (p.decisao === 'IRRIGAR') return '<p class="faixa-frase cenario">Se <b>não</b> irrigar hoje: ' + ds.map((d) => dia(d.data) + ' <b>' + br(d.deficit, 0) + ' mm</b>').join(' · ') + '.</p>';
  if (p.decisao !== 'NÃO IRRIGAR' || !(p.deficit >= 2)) return '';
  return '<p class="faixa-frase cenario">Irrigando hoje (' + br(p.deficit, 1) + ' mm): ' + ds.map((d) => dia(d.data) + ' <b>' + br(Math.max(0, d.deficit - p.deficit), 0) + ' mm</b>').join(' · ') + '.</p>';
}
/** A última medição de umidade achou o solo bem diferente da conta: mostra a diferença e, se estava mais úmido, deixa lançar a irrigação que faltou. */
function blocoMedicao(p) {
  const m = p.ultimaMedicao;
  if (!m || m.diferencaMm == null || Math.abs(m.diferencaMm) < MEDICAO_DIFERENCA_AVISO_MM || diasEntreIso(m.data, hojeIso()) > MEDICAO_AVISO_DIAS) return '';
  const dif = Math.abs(m.diferencaMm);
  if (m.diferencaMm < 0) return '<div class="medicao-dif seca"><p>' + ico('solo') + ' Medição de <b>' + esc(dataBr(m.data)) + '</b>: o solo estava <b>' + br(dif, 1) + ' mm mais seco</b> do que a conta dizia. Confira a irrigação lançada e o volume do pluviômetro.</p></div>';
  if (lancadoPelaMedicao(p.nome, m.data)) return '<div class="medicao-dif"><p>' + ico('ok') + ' Medição de <b>' + esc(dataBr(m.data)) + '</b>: a irrigação que faltava já foi lançada. O balanço se ajusta no próximo recálculo.</p></div>';
  return '<div class="medicao-dif" data-pivo="' + esc(p.nome) + '"><p>' + ico('solo') + ' Medição de <b>' + esc(dataBr(m.data)) + '</b>: o solo estava <b>' + br(dif, 1) + ' mm mais úmido</b> do que a conta dizia. Provável irrigação ou chuva não lançada desde a medição anterior.</p>' +
    '<div class="toolbar" style="margin:0"><button type="button" class="btn btn-outline btn-sm" data-act="medicao-lancar" data-pivo="' + esc(p.nome) + '" data-mm="' + dif.toFixed(1) + '" data-data="' + esc(somarDiasIso(m.data, -1)) + '" data-med="' + esc(m.data) + '">' + ico('chuveiro') + ' Lançar irrigação de ' + br(dif, 1) + ' mm</button>' +
    '<a class="muted" href="#/lancar" style="margin-left:auto;font-size:12px">foi chuva? lance a medição</a></div></div>';
}
function cardPivo(p, ordem) {
  if (!p.decisao) {
    const talhao = p.semBalanco || /^t/i.test(String(p.tipo || ''));
    const cabT = '<div class="row"><div><h2>' + (talhao ? ico('solo') + ' ' : '') + esc(p.nome) + '</h2><div class="tags"><span class="tag">' + esc(p.cultura) + '</span>' +
      (talhao ? '<span class="tag">talhão</span>' : '') + (p.das != null ? '<span class="tag">' + esc(p.das) + ' DAS</span>' : '') + '</div></div>' + (talhao ? '<span class="badge sem">ciclo</span>' : '') + '</div>' +
      '<p class="linha-resumo">' + (p.ciclo ? 'Graus-dia <b>' + br(p.ciclo.grausDia, 0) + '</b>' + (p.ciclo.fracaoGrausDia != null ? ' (' + br(p.ciclo.fracaoGrausDia * 100, 0) + '% do ciclo)' : '') + ' · sol <b>' + br(p.ciclo.horasSolAcumH || 0, 0) + ' h</b> · chuva <b>' + br(p.ciclo.chuvaMm, 0) + ' mm</b>' + (p.ciclo.faltamDias >= 0 ? ' · faltam <b>' + p.ciclo.faltamDias + ' d</b>' : '') : esc(p.aviso || 'sem cálculo')) + '</p>';
    const corpoT = (p.ciclo ? blocoCiclo(p.ciclo) : '') + (p.ciclo && !talhao ? '<p class="muted" style="margin-top:6px">' + esc(p.aviso || '') + '</p>' : '');
    return cardRecolhivel(talhao ? 'sem-ciclo' : 'sem-sem', 'area:' + p.nome, cabT, corpoT);
  }
  const st = semaforo(p);
  const fim = p.fimCicloDas != null && p.das > p.fimCicloDas;
  const pj = p.projecao;
  let principal = '';
  if (p.decisao === 'IRRIGAR') {
    principal = p.rec
      ? '<p class="rec-titulo">Recomendação de hoje: <b>' + br(p.deficit, 1) + ' mm</b> líquidos</p><div class="kpis"><div><small>Percentímetro</small><b>' + br(p.rec.percentimetroPct, 0) + '%</b></div><div><small>Volta</small><b>' + horas(p.rec.tempoVoltaH) + '</b></div>' +
        '<div><small>Lâmina bruta</small><b>' + br(p.rec.laminaBrutaMm, 1) + '</b><em>mm</em></div><div><small>' + (p.rec.ponta ? 'Ligar às ' + esc(p.rec.ponta.inicioSugerido) : 'Energia') + '</small><b>R$ ' + br(p.rec.custoRs, 0) + '</b><em>' + br(p.rec.energiaKwh, 0) + ' kWh' +
        (p.rec.ponta ? ' · na ponta R$ ' + br(p.rec.ponta.custoPiorRs, 0) : '') + '</em></div></div>' +
        (pj && pj.deficitFimVoltaMm != null ? '<p class="muted" style="margin-top:6px">Ao fim da volta o déficit chega a ≈ <b>' + br(pj.deficitFimVoltaMm, 1) + ' mm</b>' + (p.rec.limitado && !p.rec.voltas ? ' · uma volta não repõe tudo' : '') + '.</p>' : '') +
        blocoPlano(p.rec) + blocoLancei(p)
      : '<p class="muted" style="margin-top:8px">Cadastre o equipamento do pivô para ver percentímetro, tempo e custo.</p>';
  }
  // o que o cartão já diz não vira alerta de novo: déficit acima da AFD (selo IRRIGAR + barra d'água) e, quando o bloco
  // Plano aparece, as voltas e a capacidade do pivô; "Só N leituras"/"Clima estimado" ficam só no histórico
  const comPlano = p.decisao === 'IRRIGAR' && p.rec && p.rec.voltas && (p.rec.voltas > 1 || p.rec.diasParaRepor === null);
  const repetido = (a) => (p.decisao === 'IRRIGAR' && / passou da AFD /.test(a)) || (comPlano && (/^Déficit maior do que uma volta repõe/.test(a) || /só acompanha, o déficit não baixa/.test(a)));
  const blocoMed = blocoMedicao(p);
  const alertas = (p.alertas || []).filter((a) => a.indexOf('Só ') !== 0 && a.indexOf('Clima estimado') !== 0 && !repetido(a) && !(blocoMed && a.indexOf('Medição de umidade:') === 0));
  // na frente só o que muda a decisão de hoje; o resto vai para "Detalhes"
  const naFrente = alertas.filter((a) => /AFD|Tensiômetro|Ciclo da cultura|Lâmina mínima|percolação/.test(a));
  const noDetalhe = alertas.filter((a) => naFrente.indexOf(a) < 0);
  const avisos = (p.avisoChuva ? '<ul class="alertas"><li>' + ico('chuva') + ' ' + esc(p.avisoChuva) + '</li></ul>' : '') +
    (naFrente.length ? '<ul class="alertas">' + naFrente.map((a) => '<li>' + ico('alerta') + ' ' + esc(a) + '</li>').join('') + '</ul>' : '');
  const linha = p.decisao === 'IRRIGAR'
    ? 'Hoje: <b>irrigar ' + br(p.deficit, 0) + ' mm</b>' + (p.rec ? ' · percentímetro <b>' + br(p.rec.percentimetroPct, 0) + '%</b> · volta <b>' + horas(p.rec.tempoVoltaH) + '</b>' + (p.rec.voltas > 1 ? ' · <b>' + p.rec.voltas + ' voltas</b> · R$ ' + br(p.rec.custoTotalRs, 0) : ' · R$ ' + br(p.rec.custoRs, 0)) : '')
    : p.decisao === 'SEM DADOS' ? 'Hoje: <b>sem dados</b> da estação'
    : 'Hoje: <b>não irriga</b> · déficit ' + br(p.deficit, 1) + ' mm' + (p.laminaMinimaMm != null ? ' (mín. ' + br(p.laminaMinimaMm, 0) + ')' : '') + (pj && pj.proximaIrrigacao ? ' · próxima <b>' + esc(diaSemana(pj.proximaIrrigacao)) + ' ' + esc(dataBr(pj.proximaIrrigacao)) + '</b>' : pj && pj.dias && pj.dias.length ? ' · nada nos próximos ' + pj.dias.length + ' dias' : '');
  const cab = '<div class="row"><div><h2>' + esc(p.nome) + '</h2><div class="tags"><span class="tag">' + esc(p.cultura) + '</span><span class="tag">' + esc(p.estadio) + '</span><span class="tag">' + esc(p.das) + ' DAS' +
    (p.emergenciaDias ? ' · ' + esc(p.dae) + ' DAE' : '') + '</span>' + (fim ? '<span class="tag tag-erro">ciclo encerrado</span>' : '') + (p.fonte ? '<span class="tag">' + ico('agua') + ' ' + esc(p.fonte) + '</span>' : '') + '</div></div>' +
    '<span class="badge ' + classeDec(p.decisao) + '">' + (ordem ? '<i class="ordem">' + ordem + 'º</i> ' : '') + SEM_ICONE[st] + ' ' + esc(p.decisao) + '</span></div>' +
    linhaCiclo(p) + faixaDias(p) +
    '<p class="linha-resumo">' + linha + (p.avisoChuva ? ' · ' + ico('chuva') + ' chuva prevista' : '') + (naFrente.length ? ' · ' + ico('alerta') + ' ' + naFrente.length + ' alerta' + (naFrente.length > 1 ? 's' : '') : '') + '</p>';
  const corpo = principal + linhaSolo(p) + blocoMed + avisos +
    '<details class="det"><summary>Detalhes</summary>' + barraAgua(p) +
    (p.sensorSolo ? '<p class="muted" style="margin-top:8px">' + ico('solo') + ' Sensor de solo ' + p.sensorSolo.canal + ': <b>' + br(p.sensorSolo.umidadePct, 0) + '%</b>' + (p.sensorSolo.tempC != null ? ' · ' + br(p.sensorSolo.tempC, 1) + ' °C' : '') + ' <span class="muted">(' + esc(dataBr(p.sensorSolo.quando)) + ' ' + esc(String(p.sensorSolo.quando).slice(11, 16)) + ', só informativo)</span></p>' : '') +
    '<div class="chips"><span class="chip">ETc <b>' + br(p.etc, 1) + '</b> mm</span><span class="chip">Kc <b>' + br(p.kc, 2) + '</b></span><span class="chip">CAD <b>' + br(p.cad, 1) + '</b> mm</span>' +
    (p.irrigacao ? '<span class="chip">Irrigado <b>' + br(p.irrigacao, 1) + '</b> mm</span>' : '') + (p.rec && p.decisao === 'IRRIGAR' ? '<span class="chip">Energia <b>' + br(p.rec.energiaKwh, 0) + '</b> kWh</span>' : '') + '</div>' +
    (pj && pj.dias && pj.dias.length ? '<p class="muted" style="margin-top:8px">Déficit previsto (sem chuva): ' + pj.dias.slice(0, 5).map((d) => esc(dataBr(d.data)) + ' <b>' + br(d.deficit, 0) + '</b>').join(' · ') + ' mm</p>' : '') +
    (p.ciclo ? '<h3>Ciclo da cultura</h3>' + blocoCiclo(p.ciclo) : '') +
    (noDetalhe.length ? '<ul class="alertas" style="margin-top:8px">' + noDetalhe.map((a) => '<li>' + ico('alerta') + ' ' + esc(a) + '</li>').join('') + '</ul>' : '') +
    (p.curvaKc ? '<details class="kc-det"><summary class="muted">Curva de Kc do ciclo</summary>' + graficoKc(p.curvaKc, p.das, p.emergenciaDias) + '</details>' : '') +
    (p.diasIncertos ? '<p class="muted" style="margin-top:8px">ℹ️ ' + esc(p.diasIncertos) + ' dia(s) do balanço com clima estimado ou incompleto.</p>' : '') + '</details>';
  return cardRecolhivel('pivo sem-' + st, 'pivo:' + p.nome, cab, corpo);
}
/** Miniatura do mapa na tela Hoje (clica e abre o Mapa). Só quando algum pivô tem posição. */
function miniMapa() {
  const com = pivosNoMapa().filter((p) => p.lat != null && p.lon != null);
  if (!com.length) return '';
  return '<a class="card mini-mapa" href="#/mapa" title="Abrir o mapa"><div id="mini-mapa"></div><span class="mini-rotulo">🗺️ Mapa dos pivôs</span></a>';
}
const SEM_ICONE = { bom: ico('ok'), atencao: ico('alerta'), ruim: ico('chuveiro'), sem: ico('bloq') };

V.hoje_depois = function () {
  const el = $('#mini-mapa'); if (!el) return;
  const com = pivosNoMapa().filter((p) => p.lat != null && p.lon != null);
  carregarLeaflet().then(() => {
    if (!$('#mini-mapa') || el._leaflet_id) return;
    const m = L.map(el, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false });
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18 }).addTo(m);
    const pontos = []; com.forEach((p) => { if (p.contorno) p.contorno.forEach((q) => pontos.push(q)); else { const d = (p.raioM || 300) / 111320; pontos.push([p.lat - d, p.lon - d], [p.lat + d, p.lon + d]); } });
    m.fitBounds(L.latLngBounds(pontos).pad(0.15));
    com.forEach((p) => { const cor = SEM_COR[semaforo(p)], st = { color: cor, weight: 2, fillColor: cor, fillOpacity: 0.45, interactive: false };
      (p.contorno ? L.polygon(p.contorno, st) : L.circle([p.lat, p.lon], Object.assign({ radius: p.raioM || 300 }, st))).addTo(m); });
  }).catch(() => { el.innerHTML = ''; });
};

/** Semáforo do pivô: bom (verde), atencao (amarelo, déficit ≥ 70% da lâmina mínima), ruim (vermelho = IRRIGAR), sem (cinza). */
function semaforo(p) {
  if (!p || !p.decisao || p.decisao === 'SEM DADOS') return 'sem';
  if (p.decisao === 'IRRIGAR') return 'ruim';
  return p.laminaMinimaMm > 0 && p.deficit / p.laminaMinimaMm >= 0.7 ? 'atencao' : 'bom';
}
const SEM_COR = { bom: '#2e7d32', atencao: '#f0b429', ruim: '#c62828', sem: '#9e9e9e' };
const SEM_ROTULO = { bom: 'Bom', atencao: 'Atenção', ruim: 'Irrigar', sem: 'Sem dados' };

/** Ícone (emoji) para o código WMO do tempo — igual ao do motor. */
function iconeTempo(c) {
  if (c == null || !isFinite(c)) return '';
  c = Math.round(c);
  if (c === 0) return '☀️'; if (c === 1) return '🌤️'; if (c === 2) return '⛅'; if (c === 3) return '☁️';
  if (c === 45 || c === 48) return '🌫️'; if (c >= 51 && c <= 57) return '🌦️'; if (c >= 61 && c <= 67) return '🌧️';
  if (c >= 71 && c <= 77) return '🌨️'; if (c >= 80 && c <= 82) return '🌦️'; if (c === 85 || c === 86) return '🌨️';
  return c >= 95 ? '⛈️' : '';
}
const DIAS_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const diaSemana = (iso) => DIAS_SEMANA[new Date(iso + 'T12:00:00').getDay()] || '';
/** Totais dos próximos dias (chuva, ET₀, saldo = chuva − ET₀). */
function resumoPrevisao(dias, n) {
  let chuva = 0, et0 = 0, temEt0 = false, comChuva = 0;
  dias.slice(0, n).forEach((d) => { chuva += d.chuvaMm || 0; if ((d.chuvaMm || 0) >= 1) comChuva++; if (d.et0Mm != null) { et0 += d.et0Mm; temEt0 = true; } });
  return { n: Math.min(n, dias.length), chuva, et0: temEt0 ? et0 : null, saldo: temEt0 ? chuva - et0 : null, comChuva };
}
const TEND_SETA = { subindo: '↑', caindo: '↓', estavel: '→', nova: '·' };
const TEND_ROTULO = { subindo: 'subindo', caindo: 'caindo', estavel: 'estável', nova: '1ª rodada' };
const CONF_ROTULO = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };
/** Mini-gráfico (SVG) da chance de chuva de um dia ao longo das rodadas; a última bolinha é a atual. */
function sparkTendencia(t) {
  if (!t || !t.pontos || t.pontos.length < 2) return '';
  const ps = t.pontos.slice(-8), W = 72, H = 24, n = ps.length;
  const x = (i) => 4 + (i * (W - 8)) / (n - 1);
  const y = (p) => 2 + (H - 4) * (1 - Math.max(0, Math.min(100, p == null ? 0 : p)) / 100);
  const d = ps.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.probPct).toFixed(1)).join(' ');
  return '<svg class="spark-tend tend-' + t.direcao + '" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(t.texto) + '">' +
    '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
    ps.map((p, i) => '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(p.probPct).toFixed(1) + '" r="' + (i === n - 1 ? 3 : 1.8) + '" fill="currentColor"/>').join('') + '</svg>';
}
/** Selo "↓ caindo · confiança baixa (39)". */
function seloTendencia(t, curto) {
  if (!t || !t.pontos || !t.pontos.some((p) => p.probPct != null || p.chuvaMm != null)) return '';
  const cls = 'tend tend-' + t.direcao + ' conf-' + t.nivel;
  if (curto) return '<span class="' + cls + '" title="' + esc(t.texto + ' · confiança ' + CONF_ROTULO[t.nivel].toLowerCase() + ' (' + t.confianca + ')') + '">' + TEND_SETA[t.direcao] + ' ' + t.confianca + '</span>';
  return '<span class="' + cls + '">' + TEND_SETA[t.direcao] + ' ' + esc(TEND_ROTULO[t.direcao]) + '</span> · confiança <b>' + esc(CONF_ROTULO[t.nivel].toLowerCase()) + '</b> (' + t.confianca + ')';
}
/**
 * Sinal da estação (saber local: vento de oeste e pressão caindo avisam chuva). Mostra o que a estação viu hoje
 * e como isso mexeu na chance de amanhã; a explicação do que ela aprendeu fica nos detalhes (textoSinais).
 */
function linhaSinal(pv, amanha) {
  const sn = pv.sinais; if (!sn || !sn.hoje) return '';
  const sa = amanha && amanha.sinalEstacao;
  const lim = (sn.aprendizado && sn.aprendizado.limiares) || { oesteMinPct: 40, norteMinPct: 40, quedaPressaoHpa: 2 };
  const h = sn.hoje;
  const oeste = h.oestePct != null && h.oestePct >= lim.oesteMinPct, cai = h.pressao24hHpa != null && h.pressao24hHpa <= -lim.quedaPressaoHpa;
  const norte = h.nortePct != null && h.nortePct >= (lim.norteMinPct || 40);
  if (!oeste && !cai && !norte) return '';
  const partes = [];
  if (oeste) partes.push('💨 vento de oeste <em>(' + br(h.oestePct, 0) + '% do dia)</em>');
  if (cai) partes.push('📉 pressão <em>(' + br(h.pressao24hHpa, 1) + ' hPa em 24 h)</em>');
  if (norte) partes.push('🌵 vento norte <em>(' + br(h.nortePct, 0) + '% do dia)</em>');
  const efeito = sa && sa.probModelosPct != null ? ' → chance de amanhã ' + br(sa.probModelosPct, 0) + '% → <b>' + br(amanha.probPct, 0) + '%</b>' : '';
  return '<span class="prev-sinal" title="' + esc('Saber local da fazenda, conferido pela estação: ' + (sn.aprendido || '')) + '"><b>Sinal da estação:</b> ' + partes.join(' · ') + efeito + '</span>';
}
function textoSinais(pv) {
  const sn = pv.sinais; if (!sn || !sn.aprendizado) return '';
  const ap = sn.aprendizado;
  return '<p class="muted"><b>Sinal da estação:</b> o saber local diz que vento de oeste (de sudoeste a noroeste) e pressão caindo avisam chuva, e vento do norte avisa seca. A planilha anota todo dia o que a estação viu e se choveu nos 2 dias seguintes, e aprende quanto cada sinal vale aqui. ' + esc(sn.aprendido || '') +
    '. Fatores de hoje: vento de oeste ×' + br(ap.oeste.fator, 2) + ' · pressão caindo ×' + br(ap.pressao.fator, 2) + (ap.norte ? ' · vento norte ×' + br(ap.norte.fator, 2) : '') + (ap.pesoDado < 1 ? ' (com poucos dias medidos, o palpite inicial ainda pesa ' + Math.round((1 - ap.pesoDado) * 100) + '%)' : '') +
    '. O fator multiplica as chances de amanhã e depois de amanhã; a chuva em mm dos modelos não muda.</p>';
}
/** Texto curto sobre a concordância dos modelos num dia. */
function textoModelos(f) {
  if (!f) return '';
  if (f.comChuva === 0) return f.modelos + ' modelos: nenhum vê chuva';
  // a faixa é só dos modelos que veem chuva: 0 mm não é chuva (planilha antiga sem minComChuvaMm → "até X mm")
  const min = f.minComChuvaMm != null ? f.minComChuvaMm : f.minMm >= 1 ? f.minMm : null;
  const faixa = min == null ? 'até ' + br(f.maxMm, 0) + ' mm' : br(min, 0) + '–' + br(f.maxMm, 0) + ' mm';
  if (f.comChuva === f.modelos) return 'todos os ' + f.modelos + ' modelos veem chuva (' + faixa + ')';
  return f.comChuva + ' de ' + f.modelos + ' modelos veem chuva (' + faixa + ')';
}
/**
 * Cartão "Próximos dias": 7 dias em destaque (tempo, chuva, chance, temperatura, faixa dos modelos) e, em
 * "Detalhes", os 14 dias com UR, vento, ET₀, sol e UV, mais a comparação modelo a modelo.
 * Fontes: Open-Meteo (melhor ajuste + ECMWF, GFS, ICON, GEM, Météo-France) e INMET (texto).
 */
/* ---- peças do cartão "Próximos dias" ---- */
/** Chuva útil: abaixo da chuva mínima da fazenda fica na folha (mesma regra do balanço). */
function chuvaUtil(d, pv) { const min = pv && pv.chuvaMinimaMm != null ? pv.chuvaMinimaMm : 2; return d.chuvaMm == null ? null : d.chuvaMm < min ? 0 : d.chuvaMm; }
/** Faixa provável do dia: ensemble (p10–p90) ou, sem ele, mín–máx dos modelos. */
function faixaDia(d) { return d.ensemble ? [d.ensemble.p10Mm, d.ensemble.p90Mm] : d.faixaChuva ? [d.faixaChuva.minMm, d.faixaChuva.maxMm] : null; }
/** Dias críticos: calor, frio, chuva forte, rajada. */
const LIMITES_ALERTA = { calorC: 35, frioC: 5, chuvaMm: 25, rajadaKmh: 40 };
function alertasDias(dias) {
  const out = [];
  const agrupa = (lista) => lista.map((d) => diaSemana(d.data) + ' ' + dataBr(d.data)).join(', ');
  const calor = dias.filter((d) => d.tmax != null && d.tmax >= LIMITES_ALERTA.calorC);
  if (calor.length) out.push({ cls: 'calor', txt: '🌡️ ' + agrupa(calor.slice(0, 3)) + (calor.length > 3 ? ' +' + (calor.length - 3) : '') + ' · máxima ' + br(Math.max(...calor.map((d) => d.tmax)), 0) + ' °C' });
  const frio = dias.filter((d) => d.tmin != null && d.tmin <= LIMITES_ALERTA.frioC);
  if (frio.length) out.push({ cls: 'frio', txt: '❄️ ' + agrupa(frio.slice(0, 3)) + ' · mínima ' + br(Math.min(...frio.map((d) => d.tmin)), 0) + ' °C' });
  const forte = dias.filter((d) => (d.chuvaMm != null && d.chuvaMm >= LIMITES_ALERTA.chuvaMm) || (d.ensemble && d.ensemble.p90Mm >= LIMITES_ALERTA.chuvaMm * 1.6 && (d.probPct || 0) >= 70));
  forte.slice(0, 3).forEach((d) => out.push({ cls: 'chuva', txt: '🌧️ ' + diaSemana(d.data) + ' ' + dataBr(d.data) + ' · ' + br(d.chuvaMm, 0) + ' mm' + (d.probPct != null ? ' (' + br(d.probPct, 0) + '%)' : '') }));
  const vento = dias.filter((d) => d.rajadaKmh != null && d.rajadaKmh >= LIMITES_ALERTA.rajadaKmh);
  if (vento.length) out.push({ cls: 'vento', txt: '💨 ' + agrupa(vento.slice(0, 3)) + ' · rajadas ' + br(Math.max(...vento.map((d) => d.rajadaKmh)), 0) + ' km/h' });
  return out.length ? '<div class="prev-alertas">' + out.map((a) => '<span class="chip-alerta ' + a.cls + '">' + a.txt + '</span>').join('') + '</div>' : '';
}
/** Horário provável da chuva num dia, pelas horas previstas (≥ 0,3 mm ou chance ≥ 60 %): "15h–18h". */
function horaChuva(data, horas) {
  const hs = (horas || []).filter((h) => h.quando.slice(0, 10) === data && ((h.chuvaMm || 0) >= 0.3 || (h.probPct || 0) >= 60));
  if (!hs.length) return '';
  const ini = hs[0].quando.slice(11, 13), fim = String(Number(hs[hs.length - 1].quando.slice(11, 13)) + 1).padStart(2, '0');
  return ini + 'h–' + fim + 'h';
}
/** Gráfico dos 14 dias: barras da chuva provável, bigode da faixa, linha de ET₀ e fundo nos dias de chance ≥ 70 %. */
function grafico14(dias, pv) {
  if (dias.length < 2) return '';
  const W = 680, H = 150, mE = 30, mD = 8, mT = 10, mB = 22, w = W - mE - mD, alt = H - mT - mB, n = dias.length;
  const topo = Math.max(10, ...dias.map((d) => { const f = faixaDia(d); return Math.max(d.chuvaMm || 0, f ? f[1] : 0, d.et0Mm || 0); })) * 1.08;
  const x = (i) => mE + ((i + 0.5) * w) / n, y = (v) => mT + alt - (v / topo) * alt, bw = (w / n) * 0.42;
  const passo = topo > 40 ? 20 : topo > 16 ? 10 : 5;
  let g = '<svg class="g14" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Chuva prevista e ET₀ nos próximos ' + n + ' dias">';
  for (let v = 0; v <= topo; v += passo) g += '<line x1="' + mE + '" x2="' + (W - mD) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '" class="g14-grade"/><text x="' + (mE - 5) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end" class="g14-txt">' + v + '</text>';
  dias.forEach((d, i) => { if ((d.probPct || 0) >= 70) g += '<rect x="' + (x(i) - w / n / 2).toFixed(1) + '" y="' + mT + '" width="' + (w / n).toFixed(1) + '" height="' + alt + '" class="g14-chance"/>'; });
  dias.forEach((d, i) => {
    const f = faixaDia(d);
    if (f && f[1] > f[0]) g += '<line x1="' + x(i).toFixed(1) + '" x2="' + x(i).toFixed(1) + '" y1="' + y(f[1]).toFixed(1) + '" y2="' + y(f[0]).toFixed(1) + '" class="g14-faixa"/><line x1="' + (x(i) - 4).toFixed(1) + '" x2="' + (x(i) + 4).toFixed(1) + '" y1="' + y(f[1]).toFixed(1) + '" y2="' + y(f[1]).toFixed(1) + '" class="g14-faixa"/>';
    if ((d.chuvaMm || 0) > 0) g += '<rect x="' + (x(i) - bw / 2).toFixed(1) + '" y="' + y(d.chuvaMm).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (y(0) - y(d.chuvaMm)).toFixed(1) + '" rx="2" class="g14-chuva"><title>' + esc(diaSemana(d.data) + ' ' + dataBr(d.data) + ': ' + br(d.chuvaMm, 1) + ' mm' + (d.probPct != null ? ' (' + br(d.probPct, 0) + '%)' : '') + (f ? ' · faixa ' + br(f[0], 0) + '–' + br(f[1], 0) + ' mm' : '') + (d.et0Mm != null ? ' · ET₀ ' + br(d.et0Mm, 1) + ' mm' : '')) + '</title></rect>';
  });
  const et0 = dias.map((d, i) => (d.et0Mm == null ? '' : (i && dias[i - 1].et0Mm != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(d.et0Mm).toFixed(1))).join(' ');
  if (et0) g += '<path d="' + et0 + '" class="g14-et0"/>';
  const cada = n > 8 ? 2 : 1;
  dias.forEach((d, i) => { if (i % cada === 0) g += '<text x="' + x(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" class="g14-txt">' + esc(dataBr(d.data)) + '</text>'; });
  g += '</svg>';
  return '<div class="g14-wrap">' + g + '<div class="g14-leg"><span><i class="l-barra"></i>Chuva provável (consenso)</span><span><i class="l-faixa"></i>Faixa provável</span><span><i class="l-et0"></i>ET₀ prevista</span><span><i class="l-chance"></i>Chance ≥ 70%</span></div></div>';
}
/** "Ontem, previsto × medido": o acerto de ontem em linguagem simples. */
/** Placar dos últimos 7 dias: uma bolinha por dia (✓ ~ ✗ ?) e o % de acerto em destaque. */
function placarSemana(pv) {
  const p = pv.placarSemana; if (!p || !p.conferidos) return '';
  const cor = { acertou: 'ok', parcial: 'meio', errou: 'erro', indefinida: 'neutro' }, sinal = { acertou: '✓', parcial: '~', errou: '✗', indefinida: '?' };
  const bolas = p.dias.map((d) => '<span class="dia-bola" title="' + esc(diaSemana(d.data) + ' ' + dataBr(d.data) + ': ' + (d.texto || 'sem conferência')) + '"><small>' + esc(diaSemana(d.data).slice(0, 1).toUpperCase()) + '</small><i class="bola ' + (d.veredito ? cor[d.veredito] : 'vazio') + '">' + (d.veredito ? sinal[d.veredito] : '') + '</i></span>').join('');
  const decisivos = p.acertou + p.parcial + p.errou;
  const taxa = decisivos ? Math.round((100 * (p.acertou + 0.5 * p.parcial)) / decisivos) : null;
  const contas = [['ok', '✓', p.acertou], ['meio', '~', p.parcial], ['erro', '✗', p.errou], ['neutro', '?', p.indefinida]].filter((c) => c[2]).map((c) => '<span class="conta ' + c[0] + '">' + c[1] + ' ' + c[2] + '</span>').join('');
  return '<div class="placar-semana" title="Últimos 7 dias. ✓ acertou · ~ parcial · ✗ errou · ? indefinida (chance entre 30% e 70% não conta). O % considera só os dias decisivos; parcial vale meio ponto.">' +
    '<div class="bolas">' + bolas + '</div>' +
    '<div class="placar-taxa">' + (taxa != null ? '<b>' + taxa + '%</b><small>de acerto<br>na semana</small>' : '<small>sem dias<br>decisivos</small>') + '</div>' +
    '<div class="placar-contas">' + contas + '</div></div>';
}
function cardOntem(pv) {
  const o = pv.ontem; if (!o) return placarSemana(pv);
  const v = o.veredito || (o.acertou ? 'acertou' : 'errou');
  const cls = v === 'acertou' ? 'ok' : v === 'parcial' ? 'meio' : v === 'indefinida' ? 'neutro' : 'erro';
  const selo = { acertou: '✓ acertou', parcial: '~ parcial', errou: '✗ errou', indefinida: '? indefinida' }[v] || v;
  // o que a previsão DISSE (não a média de mm) e o que a estação mediu, lado a lado, com ícone grande
  const prevIco = o.indefinida ? '🌦️' : o.disseChuva ? '🌧️' : '☀️';
  const prevVal = o.probPct != null ? br(o.probPct, 0) + '%' : o.disseChuva ? '~' + br(o.previstoMm, 0) + ' mm' : '0 mm';
  const prevTxt = o.indefinida ? 'em cima do muro' : o.disseChuva ? 'chuva' + (o.previstoMm >= 1 ? ' ~' + br(o.previstoMm, 0) + ' mm' : '') : 'sem chuva';
  const choveu = o.medidoMm >= 1;
  const medVal = br(o.medidoMm || 0, choveu ? 1 : o.medidoMm > 0 ? 1 : 0) + ' mm';
  const quem = o.fonte === 'INMET' ? 'INMET' : 'Estação';
  const explica = v === 'parcial' ? (o.texto || '') : v === 'indefinida' ? 'entre 30% e 70% não conta como acerto nem erro' : '';
  return '<div class="prev-ontem ' + cls + '"><div class="ontem-topo"><small>Ontem' + (o.data ? ' · ' + esc(diaSemana(o.data)) + ' ' + esc(dataBr(o.data)) : '') + '</small>' +
    '<span class="ontem-selo ' + cls + '" title="Chove ou não: chance ≥ 70% = disse que chove; < 30% = disse que não; entre 30% e 70% a previsão ficou em cima do muro (indefinida). Choveu = 1 mm ou mais medido. Quantidade: diferença de até 50% ou 3 mm.">' + selo + '</span></div>' +
    '<div class="ontem-lado"><div class="ontem-caixa"><small>Previsão</small><span class="ico">' + prevIco + '</span><b>' + prevVal + '</b><em>' + esc(prevTxt) + '</em></div>' +
    '<span class="ontem-vs">×</span>' +
    '<div class="ontem-caixa"><small>' + quem + '</small><span class="ico">' + (choveu ? '🌧️' : '☀️') + '</span><b>' + medVal + '</b><em>' + (choveu ? 'choveu' : 'sem chuva') + '</em></div></div>' +
    (explica ? '<small class="ontem-txt">' + esc(explica) + '</small>' : '') + placarSemana(pv) + '</div>';
}
function comoLer(pv) {
  return '<div class="prev-comoler"><p class="muted"><b>Como ler os dias</b></p><dl>' +
    '<dt>4,4 mm · 70%</dt><dd>chuva mais provável (média dos modelos pesada pelo acerto deles aqui) e chance de chover pelo menos 1 mm' + (pv.dias.some((d) => d.ensemble) ? ' (contada nas 51 rodadas do ECMWF)' : '') + '</dd>' +
    '<dt>0–6 mm</dt><dd>faixa em que a chuva deve cair (5% a 95% das rodadas)</dd>' +
    '<dt>útil 2,1</dt><dd>parte que entra no solo: só chuva acima de ' + br(pv.chuvaMinimaMm != null ? pv.chuvaMinimaMm : 2, 0) + ' mm (abaixo disso fica na folha)</dd>' +
    '<dt>15h–18h</dt><dd>horário provável da chuva, nos dois primeiros dias</dd>' +
    '<dt>borda amarela</dt><dd>os modelos discordam: chuva duvidosa</dd>' +
    '<dt>fundo azul</dt><dd>chuva de 5 mm ou mais</dd></dl></div>';
}

function cardPrevisao(dia) {
  const pv = estacao().previsao; if (!pv || !pv.dias || !pv.dias.length) return '';
  const todos = pv.dias.filter((d) => d.data > (dia || '')).slice(0, 14);
  if (!todos.length) return '';
  const prox = todos.slice(0, 7);
  const soma2 = prox.slice(0, 2).reduce((t, d) => t + (d.chuvaMm || 0), 0);
  const r7 = resumoPrevisao(todos, 7), r14 = resumoPrevisao(todos, 14);
  const temModelos = todos.some((d) => d.faixaChuva);
  const classe = (d) => ((d.chuvaMm || 0) >= 5 ? ' chuva' : '') + (d.faixaChuva && d.faixaChuva.modelos >= 3 && d.faixaChuva.comChuva > 0 && d.faixaChuva.comChuva < d.faixaChuva.modelos / 2 ? ' duvida' : '');
  const tira = '<div class="prev">' + prox.map((d, i) => '<div class="prev-dia' + classe(d) + '" title="' + esc((d.tempo || '') + (d.faixaChuva ? ' · ' + textoModelos(d.faixaChuva) : '') + (d.tendencia && d.tendencia.emissoes >= 2 ? ' · tendência ' + d.tendencia.texto : '')) + '">' +
    '<small>' + esc(diaSemana(d.data)) + ' ' + esc(dataBr(d.data)) + '</small>' +
    '<span class="prev-ico" aria-label="' + esc(d.tempo || '') + '">' + (iconeTempo(d.codigoTempo) || '·') + '</span>' +
    '<b>' + (d.chuvaMm == null ? '?' : br(d.chuvaMm, 1)) + '<em> mm</em></b>' +
    '<span' + (d.sinalEstacao ? ' class="prev-ens prev-sinal-dia" title="Chance dos modelos ' + br(d.sinalEstacao.probModelosPct, 0) + '%, ajustada pelo sinal da estação (×' + br(d.sinalEstacao.fator, 2) + ')"' : d.ensemble ? ' class="prev-ens" title="Chance contada nas ' + d.ensemble.membros + ' rodadas do ECMWF; faixa provável ' + br(d.ensemble.p10Mm, 0) + '–' + br(d.ensemble.p90Mm, 0) + ' mm"' : '') + '>' + (d.probPct == null ? '' : br(d.probPct, 0) + '%' + (d.sinalEstacao ? '<i class="sinal-marca">' + (d.sinalEstacao.norte && !d.sinalEstacao.oeste && !d.sinalEstacao.pressaoCai ? '🌵' : '💨') + '</i>' : '')) + '</span>' +
    (faixaDia(d) ? '<span class="prev-faixa">' + br(faixaDia(d)[0], 0) + '–' + br(faixaDia(d)[1], 0) + ' mm</span>' : '') +
    (d.chuvaMm != null ? '<span class="prev-util">útil ' + br(chuvaUtil(d, pv), 1) + '</span>' : '') +
    (d.tmin != null && d.tmax != null ? '<span>' + br(d.tmin, 0) + '–' + br(d.tmax, 0) + '°</span>' : '') +
    (i < 2 && horaChuva(d.data, pv.horas) ? '<span class="prev-hora">' + horaChuva(d.data, pv.horas) + '</span>' : '') +
    '</div>').join('') + '</div>';
  const util = (n) => todos.slice(0, n).reduce((t, d) => t + (chuvaUtil(d, pv) || 0), 0);
  const bloco = (rot, n, r) => '<span><small>' + rot + '</small><b>' + br(r.chuva, n <= 2 ? 1 : 0) + ' mm</b><em>útil <i>' + br(util(n), n <= 2 ? 1 : 0) + '</i>' + (r.et0 != null ? ' · ET₀ ' + br(r.et0, 0) + ' · saldo ' + (util(n) - r.et0 >= 0 ? '+' : '') + br(util(n) - r.et0, 0) : '') + '</em></span>';
  const resumo = '<div class="prev-resumo">' + bloco('2 dias', 2, { chuva: soma2, et0: null }) + bloco(r7.n + ' dias', 7, r7) + (r14.n > 7 ? bloco(r14.n + ' dias', 14, r14) : '') + '</div>' + alertasDias(todos);
  const amanha = prox[0];
  const pesos = pv.pesos || null, comPlacar = !!(pesos && pesos.suficiente);
  const soInmet = !todos.some((d) => d.chuvaMm != null);
  const avisoInmet = soInmet ? '<p class="muted prev-so-inmet">⚠️ Só o texto do INMET chegou: o Open-Meteo (mm, chance, modelos) não respondeu. Toque em <b>Atualizar</b> para o celular buscar.</p>' : '';
  // uma linha só: consenso (ou placar em formação) + o que vem amanhã; o texto do INMET e a explicação longa ficam nos detalhes
  const avisoPlacar = comPlacar ? '<span class="prev-placar" title="A chuva e a temperatura de cada dia são a média dos ' + esc(pesos.modelos.length) + ' modelos pesada pelo acerto deles na sua estação nos últimos ' + esc(pesos.diasComparados) + ' dias.">' + ico('historico') + ' Consenso de ' + esc(pesos.modelos.length) + ' modelos · melhor: <b>' + esc(pesos.modelos[0].modelo) + '</b> (' + br(pesos.modelos[0].peso * 100, 0) + '%)</span>' :
    (pesos ? '<span class="prev-placar" title="Quando chegar a 5 dias medidos, a previsão passa a dar mais peso a quem acerta mais na sua estação.">Placar dos modelos: ' + esc(pesos.diasComparados) + ' de 5 dias medidos</span>' : '');
  const linhaAmanha = avisoInmet + '<div class="muted prev-linha">' + [avisoPlacar, (amanha.tempo || amanha.faixaChuva ? '<span class="prev-amanha"><b>Amanhã:</b> ' + esc([amanha.tempo, amanha.faixaChuva ? textoModelos(amanha.faixaChuva) : ''].filter(Boolean).join(' · ')) + '</span>' : ''),
    (amanha.tendencia && amanha.tendencia.emissoes >= 2 && amanha.chuvaMm != null ? '<span class="prev-amanha-tend"><b>Tendência pra ' + esc(diaSemana(amanha.data)) + ' ' + esc(dataBr(amanha.data)) + ':</b> ' + esc(amanha.tendencia.texto.split(' · ')[0]) + ' ' + seloTendencia(amanha.tendencia) + '</span>' : ''),
    linhaSinal(pv, amanha)].filter(Boolean).join('') + '</div>';
  const inmetTexto = amanha.resumo ? '<p class="muted" style="margin-top:8px"><b>INMET amanhã</b> — ' + esc(amanha.resumo) + '</p>' : '';
  const n = (x, c) => (x == null ? '–' : br(x, c));
  const tabela = '<div class="tbl-wrap"><table class="prev-tab"><thead><tr><th>Dia</th><th>Tempo</th><th>Chuva</th><th>Chance</th><th>Ensemble</th><th>Tendência</th><th>Modelos</th><th>Temp.</th><th>UR</th><th>Vento</th><th>ET₀</th><th>Sol</th><th>UV</th></tr></thead><tbody>' +
    todos.map((d) => '<tr class="' + classe(d).trim() + '"><td>' + esc(diaSemana(d.data)) + ' ' + esc(dataBr(d.data)) + '</td><td class="esq">' + iconeTempo(d.codigoTempo) + ' ' + esc(d.tempo || (d.resumo ? 'INMET: ' + d.resumo : '–')) + '</td>' +
      '<td>' + n(d.chuvaMm, 1) + ' mm' + (d.consenso && d.modeloMm != null ? ' <small>(melhor ajuste ' + br(d.modeloMm, 1) + ')</small>' : '') + '</td><td>' + (d.probPct == null ? '–' : br(d.probPct, 0) + '%') + ((d.ensemble || d.consenso) && d.probModeloPct != null ? ' <small>(modelo ' + br(d.probModeloPct, 0) + '%)</small>' : '') + '</td>' +
      '<td>' + (d.ensemble ? br(d.ensemble.p10Mm, 0) + '–' + br(d.ensemble.p90Mm, 0) + ' mm <small>(mediana ' + br(d.ensemble.p50Mm, 0) + ', ' + d.ensemble.membros + ' rodadas)</small>' : '–') + '</td>' +
      '<td class="esq td-tend">' + (d.tendencia && d.tendencia.emissoes >= 2 && d.chuvaMm != null ? sparkTendencia(d.tendencia) + '<small>' + esc(d.tendencia.texto) + '</small>' : '<small class="muted">1ª rodada</small>') + '</td>' +
      '<td>' + (d.faixaChuva ? d.faixaChuva.comChuva + '/' + d.faixaChuva.modelos + ' · ' + br(d.faixaChuva.minMm, 0) + '–' + br(d.faixaChuva.maxMm, 0) + ' mm' : '–') + '</td>' +
      '<td>' + (d.tmin != null && d.tmax != null ? br(d.tmin, 0) + '–' + br(d.tmax, 0) + '°' : '–') + '</td>' +
      '<td>' + (d.urPct == null ? '–' : br(d.urPct, 0) + '%') + '</td>' +
      '<td>' + (d.ventoKmh == null ? '–' : br(d.ventoKmh, 0) + (d.rajadaKmh != null ? ' <small>(' + br(d.rajadaKmh, 0) + ')</small>' : '') + ' km/h') + '</td>' +
      '<td>' + n(d.et0Mm, 1) + '</td><td>' + (d.solH == null ? '–' : br(d.solH, 1) + ' h') + '</td><td>' + n(d.uvMax, 0) + '</td></tr>').join('') +
    '</tbody></table></div>';
  let modelos = '';
  if (temModelos) {
    const nomes = []; todos.forEach((d) => (d.modelos || []).forEach((m) => { if (nomes.indexOf(m.nome) < 0) nomes.push(m.nome); }));
    const cols = todos.slice(0, 10);
    modelos = '<p class="muted" style="margin-top:10px"><b>Chuva por modelo (mm)</b> — cada linha é um centro de previsão diferente; quando todos batem, a chuva é mais certa.</p>' +
      '<div class="tbl-wrap"><table class="prev-tab prev-modelos"><thead><tr><th>Modelo</th>' + cols.map((d) => '<th>' + esc(dataBr(d.data)) + '</th>').join('') + '</tr></thead><tbody>' +
      nomes.map((nome) => '<tr><td>' + esc(nome) + '</td>' + cols.map((d) => { const m = (d.modelos || []).find((x) => x.nome === nome); return '<td class="' + (m && (m.chuvaMm || 0) >= 1 ? 'chuva' : '') + '">' + (m && m.chuvaMm != null ? br(m.chuvaMm, 0) : '–') + '</td>'; }).join('') + '</tr>').join('') +
      '</tbody></table></div>';
  }
  let placar = '';
  if (pesos && pesos.modelos && pesos.modelos.length) {
    placar = '<p class="muted" style="margin-top:10px"><b>Placar dos modelos</b> — erro médio contra a estação nos últimos ' + esc(pesos.diasComparados) + ' dias (erros recentes pesam mais). ' + (comPlacar ? 'O peso é o quanto cada modelo manda no consenso.' : 'Ainda sem dias suficientes: pesos iguais.') + '</p>' +
      '<div class="tbl-wrap"><table class="prev-tab prev-placar-tab"><thead><tr><th>Modelo</th><th>Peso</th><th>Erro chuva</th><th>Erro temp.</th><th>Chove/não</th><th>Comp.</th></tr></thead><tbody>' +
      pesos.modelos.map((m, i) => '<tr' + (i === 0 && comPlacar ? ' class="melhor"' : '') + '><td>' + esc(m.modelo) + '</td><td><span class="peso-barra" style="--p:' + Math.round(m.peso * 100) + '%"></span> ' + br(m.peso * 100, 0) + '%</td><td>' + (m.maeChuva == null ? '–' : br(m.maeChuva, 1) + ' mm') + '</td><td>' + (m.maeTemp == null ? '–' : br(m.maeTemp, 1) + ' °C') + '</td><td>' + (m.acertoChuvaPct == null ? '–' : br(m.acertoChuvaPct, 0) + '%') + '</td><td>' + m.n + '</td></tr>').join('') +
      '</tbody></table></div>';
  }
  const detalhes = '<details class="kc-det prev-det"><summary>Como ler · detalhes dos ' + todos.length + ' dias · modelos e placar</summary>' + comoLer(pv) + inmetTexto + tabela + modelos + placar +
    '<p class="muted" style="margin-top:8px">Vento: máximo do dia (rajada entre parênteses). ET₀: evapotranspiração de referência prevista. "Modelos": quantos preveem chuva de pelo menos 1 mm e a faixa entre o menor e o maior.</p>' +
    (todos.some((d) => d.ensemble) ? '<p class="muted"><b>Chance e Ensemble:</b> o centro europeu (ECMWF) roda o modelo 51 vezes com pequenas variações. A chance mostrada é quantas dessas rodadas dão pelo menos 1 mm (a chance do modelo "melhor ajuste" fica entre parênteses). A faixa vai da 10ª à 90ª rodada mais chuvosa: fora dela é improvável.</p>' : '') +
    '<p class="muted"><b>Tendência:</b> o que cada rodada da previsão (uma por dia) disse sobre a chance de chuva daquele dia — 89% → 60% → 50% é uma chuva que foi perdendo força. A seta compara com a rodada anterior (muda 10 pontos ou mais = sobe/cai). <b>Confiança</b> (0–100): metade é a chance atual, 30% a concordância dos modelos e 20% a estabilidade entre as últimas rodadas. Alta ≥ 70 · média ≥ 45 · baixa abaixo disso.</p>' +
    textoSinais(pv) +
    '<p class="muted"><b>Fonte:</b> ' + esc((pv.fontes || []).join(' + ')) + (pv.diasDe ? ' (números da rodada ' + esc(dataBr(pv.diasDe)) + ' ' + esc(String(pv.diasDe).slice(11, 16)) + '; o Open-Meteo não respondeu depois)' : '') + '.</p></details>';
  return '<div class="card prev-card"><div class="row"><h2>' + ico('chuva') + ' Próximos dias</h2><span class="muted">' + br(soma2, 1) + ' mm em 2 dias</span>' + botaoPrevisao() + '</div>' +
    resumo + grafico14(todos, pv) + tira + cardOntem(pv) +
    linhaAmanha + detalhes +
    '<p class="muted prev-rodape">Atualizado ' + esc(dataBr(pv.atualizadoEm)) + ' ' + esc((pv.atualizadoEm || '').slice(11, 16)) + (pv.diasDe ? ' <b>⚠️ com números da rodada ' + esc(dataBr(pv.diasDe)) + '</b>' : '') + ' · a previsão não entra no balanço; só avisa.</p></div>';
}

/* ================= chuva confirmada pelo INMET (estação automática do município) ================= */
/** Últimos dias: estação da fazenda × estação INMET mais próxima. Confirma a chuva e alimenta o placar. */
function cardInmet() {
  const e = estacao(), inm = e && e.inmet; if (!inm || !inm.dias || !inm.dias.length) return '';
  const porDia = {}; (CLIMA || []).forEach((c) => { porDia[c.data] = c; });
  const dias = inm.dias.slice(-7);
  const linhas = dias.map((d) => {
    const c = porDia[d.data];
    const dif = c && c.chuva != null && d.chuvaMm != null ? d.chuvaMm - c.chuva : null;
    return '<tr' + (d.horas < 20 ? ' class="incompleto"' : '') + '><td>' + esc(diaSemana(d.data)) + ' ' + esc(dataBr(d.data)) + '</td>' +
      '<td>' + (c && c.chuva != null ? br(c.chuva, 1) + ' mm' : '<span class="muted">–</span>') + '</td>' +
      '<td>' + (d.chuvaMm == null ? '–' : br(d.chuvaMm, 1) + ' mm') + (d.horas < 20 ? ' <small>(' + d.horas + ' h)</small>' : '') + '</td>' +
      '<td>' + (dif == null ? '–' : (dif > 0 ? '+' : '') + br(dif, 1)) + '</td>' +
      '<td>' + (d.tmin != null && d.tmax != null ? br(d.tmin, 0) + '–' + br(d.tmax, 0) + '°' : '–') + '</td></tr>';
  }).join('');
  const temEstacao = dias.some((d) => porDia[d.data] && porDia[d.data].chuva != null);
  return '<div class="card"><div class="row"><h2>' + ico('chuva') + ' Chuva confirmada pelo INMET</h2><span class="muted">estação ' + esc(inm.codigo) + '</span></div>' +
    '<div class="tbl-wrap"><table class="prev-tab"><thead><tr><th>Dia</th><th>Fazenda</th><th>INMET</th><th>Dif.</th><th>INMET °C</th></tr></thead><tbody>' + linhas + '</tbody></table></div>' +
    '<p class="muted" style="margin-top:8px">A estação do INMET fica no município, não na lavoura: diferença de alguns milímetros em chuva de verão é normal. Diferença grande e repetida sugere pluviômetro entupido ou mal nivelado. ' +
    (temEstacao ? 'A fazenda manda no placar dos modelos; o INMET preenche os dias em que ela falhou.' : 'Sem leituras da fazenda nesses dias: o placar dos modelos está usando o INMET.') + '</p></div>';
}

/** Sem previsão: diz o que a planilha registrou da última tentativa e deixa o administrador tentar de novo. */
function cardSemPrevisao() {
  const lg = DADOS && DADOS.logPrevisao, f = fazendaAtual();
  return '<div class="card"><div class="row"><h2>' + ico('chuva') + ' Próximos dias</h2>' + botaoPrevisao() + '</div>' +
    '<p class="muted" style="margin-top:6px">Sem previsão guardada' + (f && fazendas().length > 1 ? ' para ' + esc(f.nome) : '') + '.</p>' +
    (lg ? '<p class="muted">Última tentativa da planilha: ' + esc(lg.quando) + ' — <b>' + esc(lg.status) + '</b>' + (lg.detalhe ? '<br>' + esc(lg.detalhe) : '') + '</p>' : '<p class="muted">A planilha ainda não tentou buscar a previsão (o gatilho roda a cada 3 h depois do Instalar / atualizar).</p>') +
    '<p class="muted">Precisa de latitude e longitude na aba FAZENDAS (Open-Meteo) e do código IBGE do município (INMET).' + (ehAdmin() ? '' : ' Peça ao administrador pra atualizar.') + '</p></div>';
}
function botaoPrevisao() { return '<button type="button" class="btn btn-outline btn-sm" data-act="previsao">' + ico('refresh') + ' Atualizar</button>'; }

/* ================= previsão buscada pelo celular ================= */
/* BOLETIM-PDF-INICIO */
/*
 * Boletim de previsão (PDF da Rural Clima): cada cidade tem uma página com o gráfico de 45 dias
 * (barras azuis = chuva em mm no eixo esquerdo 0–100; bolinhas laranja = Tmax e azul-claro = Tmin no eixo
 * direito −5…45 °C). O PDF não traz tabela, então o app lê o desenho: acha as linhas de grade, as barras e as
 * bolinhas pela cor e converte posição em valor. Tudo acontece no celular, com o pdf.js.
 */
const PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const BOL_MESES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const BOL_CORES = { chuva: [50, 144, 188], tmax: [253, 173, 90], tmin: [79, 201, 219] };
let pdfjsP = null;
function carregarPdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (pdfjsP) return pdfjsP;
  pdfjsP = new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = PDFJS_URL + 'pdf.min.js';
    sc.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_URL + 'pdf.worker.min.js'; res(window.pdfjsLib); };
    sc.onerror = () => { pdfjsP = null; rej(new Error('Não consegui baixar o leitor de PDF (sem internet?).')); };
    document.head.appendChild(sc);
  });
  return pdfjsP;
}
/** m1 × m2 (como o pdf.js compõe a matriz ao aplicar `transform`). */
function bolMatriz(m1, m2) {
  return [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3], m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];
}
function bolPonto(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
function bolCorIgual(a, b) { return !!a && Math.abs(a[0] - b[0]) <= 6 && Math.abs(a[1] - b[1]) <= 6 && Math.abs(a[2] - b[2]) <= 6; }
/** Textos da página com a posição (coordenadas do PDF: origem embaixo à esquerda). */
async function bolTextos(pagina) {
  const tc = await pagina.getTextContent();
  return tc.items.filter((t) => t.str && t.str.trim()).map((t) => ({ str: t.str.trim(), x: t.transform[4], y: t.transform[5] }));
}
/** Desenhos da página já na posição final: retângulos preenchidos, bolinhas (curvas preenchidas) e linhas retas. */
async function bolDesenhos(pdfjs, pagina) {
  const ol = await pagina.getOperatorList();
  const OPS = pdfjs.OPS;
  const pilha = []; let ctm = [1, 0, 0, 1, 0, 0], cor = null, caminho = null;
  const ret = [], bolas = [], linhas = [];
  const pintar = (preenche, traca) => {
    if (!caminho) return;
    if (preenche && caminho.rect && cor) ret.push({ x0: Math.min(caminho.rect[0], caminho.rect[2]), x1: Math.max(caminho.rect[0], caminho.rect[2]), y0: Math.min(caminho.rect[1], caminho.rect[3]), y1: Math.max(caminho.rect[1], caminho.rect[3]), cor });
    else if (preenche && caminho.curvas >= 4 && cor && caminho.pts.length) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      caminho.pts.forEach((p) => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
      if (x1 - x0 < 12 && y1 - y0 < 12) bolas.push({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cor });
    }
    if (traca && caminho.curvas === 0 && caminho.pts.length === 2) linhas.push({ x0: caminho.pts[0][0], y0: caminho.pts[0][1], x1: caminho.pts[1][0], y1: caminho.pts[1][1] });
    caminho = null;
  };
  for (let i = 0; i < ol.fnArray.length; i++) {
    const f = ol.fnArray[i], a = ol.argsArray[i];
    if (f === OPS.save) pilha.push({ ctm, cor });
    else if (f === OPS.restore) { const s = pilha.pop(); if (s) { ctm = s.ctm; cor = s.cor; } }
    else if (f === OPS.transform) ctm = bolMatriz(ctm, a);
    else if (f === OPS.paintFormXObjectBegin) { pilha.push({ ctm, cor }); if (a && a[0]) ctm = bolMatriz(ctm, a[0]); }
    else if (f === OPS.paintFormXObjectEnd) { const s = pilha.pop(); if (s) { ctm = s.ctm; cor = s.cor; } }
    else if (f === OPS.setFillRGBColor) cor = [a[0], a[1], a[2]];
    else if (f === OPS.setFillGray || f === OPS.setFillCMYKColor || f === OPS.setFillColorN || f === OPS.setFillColor) cor = null;
    else if (f === OPS.constructPath) {
      const ops = a[0], c = a[1]; let k = 0;
      caminho = { pts: [], curvas: 0, rect: null };
      for (const op of ops) {
        if (op === OPS.rectangle) {
          const p1 = bolPonto(ctm, c[k], c[k + 1]), p2 = bolPonto(ctm, c[k] + c[k + 2], c[k + 1] + c[k + 3]);
          if (ops.length === 1) caminho.rect = [p1[0], p1[1], p2[0], p2[1]];
          caminho.pts.push(p1, p2); k += 4;
        } else if (op === OPS.moveTo || op === OPS.lineTo) { caminho.pts.push(bolPonto(ctm, c[k], c[k + 1])); k += 2; }
        else if (op === OPS.curveTo) { caminho.pts.push(bolPonto(ctm, c[k + 4], c[k + 5])); caminho.curvas++; k += 6; }
        else if (op === OPS.curveTo2 || op === OPS.curveTo3) { caminho.pts.push(bolPonto(ctm, c[k + 2], c[k + 3])); caminho.curvas++; k += 4; }
      }
    }
    else if (f === OPS.fill || f === OPS.eoFill) pintar(true, false);
    else if (f === OPS.fillStroke || f === OPS.eoFillStroke || f === OPS.closeFillStroke || f === OPS.closeEOFillStroke) pintar(true, true);
    else if (f === OPS.stroke || f === OPS.closeStroke) pintar(false, true);
    else if (f === OPS.endPath || f === OPS.clip || f === OPS.eoClip) caminho = null;
  }
  return { ret, bolas, linhas };
}
/** Data ISO + dias. */
function bolSomarDias(iso, n) { const d = new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000); return d.toISOString().slice(0, 10); }
/** Título da página de cidade ("Chapada Gaucha - MG"): o texto mais alto da página. */
function bolTitulo(textos, alturaPagina) {
  const alto = textos.filter((t) => t.y > alturaPagina - 60 && /^[A-Za-zÀ-ÿ' .-]+ - [A-Z]{2}$/.test(t.str));
  return alto.length ? alto.sort((a, b) => b.y - a.y)[0].str : '';
}
/**
 * Lê o gráfico de uma página de cidade. `rodada` (AAAA-MM-DD) é a data da capa: o 1º rótulo do eixo ("18 Dez")
 * tem que ser ela. Devolve { cidade, dias: [{data, chuvaMm, tmin, tmax}] } ou lança erro dizendo o que faltou.
 */
function bolLerGrafico(textos, desenhos, rodada, alturaPagina) {
  const cidade = bolTitulo(textos, alturaPagina);
  // grade: linhas horizontais compridas (0 mm embaixo, 100 mm em cima) e traços verticais (um a cada 3 dias)
  const horiz = desenhos.linhas.filter((l) => Math.abs(l.y0 - l.y1) < 0.5 && Math.abs(l.x1 - l.x0) > 300);
  const vert = desenhos.linhas.filter((l) => Math.abs(l.x0 - l.x1) < 0.5 && Math.abs(l.y1 - l.y0) > 2);
  if (horiz.length < 2 || vert.length < 3) throw new Error('não achei a grade do gráfico');
  const ys = horiz.map((l) => l.y0), yZero = Math.min(...ys), yCem = Math.max(...ys);
  const xs = Array.from(new Set(vert.map((l) => Math.round(l.x0 * 100) / 100))).sort((a, b) => a - b);
  const x0 = xs[0], passo = (xs[xs.length - 1] - xs[0]) / (3 * (xs.length - 1));
  if (!(passo > 3) || !(yCem - yZero > 50)) throw new Error('grade do gráfico fora do esperado');
  const mmPorPt = 100 / (yCem - yZero), grausPorPt = 50 / (yCem - yZero);
  const dia = (x) => Math.floor((x - x0) / passo + 1e-6);
  // 1º rótulo do eixo: "18 Dez" (ou "18" e "Dez" separados)
  let primeiro = null;
  const rot = textos.filter((t) => t.y < yZero).sort((a, b) => a.x - b.x);
  for (let i = 0; i < rot.length && !primeiro; i++) {
    const m = /^(\d{1,2})\s*([A-Za-z]{3})$/.exec(rot[i].str) || (i + 1 < rot.length && /^\d{1,2}$/.test(rot[i].str) && /^[A-Za-z]{3}$/.test(rot[i + 1].str) ? [null, rot[i].str, rot[i + 1].str] : null);
    if (m && BOL_MESES[m[2].toLowerCase()]) primeiro = { dia: Number(m[1]), mes: BOL_MESES[m[2].toLowerCase()] };
  }
  if (!primeiro) throw new Error('não achei as datas do eixo');
  const r = rodada.split('-').map(Number);
  if (primeiro.dia !== r[2] || primeiro.mes !== r[1]) throw new Error('o eixo começa em ' + primeiro.dia + '/' + primeiro.mes + ', não na data da capa');
  const chuva = {}, tmax = {}, tmin = {};
  desenhos.ret.forEach((q) => { if (bolCorIgual(q.cor, BOL_CORES.chuva) && q.y0 >= yZero - 1 && q.y0 <= yZero + 1 && q.x0 > x0 - passo) chuva[dia((q.x0 + q.x1) / 2)] = Math.round(Math.max(0, (q.y1 - yZero) * mmPorPt) * 10) / 10; });
  desenhos.bolas.forEach((b) => {
    const alvo = bolCorIgual(b.cor, BOL_CORES.tmax) ? tmax : bolCorIgual(b.cor, BOL_CORES.tmin) ? tmin : null;
    if (alvo && b.cy >= yZero - 2 && b.cy <= yCem + 2 && b.cx > x0 - passo) alvo[dia(b.cx)] = Math.round((-5 + (b.cy - yZero) * grausPorPt) * 10) / 10;
  });
  const dias = [];
  for (let i = 0; i <= 60; i++) {
    if (!(i in tmax) && !(i in chuva) && !(i in tmin)) continue;
    dias.push({ data: bolSomarDias(rodada, i), chuvaMm: chuva[i] || 0, tmin: i in tmin ? tmin[i] : null, tmax: i in tmax ? tmax[i] : null });
  }
  if (dias.length < 10) throw new Error('li só ' + dias.length + ' dias do gráfico');
  return { cidade, dias };
}
/**
 * Abre o PDF do boletim: data da rodada (na capa, "dd/mm/aaaa") e a lista de cidades (título de cada página).
 * `aoAvancar(pagina, total)` dá progresso. Devolve { rodada, cidades: [{nome, pagina}], ler(pagina) }.
 */
async function abrirBoletimPdf(pdfjs, dados, aoAvancar) {
  const doc = await pdfjs.getDocument({ data: dados, isEvalSupported: false }).promise;
  const capa = await bolTextos(await doc.getPage(1));
  let rodada = null;
  capa.forEach((t) => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(t.str); if (m && !rodada) rodada = m[3] + '-' + m[2] + '-' + m[1]; });
  if (!rodada) throw new Error('Não achei a data da rodada na capa do PDF. É o boletim da Rural Clima?');
  const cidades = [];
  for (let p = 2; p <= doc.numPages; p++) {
    const pagina = await doc.getPage(p);
    const nome = bolTitulo(await bolTextos(pagina), pagina.getViewport({ scale: 1 }).height);
    if (nome) cidades.push({ nome, pagina: p });
    if (aoAvancar && (p % 10 === 0 || p === doc.numPages)) await aoAvancar(p, doc.numPages);
  }
  if (!cidades.length) throw new Error('Não achei páginas de cidade no PDF. É o boletim da Rural Clima?');
  return {
    rodada, cidades,
    ler: async (numPagina) => {
      const pagina = await doc.getPage(numPagina);
      const altura = pagina.getViewport({ scale: 1 }).height;
      return bolLerGrafico(await bolTextos(pagina), await bolDesenhos(pdfjs, pagina), rodada, altura);
    },
  };
}
/* BOLETIM-PDF-FIM */

const BOL_CIDADE_KEY = 'irrigacao_boletim_cidade';   // { chaveDaFazenda: "Cidade - UF" } escolhida na última importação
let BOL_PDF = null;   // boletim aberto no celular esperando a escolha da cidade
/** Cartão "Boletim Rural Clima" na tela Clima: rodada, cidade, veranico, chuva por dia (45 dias) e o botão de importar. */
function cardBoletim(dia) {
  const pv = estacao().previsao || {}, b = pv.boletim;
  const hoje = dia || hojeIso();
  const botao = '<button type="button" class="btn btn-outline btn-sm" data-act="boletim-pdf">📄 Importar PDF</button><input type="file" id="bol-arquivo" accept="application/pdf,.pdf" hidden>';
  const rodape = '<div id="bol-status" class="muted bol-status" aria-live="polite"></div><div id="bol-escolha"></div>';
  if (!b || !b.dias || !b.dias.length) {
    return '<div class="card card-boletim"><div class="row"><h2>📄 Boletim Rural Clima</h2>' + botao + '</div>' +
      '<p class="muted" style="margin-top:6px">Sem boletim importado. Abra o PDF do boletim de previsão (Rural Clima/StoneX) aqui: o celular lê o gráfico da cidade mais perto e a planilha usa os 45 dias dele na previsão de 60 dias e no relatório das 18h.</p>' + rodape + '</div>';
  }
  const prox = b.dias.filter((d) => d.data >= hoje), idade = Math.round((Date.parse(hoje + 'T00:00:00Z') - Date.parse(b.rodada + 'T00:00:00Z')) / 86400000);
  const velho = idade > 7;
  const soma = (n) => prox.slice(0, n).reduce((t, d) => t + (d.chuvaMm || 0), 0);
  // veranico: a maior sequência de dias sem chuva (< 1 mm) daqui pra frente, se tiver 7 dias ou mais
  let melhor = null, atual = null;
  prox.forEach((d) => { if ((d.chuvaMm || 0) < 1) { atual = atual ? Object.assign(atual, { ate: d.data, dias: atual.dias + 1 }) : { de: d.data, ate: d.data, dias: 1 }; if (!melhor || atual.dias > melhor.dias) melhor = atual; } else atual = null; });
  const veranico = melhor && melhor.dias >= 7 ? melhor : null;
  const ultimo = b.dias[b.dias.length - 1].data;
  const resumo = '<div class="prev-resumo">' +
    (prox.length ? '<span><small>15 dias</small><b>' + br(soma(15), 0) + ' mm</b><em>pelo boletim</em></span><span><small>até ' + esc(dataBr(ultimo)) + '</small><b>' + br(soma(prox.length), 0) + ' mm</b><em>' + prox.length + ' dias</em></span>' : '') +
    '<span><small>Rodada</small><b class="' + (velho ? 'bol-velho' : '') + '">' + esc(dataBr(b.rodada)) + '</b><em>' + (idade <= 0 ? 'hoje' : 'há ' + idade + ' dia' + (idade === 1 ? '' : 's')) + ' · ' + esc(b.cidade) + '</em></span></div>';
  const avisos = (veranico ? '<li class="' + (veranico.de <= hoje ? 'grave' : '') + '">☀️ ' + (veranico.de <= hoje ? 'Veranico em curso: ' : 'Veranico à vista: ') + veranico.dias + ' dias sem chuva de ' + esc(dataBr(veranico.de)) + ' a ' + esc(dataBr(veranico.ate)) + '. Programe a irrigação e o reservatório pra esse período.</li>' : '') +
    (velho ? '<li>⚠️ Boletim com ' + idade + ' dias. Importe o PDF novo quando chegar.</li>' : '') +
    (!prox.length ? '<li>⚠️ O boletim acabou em ' + esc(dataBr(ultimo)) + '. Importe o novo.</li>' : '');
  return '<div class="card card-boletim"><div class="row"><h2>📄 Boletim Rural Clima</h2>' + botao + '</div>' + resumo +
    (avisos ? '<ul class="alertas">' + avisos + '</ul>' : '') + graficoBoletim(b.dias, hoje) +
    '<p class="muted bol-nota">Previsão de 45 dias do RC-Model (Rural Clima/StoneX) para ' + esc(b.cidade) + '. Nos 14 primeiros dias entra como mais um modelo; do 15º ao 45º é o que a planilha usa nos 60 dias (no lugar do sazonal).</p>' + rodape + '</div>';
}
/** Gráfico dos 45 dias do boletim: barras de chuva e a linha da máxima; marca o dia de hoje. */
function graficoBoletim(dias, hoje) {
  if (!dias.length) return '';
  const W = 720, H = 150, pad = { l: 30, r: 30, t: 10, b: 24 };
  const n = dias.length, passo = (W - pad.l - pad.r) / n;
  const maxMm = Math.max(20, Math.ceil(Math.max(...dias.map((d) => d.chuvaMm || 0)) / 10) * 10);
  const temps = dias.filter((d) => d.tmax != null || d.tmin != null);
  const tMax = temps.length ? Math.ceil(Math.max(...temps.map((d) => Math.max(d.tmax == null ? -99 : d.tmax, d.tmin == null ? -99 : d.tmin))) / 5) * 5 : 40;
  const tMin = temps.length ? Math.floor(Math.min(...temps.map((d) => Math.min(d.tmax == null ? 99 : d.tmax, d.tmin == null ? 99 : d.tmin))) / 5) * 5 : 10;
  const yMm = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / maxMm);
  const yT = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - tMin) / (tMax - tMin || 1));
  const barras = dias.map((d, i) => { const h = Math.max(0, yMm(0) - yMm(d.chuvaMm || 0)); return '<rect class="bol-chuva' + (d.data < hoje ? ' passado' : '') + '" x="' + (pad.l + i * passo + 1).toFixed(1) + '" y="' + (yMm(0) - h).toFixed(1) + '" width="' + Math.max(1, passo - 2).toFixed(1) + '" height="' + h.toFixed(1) + '"><title>' + esc(dataBr(d.data)) + ': ' + br(d.chuvaMm, 1) + ' mm' + (d.tmin != null && d.tmax != null ? ' · ' + br(d.tmin, 0) + '–' + br(d.tmax, 0) + ' °C' : '') + '</title></rect>'; }).join('');
  const linha = (campo, cls) => { const pts = dias.map((d, i) => (d[campo] == null ? null : (pad.l + (i + 0.5) * passo).toFixed(1) + ',' + yT(d[campo]).toFixed(1))).filter(Boolean); return pts.length > 1 ? '<polyline class="' + cls + '" points="' + pts.join(' ') + '"/>' : ''; };
  const iHoje = dias.findIndex((d) => d.data >= hoje);
  const marcaHoje = iHoje >= 0 ? '<line class="bol-hoje" x1="' + (pad.l + iHoje * passo).toFixed(1) + '" x2="' + (pad.l + iHoje * passo).toFixed(1) + '" y1="' + pad.t + '" y2="' + yMm(0).toFixed(1) + '"/>' : '';
  const rotulos = dias.map((d, i) => (i % 5 === 0 ? '<text class="bol-eixo" x="' + (pad.l + (i + 0.5) * passo).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(dataBr(d.data)) + '</text>' : '')).join('');
  const eixos = '<text class="bol-eixo" x="' + (pad.l - 4) + '" y="' + (yMm(maxMm) + 4).toFixed(1) + '" text-anchor="end">' + maxMm + ' mm</text><text class="bol-eixo" x="' + (pad.l - 4) + '" y="' + (yMm(0) + 4).toFixed(1) + '" text-anchor="end">0</text>' +
    (temps.length ? '<text class="bol-eixo bol-eixo-t" x="' + (W - pad.r + 4) + '" y="' + (yT(tMax) + 4).toFixed(1) + '">' + tMax + '°</text><text class="bol-eixo bol-eixo-t" x="' + (W - pad.r + 4) + '" y="' + (yT(tMin) + 4).toFixed(1) + '">' + tMin + '°</text>' : '');
  return '<div class="bol-grafico"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Chuva e temperatura dos 45 dias do boletim">' +
    '<line class="bol-base" x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + yMm(0).toFixed(1) + '" y2="' + yMm(0).toFixed(1) + '"/>' + barras + linha('tmax', 'bol-tmax') + linha('tmin', 'bol-tmin') + marcaHoje + rotulos + eixos + '</svg>' +
    '<div class="gfx-legenda"><span class="leg-bol-chuva">chuva (mm)</span><span class="leg-bol-tmax">máxima</span><span class="leg-bol-tmin">mínima</span></div></div>';
}
function bolStatus(txt, erro) { const el = $('#bol-status'); if (el) { el.textContent = txt || ''; el.classList.toggle('erro', !!erro); } }
/** Abre o PDF escolhido, lista as cidades e, se a cidade da fazenda já é conhecida, manda direto. */
async function importarBoletim(arquivo) {
  const escolha = $('#bol-escolha'); if (escolha) escolha.innerHTML = '';
  try {
    if (!syncUrl()) throw new Error('Preencha o endereço da planilha em Ajustes antes.');
    if (arquivo.size > 60 * 1024 * 1024) throw new Error('PDF grande demais (mais de 60 MB).');
    bolStatus('Abrindo o leitor de PDF…');
    const pdfjs = await carregarPdfjs();
    const dados = new Uint8Array(await arquivo.arrayBuffer());
    const b = await abrirBoletimPdf(pdfjs, dados, (p, n) => bolStatus('Lendo as cidades do boletim… página ' + p + ' de ' + n));
    BOL_PDF = b;
    const pv = estacao().previsao || {};
    const lembrada = (ler(BOL_CIDADE_KEY, {}) || {})[chaveAtual()] || (pv.boletim && pv.boletim.cidade) || '';
    const achada = lembrada ? b.cidades.find((c) => c.nome === lembrada) : null;
    if (achada) { await enviarBoletim(achada.pagina); return; }
    bolStatus('Boletim de ' + dataBr(b.rodada) + ' com ' + b.cidades.length + ' cidades. Escolha a mais perto da fazenda:');
    if (escolha) escolha.innerHTML = '<div class="bol-escolha"><select id="bol-cidade" class="input">' + b.cidades.map((c) => '<option value="' + c.pagina + '">' + esc(c.nome) + '</option>').join('') + '</select>' +
      '<button type="button" class="btn btn-primary btn-sm" data-act="boletim-enviar">Usar esta cidade</button></div>';
  } catch (e) { bolStatus('Não deu: ' + e.message, true); logAdd(false, 'Boletim PDF', e.message); }
}
/** Lê o gráfico da página escolhida e grava o boletim na planilha (`__boletim`). */
async function enviarBoletim(pagina) {
  const b = BOL_PDF; if (!b) return;
  const bt = $('[data-act="boletim-enviar"]'); if (bt) bt.disabled = true;
  try {
    bolStatus('Lendo o gráfico…');
    const g = await b.ler(Number(pagina));
    bolStatus('Enviando ' + g.dias.length + ' dias de ' + g.cidade + ' à planilha…');
    const r = await chamar('POST', null, { __boletim: { fazenda: chaveAtual(), fonte: 'Rural Clima', cidade: g.cidade, rodada: b.rodada, dias: g.dias } });
    if (!r || !r.ok) throw new Error((r && r.erro) || 'a planilha recusou');
    const lembradas = ler(BOL_CIDADE_KEY, {}) || {}; lembradas[chaveAtual()] = g.cidade; grava(BOL_CIDADE_KEY, lembradas);
    const tot = g.dias.reduce((t, d) => t + (d.chuvaMm || 0), 0);
    logAdd(true, 'Boletim PDF', g.cidade + ', rodada ' + dataBr(b.rodada) + ', ' + g.dias.length + ' dias, ' + br(tot, 0) + ' mm');
    toast('📄 Boletim de ' + dataBr(b.rodada) + ' (' + g.cidade + ') guardado: ' + g.dias.length + ' dias, ' + br(tot, 0) + ' mm.');
    BOL_PDF = null;
    DADOS.hash = ''; await puxar(true);
  } catch (e) { bolStatus('Não deu: ' + e.message, true); logAdd(false, 'Boletim PDF', e.message); if (bt) bt.disabled = false; }
}
const PREV_CEL_KEY = 'irrigacao_prev_cel';
/** A previsão guardada está velha (mais de 3 h) ou sem números do Open-Meteo? */
function previsaoVelha(e) {
  const pv = e && e.previsao; if (!pv || !pv.dias || !pv.dias.length) return true;
  if (!pv.dias.some((d) => d.chuvaMm != null)) return true;
  if (!pv.horas || !pv.horas.length) return true;
  const t = Date.parse(String(pv.atualizadoEm || '').replace(' ', 'T'));
  return !isFinite(t) || Date.now() - t > 3 * 3600 * 1000;
}
async function baixarJson(url) {
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}
/**
 * Busca o Open-Meteo (diário + horas) de cada fazenda AQUI no celular e manda para a planilha
 * (`__previsaoDados`). `forcar` = todas as fazendas, mesmo com previsão recente.
 * Devolve { ok, avisos, erro }.
 */
let PREV_CEL_EM_CURSO = null;
/** Uma busca por vez: se a automática e o botão Atualizar coincidirem, a segunda espera a primeira em vez de baixar tudo de novo. */
function previsaoPeloCelular(forcar) {
  if (PREV_CEL_EM_CURSO) return PREV_CEL_EM_CURSO;
  PREV_CEL_EM_CURSO = previsaoPeloCelular_(forcar).finally(() => { PREV_CEL_EM_CURSO = null; });
  return PREV_CEL_EM_CURSO;
}
async function previsaoPeloCelular_(forcar) {
  if (!DADOS || !DADOS.estacoes || navigator.onLine === false) return { ok: false, erro: 'sem internet' };
  const comUrl = Object.keys(DADOS.estacoes).filter((k) => DADOS.estacoes[k].previsaoUrls);
  if (!comUrl.length) return { ok: false, erro: (DADOS.versao && DADOS.versao < '2026.10.16-5') ? 'a planilha está na versão ' + DADOS.versao + '; precisa da 2026.10.16-5 ou mais nova (colar Code.gs e Motor.gs e criar Nova versão)' : 'nenhuma fazenda com latitude/longitude' };
  const chaves = comUrl.filter((k) => forcar || previsaoVelha(DADOS.estacoes[k]));
  if (!chaves.length) return { ok: false, erro: 'previsão já recente' };
  const avisos = []; let algum = false, erro = '';
  for (const k of chaves) {
    const e = DADOS.estacoes[k];
    try {
      let diario;
      try { diario = await baixarJson(e.previsaoUrls.diario); }
      catch (ed) {
        // o pedido com todos os modelos falhou (modelo fora do ar?): tenta só o melhor ajuste
        if (!e.previsaoUrls.diarioSimples) throw ed;
        diario = await baixarJson(e.previsaoUrls.diarioSimples); avisos.push(e.nome + ' modelos: ' + ed.message + ' (só o melhor ajuste)');
      }
      let horas = null, ensemble = null;
      try { horas = await baixarJson(e.previsaoUrls.horas); } catch (eh) { avisos.push(e.nome + ' horas: ' + eh.message); }
      if (e.previsaoUrls.ensemble) { try { ensemble = await baixarJson(e.previsaoUrls.ensemble); } catch (ee) { avisos.push(e.nome + ' ensemble: ' + ee.message); } }
      let sazonal = null;
      if (e.previsaoUrls.sazonal) { try { sazonal = await baixarJson(e.previsaoUrls.sazonal); } catch (es) { avisos.push(e.nome + ' sazonal: ' + es.message); } }
      const r = await chamar('POST', null, { __previsaoDados: { fazenda: k, diario, horas, ensemble, sazonal } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'a planilha recusou');
      algum = true;
      if (r.log && r.log.status !== 'ok' && r.log.detalhe) avisos.push(r.log.detalhe);
    } catch (ex) { erro = e.nome + ': ' + ex.message; avisos.push(erro); }
  }
  grava(PREV_CEL_KEY, Date.now());
  return { ok: algum, avisos: avisos.join(' | '), erro: erro || avisos.join(' | ') };
}
/** Depois de puxar a planilha: se a previsão está velha, busca pelo celular (no máximo uma vez por hora). */
async function previsaoAutomatica() {
  try {
    if (!DADOS || !DADOS.estacoes) return;
    const ultima = Number(ler(PREV_CEL_KEY, 0)) || 0;
    if (Date.now() - ultima < 3600 * 1000) return;
    if (!Object.keys(DADOS.estacoes).some((k) => DADOS.estacoes[k].previsaoUrls && previsaoVelha(DADOS.estacoes[k]))) return;
    const r = await previsaoPeloCelular(false);
    logAdd(r.ok, 'Previsão pelo celular', r.ok ? 'enviada à planilha' + (r.avisos ? ' · ' + r.avisos : '') : r.erro);
    if (r.ok) { DADOS.hash = ''; await puxar(true); }
  } catch (e) { logAdd(false, 'Previsão pelo celular', e.message); }
}

/* ================= LANÇAR ================= */
let tipoLanc = 'irrigacao', modoLanc = 'pct';
/** Preenchimento vindo de um atalho (ex.: botão da medição no cartão): {pivo, mm, data, obs}. Consumido pela tela Lançar. */
let PREENCHER_LANC = null;
/** Lâmina líquida (mm) que uma volta no percentímetro `pct` aplica no pivô — mesma conta do Motor. */
function laminaDoPct(nome, pct) {
  const p = pivosCadastro().find((x) => x.nome === nome); if (!p) return null;
  const c = capacidadeDe(p); if (!c || !pct) return null;
  const ef = numBR(p.eficienciaPct) || 85, bruta = c.l100 / (pct / 100);
  return { brutaMm: bruta, liquidaMm: bruta * (ef / 100), horas: c.t100 / (pct / 100) };
}
/** Lâmina a 100 % e tempo da volta a 100 % — da placa (se preenchida) ou calculados de vazão e velocidade. Mesma conta do Motor. */
function capacidadeDe(p) {
  const raio = numBR(p.raioM), ang = numBR(p.anguloGraus) || 360, vazao = numBR(p.vazaoM3h), vel = numBR(p.velocidadeUltimaTorreMMin), l100p = numBR(p.lamina100Mm), t100p = numBR(p.tempoVolta100H);
  if (!raio || isNaN(raio)) return null;
  const fr = ang / 360, area = (Math.PI * raio * raio * fr) / 10000;
  const t100 = t100p > 0 ? t100p : vel > 0 ? (fr * 2 * Math.PI * raio) / (vel * 60) : null;
  if (!t100) return null;
  const l100 = l100p > 0 ? l100p : vazao > 0 ? (vazao * t100) / (area * 10) : null;
  if (!l100) return null;
  return { areaHa: area, t100, l100, placa: l100p > 0 || t100p > 0, vazao: vazao > 0 ? vazao : (l100 * area * 10) / t100 };
}
function nomesPivos() {
  return pivosCadastro().filter((p) => (/^(SIM|S|TRUE|1)$/i.test(String(p.ativo).trim()) || p.ativo === true) && !(tipoLanc === 'irrigacao' && ehTalhaoSemBalanco(p))).map((p) => p.nome);
}
const ehTalhao = (p) => /^t/i.test(String(p.tipo || ''));
const ehTalhaoSemBalanco = (p) => ehTalhao(p) && (p.cc === '' || p.cc == null) && (p.pmp === '' || p.pmp == null);
V.lancar = function () {
  if (!DADOS) return semDados();
  if (PREENCHER_LANC) { tipoLanc = 'irrigacao'; modoLanc = 'mm'; }
  const ps = nomesPivos();
  const f = fila();
  const pend = f.filter((x) => x.op === 'lancar');
  const apagando = f.filter((x) => x.op === 'apagar').map((x) => x.id);
  const lista = pend.map((x) => Object.assign({ pend: true, erro: x.erro }, itemDeFila(x)))
    .concat(lancs().filter((l) => !pend.some((p) => p.id === l.id) && apagando.indexOf(l.id) < 0));
  return '<div class="seg" role="tablist"><button type="button" data-act="tipo" data-tipo="irrigacao" class="' + (tipoLanc === 'irrigacao' ? 'on' : '') + '">🚿 Irrigação</button>' +
    '<button type="button" data-act="tipo" data-tipo="umidade" class="' + (tipoLanc === 'umidade' ? 'on' : '') + '">🌱 Umidade do solo</button>' +
    (reservatoriosCadastro().length ? '<button type="button" data-act="tipo" data-tipo="nivel" class="' + (tipoLanc === 'nivel' ? 'on' : '') + '">🏞 Nível do piscinão</button>' : '') + '</div>' +
    '<form class="card" id="f-lanc" autocomplete="off"><div class="grid2"><div><label for="l-pivo">' + (tipoLanc === 'nivel' ? 'Reservatório' : 'Pivô') + '</label><select id="l-pivo" required>' +
    (tipoLanc === 'nivel' ? reservatoriosCadastro().map((r) => r.nome) : ps).map((n) => '<option>' + esc(n) + '</option>').join('') + '</select></div><div><label for="l-data">Data</label><input id="l-data" type="date" required value="' + hojeIso() + '" max="' + hojeIso() + '"></div></div>' +
    (tipoLanc === 'nivel'
      ? '<div class="grid2"><div><label for="l-nivel">Nível (% do volume útil)</label><input id="l-nivel" inputmode="numeric" placeholder="ex.: 60"></div><div><label for="l-obs">Observação</label><input id="l-obs" placeholder="opcional"></div></div><p class="muted">Meça no fim do dia, depois das irrigações. A planilha estima o volume de hoje somando a bomba e descontando o que os pivôs puxaram.</p>'
      : tipoLanc === 'irrigacao'
      ? '<div class="seg seg-sub" role="tablist"><button type="button" data-act="modo-lanc" data-modo="pct" class="' + (modoLanc === 'pct' ? 'on' : '') + '">Pelo percentímetro</button><button type="button" data-act="modo-lanc" data-modo="mm" class="' + (modoLanc === 'mm' ? 'on' : '') + '">Pela lâmina (mm)</button></div>' +
        (modoLanc === 'pct'
          ? '<div class="grid2"><div><label for="l-pct">Percentímetro usado (%)</label><input id="l-pct" inputmode="numeric" placeholder="ex.: 40"></div><div><label for="l-obs">Observação</label><input id="l-obs" placeholder="opcional"></div></div><p class="muted" id="l-pct-info">A lâmina sai do equipamento cadastrado (raio, vazão, velocidade, eficiência).</p>'
          : '<div class="grid2"><div><label for="l-mm">Lâmina líquida aplicada (mm)</label><input id="l-mm" inputmode="decimal" placeholder="ex.: 12"></div><div><label for="l-obs">Observação</label><input id="l-obs" placeholder="ex.: percentímetro 40%"></div></div>')
      : '<div class="grid2"><div><label for="l-raiz">Umidade na raiz (%)</label><input id="l-raiz" inputmode="decimal" placeholder="ex.: 27"></div><div><label for="l-prof">Camada profunda (%)</label><input id="l-prof" inputmode="decimal" placeholder="opcional"></div>' +
        '<div><label for="l-tensao">Tensão (kPa)</label><input id="l-tensao" inputmode="decimal" placeholder="ex.: -45"></div><div><label for="l-fonte">Fonte</label><input id="l-fonte" placeholder="TDR, tensiômetro…"></div></div>') +
    '<button class="btn btn-primary btn-block" type="submit">Lançar</button>' +
    '<p class="muted" style="margin-top:8px">Sem internet? O lançamento fica guardado no celular e sobe sozinho quando o sinal voltar.</p></form>' +
    (tipoLanc === 'irrigacao' && ehAdmin() ? '<div class="card"><div class="row"><h2>⬇ Irricontrol</h2><button class="btn btn-outline btn-sm" type="button" data-act="irricontrol">Importar agora</button></div>' +
      '<p class="muted" style="margin:6px 0 0">Salve o Excel "Resumo de Operações" de cada pivô na pasta <b>IRRICONTROL</b> do Drive. A planilha importa de hora em hora; aqui você força a importação. Cada volta vira irrigação no dia em que terminou, com a lâmina média da área (pedaço do círculo × eficiência).</p></div>' : '') +
    '<div class="card"><h2>Últimos lançamentos</h2><ul class="lista" style="margin-top:6px">' +
    (lista.length ? lista.map((l) => '<li><div class="t"><b>' + esc(dataBr(l.data)) + '</b> · ' + esc(l.pivo) +
      (l.pend ? ' <span class="badge ' + (l.erro ? 'erro' : 'pend') + '">' + (l.erro ? 'recusado' : 'na fila') + '</span>' : '') +
      '<div class="muted">' + textoLanc(l) + (l.por ? ' · ' + esc(l.por) : '') + (l.erro ? '<br><span style="color:var(--red)">' + esc(l.erro) + '</span>' : '') + '</div></div>' +
      '<button class="btn btn-danger btn-sm" type="button" data-act="apagar" data-id="' + esc(l.id) + '" data-pend="' + (l.pend ? 1 : 0) + '">Apagar</button></li>').join('')
      : '<li class="vazio">Nada lançado ainda.</li>') + '</ul></div>';
};
function itemDeFila(x) {
  const d = x.d;
  return { id: x.id, tipo: d.tipo, data: d.data, pivo: d.pivo, por: (sessUsuario() || {}).nome || '',
    valores: d.tipo === 'nivel' ? [numBR(d.nivel), d.obs || ''] : d.tipo === 'irrigacao' ? [d.percentimetro ? (laminaDoPct(d.pivo, numBR(d.percentimetro)) || { liquidaMm: NaN }).liquidaMm : numBR(d.mm), (d.percentimetro ? 'percentímetro ' + d.percentimetro + '%' + (d.obs ? ' · ' : '') : '') + (d.obs || '')] : [numBR(d.umidadeRaiz), numBR(d.umidadeProfunda) == null ? '' : numBR(d.umidadeProfunda), numBR(d.tensao) == null ? '' : numBR(d.tensao), d.fonte || ''] };
}
function textoLanc(l) {
  const v = l.valores || [];
  return l.tipo === 'nivel'
    ? '🏞 nível ' + br(v[0], 0) + '%' + (v[1] ? ' · ' + esc(v[1]) : '')
    : l.tipo === 'irrigacao'
    ? '🚿 ' + br(v[0], 1) + ' mm' + (v[1] ? ' · ' + esc(v[1]) : '')
    : '🌱 ' + br(v[0], 1) + '%' + (v[1] !== '' && v[1] != null ? ' · prof. ' + br(v[1], 1) + '%' : '') + (v[2] !== '' && v[2] != null ? ' · ' + br(v[2], 0) + ' kPa' : '') + (v[3] ? ' · ' + esc(v[3]) : '');
}
V.lancar_depois = function () {
  const f = $('#f-lanc'); if (!f) return;
  if (PREENCHER_LANC) {
    const pr = PREENCHER_LANC; PREENCHER_LANC = null;
    const sel = $('#l-pivo', f); if (sel && [].some.call(sel.options, (o) => o.value === pr.pivo)) sel.value = pr.pivo;
    if ($('#l-mm', f)) $('#l-mm', f).value = br(pr.mm, 1);
    if ($('#l-data', f) && pr.data) $('#l-data', f).value = pr.data;
    if ($('#l-obs', f)) $('#l-obs', f).value = pr.obs || '';
    toast('Confira a data em que o pivô rodou e a lâmina; depois toque em Lançar.');
  }
  const pct = $('#l-pct', f);
  if (pct) {
    const mostrar = () => { const l = laminaDoPct($('#l-pivo', f).value, numBR(pct.value)); const info = $('#l-pct-info', f);
      info.textContent = l ? '≈ ' + br(l.liquidaMm, 1) + ' mm líquidos (' + br(l.brutaMm, 1) + ' brutos) · volta de ' + horas(l.horas) : 'A lâmina sai do equipamento cadastrado (raio, vazão, velocidade, eficiência).'; };
    pct.addEventListener('input', mostrar); $('#l-pivo', f).addEventListener('change', mostrar);
  }
  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const d = { id: novoId(), tipo: tipoLanc, pivo: $('#l-pivo').value, data: $('#l-data').value, fazenda: chaveAtual() };
    if (!d.pivo) return toast(tipoLanc === 'nivel' ? 'Cadastre o reservatório na aba RESERVATORIOS da planilha.' : 'Cadastre um pivô ativo primeiro.', true);
    if (d.data > hojeIso()) return toast('A data não pode ser no futuro.', true);
    if (tipoLanc === 'nivel') {
      d.nivel = $('#l-nivel').value; d.obs = $('#l-obs').value;
      const n = numBR(d.nivel); if (n == null || isNaN(n) || n < 0 || n > 100) return toast('Informe o nível em % (0 a 100).', true);
    } else if (tipoLanc === 'irrigacao' && modoLanc === 'pct') {
      d.mm = ''; d.percentimetro = $('#l-pct').value; d.obs = $('#l-obs').value;
      const n = numBR(d.percentimetro); if (n == null || isNaN(n) || n < 1 || n > 100) return toast('Informe o percentímetro usado (1 a 100%).', true);
      if (!laminaDoPct(d.pivo, n)) return toast('Esse pivô não tem equipamento cadastrado: lance pela lâmina (mm).', true);
    } else if (tipoLanc === 'irrigacao') {
      d.mm = $('#l-mm').value; d.obs = $('#l-obs').value;
      const n = numBR(d.mm); if (n == null || isNaN(n) || n <= 0 || n > 100) return toast('Informe a lâmina em mm (de 0,1 a 100).', true);
    } else {
      d.umidadeRaiz = $('#l-raiz').value; d.umidadeProfunda = $('#l-prof').value; d.tensao = $('#l-tensao').value; d.fonte = $('#l-fonte').value;
      const n = numBR(d.umidadeRaiz); if (n == null || isNaN(n) || n < 0 || n > 100) return toast('Informe a umidade na raiz em % (0 a 100).', true);
    }
    const fi = fila(); fi.push({ op: 'lancar', id: d.id, d }); salvaFila(fi);
    toast(navigator.onLine === false ? '📴 Guardado no celular. Sobe quando a internet voltar.' : '✅ Lançado. Enviando para a planilha…');
    route(); enviarFila();
  });
};

/* ================= HISTÓRICO ================= */
let HIST = null;
V.historico = function () {
  if (!DADOS) return semDados();
  const pref = ler(HIST_KEY, {}); const ps = pivosCadastro().map((p) => p.nome);
  const piv = ps.indexOf(pref.pivo) >= 0 ? pref.pivo : ps[0];
  const dias = pref.dias || 30;
  return '<div class="card"><div class="grid2"><div><label for="h-pivo">Pivô</label><select id="h-pivo" data-act="hist">' + ps.map((n) => '<option' + (n === piv ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select></div>' +
    '<div><label for="h-dias">Período</label><select id="h-dias" data-act="hist">' + [15, 30, 60, 120].map((d) => '<option value="' + d + '"' + (d === dias ? ' selected' : '') + '>' + d + ' dias</option>').join('') + '</select></div></div></div>' +
    cardCicloHist(piv) +
    '<div id="resumo-hist">' + (HIST && HIST.pivo === piv ? resumoHist(HIST) + barrasHist(HIST) + calendarioHist(HIST) : '') + '</div>' +
    '<div class="card"><div id="grafico">' + (HIST && HIST.pivo === piv ? grafico(HIST) : '<div class="esqueleto"><div class="sk sk-t"></div><div class="sk"></div><div class="sk sk-c"></div></div>') + '</div>' +
    '</div>' +
    '<div class="card" id="tab-hist">' + (HIST && HIST.pivo === piv ? tabelaHist(HIST) : '') + '</div>';
};
/** Cartão do ciclo da cultura (do plantio até hoje) da área escolhida no Histórico. */
function cardCicloHist(nome) {
  const p = pivosResumo().find((x) => x.nome === nome); if (!p || !p.ciclo) return '';
  return '<div class="card"><div class="row"><h2>' + ico('calendario') + ' Ciclo da cultura · ' + esc(p.cultura) + '</h2><span class="muted">plantio ' + esc(dataBr(p.plantio || '')) + '</span></div>' + blocoCiclo(p.ciclo) + '</div>';
}
/** Totais do período: água que entrou e saiu, dias irrigados, dias em estresse, custo de irrigar. */
function resumoHist(h) {
  const ls = h.linhas; if (!ls || !ls.length) return '';
  const soma = (k) => ls.reduce((t, l) => t + (l[k] || 0), 0);
  const etc = soma('etc'), chuva = soma('chuva'), irrig = soma('irrigacao'), et0 = soma('et0');
  const diasIrrig = ls.filter((l) => l.irrigacao > 0).length, diasEstresse = ls.filter((l) => l.afd > 0 && l.deficit >= l.afd).length;
  const diasPedindo = ls.filter((l) => l.decisao === 'IRRIGAR').length, semDados = ls.filter((l) => l.decisao === 'SEM DADOS').length;
  const m3 = h.areaHa && h.eficienciaPct ? (irrig / (h.eficienciaPct / 100)) * h.areaHa * 10 : null;
  const ult = ls[ls.length - 1], ini = ls[0];
  const tend = ult.deficit - ini.deficit;
  return '<div class="card"><div class="row"><h2>' + esc(h.pivo) + ' · ' + ls.length + ' dias</h2><span class="muted">' + esc(dataBr(ini.data)) + ' – ' + esc(dataBr(ult.data)) + (h.cultura ? ' · ' + esc(h.cultura) : '') + '</span></div>' +
    '<div class="kpis kpis-hist"><div><small>Consumo (ETc)</small><b>' + br(etc, 0) + '</b><em>mm · ET₀ ' + br(et0, 0) + ' mm</em></div>' +
    '<div><small>Chuva útil</small><b>' + br(chuva, 0) + '</b><em>mm</em></div>' +
    '<div><small>Irrigação</small><b>' + br(irrig, 0) + '</b><em>mm líquidos em ' + diasIrrig + ' dia' + (diasIrrig === 1 ? '' : 's') + (m3 != null ? ' · ≈ ' + br(m3, 0) + ' m³ brutos' : '') + '</em></div>' +
    '<div><small>Água no solo agora</small><b>' + (ult.cad > 0 ? br(Math.max(0, ult.cad - ult.deficit), 0) : '—') + '</b><em>' + (ult.cad > 0 ? 'de ' + br(ult.cad, 0) + ' mm (CAD) · ' : '') + 'déficit ' + br(ult.deficit, 1) + ' mm ' + (tend > 0.05 ? '↑ subiu ' : tend < -0.05 ? '↓ caiu ' : '→ estável ') + br(Math.abs(tend), 1) + '</em></div></div>' +
    '<div class="chips"><span class="chip">Pediu irrigação em <b>' + diasPedindo + '</b> dia' + (diasPedindo === 1 ? '' : 's') + '</span>' +
    '<span class="chip' + (diasEstresse ? ' chip-ruim' : '') + '">Estresse (déficit ≥ AFD) em <b>' + diasEstresse + '</b> dia' + (diasEstresse === 1 ? '' : 's') + '</span>' +
    (semDados ? '<span class="chip">Sem dados em <b>' + semDados + '</b> dia' + (semDados === 1 ? '' : 's') + '</span>' : '') +
    '<span class="chip">Cobertura: chuva + irrigação = <b>' + br(etc > 0 ? ((chuva + irrig) / etc) * 100 : 0, 0) + '%</b> do consumo</span></div>' +
    '<div class="toolbar" style="margin:10px 0 0"><button type="button" class="btn btn-outline btn-sm" data-act="hist-csv">⬇ Baixar CSV</button><button type="button" class="btn btn-outline btn-sm" data-act="hist-cols">' + (colsHist ? 'Menos colunas' : 'Mais colunas') + '</button></div></div>';
}
/** Custo de energia por mm líquido irrigado neste pivô (R$/mm), pelo equipamento cadastrado; null sem equipamento. */
function custoPorMm(nome) {
  const p = pivosCadastro().find((x) => x.nome === nome); if (!p) return null;
  const c = capacidadeDe(p); if (!c) return null;
  const ef = numBR(p.eficienciaPct) || 85, pot = numBR(p.potenciaKw), tar = numBR(p.tarifaRsKwh);
  if (!(pot > 0) || !(tar > 0)) return null;
  return (c.t100 / (c.l100 * (ef / 100))) * pot * tar;   // horas por mm líquido × kW × R$/kWh
}
/** Recomendado × Irrigado × Chuva útil no período: recomendado = consumo (ETc) − chuva útil, o que o cálculo pediu de irrigação. */
function barrasHist(h) {
  const ls = h.linhas; if (!ls || !ls.length) return '';
  const soma = (k) => ls.reduce((t, l) => t + (l[k] || 0), 0);
  const etc = soma('etc'), chuva = soma('chuva'), irrig = soma('irrigacao');
  const rec = Math.max(0, etc - chuva);
  const saldo = irrig - rec, pct = rec > 0 ? (irrig / rec) * 100 : null;
  const semLanc = ls.filter((l) => l.decisao === 'IRRIGAR' && !(l.irrigacao > 0)).length;
  const cmm = custoPorMm(h.pivo);
  const max = Math.max(rec, irrig, chuva, 1);
  const barra = (v, cls, rot) => '<div class="barra"><b class="num">' + br(v, 0) + '</b><i class="' + cls + '" style="height:' + Math.max(2, (v / max) * 100).toFixed(0) + '%"></i><small>' + rot + '</small></div>';
  const frase = pct == null ? 'Sem consumo descoberto no período: a chuva cobriu tudo.'
    : Math.abs(saldo) < 1 ? 'Irrigou na medida do que o cálculo pediu.'
    : 'Irrigou <b>' + br(Math.abs(saldo), 0) + ' mm</b> a ' + (saldo > 0 ? 'mais' : 'menos') + ' do que o cálculo pediu' + (saldo > 0 && cmm ? ' · ≈ <b>R$ ' + br(saldo * cmm, 0) + '</b> de energia' : '') + '.';
  const selo = pct == null ? '' : '<span class="semaforo-hist ' + (pct < 80 || pct > 120 ? 'aten' : 'ok') + '">' + (pct < 80 || pct > 120 ? '⚠ ' : '✓ ') + br(pct, 0) + '%</span>';
  return '<div class="card"><div class="row"><h2>Recomendado × Irrigado × Chuva</h2>' + selo + '</div>' +
    '<div class="barras3">' + barra(rec, 'b-rec', 'Recomendado') + barra(irrig, 'b-irr', 'Irrigado') + barra(chuva, 'b-chu', 'Chuva útil') + '</div>' +
    '<p class="barras-saldo">' + frase + '</p>' +
    '<p class="muted" style="margin-top:6px">Recomendado = consumo (ETc ' + br(etc, 0) + ' mm) − chuva útil, em mm líquidos.' + (semLanc ? ' Em <b>' + semLanc + '</b> dia' + (semLanc === 1 ? '' : 's') + ' o cálculo pediu e não houve lançamento.' : '') + '</p></div>';
}
/* ---- calendário do pivô: irrigações, chuva e dias em que o cálculo pediu sem lançamento ---- */
let CAL_MES = '';   // "AAAA-MM" em exibição
const MESES_NOME = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
function calendarioHist(h) {
  const ls = h.linhas; if (!ls || !ls.length) return '';
  const de = ls[0].data.slice(0, 7), ate = ls[ls.length - 1].data.slice(0, 7);
  if (!CAL_MES || CAL_MES < de || CAL_MES > ate) CAL_MES = ate;
  const [ano, mes] = CAL_MES.split('-').map(Number);
  const porDia = new Map(ls.map((l) => [l.data, l]));
  const nDias = new Date(ano, mes, 0).getDate(), ini = new Date(ano, mes - 1, 1).getDay();
  const hoje = DADOS && DADOS.resumo ? DADOS.resumo.dia : hojeIso();
  let cels = '';
  for (let i = 0; i < ini; i++) cels += '<div class="cel vazio"></div>';
  let nIrr = 0, mmIrr = 0, mmChu = 0, nBur = 0;
  for (let d = 1; d <= nDias; d++) {
    const iso = CAL_MES + '-' + String(d).padStart(2, '0');
    const l = porDia.get(iso);
    if (!l) { cels += '<div class="cel fut' + (iso === hoje ? ' hoje' : '') + '"><span class="n">' + d + '</span></div>'; continue; }
    const irr = l.irrigacao > 0, chu = l.chuva > 0, bur = l.decisao === 'IRRIGAR' && !irr;
    if (irr) { nIrr++; mmIrr += l.irrigacao; }
    if (chu) mmChu += l.chuva;
    if (bur) nBur++;
    const cls = irr && chu ? 'amb' : irr ? 'irr' : chu ? 'chu' : bur ? 'buraco' : '';
    const tt = esc(dataBr(iso)) + ': ' + (l.decisao || '') + ' · déficit ' + br(l.deficit, 1) + ' mm' + (irr ? ' · irrigou ' + br(l.irrigacao, 1) + ' mm' : '') + (chu ? ' · chuva ' + br(l.chuva, 1) + ' mm' : '') + (bur ? ' · pediu e não houve lançamento' : '');
    const v = irr && chu ? '💧' + br(l.irrigacao, 0) + ' 🌧' + br(l.chuva, 0) : irr ? '💧' + br(l.irrigacao, 0) : chu ? '🌧' + br(l.chuva, 0) : bur ? '?' : '';
    cels += '<div class="cel ' + cls + (iso === hoje ? ' hoje' : '') + '" title="' + tt + '"><span class="n">' + d + '</span>' + (v ? '<span class="v">' + v + '</span>' : '') + '</div>';
  }
  const prox = (k) => { const m = new Date(ano, mes - 1 + k, 1); return m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0'); };
  const nav = (k) => '<button type="button" class="btn btn-outline btn-sm" data-act="cal-mes" data-mes="' + prox(k) + '"' + ((k < 0 ? prox(k) < de : prox(k) > ate) ? ' disabled' : '') + ' aria-label="' + (k < 0 ? 'Mês anterior' : 'Mês seguinte') + '">' + (k < 0 ? '‹' : '›') + '</button>';
  return '<div class="card cal-card"><div class="row"><h2>' + ico('calendario') + ' ' + esc(MESES_NOME[mes - 1]) + ' ' + ano + '</h2><div class="cal-nav">' + nav(-1) + nav(1) + '</div></div>' +
    '<div class="cal"><div class="d7">D</div><div class="d7">S</div><div class="d7">T</div><div class="d7">Q</div><div class="d7">Q</div><div class="d7">S</div><div class="d7">S</div>' + cels + '</div>' +
    '<div class="cal-leg"><span><i class="irr"></i>irrigou (mm)</span><span><i class="chu"></i>chuva útil (mm)</span><span><i class="buraco"></i>cálculo pediu, sem lançamento</span></div>' +
    '<p class="cal-tot">' + esc(MESES_NOME[mes - 1]) + ': <b>' + nIrr + ' irrigaç' + (nIrr === 1 ? 'ão' : 'ões') + ' · ' + br(mmIrr, 0) + ' mm</b> · chuva útil <b>' + br(mmChu, 0) + ' mm</b>' + (nBur ? ' · <b class="cal-bur">' + nBur + ' dia' + (nBur === 1 ? '' : 's') + ' sem lançamento</b>' : '') + '</p>' +
    '<p class="muted">Só os dias do período escolhido acima têm dados; os outros ficam apagados.</p></div>';
}
let colsHist = false;
function csvHist(h) {
  const cab = ['Data', 'DAS', 'Estádio', 'Kc', 'ET0 (mm)', 'ETc (mm)', 'Chuva (mm)', 'Irrigação (mm)', 'Raiz (cm)', 'CAD (mm)', 'f', 'AFD (mm)', 'Déficit (mm)', 'Medição', 'Decisão', 'Alertas'];
  const v = (x) => (x == null ? '' : String(x).replace('.', ','));
  const linhas = h.linhas.map((l) => [l.data, l.das, l.estadio, v(l.kc), v(l.et0), v(l.etc), v(l.chuva), v(l.irrigacao), v(l.raiz), v(l.cad), v(l.f), v(l.afd), v(l.deficit), l.medicao ? 'SIM' : '', l.decisao, (l.alertas || []).join(' | ')]
    .map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(';'));
  const blob = new Blob(['\ufeff' + [cab.join(';')].concat(linhas).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'balanco_' + h.pivo.replace(/[^\w]+/g, '_') + '_' + h.linhas[0].data + '_' + h.linhas[h.linhas.length - 1].data + '.csv';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
V.historico_depois = function () { ligarHoverGrafico(); carregarHist(); };
// virou o celular ou mudou o tamanho: redesenha o gráfico na largura nova
let redesenhoHist = null;
window.addEventListener('resize', () => {
  if (!HIST || !$('#grafico') || !GFX) return;
  clearTimeout(redesenhoHist);
  redesenhoHist = setTimeout(() => { if (HIST && $('#grafico') && Math.abs(($('#grafico').clientWidth || 0) - GFX.W) > 20) { $('#grafico').innerHTML = grafico(HIST); ligarHoverGrafico(); } }, 150);
});
async function carregarHist() {
  const sel = $('#h-pivo'); if (!sel || !sel.value) return;
  const pref = { pivo: sel.value, dias: Number($('#h-dias').value) }; grava(HIST_KEY, pref);
  try {
    const r = await chamar('GET', { acao: 'historico', pivo: pref.pivo, dias: pref.dias, fazenda: chaveAtual() });
    if (!r || !r.ok) throw new Error((r && r.erro) || 'sem resposta');
    HIST = r.historico;
    if ($('#grafico')) { $('#grafico').innerHTML = grafico(HIST); ligarHoverGrafico(); $('#tab-hist').innerHTML = tabelaHist(HIST); $('#resumo-hist').innerHTML = resumoHist(HIST) + barrasHist(HIST) + calendarioHist(HIST); }
  } catch (e) { if ($('#grafico')) $('#grafico').innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; }
}
/* ---- gráfico do histórico: dois painéis com o mesmo eixo de datas ---- */
let GFX = null;   // geometria do último gráfico (pra crosshair e tooltip)
/** Totais do período em cima do gráfico (como o "Valores acumulados" do iCrop): consumo, ET₀, chuva, irrigação e dias em estresse. */
function acumuladosHist(h) {
  const ls = h.linhas; if (!ls.length) return '';
  const soma = (k) => ls.reduce((t, l) => t + (l[k] || 0), 0);
  const estresse = ls.filter((l) => l.afd > 0 && l.deficit >= l.afd).length;
  const item = (rot, val, un) => '<div><small>' + rot + '</small><b>' + val + '</b>' + (un ? '<em>' + un + '</em>' : '') + '</div>';
  return '<div class="acum"><div class="acum-titulo">Valores acumulados · ' + ls.length + ' dias</div><div class="acum-itens">' +
    item('Consumo (ETc)', br(soma('etc'), 0), 'mm') + item('ET₀', br(soma('et0'), 0), 'mm') + item('Chuva', br(soma('chuva'), 0), 'mm') +
    item('Irrigação', br(soma('irrigacao'), 0), 'mm') + item('Dias em estresse', String(estresse), estresse ? 'de ' + ls.length : '') + '</div></div>';
}
function grafico(h) {
  const ls = h.linhas; if (!ls.length) return '<div class="vazio">Sem dados para este pivô.</div>';
  // largura real do cartão: no celular o gráfico ocupa a tela toda com texto legível, no computador fica mais largo
  const el = $('#grafico'), W = Math.max(300, Math.round(el && el.clientWidth ? el.clientWidth : 640)), mE = 38, mD = 34, w = W - mE - mD;
  // um painel só, no modelo do iCrop: chuva e irrigação penduradas no topo (escala à direita, crescendo pra baixo)
  // e, embaixo delas, a água disponível no solo com as linhas de referência
  const R = { y0: 22, alt: W < 480 ? 54 : 64 }, T = { y0: R.y0 + R.alt + 22, alt: W < 480 ? 170 : 200 }, H = T.y0 + T.alt + 26;
  const n = ls.length;
  const x = (i) => mE + (n === 1 ? w / 2 : (i * w) / (n - 1));
  const passoX = n > 1 ? w / (n - 1) : w;
  // ÁGUA DISPONÍVEL no solo (mm) = CAD − déficit. Capacidade de campo em cima, ponto de murcha embaixo (0).
  // dia sem CAD (ex.: SEM DADOS) usa a CAD do dia vizinho pra linha não quebrar
  let ultCad = 0; ls.forEach((l) => { if (l.cad > 0) ultCad = l.cad; else l._cad = ultCad; });
  for (let k = ls.length - 1; k >= 0; k--) { if (ls[k].cad > 0) ultCad = ls[k].cad; else if (!ls[k]._cad) ls[k]._cad = ultCad; }
  const cadDe = (l) => (l.cad > 0 ? l.cad : l._cad || 0);
  const aguaDe = (l) => Math.max(0, cadDe(l) - (l.deficit || 0));
  const nice = (v) => { const p = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1)))), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
  let maxT = 10; ls.forEach((l) => { maxT = Math.max(maxT, cadDe(l)); }); maxT = Math.ceil((maxT * 1.1) / 10) * 10;   // CC perto do topo, sem sobrar painel vazio
  let maxR = 5; ls.forEach((l) => { maxR = Math.max(maxR, (l.chuva || 0) + (l.irrigacao || 0)); }); maxR = nice(maxR * 1.1);
  const yT = (v) => T.y0 + T.alt - (Math.max(0, Math.min(v, maxT)) / maxT) * T.alt;
  const yR = (v) => R.y0 + (Math.max(0, Math.min(v, maxR)) / maxR) * R.alt;   // cresce pra baixo
  const lam = h.laminaMinimaMm != null ? h.laminaMinimaMm : null;
  const f1 = (v) => v.toFixed(1);
  let s = '<svg class="gfx-svg" viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Gráfico do balanço hídrico: chuva e irrigação penduradas no topo, água disponível no solo e limites embaixo">';
  // painel escuro (modelo iCrop) cobrindo a chuva e a água
  s += '<rect class="gfx-painel" x="' + mE + '" y="' + R.y0 + '" width="' + w + '" height="' + f1(T.y0 + T.alt - R.y0) + '" rx="6"/>';
  s += '<text class="gfx-titulo" x="' + mE + '" y="14">' + (W < 480 ? 'Chuva e irrigação (mm/dia) ↓' : 'Chuva e irrigação por dia (mm), de cima pra baixo') + '</text>';
  s += '<text class="gfx-titulo gfx-titulo-painel" x="' + (mE + 6) + '" y="' + (T.y0 - 7) + '">' + (W < 480 ? 'Água disponível no solo (mm)' : 'Água disponível no solo (mm) · ponto de murcha = 0') + '</text>';
  // linhas de referência (variam com a raiz): CC = CAD, limite de estresse = CAD − AFD, umidade de segurança = CAD − lâmina mínima
  const pCC = ls.map((l, i) => f1(x(i)) + ' ' + f1(yT(cadDe(l))));
  const pAfd = ls.map((l, i) => f1(x(i)) + ' ' + f1(yT(Math.max(0, cadDe(l) - (l.afd || 0)))));
  const pLam = lam != null ? ls.map((l, i) => f1(x(i)) + ' ' + f1(yT(Math.max(0, cadDe(l) - lam)))) : null;
  const base = f1(T.y0 + T.alt);
  if (n > 1) {
    // faixas: ok (CC → segurança), atenção (segurança → limite de estresse), estresse (limite → murcha)
    if (pLam) {
      s += '<path class="gfx-zona-ok" d="M' + pCC.join(' L') + ' L' + pLam.slice().reverse().join(' L') + ' Z"/>';
      s += '<path class="gfx-zona-atencao" d="M' + pLam.join(' L') + ' L' + pAfd.slice().reverse().join(' L') + ' Z"/>';
    } else s += '<path class="gfx-zona-ok" d="M' + pCC.join(' L') + ' L' + pAfd.slice().reverse().join(' L') + ' Z"/>';
    s += '<path class="gfx-zona-estresse" d="M' + pAfd.join(' L') + ' L' + f1(x(n - 1)) + ' ' + base + ' L' + f1(x(0)) + ' ' + base + ' Z"/>';
  }
  // grade e eixo da água (esquerda) e da chuva (direita, 0 em cima)
  for (let g = 0; g <= 4; g++) { const v = (maxT * g) / 4, yy = yT(v); s += '<line class="gfx-grade" x1="' + mE + '" x2="' + (W - mD) + '" y1="' + f1(yy) + '" y2="' + f1(yy) + '"/><text class="gfx-eixo" x="' + (mE - 6) + '" y="' + f1(yy + 3.5) + '" text-anchor="end">' + br(v, 0) + '</text>'; }
  for (let g = 0; g <= 2; g++) { const v = (maxR * g) / 2, yy = yR(v); s += '<line class="gfx-grade gfx-grade-chuva" x1="' + mE + '" x2="' + (W - mD) + '" y1="' + f1(yy) + '" y2="' + f1(yy) + '"/><text class="gfx-eixo" x="' + (W - mD + 5) + '" y="' + f1(yy + 3.5) + '">' + br(v, 0) + '</text>'; }
  s += '<path class="gfx-cc" d="M' + pCC.join(' L') + '"/>';
  s += '<path class="gfx-afd" d="M' + pAfd.join(' L') + '"/>';
  if (pLam) s += '<path class="gfx-lamina" d="M' + pLam.join(' L') + '"/>';
  s += '<line class="gfx-pmp" x1="' + mE + '" x2="' + (W - mD) + '" y1="' + base + '" y2="' + base + '"/>';
  // água disponível: área + linha
  const pd = ls.map((l, i) => f1(x(i)) + ' ' + f1(yT(aguaDe(l))));
  s += '<path class="gfx-def-area" d="M' + f1(x(0)) + ' ' + base + ' L' + pd.join(' L') + ' L' + f1(x(n - 1)) + ' ' + base + ' Z"/>';
  s += '<path class="gfx-def" d="M' + pd.join(' L') + '"/>';
  // marcas só onde interessa: estresse, medição e o último dia (com o valor)
  ls.forEach((l, i) => {
    const estresse = l.afd > 0 && l.deficit >= l.afd, ult = i === n - 1;
    if (estresse) s += '<circle class="gfx-pt gfx-estresse" cx="' + f1(x(i)) + '" cy="' + f1(yT(aguaDe(l))) + '" r="4"/>';
    if (l.medicao) s += '<circle class="gfx-pt gfx-medicao" cx="' + f1(x(i)) + '" cy="' + f1(yT(aguaDe(l))) + '" r="4"/>';
    if (ult && !estresse && !l.medicao) s += '<circle class="gfx-pt gfx-fim" cx="' + f1(x(i)) + '" cy="' + f1(yT(aguaDe(l))) + '" r="4"/>';
  });
  const ult = ls[n - 1], yU = yT(aguaDe(ult));
  s += '<text class="gfx-rotulo" x="' + f1(x(n - 1) - 8) + '" y="' + f1(yU > T.y0 + T.alt - 14 ? yU - 8 : yU + 16) + '" text-anchor="end">' + br(aguaDe(ult), 0) + ' mm hoje (déficit ' + br(ult.deficit, 1) + ')</text>';
  s += '<text class="gfx-rotulo-ref gfx-rotulo-cc" x="' + (mE + 6) + '" y="' + f1(yT(cadDe(ls[0])) - 4) + '">capacidade de campo (CAD ' + br(cadDe(ult), 0) + ' mm)</text>';
  if (pLam) s += '<text class="gfx-rotulo-ref gfx-rotulo-lam" x="' + (mE + 6) + '" y="' + f1(yT(Math.max(0, cadDe(ls[0]) - lam)) + 10) + '">umidade de segurança (irrigar abaixo · lâmina mín. ' + br(lam, 0) + ')</text>';
  s += '<text class="gfx-rotulo-ref gfx-rotulo-afd" x="' + (mE + 6) + '" y="' + f1(yT(Math.max(0, cadDe(ls[0]) - (ls[0].afd || 0))) + 10) + '">limite de estresse (AFD)</text>';
  s += '<text class="gfx-rotulo-ref gfx-rotulo-pmp" x="' + (W - mD - 6) + '" y="' + f1(T.y0 + T.alt - 4) + '" text-anchor="end">ponto de murcha</text>';
  // chuva e irrigação penduradas no topo: chuva primeiro, irrigação embaixo dela (gap de 2 px)
  const bw = Math.max(3, Math.min(24, passoX * 0.6));
  ls.forEach((l, i) => {
    const cx = x(i) - bw / 2; let topo = R.y0;
    if (l.chuva > 0) { const hh = yR(l.chuva) - R.y0; s += '<rect class="gfx-chuva" x="' + f1(cx) + '" y="' + f1(topo) + '" width="' + f1(bw) + '" height="' + f1(hh) + '"/>'; topo += hh + 2; }
    if (l.irrigacao > 0) { const hh = Math.max(0, yR(l.irrigacao) - R.y0 - (l.chuva > 0 ? 2 : 0)); s += '<rect class="gfx-irrig" x="' + f1(cx) + '" y="' + f1(topo) + '" width="' + f1(bw) + '" height="' + f1(hh) + '"/>'; }
  });
  // eixo de datas
  const passo = Math.max(1, Math.ceil(n / 6));
  ls.forEach((l, i) => {
    const fim = i === n - 1;
    if ((i % passo === 0 && n - 1 - i >= passo * 0.75) || fim) s += '<text class="gfx-eixo" x="' + f1(x(i)) + '" y="' + (H - 8) + '" text-anchor="' + (i === 0 ? 'start' : fim ? 'end' : 'middle') + '">' + dataBr(l.data) + '</text>';
  });
  // crosshair (escondido até o toque)
  s += '<g class="gfx-cross"><line x1="0" x2="0" y1="' + R.y0 + '" y2="' + (T.y0 + T.alt) + '"/><circle class="gfx-cross-pt" r="5"/></g>';
  s += '<rect class="gfx-hit" x="' + mE + '" y="' + R.y0 + '" width="' + w + '" height="' + (T.y0 + T.alt - R.y0) + '" fill="transparent"/>';
  s += '</svg>';
  GFX = { h, xs: ls.map((_, i) => x(i)), yT, aguaDe, cadDe, W, mE, w };
  return acumuladosHist(h) + '<div class="gfx">' + s + '<div class="gfx-tip" hidden></div></div>' +
    '<div class="legenda gfx-legenda"><span class="lk" style="--c:var(--g-def)">Água disponível</span><span class="lk" style="--c:var(--g-cc)">Capacidade de campo (CC)</span><span class="lk lk-lam">Umidade de segurança (lâmina mín.)</span><span class="lk" style="--c:var(--g-afd)">Limite de estresse (AFD)</span><span class="lk" style="--c:var(--g-cad)">Ponto de murcha (PMP)</span>' +
    '<span class="lq" style="--c:var(--g-chuva)">Chuva</span><span class="lq" style="--c:var(--g-irrig)">Irrigação</span><span class="lp lp-estresse">Dia em estresse</span><span class="lp lp-medicao">Medição de umidade</span></div>' +
    '<p class="muted" style="margin-top:8px">Como ler: a linha azul-clara é a água que a raiz ainda tem. Desce com o consumo, sobe com chuva ou irrigação (as barras penduradas no topo). O ideal é irrigar quando ela cruza a linha amarela (umidade de segurança), antes de chegar na faixa rosa (estresse). Ponto de murcha = zero.</p>';
}
/** Crosshair + tooltip: o dedo acha a data, o balão mostra todas as séries daquele dia. */
function ligarHoverGrafico() {
  const box = $('.gfx'); if (!box || !GFX) return;
  const svg = $('svg', box), hit = $('.gfx-hit', svg), cross = $('.gfx-cross', svg), tip = $('.gfx-tip', box);
  if (!hit) return;
  const mostrar = (ev) => {
    const r = svg.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * GFX.W;
    let i = 0, d = Infinity; GFX.xs.forEach((xx, k) => { const dd = Math.abs(xx - px); if (dd < d) { d = dd; i = k; } });
    const l = GFX.h.linhas[i];
    cross.classList.add('on'); const ln = $('line', cross), pt = $('circle', cross);   // <g> do SVG não tem .hidden
    ln.setAttribute('x1', GFX.xs[i]); ln.setAttribute('x2', GFX.xs[i]); pt.setAttribute('cx', GFX.xs[i]); pt.setAttribute('cy', GFX.yT(GFX.aguaDe(l)));
    const estresse = l.afd > 0 && l.deficit >= l.afd;
    tip.textContent = '';
    const cab = document.createElement('div'); cab.className = 'gfx-tip-cab';
    const dt = document.createElement('b'); dt.textContent = dataBrAno(l.data) + (l.das != null ? ' · ' + l.das + ' DAS' : '') + (l.estadio ? ' · ' + l.estadio : ''); cab.appendChild(dt);
    const bd = document.createElement('span'); bd.className = 'badge ' + classeDec(l.decisao); bd.textContent = l.decisao === 'NÃO IRRIGAR' ? 'NÃO IRRIGAR' : l.decisao; cab.appendChild(bd);
    tip.appendChild(cab);
    const linha = (cor, rot, val, cls) => { const row = document.createElement('div'); row.className = 'gfx-tip-l' + (cls ? ' ' + cls : ''); const k = document.createElement('i'); if (cor) k.style.setProperty('--c', cor); const v = document.createElement('b'); v.textContent = val; const t = document.createElement('span'); t.textContent = rot; row.append(k, v, t); tip.appendChild(row); };
    const cadL = GFX.cadDe(l), agua = GFX.aguaDe(l);
    linha('var(--g-def)', 'água disponível' + (estresse ? ' · ESTRESSE' : '') + (cadL > 0 && l.deficit >= cadL ? ' · MURCHA' : ''), br(agua, 1) + ' mm', estresse ? 'ruim' : '');
    linha('', 'déficit (falta pra encher)', br(l.deficit, 1) + ' mm', 'ref');
    linha('var(--g-cc)', 'capacidade de campo (CAD)', br(cadL, 1) + ' mm', 'ref');
    linha('var(--g-afd)', 'limite de estresse (CAD − AFD)', br(Math.max(0, cadL - (l.afd || 0)), 1) + ' mm', 'ref');
    if (l.chuva) linha('var(--g-chuva)', 'chuva', br(l.chuva, 1) + ' mm');
    if (l.irrigacao) linha('var(--g-irrig)', 'irrigação', br(l.irrigacao, 1) + ' mm');
    linha('', 'consumo (ETc)' + (l.kc != null ? ' · Kc ' + br(l.kc, 2) : ''), br(l.etc, 1) + ' mm', 'ref');
    if (l.medicao) linha('', 'medição de umidade neste dia', '🌱', 'ref');
    tip.hidden = false;
    const esq = px < GFX.W / 2;
    tip.style.left = esq ? ((GFX.xs[i] / GFX.W) * 100 + 2) + '%' : 'auto';
    tip.style.right = esq ? 'auto' : ((1 - GFX.xs[i] / GFX.W) * 100 + 2) + '%';
  };
  const esconder = () => { cross.classList.remove('on'); tip.hidden = true; };
  hit.addEventListener('pointermove', mostrar); hit.addEventListener('pointerdown', mostrar);
  hit.addEventListener('pointerleave', esconder);
}
function tabelaHist(h) {
  const ls = h.linhas.slice().reverse(); if (!ls.length) return '';
  const mais = colsHist;
  return '<div class="tbl-wrap"><table><thead><tr><th>Dia</th>' + (mais ? '<th>DAS</th><th>Estádio</th><th>Kc</th><th>ET₀</th>' : '') + '<th>ETc</th><th>Chuva</th><th>Irrig.</th>' + (mais ? '<th>Raiz</th><th>CAD</th>' : '') + '<th>AFD</th><th>Déficit</th><th>% AFD</th><th>Decisão</th></tr></thead><tbody>' +
    ls.map((l) => { const pct = l.afd > 0 ? (l.deficit / l.afd) * 100 : 0, estresse = l.afd > 0 && l.deficit >= l.afd, alertas = (l.alertas || []).filter((a) => !/^(Só |Clima estimado)/.test(a));
      return '<tr' + (estresse ? ' class="estresse"' : '') + ' title="' + esc(alertas.join('\n')) + '"><td>' + dataBr(l.data) + (l.medicao ? ' 🌱' : '') + (alertas.length ? ' <span class="muted">⚠︎</span>' : '') + '</td>' +
      (mais ? '<td>' + esc(l.das == null ? '' : l.das) + '</td><td style="text-align:left">' + esc(l.estadio || '') + '</td><td>' + br(l.kc, 2) + '</td><td>' + br(l.et0, 1) + '</td>' : '') +
      '<td>' + br(l.etc, 1) + '</td><td>' + (l.chuva ? br(l.chuva, 1) : '·') + '</td><td>' + (l.irrigacao ? '<b>' + br(l.irrigacao, 1) + '</b>' : '·') + '</td>' +
      (mais ? '<td>' + br(l.raiz, 0) + '</td><td>' + br(l.cad, 0) + '</td>' : '') +
      '<td>' + br(l.afd, 0) + '</td><td><b>' + br(l.deficit, 1) + '</b></td><td><span class="pct-afd"><i style="width:' + Math.min(100, pct).toFixed(0) + '%"></i></span>' + br(pct, 0) + '%</td>' +
      '<td><span class="badge ' + classeDec(l.decisao) + '">' + esc(l.decisao === 'NÃO IRRIGAR' ? 'NÃO' : l.decisao === 'SEM DADOS' ? 'S/ DADOS' : l.decisao) + '</span></td></tr>'; }).join('') + '</tbody></table></div>' +
    '<p class="muted" style="margin-top:6px">🌱 dia com medição de umidade · ⚠︎ dia com alerta (passe o dedo/mouse pra ler) · linha vermelha = déficit passou da AFD (estresse).</p>';
}

/** Curva de Kc do plantio ao fim do ciclo, com marcador no dia de hoje (DAS). */
function graficoKc(curva, hojeDas, emergencia) {
  if (!curva || curva.length < 2) return '';
  const W = 640, H = 150, mE = 34, mD = 12, mT = 12, mB = 24, w = W - mE - mD, alt = H - mT - mB;
  const n = curva.length - 1, maxK = 1.5;
  const x = (d) => mE + (Math.min(d, n) / n) * w, y = (k) => mT + alt - (Math.min(k, maxK) / maxK) * alt;
  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Curva de Kc">';
  [0, 0.5, 1, 1.5].forEach((k) => { s += '<line x1="' + mE + '" x2="' + (W - mD) + '" y1="' + y(k) + '" y2="' + y(k) + '" stroke="var(--line)"/><text x="' + (mE - 6) + '" y="' + (y(k) + 4) + '" text-anchor="end">' + br(k, 1) + '</text>'; });
  s += '<path d="' + curva.map((k, d) => (d ? 'L' : 'M') + x(d).toFixed(1) + ' ' + y(k).toFixed(1)).join(' ') + '" fill="none" stroke="var(--irrig)" stroke-width="2.5" stroke-linejoin="round"/>';
  if (emergencia) s += '<line x1="' + x(emergencia) + '" x2="' + x(emergencia) + '" y1="' + mT + '" y2="' + (mT + alt) + '" stroke="var(--muted)" stroke-dasharray="2 4"><title>Emergência (' + emergencia + ' DAS)</title></line>';
  if (hojeDas != null && hojeDas >= 0) {
    const d = Math.min(hojeDas, n), k = curva[d];
    s += '<line x1="' + x(d) + '" x2="' + x(d) + '" y1="' + mT + '" y2="' + (mT + alt) + '" stroke="var(--deficit)" stroke-dasharray="4 3"/>' +
      '<circle cx="' + x(d) + '" cy="' + y(k) + '" r="5" fill="#fff" stroke="var(--deficit)" stroke-width="2.5"><title>Hoje: ' + hojeDas + ' DAS · Kc ' + br(k, 2) + '</title></circle>' +
      (hojeDas > n ? '<text x="' + (W - mD) + '" y="' + (mT + 12) + '" text-anchor="end" fill="var(--red)">ciclo encerrado há ' + (hojeDas - n) + ' d</text>' : '');
  }
  [0, Math.round(n / 2), n].forEach((d, i) => { s += '<text x="' + x(d) + '" y="' + (H - 6) + '" text-anchor="' + (i === 0 ? 'start' : i === 2 ? 'end' : 'middle') + '">' + d + ' DAS</text>'; });
  return s + '</svg>';
}
/** Culturas do catálogo (a planilha manda objetos; versão antiga mandava só as chaves). */
function culturas() { return (DADOS && DADOS.cadastro && DADOS.cadastro.culturas || []).map((c) => (typeof c === 'string' ? { chave: c, nome: c } : c)); }
function cultura(chave) { const k = String(chave || '').toLowerCase().trim(); return culturas().find((c) => c.chave === k) || null; }
function nomeCultura(chave) { const c = cultura(chave); return c ? c.nome : String(chave || ''); }

/* ================= MAPA ================= */
let leafletP = null, mapaAtual = null;
function carregarLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletP) return leafletP;
  leafletP = new Promise((res, rej) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(css);
    const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    sc.onload = res; sc.onerror = () => { leafletP = null; rej(new Error('Não consegui baixar o mapa (sem internet?).')); };
    document.head.appendChild(sc);
  });
  return leafletP;
}
/** Pivôs com posição: junta o cadastro (lat/lon/contorno/raio) com o resumo do dia (decisão, déficit). */
function pivosNoMapa() {
  const cad = pivosCadastro();
  const res = pivosResumo();
  return cad.map((c) => {
    const r = res.find((x) => x.nome === c.nome) || {};
    let contorno = null; try { contorno = typeof c.contorno === 'string' && c.contorno ? JSON.parse(c.contorno) : c.contorno; } catch (e) { contorno = null; }
    const lat = Number(String(c.latitude).replace(',', '.')), lon = Number(String(c.longitude).replace(',', '.'));
    return Object.assign({}, r, { nome: c.nome, ativo: simNao(c.ativo), cultura: nomeCultura(c.cultura), lat: isFinite(lat) && c.latitude !== '' ? lat : null, lon: isFinite(lon) && c.longitude !== '' ? lon : null,
      contorno: Array.isArray(contorno) && contorno.length >= 3 ? contorno : null, raioM: Number(c.raioM) || null, anguloGraus: Number(c.anguloGraus) || 360 });
  });
}
V.mapa = function () {
  if (mapaAtual) { try { mapaAtual.remove(); } catch (e) { /* já foi */ } mapaAtual = null; }
  if (!DADOS || !DADOS.cadastro) return semDados();
  const ps = pivosNoMapa(), com = ps.filter((p) => p.lat != null && p.lon != null), sem = ps.filter((p) => p.lat == null || p.lon == null);
  const nd = ndviCfg();
  return '<div class="card" style="padding:0;overflow:hidden"><div id="mapa" class="mapa"><div class="loading" style="padding:30px;text-align:center">' + (com.length ? 'Carregando o mapa…' : 'Nenhum pivô com posição ainda.') + '</div></div></div>' +
    (com.length ? '<div class="card ndvi-card"><div class="row"><div><h2>' + ico('folha') + ' NDVI por satélite</h2><div class="muted">Vigor da vegetação (MODIS/NASA, 250 m, composto de 16 dias). Verde escuro = planta vigorosa; marrom = solo nu ou planta fraca.</div></div>' +
      '<label class="chave"><input type="checkbox" id="ndvi-on"' + (nd.on ? ' checked' : '') + '><span></span></label></div>' +
      '<div class="ndvi-ctl"' + (nd.on ? '' : ' hidden') + '>' +
      (copernicus() ? '<div class="seg seg-sub" role="tablist"><button type="button" data-act="ndvi-fonte" data-fonte="modis" class="' + (fonteNdvi() === 'modis' ? 'on' : '') + '">MODIS 250 m</button><button type="button" data-act="ndvi-fonte" data-fonte="sentinel" class="' + (fonteNdvi() === 'sentinel' ? 'on' : '') + '">Sentinel-2 10 m</button></div>'
        : '<p class="muted" style="margin:0 0 8px">Quer 10 m de detalhe (Sentinel-2)? Crie uma conta gratuita em dataspace.copernicus.eu e cole o Instance ID na aba CONFIG APP da planilha (' + (ehAdmin() ? 'veja o sync/README' : 'peça ao administrador') + ').</p>') +
      '<div class="grid2"><div><label for="ndvi-data">Data (vazio = mais recente)</label><input type="date" id="ndvi-data" value="' + esc(nd.data || '') + '" max="' + hojeIso() + '"></div>' +
      '<div><label for="ndvi-op">Transparência</label><input type="range" id="ndvi-op" min="20" max="100" value="' + esc(nd.op || 75) + '"></div></div>' +
      '<div class="seg seg-sub" id="ndvi-indices" role="tablist"' + (fonteNdvi() === 'sentinel' ? '' : ' hidden') + '>' + Object.keys(INDICES).map((k) => '<button type="button" data-act="ndvi-indice" data-indice="' + k + '" class="' + (indiceAtual() === k ? 'on' : '') + '">' + esc(INDICES[k].nome) + '</button>').join('') + '</div>' +
      '<div id="ndvi-foco-wrap" class="grid2"' + (fonteNdvi() === 'sentinel' ? '' : ' hidden') + '><div><label for="ndvi-foco">Pivô em foco (cores esticadas no próprio pivô)</label><select id="ndvi-foco"><option value="">— região inteira —</option>' + com.map((p) => '<option value="' + esc(p.nome) + '"' + (nd.foco === p.nome ? ' selected' : '') + '>' + esc(p.nome) + '</option>').join('') + '</select></div>' +
      '<div><label for="ndvi-cena">Passagem do satélite</label><select id="ndvi-cena" disabled><option value="">escolha um pivô</option></select></div></div>' +
      '<div id="ndvi-legenda">' + legendaIndice() + '</div><p class="muted" id="ndvi-info">' + esc(ndviPeriodo(nd.data)) + '</p></div></div>' : '') +
    '<div class="card"><div class="legenda">' + Object.keys(SEM_COR).map((k) => '<span style="--c:' + SEM_COR[k] + '">' + SEM_ROTULO[k] + '</span>').join('') + '</div>' +
    '<ul class="lista" style="margin-top:8px">' + com.map((p) => '<li><div class="t"><b style="color:' + SEM_COR[semaforo(p)] + '">●</b> ' + esc(p.nome) + ' <span class="muted">' + esc(p.cultura) + (p.decisao ? ' · déficit ' + br(p.deficit, 1) + ' mm' : '') + '</span></div>' +
      (p.decisao ? '<span class="badge ' + classeDec(p.decisao) + '">' + esc(p.decisao) + '</span>' : '') + '</li>').join('') + '</ul>' +
    (sem.length ? '<p class="muted" style="margin-top:10px">Sem posição: ' + esc(sem.map((p) => p.nome).join(', ')) + '. ' + (ehAdmin() ? 'Em <a href="#/pivos">Pivôs</a>, importe o KMZ ou use "📍 Usar minha posição".' : 'O administrador cadastra pelo KMZ.') + '</p>' : '') + '</div>';
};
/* ---- NDVI: camada WMS do NASA GIBS (MODIS Terra, 16 dias, 250 m) ---- */
const NDVI_KEY = 'irrigacao_ndvi';
function ndviCfg() { return ler(NDVI_KEY, { on: false, data: '', op: 75, fonte: 'modis', indice: 'ndvi' }); }
/** Índices do Sentinel-2 (camadas da configuração do Sentinel Hub): o que cada um mostra e a legenda. */
const INDICES = {
  ndvi: { nome: 'NDVI', titulo: 'Vigor (NDVI)', legenda: ['solo nu', 'vigor alto'], cor: 'linear-gradient(90deg,#8c6239,#d9c08a,#b8d46a,#4f9a3a,#1a5c1a)', dica: 'Quanta folha verde. Sobe do plantio ao fechamento do dossel e cai na maturação. Mancha clara no meio do verde = falha, praga ou falta d\'água.' },
  ndmi: { nome: 'NDMI', titulo: 'Umidade da folha (NDMI)', legenda: ['folha seca', 'folha cheia d\'água'], cor: 'linear-gradient(90deg,#8b3a1e,#e0b070,#f2f2d0,#7fb7d6,#1f4e9a)', dica: 'Água dentro da planta. Cai antes de a folha mudar de cor: é o aviso mais cedo de estresse hídrico. Resolução de 20 m (a banda de infravermelho de ondas curtas é mais grossa que a do NDVI, de 10 m).' },
  cir: { nome: 'Infravermelho', titulo: 'Infravermelho colorido', legenda: ['solo (cinza/azul)', 'vegetação (vermelho vivo)'], cor: 'linear-gradient(90deg,#6b7f8c,#c9c9c9,#e07a7a,#c81e1e)', dica: 'Vegetação vigorosa aparece em vermelho vivo; solo em cinza ou azulado. Bom pra achar falhas e manchas a olho.' },
  cor: { nome: 'Cor natural', titulo: 'Cor natural', legenda: null, cor: '', dica: 'A foto como a gente vê. Serve pra conferir nuvem, solo molhado ou algo estranho na imagem.' },
};
function indiceAtual() { const i = ndviCfg().indice; return fonteNdvi() === 'sentinel' && INDICES[i] ? i : 'ndvi'; }
function camadaSentinel(i) { const c = copernicus(); return (c && c.camadas && c.camadas[i]) || (i === 'ndvi' ? (c && c.camada) || 'NDVI' : { ndmi: 'MOISTURE_INDEX', cir: 'COLOR_INFRARED', cor: 'TRUE_COLOR' }[i]); }
/** Sentinel-2 (10 m) pelo Sentinel Hub do Copernicus: só com o Instance ID na CONFIG APP da planilha. */
function copernicus() { const c = DADOS && DADOS.copernicus; return c && c.instancia ? c : null; }
function fonteNdvi() { const f = ndviCfg().fonte; return f === 'sentinel' && copernicus() ? 'sentinel' : 'modis'; }
/** O composto de 16 dias começa no dia 1 do ano e anda de 16 em 16: a data escolhida vira o início do período. */
function ndviPeriodoInicio(dataIso) {
  if (!dataIso) return '';
  const d = new Date(dataIso + 'T00:00:00Z'), ano = d.getUTCFullYear(), j = Math.floor((d - Date.UTC(ano, 0, 1)) / 86400000);
  return new Date(Date.UTC(ano, 0, 1 + Math.floor(j / 16) * 16)).toISOString().slice(0, 10);
}
/** Sentinel-2: a imagem mais recente com pouca nuvem nos 30 dias até a data escolhida (ou até hoje). */
function sentinelJanela(dataIso) {
  const fim = dataIso || hojeIso(), ini = new Date(Date.parse(fim + 'T00:00:00Z') - 30 * 86400000).toISOString().slice(0, 10);
  return { ini, fim };
}
function ndviPeriodo(dataIso) {
  if (fonteNdvi() === 'sentinel') { const j = sentinelJanela(dataIso); return INDICES[indiceAtual()].dica + ' Sentinel-2, 10 m: a passagem mais recente com até 40% de nuvem entre ' + dataBrAno(j.ini) + ' e ' + dataBrAno(j.fim) + '.'; }
  if (!dataIso) return 'MODIS, 250 m: composto de 16 dias mais recente disponível (o satélite demora uns dias pra fechar o período).';
  const ini = ndviPeriodoInicio(dataIso), fim = new Date(Date.parse(ini + 'T00:00:00Z') + 15 * 86400000).toISOString().slice(0, 10);
  return 'MODIS, 250 m: composto de ' + dataBrAno(ini) + ' a ' + dataBrAno(fim) + '.';
}
function legendaIndice() {
  const i = INDICES[indiceAtual()];
  return i.legenda ? '<div class="ndvi-legenda"><span>' + esc(i.legenda[0]) + '</span><i style="background:' + i.cor + '"></i><span>' + esc(i.legenda[1]) + '</span></div>' : '';
}
function camadaNdvi(cfg) {
  const op = (cfg.op || 75) / 100;
  if (fonteNdvi() === 'sentinel') {
    const c = copernicus(), j = sentinelJanela(cfg.data);
    // UPSAMPLING=NEAREST: cada pixel de 10 m vem como um quadrado firme, sem o Copernicus suavizar ao ampliar
    return L.tileLayer.wms('https://sh.dataspace.copernicus.eu/ogc/wms/' + encodeURIComponent(c.instancia), { layers: camadaSentinel(indiceAtual()), format: 'image/png', transparent: true, version: '1.3.0', time: j.ini + '/' + j.fim, maxcc: 40, priority: 'mostRecent', showlogo: false, upsampling: 'NEAREST', downsampling: 'BICUBIC', className: 'ndvi-nitida', attribution: 'Copernicus Sentinel-2', opacity: op, maxZoom: 20 });
  }
  const ini = ndviPeriodoInicio(cfg.data);
  return L.tileLayer.wms('https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi', Object.assign({ layers: 'MODIS_Terra_L3_NDVI_16Day', format: 'image/png', transparent: true, version: '1.3.0', attribution: 'NDVI: NASA GIBS / MODIS', opacity: op, maxNativeZoom: 9, maxZoom: 18 }, ini ? { time: ini } : {}));
}
/* ---- Pivô em foco: estatísticas do índice dentro do pivô (FIS do Sentinel Hub) e cores esticadas nele ---- */
const FOCO_CORES = ['#b2182b', '#ef8a62', '#fddbc7', '#d1e5f0', '#67a9cf', '#2166ac'];   // vermelho = baixo … azul = alto (RdBu, boa pra daltônicos)
const FOCO_FORMULA = { ndvi: '(s.B08 - s.B04) / (s.B08 + s.B04)', ndmi: '(s.B08 - s.B11) / (s.B08 + s.B11)' };
/** Polígono do pivô em WKT (lon lat): o contorno do KMZ ou um círculo de 36 pontos com o raio. */
function poligonoWkt(p) {
  let pts = p.contorno ? p.contorno.slice() : null;
  if (!pts) {
    const r = (p.raioM || 300), dLat = r / 111320, dLon = r / (111320 * Math.cos((p.lat * Math.PI) / 180));
    pts = []; for (let i = 0; i < 36; i++) { const a = (i / 36) * 2 * Math.PI; pts.push([p.lat + dLat * Math.sin(a), p.lon + dLon * Math.cos(a)]); }
  }
  if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push(pts[0]);
  return 'POLYGON((' + pts.map((q) => q[1].toFixed(6) + ' ' + q[0].toFixed(6)).join(',') + '))';
}
function b64(txt) { return btoa(unescape(encodeURIComponent(txt))); }
/** Evalscript que devolve o índice como número (para as estatísticas). */
function evalscriptIndice(indice) {
  return '//VERSION=3\nfunction setup(){return{input:[{bands:["B04","B08","B11","dataMask"]}],output:{bands:1,sampleType:"FLOAT32"}}}\nfunction evaluatePixel(s){if(!s.dataMask)return[NaN];return[' + FOCO_FORMULA[indice] + '];}';
}
/** Evalscript que pinta o índice em 6 faixas entre lo e hi (as cores da legenda). */
function evalscriptFaixas(indice, lo, hi) {
  const cores = FOCO_CORES.map((h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)));
  return '//VERSION=3\nfunction setup(){return{input:[{bands:["B04","B08","B11","dataMask"]}],output:{bands:4}}}\n' +
    'var C=[' + cores.map((c) => '[' + c.join(',') + ']').join(',') + '];\n' +
    'function evaluatePixel(s){if(!s.dataMask)return[0,0,0,0];var v=' + FOCO_FORMULA[indice] + ';var t=(v-(' + lo + '))/((' + hi + ')-(' + lo + '));var k=Math.max(0,Math.min(5,Math.floor(t*6)));return[C[k][0],C[k][1],C[k][2],1];}';
}
/** Estatísticas do índice no pivô por passagem (FIS): [{data, min, max, media, p5, p95, nuvem?}], da mais nova pra mais velha. */
async function cenasDoPivo(p, indice, fimIso) {
  const c = copernicus(); if (!c) throw new Error('Sem Instance ID do Copernicus.');
  const fim = fimIso || hojeIso(), ini = new Date(Date.parse(fim + 'T00:00:00Z') - 90 * 86400000).toISOString().slice(0, 10);
  let j;
  try {
    // 1º: direto do celular
    const q = new URLSearchParams({ LAYER: camadaSentinel('ndvi'), CRS: 'CRS:84', TIME: ini + '/' + fim, RESOLUTION: '10m', GEOMETRY: poligonoWkt(p), MAXCC: '60', BINS: '20', EVALSCRIPT: b64(evalscriptIndice(indice)) });
    const r = await fetch('https://sh.dataspace.copernicus.eu/ogc/fis/' + encodeURIComponent(c.instancia) + '?' + q.toString());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    j = await r.json();
  } catch (e1) {
    // 2º: pela planilha (o navegador às vezes bloqueia a chamada direta ao Copernicus)
    if (!syncUrl()) throw new Error('Copernicus (estatísticas): ' + e1.message);
    const r2 = await chamar('GET', { acao: 'fis', pivo: p.nome, indice, fim: fimIso || '' });
    if (!r2 || !r2.ok) throw new Error((r2 && r2.erro) || ('Copernicus (estatísticas): ' + e1.message));
    j = r2.fis;
  }
  return cenasDoFis(j);
}
/** Resposta do FIS → [{data, min, max, media, p5, p95}], da mais nova pra mais velha. */
function cenasDoFis(j) {
  const serie = (j && (j.C0 || j[Object.keys(j)[0]])) || [];
  const cenas = [];
  serie.forEach((x) => {
    const b = x.basicStats || {}; if (b.min == null || b.max == null || !isFinite(b.min) || !isFinite(b.max)) return;
    let p5 = b.min, p95 = b.max;
    const h = x.histogram && x.histogram.bins;
    if (Array.isArray(h) && h.length) {   // percentis pelo histograma: tira nuvem fina e borda
      const total = h.reduce((t, bb) => t + (bb.count || 0), 0); let acc = 0, a5 = null, a95 = null;
      for (const bb of h) { acc += bb.count || 0; if (a5 === null && acc >= total * 0.05) a5 = bb.lowEdge; if (a95 === null && acc >= total * 0.95) { a95 = bb.lowEdge; break; } }
      if (a5 != null && a95 != null && a95 > a5) { p5 = a5; p95 = a95; }
    }
    cenas.push({ data: String(x.date).slice(0, 10), min: b.min, max: b.max, media: b.mean, p5, p95 });
  });
  cenas.sort((a, b2) => (a.data < b2.data ? 1 : -1));
  return cenas;
}
/** Legenda de 6 faixas com os números do pivô, como nos apps de agricultura de precisão. */
function legendaFoco(cena, indice) {
  const lo = cena.p5, hi = cena.p95, passo = (hi - lo) / 6, f = (v) => v.toFixed(3).replace('.', ',');
  return '<div class="foco-legenda">' + FOCO_CORES.map((c, i) => '<div><i style="background:' + c + '"></i><span>' + (i === 5 ? '≥ ' + f(lo + passo * 5) : f(lo + passo * i) + ' – ' + f(lo + passo * (i + 1))) + '</span></div>').join('') +
    '<p class="muted">' + esc(INDICES[indice].nome) + ' em ' + esc(dataBrAno(cena.data)) + ' · média ' + f(cena.media) + ' · <b>variação ' + f(hi - lo) + '</b> (5% a 95% dos pixels). Vermelho = ' + esc(INDICES[indice].legenda ? INDICES[indice].legenda[0] : 'baixo') + ', azul = ' + esc(INDICES[indice].legenda ? INDICES[indice].legenda[1] : 'alto') + ' <u>dentro deste pivô</u>; a mesma cor em outro pivô não quer dizer o mesmo valor.</p></div>';
}
V.mapa_depois = function () {
  const com = pivosNoMapa().filter((p) => p.lat != null && p.lon != null); if (!com.length) return;
  carregarLeaflet().then(() => {
    const el = $('#mapa'); if (!el || el._leaflet_id) return; el.innerHTML = '';
    const mapa = L.map(el, { zoomControl: true, attributionControl: true }); mapaAtual = mapa;
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: 'Imagens: Esri' }).addTo(mapa);
    const ruas = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
    L.control.layers({ 'Satélite': sat, 'Mapa': ruas }, null, { position: 'topright' }).addTo(mapa);
    // NDVI por cima do satélite, ligado pelo cartão abaixo do mapa
    let ndvi = null;
    const formas = [];   // contornos dos pivôs: com a camada de satélite ligada ficam sem preenchimento, pra não cobrir a imagem
    let cenas = [], cenasDe = '';   // passagens do pivô em foco (estatísticas), e pra qual pivô/índice/data foram buscadas
    const focoAtivo = () => { const cfg = ndviCfg(); return cfg.on && fonteNdvi() === 'sentinel' && cfg.foco && FOCO_FORMULA[indiceAtual()] ? com.find((p) => p.nome === cfg.foco) || null : null; };
    const aplicarNdvi = async () => {
      const cfg = ndviCfg();
      if (ndvi) { mapa.removeLayer(ndvi); ndvi = null; }
      formas.forEach((f) => { f.setStyle(cfg.on ? { fillOpacity: 0, weight: 3, dashArray: '6 4' } : { fillOpacity: 0.35, weight: 2, dashArray: null }); f.bringToFront(); });
      const ctl = $('.ndvi-ctl'); if (ctl) ctl.hidden = !cfg.on;
      const idx = $('#ndvi-indices'); if (idx) idx.hidden = fonteNdvi() !== 'sentinel';
      const fw = $('#ndvi-foco-wrap'); if (fw) fw.hidden = fonteNdvi() !== 'sentinel';
      const leg = $('#ndvi-legenda'), info = $('#ndvi-info'), selCena = $('#ndvi-cena');
      const foco = focoAtivo();
      if (!foco) {
        if (cfg.on) { ndvi = camadaNdvi(cfg).addTo(mapa); ndvi.bringToFront(); }
        if (leg) leg.innerHTML = legendaIndice();
        if (info) info.textContent = (cfg.on && fonteNdvi() === 'sentinel' && cfg.foco && !FOCO_FORMULA[indiceAtual()] ? 'O modo "pivô em foco" vale para NDVI e NDMI. ' : '') + ndviPeriodo(cfg.data);
        if (selCena) { selCena.disabled = true; selCena.innerHTML = '<option value="">escolha um pivô</option>'; }
        return;
      }
      // pivô em foco: busca as passagens (uma vez por pivô/índice/data) e pinta com as cores esticadas no pivô
      const chave = foco.nome + '|' + indiceAtual() + '|' + (cfg.data || '');
      if (info) info.textContent = 'Buscando as passagens do Sentinel-2 sobre ' + foco.nome + '…';
      try {
        if (cenasDe !== chave) { cenas = await cenasDoPivo(foco, indiceAtual(), cfg.data); cenasDe = chave; }
      } catch (e) {
        cenas = []; cenasDe = chave;
        const msg = 'Não consegui as estatísticas do pivô ' + foco.nome + ': ' + e.message;
        toast(msg, true);
        if (info) info.textContent = msg + ' Mostrando a região inteira. Tente de novo em instantes ou confira o Instance ID do Copernicus.';
        if (selCena) { selCena.disabled = true; selCena.innerHTML = '<option value="">sem passagens (erro)</option>'; }
        ndvi = camadaNdvi(cfg).addTo(mapa); ndvi.bringToFront(); if (leg) leg.innerHTML = legendaIndice(); return;
      }
      if (ndviCfg().foco !== foco.nome) return;   // trocou de pivô enquanto buscava
      if (!cenas.length) { if (info) info.textContent = 'Nenhuma passagem com pouca nuvem sobre ' + foco.nome + ' nos últimos 90 dias.'; if (leg) leg.innerHTML = ''; if (selCena) { selCena.disabled = true; selCena.innerHTML = '<option value="">nenhuma passagem</option>'; } return; }
      if (selCena) {
        selCena.disabled = false;
        selCena.innerHTML = cenas.map((c, i) => '<option value="' + esc(c.data) + '"' + ((cfg.cena && cfg.cena === c.data) || (!cfg.cena && i === 0) ? ' selected' : '') + '>' + esc(dataBrAno(c.data)) + ' · média ' + c.media.toFixed(2).replace('.', ',') + '</option>').join('');
      }
      const cena = cenas.find((c) => c.data === cfg.cena) || cenas[0];
      const c = copernicus();
      ndvi = L.tileLayer.wms('https://sh.dataspace.copernicus.eu/ogc/wms/' + encodeURIComponent(c.instancia), {
        layers: camadaSentinel('ndvi'), format: 'image/png', transparent: true, version: '1.3.0', time: cena.data + '/' + cena.data, maxcc: 100, showlogo: false,
        upsampling: 'NEAREST', downsampling: 'BICUBIC', className: 'ndvi-nitida',
        geometry: poligonoWkt(foco), evalscript: b64(evalscriptFaixas(indiceAtual(), cena.p5, cena.p95)), attribution: 'Copernicus Sentinel-2', opacity: (cfg.op || 100) / 100, maxZoom: 20 }).addTo(mapa);
      ndvi.bringToFront();
      if (leg) leg.innerHTML = legendaFoco(cena, indiceAtual());
      if (info) info.textContent = INDICES[indiceAtual()].dica + ' Sentinel-2, 10 m, recortado no pivô; ' + cenas.length + ' passagens com até 60% de nuvem nos 90 dias até ' + dataBrAno(cfg.data || hojeIso()) + '.';
      const forma = formas[com.indexOf(foco)]; if (forma && forma.getBounds) mapa.fitBounds(forma.getBounds().pad(0.3));
    };
    window.aplicarNdvi = aplicarNdvi;
    const on = $('#ndvi-on'), dt = $('#ndvi-data'), op = $('#ndvi-op');
    const selFoco = $('#ndvi-foco'), selCena = $('#ndvi-cena');
    if (selFoco) selFoco.addEventListener('change', () => {
      const c0 = ndviCfg(), opNovo = selFoco.value && (!c0.op || c0.op === 75) ? 100 : c0.op;   // em foco, opaco por padrão: as cores não se misturam com o satélite
      grava(NDVI_KEY, Object.assign(c0, { foco: selFoco.value, cena: '', op: opNovo })); if (op) op.value = String(opNovo || 75); aplicarNdvi();
    });
    if (selCena) selCena.addEventListener('change', () => { grava(NDVI_KEY, Object.assign(ndviCfg(), { cena: selCena.value })); aplicarNdvi(); });
    if (on) on.addEventListener('change', () => { grava(NDVI_KEY, Object.assign(ndviCfg(), { on: on.checked })); aplicarNdvi(); });
    if (dt) dt.addEventListener('change', () => { grava(NDVI_KEY, Object.assign(ndviCfg(), { data: dt.value })); aplicarNdvi(); });
    if (op) op.addEventListener('input', () => { grava(NDVI_KEY, Object.assign(ndviCfg(), { op: Number(op.value) })); if (ndvi) ndvi.setOpacity(Number(op.value) / 100); });
    aplicarNdvi();
    // o Leaflet só desenha depois de ter uma vista: calcula o enquadramento à mão e aplica antes das formas
    const pontos = [];
    com.forEach((p) => {
      if (p.contorno) p.contorno.forEach((q) => pontos.push(q));
      else { const d = (p.raioM || 300) / 111320; pontos.push([p.lat - d, p.lon - d], [p.lat + d, p.lon + d]); }
    });
    mapa.fitBounds(L.latLngBounds(pontos).pad(0.2));
    const grupo = L.featureGroup().addTo(mapa);
    com.forEach((p) => {
      const cor = SEM_COR[semaforo(p)], estilo = { color: cor, weight: 2, fillColor: cor, fillOpacity: 0.35 };
      const forma = p.contorno ? L.polygon(p.contorno, estilo) : L.circle([p.lat, p.lon], Object.assign({ radius: p.raioM || 300 }, estilo));
      forma.bindPopup('<b>' + esc(p.nome) + '</b><br>' + esc(p.cultura) + (p.decisao ? '<br><b>' + esc(p.decisao) + '</b> · déficit ' + br(p.deficit, 1) + ' mm · AFD ' + br(p.afd, 1) + ' mm' +
        (p.rec && p.decisao === 'IRRIGAR' ? '<br>Percentímetro ' + br(p.rec.percentimetroPct, 0) + '% · volta ' + horas(p.rec.tempoVoltaH) : '') : '<br>' + esc(p.aviso || 'sem cálculo')));
      forma.addTo(grupo); formas.push(forma);
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'rotulo-pivo', html: esc(p.nome), iconSize: null }), interactive: false }).addTo(grupo);
    });
    aplicarNdvi();   // os contornos já existem: aplica o estilo certo pra chave que ficou salva
  }).catch((e) => { const el = $('#mapa'); if (el) el.innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; });
};

/* ================= KMZ / KML ================= */
/** Lê um .kmz (zip) ou .kml e devolve os desenhos: [{nome, pontos:[[lat,lon]…], centro:[lat,lon], raioM}]. */
async function lerKml(arquivo) {
  const buf = new Uint8Array(await arquivo.arrayBuffer());
  const xml = buf[0] === 0x50 && buf[1] === 0x4b ? await kmlDoKmz(buf) : new TextDecoder().decode(buf);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Arquivo KML inválido.');
  const marcas = Array.from(doc.getElementsByTagNameNS('*', 'Placemark'));
  const saida = [];
  marcas.forEach((pm, i) => {
    const nomeEl = pm.getElementsByTagNameNS('*', 'name')[0];
    const coords = Array.from(pm.getElementsByTagNameNS('*', 'coordinates')).map((c) => c.textContent).filter(Boolean);
    if (!coords.length) return;
    const pontos = coords[0].trim().split(/\s+/).map((t) => t.split(',').map(Number)).filter((v) => v.length >= 2 && isFinite(v[0]) && isFinite(v[1])).map((v) => [v[1], v[0]]);
    if (!pontos.length) return;
    saida.push(Object.assign({ nome: (nomeEl ? nomeEl.textContent : '').trim() || 'Desenho ' + (i + 1), pontos: simplificar(pontos, 72) }, geometria(pontos)));
  });
  if (!saida.length) throw new Error('Não achei nenhum desenho (Placemark) no arquivo.');
  return saida;
}
/** Só o arquivo .kml dentro do .kmz (zip): lê o diretório central e descompacta com a API nativa do navegador. */
async function kmlDoKmz(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), dec = new TextDecoder();
  let fim = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { fim = i; break; }
  if (fim < 0) throw new Error('KMZ inválido.');
  const n = dv.getUint16(fim + 10, true); let off = dv.getUint32(fim + 16, true);
  for (let k = 0; k < n && dv.getUint32(off, true) === 0x02014b50; k++) {
    const metodo = dv.getUint16(off + 10, true), tam = dv.getUint32(off + 20, true), nl = dv.getUint16(off + 28, true), el = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true), local = dv.getUint32(off + 42, true);
    const nome = dec.decode(buf.subarray(off + 46, off + 46 + nl)); off += 46 + nl + el + cl;
    if (!/\.kml$/i.test(nome)) continue;
    const ini = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true), dados = buf.subarray(ini, ini + tam);
    if (metodo === 0) return dec.decode(dados);
    if (metodo !== 8) throw new Error('KMZ com compressão desconhecida.');
    if (!window.DecompressionStream) throw new Error('Este navegador não abre KMZ: exporte como KML.');
    return await new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  }
  throw new Error('KMZ sem arquivo .kml dentro.');
}
function distM(a, b) { const R = 6371000, r = Math.PI / 180, dl = (b[0] - a[0]) * r, dn = (b[1] - a[1]) * r, x = Math.sin(dl / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function geometria(pontos) {
  const centro = [pontos.reduce((t, p) => t + p[0], 0) / pontos.length, pontos.reduce((t, p) => t + p[1], 0) / pontos.length];
  const raioM = pontos.length >= 3 ? Math.round(pontos.reduce((t, p) => t + distM(centro, p), 0) / pontos.length) : null;
  return { centro: [Math.round(centro[0] * 1e6) / 1e6, Math.round(centro[1] * 1e6) / 1e6], raioM };
}
function simplificar(pontos, max) {
  if (pontos.length <= 3) return null;
  const passo = Math.max(1, Math.ceil(pontos.length / max));
  return pontos.filter((_, i) => i % passo === 0).map((p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);
}
const chaveNome = (n) => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Casa o nome do desenho com um pivô: nome igual (sem acento/espaço) ou mesmo número ("Pivô 2" ↔ "P2" ↔ "pivo_02"). */
function pivoDoDesenho(nome, pivos) {
  const k = chaveNome(nome), num = (k.match(/\d+/) || [''])[0].replace(/^0+/, '');
  return pivos.find((p) => chaveNome(p.nome) === k) || (num ? pivos.find((p) => ((chaveNome(p.nome).match(/\d+/) || [''])[0].replace(/^0+/, '')) === num) : null) || null;
}

/* ================= PIVÔS ================= */
const GRUPOS = [
  ['Identificação', ['fazenda', 'tipo', 'nome', 'ativo', 'cultura', 'cicloDias', 'grausDiaCiclo', 'plantio', 'inicioBalanco', 'palhada']],
  ['Solo e raiz', ['textura', 'densidade', 'cc', 'pmp', 'umidadeInicialPct', 'raizIniCm', 'raizMaxCm', 'diasRaiz', 'fatorFixo', 'sensorSolo']],
  ['Decisão', ['laminaMinimaMm', 'tensaoIrrigarKpa']],
  ['Localização (mapa)', ['latitude', 'longitude', 'contorno']],
  ['Equipamento', ['fonte', 'raioM', 'anguloGraus', 'vazaoM3h', 'tempoVolta100H', 'percentimetroMinPct', 'eficienciaPct', 'potenciaKw', 'tarifaRsKwh', 'tarifaPontaRsKwh'], ['velocidadeUltimaTorreMMin', 'lamina100Mm', 'voltaMaxH']],
];
const simNao = (v) => v === true || /^(SIM|S|TRUE|1|X)$/i.test(String(v).trim());
V.pivos = function (arg) {
  if (!DADOS || !DADOS.cadastro) return semDados();
  const c = DADOS.cadastro;
  if (arg !== undefined) return formPivo(arg === 'novo' ? null : c.pivos[Number(arg)]);
  return pivosCadastro().map((p) => '<div class="card"><div class="row"><div><h2>' + (ehTalhao(p) ? ico('solo') + ' ' : '') + esc(p.nome) + (simNao(p.ativo) ? '' : ' <span class="muted">(inativo)</span>') + '</h2>' +
    '<div class="muted">' + (ehTalhao(p) ? 'Talhão' + (ehTalhaoSemBalanco(p) ? ' (só relatório do ciclo)' : '') + ' · ' : '') + esc(nomeCultura(p.cultura)) + (p.cicloDias ? ' (' + esc(p.cicloDias) + ' dias)' : '') + ' · plantio ' + esc(dataBrAno(String(p.plantio))) + (ehTalhao(p) ? '' : p.raioM ? ' · raio ' + br(p.raioM, 0) + ' m' : ' · sem equipamento') + (p.fonte ? ' · água do ' + esc(p.fonte) : '') + '</div></div>' +
    '<a class="btn btn-outline btn-sm" href="#/pivos/' + p.__i + '">' + (ehAdmin() ? 'Editar' : 'Ver') + '</a></div></div>').join('') +
    (ehAdmin() ? '<a class="btn btn-outline btn-block" href="#/pivos/novo">+ Nova área (pivô ou talhão)</a>' : '') +
    '<h2 style="margin:18px 0 8px">' + ico('agua') + ' Fontes de água (piscinões)</h2>' +
    (reservatoriosCadastro().length ? reservatoriosCadastro().map((r) => '<div class="card"><div class="row"><div><h2>' + esc(r.nome) + '</h2><div class="muted">útil ' + br(r.volumeUtilM3, 0) + ' m³ · bomba ' + br(r.bombaM3h, 0) + ' m³/h × ' + br(r.horasBombaDia, 0) + ' h/dia = ' + br(r.bombaM3h * r.horasBombaDia, 0) + ' m³/dia' +
      (r.reservaMinM3 ? ' · reserva ' + br(r.reservaMinM3, 0) + ' m³' : '') + '<br>abastece: ' + (pivosCadastro().filter((p) => String(p.fonte || '').toLowerCase() === r.nome.toLowerCase()).map((p) => esc(p.nome)).join(', ') || '<i>nenhum pivô ainda</i>') + '</div></div>' +
      '<a class="btn btn-outline btn-sm" href="#/piscinao/' + r.__i + '">' + (ehAdmin() ? 'Editar' : 'Ver') + '</a></div></div>').join('')
      : '<p class="muted">Nenhum piscinão. Pivô sem fonte cadastrada é abastecimento direto.</p>') +
    (ehAdmin() ? '<a class="btn btn-outline btn-block" href="#/piscinao/novo">+ Novo piscinão</a>' +
      '<div class="card" style="margin-top:14px"><h2>📂 Importar KMZ com os pivôs</h2><p class="muted" style="margin:4px 0 10px">Arquivo do Google Earth com um desenho por pivô. Eu caso o nome do desenho com o pivô e guardo o centro, o contorno e o raio.</p>' +
      '<label class="btn btn-outline">Escolher arquivo .kmz / .kml<input type="file" id="kmz-todos" accept=".kmz,.kml" hidden></label><div id="kmz-lista"></div></div>' : '<p class="muted">Só o administrador edita os pivôs.</p>');
};
V.pivos_depois_lista = function () {
  const inp = $('#kmz-todos'); if (!inp) return;
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; if (!f) return;
    const box = $('#kmz-lista'); box.innerHTML = '<p class="muted">Lendo…</p>';
    try {
      const des = await lerKml(f), pivos = pivosCadastro();
      box.innerHTML = '<ul class="lista">' + des.map((d, i) => { const p = pivoDoDesenho(d.nome, pivos);
        return '<li><div class="t">' + esc(d.nome) + '<div class="muted">' + (d.raioM ? 'raio ≈ ' + d.raioM + ' m · ' : '') + d.centro[0] + ', ' + d.centro[1] + '</div></div>' +
          '<select data-desenho="' + i + '"><option value="">— não importar —</option>' + pivos.map((x) => '<option' + (p && p.nome === x.nome ? ' selected' : '') + '>' + esc(x.nome) + '</option>').join('') + '</select></li>'; }).join('') + '</ul>' +
        '<button class="btn btn-primary btn-block" id="kmz-salvar" type="button">Salvar posições na planilha</button>';
      $('#kmz-salvar').addEventListener('click', async () => {
        const btn = $('#kmz-salvar'); btn.disabled = true;
        let n = 0;
        try {
          for (const sel of $$('select[data-desenho]', box)) {
            if (!sel.value) continue;
            const d = des[Number(sel.dataset.desenho)], p = pivos.find((x) => x.nome === sel.value);
            btn.textContent = 'Salvando ' + p.nome + '…';
            const dados = { nome: p.nome, latitude: d.centro[0], longitude: d.centro[1], contorno: d.pontos ? JSON.stringify(d.pontos) : '' };
            if (d.raioM && !Number(p.raioM)) dados.raioM = d.raioM;
            dados.fazenda = p.fazenda || ''; dados.fazendaOriginal = p.fazenda || '';
            const r = await chamar('POST', null, { __pivo: { dados, original: p.nome } });
            if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
            DADOS.cadastro = r.cadastro; if (r.recalculo && r.recalculo.resumo) DADOS.resumo = r.recalculo.resumo; n++;
          }
          DADOS.hash = ''; grava(DADOS_KEY, DADOS);
          toast('✅ ' + n + ' pivô(s) com posição salva.'); location.hash = '#/mapa'; puxar(true);
        } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'Salvar posições na planilha'; }
      });
    } catch (e) { box.innerHTML = '<p class="muted" style="color:var(--red)">' + esc(e.message) + '</p>'; }
  });
};
/* ================= PISCINÃO (cadastro) ================= */
V.piscinao = function (arg) {
  if (!DADOS || !DADOS.cadastro) return semDados();
  const so = !ehAdmin();
  const r = arg === 'novo' || arg === undefined ? null : (DADOS.cadastro.reservatorios || [])[Number(arg)];
  if (arg !== 'novo' && arg !== undefined && !r) return '<div class="card vazio">Piscinão não encontrado. <a href="#/pivos">Voltar</a></div>';
  const fa = fazendaAtual(), fs = fazendas();
  const b = r || { nome: '', fazenda: fa ? fa.nome : '', volumeUtilM3: '', bombaM3h: '', horasBombaDia: '', reservaMinM3: '', obs: '' };
  const num = (k, rot, ph) => '<div><label for="r_' + k + '">' + rot + '</label><input inputmode="decimal" id="r_' + k + '" name="' + k + '" value="' + esc(b[k] === '' || b[k] == null ? '' : String(b[k]).replace('.', ',')) + '" placeholder="' + ph + '"' + (so ? ' disabled' : '') + '></div>';
  const usam = r ? pivosCadastro().filter((p) => String(p.fonte || '').toLowerCase() === r.nome.toLowerCase()).map((p) => p.nome) : [];
  return '<form class="card" id="f-res" data-original="' + esc(r ? r.nome : '') + '" data-fazenda-original="' + esc(r ? r.fazenda || '' : '') + '" autocomplete="off"><div class="row"><h2>' + (r ? esc(r.nome) : 'Novo piscinão') + '</h2><a class="btn btn-outline btn-sm" href="#/pivos">Voltar</a></div>' +
    '<p class="muted" style="margin:0 0 8px">Reservatório que abastece um ou mais pivôs. A planilha estima o volume de hoje a partir do nível lançado, somando a bomba e descontando o que os pivôs ligados a ele puxaram.</p>' +
    '<div class="grid2">' + (fs.length < 2 ? '<input type="hidden" name="fazenda" value="' + esc(b.fazenda || (fs[0] ? fs[0].nome : '')) + '">' : '<div><label for="r_fazenda">Fazenda</label><select id="r_fazenda" name="fazenda"' + (so ? ' disabled' : '') + '>' + fs.map((f) => '<option' + (f.nome === b.fazenda ? ' selected' : '') + '>' + esc(f.nome) + '</option>').join('') + '</select></div>') +
    '<div><label for="r_nome">Nome</label><input id="r_nome" name="nome" value="' + esc(b.nome) + '" placeholder="ex.: Piscinão 1" required' + (so ? ' disabled' : '') + '></div>' +
    num('volumeUtilM3', 'Volume útil (m³)', 'ex.: 20000') + num('reservaMinM3', 'Reserva mínima (m³)', 'ex.: 2000') +
    num('bombaM3h', 'Bomba de reposição (m³/h)', 'ex.: 200') + num('horasBombaDia', 'Horas de bomba por dia', 'ex.: 10') +
    '<div><label for="r_obs">Observação</label><input id="r_obs" name="obs" value="' + esc(b.obs || '') + '" placeholder="opcional"' + (so ? ' disabled' : '') + '></div></div>' +
    '<p class="muted" id="r-info" style="margin-top:8px"></p>' +
    (r ? '<p class="muted">Abastece: ' + (usam.length ? esc(usam.join(', ')) : '<i>nenhum pivô ainda</i>') + '. O link se faz no cadastro de cada pivô, em Equipamento → Fonte de água.</p>' : '') +
    (so ? '' : '<button class="btn btn-primary btn-block" type="submit">Salvar na planilha</button>' +
      (r && !usam.length ? '<button class="btn btn-danger btn-block" type="button" data-act="apagar-res" style="margin-top:8px">Apagar piscinão</button>' : '')) + '</form>';
};
V.piscinao_depois = function () {
  const f = $('#f-res'); if (!f) return;
  const info = () => { const v = numBR($('#r_bombaM3h', f).value) || 0, h = numBR($('#r_horasBombaDia', f).value) || 0, u = numBR($('#r_volumeUtilM3', f).value) || 0;
    $('#r-info', f).textContent = v && h ? 'Entram ' + br(v * h, 0) + ' m³ por dia' + (u ? ' · do vazio ao cheio em ' + br(u / (v * h), 1) + ' dias sem irrigar' : '') : 'Sem bomba cadastrada, o piscinão só esvazia.'; };
  ['#r_bombaM3h', '#r_horasBombaDia', '#r_volumeUtilM3'].forEach((q) => $(q, f).addEventListener('input', info)); info();
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dados = {}; $$('[name]', f).forEach((el) => { dados[el.name] = el.value; });
    dados.fazendaOriginal = f.dataset.fazendaOriginal || '';
    const btn = $('button[type=submit]', f); btn.disabled = true; btn.textContent = 'Salvando…';
    try {
      const r = await chamar('POST', null, { __reservatorio: { dados, original: f.dataset.original || null } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
      DADOS.cadastro = r.cadastro; if (r.recalculo && r.recalculo.resumo) DADOS.resumo = r.recalculo.resumo; DADOS.hash = ''; grava(DADOS_KEY, DADOS);
      toast('✅ Piscinão salvo.'); location.hash = '#/pivos'; puxar(true);
    } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'Salvar na planilha'; }
  });
  const ap = $('[data-act="apagar-res"]', f);
  if (ap) ap.addEventListener('click', async () => {
    if (ap.dataset.confirma !== '1') { ap.dataset.confirma = '1'; ap.textContent = 'Toque de novo para confirmar'; return; }
    ap.disabled = true;
    try {
      const r = await chamar('POST', null, { __reservatorio: { apagar: true, nome: f.dataset.original, fazenda: f.dataset.fazendaOriginal } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
      DADOS.cadastro = r.cadastro; if (r.recalculo && r.recalculo.resumo) DADOS.resumo = r.recalculo.resumo; DADOS.hash = ''; grava(DADOS_KEY, DADOS);
      toast('Piscinão apagado.'); location.hash = '#/pivos'; puxar(true);
    } catch (e) { toast(e.message, true); ap.disabled = false; }
  });
};
/** Referência por textura (% de volume), p/ quem não tem o laudo: CC, PMP e densidade típica. Agrônomo confirma. */
const TEXTURAS = [
  ['arenoso', 'Arenoso (areia, areia franca)', 15, 6, 1.5],
  ['medio', 'Médio / franco', 26, 12, 1.35],
  ['argiloso', 'Argiloso (Latossolo do Cerrado)', 34, 21, 1.15],
  ['muito argiloso', 'Muito argiloso', 38, 25, 1.1],
];
function texturaRef(chave) { return TEXTURAS.find((t) => t[0] === String(chave || '').toLowerCase().trim()) || null; }
function campoPivo(k, rot, v, so) {
  const id = 'p_' + k, dis = so ? ' disabled' : '';
  if (k === 'ativo' || k === 'palhada') return '<div><label for="' + id + '">' + esc(rot.replace(' (SIM/NÃO)', '')) + '</label><select id="' + id + '" name="' + k + '"' + dis + '><option value="SIM"' + (simNao(v) ? ' selected' : '') + '>Sim</option><option value="NÃO"' + (simNao(v) ? '' : ' selected') + '>Não</option></select></div>';
  if (k === 'cultura') return '<div><label for="' + id + '">' + esc(rot) + '</label><select id="' + id + '" name="' + k + '"' + dis + '>' + culturas().map((c) => '<option value="' + esc(c.chave) + '"' + (String(v).toLowerCase().trim() === c.chave ? ' selected' : '') + '>' + esc(c.nome) + (c.cicloDias ? ' (' + c.cicloDias + ' dias)' : '') + '</option>').join('') + '</select></div>';
  if (k === 'cicloDias') { const c = cultura($('#p_cultura') ? $('#p_cultura').value : ''); return '<div><label for="' + id + '">' + esc(rot) + '</label><input inputmode="numeric" id="' + id + '" name="' + k + '" value="' + esc(v === '' || v == null ? '' : v) + '" placeholder="padrão' + (c && c.cicloDias ? ' ' + c.cicloDias : '') + '"' + dis + '></div>'; }
  if (k === 'plantio' || k === 'inicioBalanco') return '<div><label for="' + id + '">' + esc(rot) + '</label><input type="date" id="' + id + '" name="' + k + '" value="' + esc(v) + '"' + dis + '></div>';
  if (k === 'nome') return '<div><label for="' + id + '">' + esc(rot) + '</label><input id="' + id + '" name="' + k + '" value="' + esc(v) + '" required' + dis + '></div>';
  if (k === 'tempoVolta100H') rot = 'Tempo da volta a 100% (h)';
  if (k === 'lamina100Mm') rot = 'Lâmina bruta a 100% (mm, da placa)';
  if (k === 'voltaMaxH') rot = 'Volta máxima que vale programar (h, vazio = 36)';
  if (k === 'fazenda') { const fs = fazendas(); if (fs.length < 2) return '<input type="hidden" id="' + id + '" name="' + k + '" value="' + esc(v || (fs[0] ? fs[0].nome : '')) + '">';
    return '<div><label for="' + id + '">Fazenda</label><select id="' + id + '" name="' + k + '"' + dis + '>' + fs.map((f) => '<option' + (f.nome === v ? ' selected' : '') + '>' + esc(f.nome) + '</option>').join('') + '</select></div>'; }
  if (k === 'tipo') return '<div><label for="' + id + '">Tipo</label><select id="' + id + '" name="' + k + '"' + dis + '><option value="pivô"' + (/^t/i.test(String(v)) ? '' : ' selected') + '>Pivô (balanço e irrigação)</option><option value="talhão"' + (/^t/i.test(String(v)) ? ' selected' : '') + '>Talhão (sem pivô — relatório do ciclo)</option></select></div>';
  if (k === 'fonte') { const rs = ((DADOS.cadastro && DADOS.cadastro.reservatorios) || []); const fz = $('#p_fazenda') ? $('#p_fazenda').value : '';
    const meus = rs.filter((r) => !fz || r.fazenda === fz || rs.length === 0);
    return '<div><label for="' + id + '">Fonte de água</label><select id="' + id + '" name="' + k + '"' + dis + '><option value="">Abastecimento direto</option>' +
      meus.map((r) => '<option value="' + esc(r.nome) + '"' + (String(v || '').toLowerCase() === r.nome.toLowerCase() ? ' selected' : '') + '>' + esc(r.nome) + ' (piscinão)</option>').join('') +
      (v && !meus.some((r) => r.nome.toLowerCase() === String(v).toLowerCase()) ? '<option selected>' + esc(v) + '</option>' : '') + '</select></div>'; }
  if (k === 'textura') return '<div><label for="' + id + '">Textura do solo</label><select id="' + id + '" name="' + k + '"' + dis + '><option value="">— não informada —</option>' + TEXTURAS.map((t) => '<option value="' + t[0] + '"' + (String(v || '').toLowerCase().trim() === t[0] ? ' selected' : '') + '>' + esc(t[1]) + '</option>').join('') + '</select></div>';
  if (k === 'contorno') return '<input type="hidden" id="' + id + '" name="' + k + '" value="' + esc(typeof v === 'string' ? v : v ? JSON.stringify(v) : '') + '">';
  return '<div><label for="' + id + '">' + esc(rot) + '</label><input inputmode="decimal" id="' + id + '" name="' + k + '" value="' + esc(v === '' || v == null ? '' : String(v).replace('.', ',')) + '"' + dis + '></div>';
}
function formPivo(p) {
  const so = !ehAdmin(); const rot = {}; DADOS.cadastro.colunas.forEach((c) => { rot[c[0]] = c[1]; });
  const cs = culturas();
  const fa = fazendaAtual();
  const base = p || { ativo: 'SIM', cultura: cs.length ? cs[0].chave : '', palhada: 'SIM', tensaoIrrigarKpa: -70, laminaMinimaMm: 5, anguloGraus: 360, eficienciaPct: 85, percentimetroMinPct: 10, tipo: 'pivô', fazenda: fa ? fa.nome : '' };
  return '<form class="card" id="f-pivo" data-original="' + esc(p ? p.nome : '') + '" data-fazenda-original="' + esc(p ? p.fazenda || '' : '') + '" autocomplete="off"><div class="row"><h2>' + (p ? esc(p.nome) : 'Nova área') + '</h2><a class="btn btn-outline btn-sm" href="#/pivos">Voltar</a></div>' +
    '<p class="muted" id="tipo-info" style="margin:0 0 4px"></p>' +
    GRUPOS.map((g) => '<fieldset data-grupo="' + esc(g[0]) + '"><legend>' + esc(g[0]) + '</legend><div class="grid2">' + g[1].map((k) => campoPivo(k, rot[k] || k, base[k] == null ? '' : base[k], so)).join('') + '</div>' +
      (g[2] ? '<details class="det"' + (g[2].some((k) => base[k] !== '' && base[k] != null) ? ' open' : '') + '><summary>Outros jeitos de informar (opcional): velocidade da última torre, lâmina da placa</summary><div class="grid2">' + g[2].map((k) => campoPivo(k, rot[k] || k, base[k] == null ? '' : base[k], so)).join('') + '</div></details>' : '') +
      (g[0] === 'Identificação' ? '<div id="cult-info"></div>' : '') +
      (g[0] === 'Solo e raiz' ? '<div id="solo-info"></div>' : '') +
      (g[0] === 'Equipamento' ? '<div id="equip-info"></div>' : '') +
      (g[0] === 'Localização (mapa)' ? (so ? '' : '<div class="toolbar" style="margin-top:10px"><button type="button" class="btn btn-outline btn-sm" data-act="gps">📍 Usar minha posição</button>' +
        '<label class="btn btn-outline btn-sm">📂 KMZ / KML do pivô<input type="file" id="p_arquivo" accept=".kmz,.kml" hidden></label></div>') + '<div id="loc-info" class="muted"></div>' : '') + '</fieldset>').join('') +
    '<p class="muted" style="margin-top:10px">Solo, Kc e equipamento precisam ser confirmados com o agrônomo e a placa do pivô.</p>' +
    (so ? '' : '<button class="btn btn-primary btn-block" type="submit">Salvar na planilha</button>') + '</form>';
}
/** Bloco abaixo da cultura: curva de Kc da cultura escolhida, sugestão da Embrapa e fonte. */
function infoCultura(f) {
  const box = $('#cult-info', f); if (!box) return;
  const c = cultura($('#p_cultura', f).value); if (!c) { box.innerHTML = ''; return; }
  const ciclo = Number(String($('#p_cicloDias', f).value || '').replace(',', '.')) || c.cicloDias;
  $('#p_cicloDias', f).placeholder = 'padrão ' + c.cicloDias;
  // ciclo diferente do padrão: estica a curva do catálogo na mesma proporção (igual ao Motor)
  let curva = c.curvaKc || [];
  if (curva.length && ciclo !== c.cicloDias) {
    const em = c.emergenciaDias || 0, n = em + ciclo, orig = curva.length - 1;
    curva = Array.from({ length: n + 1 }, (_, d) => curva[d <= em ? d : Math.min(orig, Math.round(em + (d - em) * (orig - em) / (n - em)))]);
  }
  const plantio = $('#p_plantio', f).value;
  const hoje = plantio ? Math.round((Date.parse(hojeIso() + 'T00:00:00Z') - Date.parse(plantio + 'T00:00:00Z')) / 86400000) : null;
  const sg = c.sugestao, dis = !ehAdmin();
  box.innerHTML = graficoKc(curva, hoje, c.emergenciaDias) +
    (sg ? '<div class="sugestao"><div><b>Sugestão da Embrapa:</b> raiz máxima ' + sg.raizMaxCm + ' cm em ' + sg.diasRaiz + ' dias' +
      (sg.fatorDeplecaoFixo ? ', fator fixo ' + br(sg.fatorDeplecaoFixo, 2) : '') + (sg.tensaoIrrigarKpa ? ', tensão ' + sg.tensaoIrrigarKpa + ' kPa' : '') + '.<div class="muted">' + esc(sg.porque) + '</div></div>' +
      (dis ? '' : '<button type="button" class="btn btn-outline btn-sm" data-act="sugestao">Usar</button>') + '</div>' : '') +
    (c.fonte ? '<p class="muted" style="margin-top:6px">Fonte: ' + esc(c.fonte) + '</p>' : '');
}
/**
 * Abaixo de "Solo e raiz": o que esses números dão (CAD e AFD com a raiz máxima e com 20 cm, dias de folga),
 * a referência da textura escolhida e a calculadora do laudo (% de peso → % de volume, por camada).
 */
function infoSolo(f) {
  const box = $('#solo-info', f); if (!box) return;
  const n = (k) => numBR($('#p_' + k, f) ? $('#p_' + k, f).value : '');
  const cc = n('cc'), pmp = n('pmp'), zMax = n('raizMaxCm'), ff = n('fatorFixo'), lam = n('laminaMinimaMm');
  const tx = texturaRef($('#p_textura', f) ? $('#p_textura', f).value : '');
  const dis = !ehAdmin();
  let h = '';
  if (cc != null && pmp != null && !isNaN(cc) && !isNaN(pmp)) {
    if (pmp >= cc) h += '<p class="muted" style="color:var(--red)">Ponto de murcha precisa ser menor que a capacidade de campo.</p>';
    else if (cc > 60 || pmp > 45) h += '<p class="muted" style="color:var(--red)">Valores altos demais pra % de volume: o laudo veio em % de peso? Use a calculadora abaixo.</p>';
    else {
      const f0 = ff != null && !isNaN(ff) ? ff : 0.6, cad = (z) => ((cc - pmp) / 100) * z * 10;
      const z = zMax != null && !isNaN(zMax) && zMax > 0 ? zMax : 50;
      h += '<div class="solo-calc"><b>Com esses valores:</b> água disponível ' + br(cc - pmp, 0) + ' mm por 10 cm de solo · CAD com raiz de ' + br(z, 0) + ' cm = <b>' + br(cad(z), 0) + ' mm</b>, AFD ≈ <b>' + br(cad(z) * f0, 0) + ' mm</b>' +
        ' (' + (ff != null && !isNaN(ff) ? 'fator fixo ' + br(ff, 2) : 'fator 0,60 num dia comum') + ') → cerca de <b>' + br((cad(z) * f0) / 5, 0) + ' dias</b> de folga gastando 5 mm/dia · planta nova (raiz 20 cm): AFD ≈ ' + br(cad(20) * f0, 0) + ' mm' +
        (lam != null && !isNaN(lam) && lam > cad(20) * f0 ? ' <span style="color:var(--amber)">· a lâmina mínima (' + br(lam, 0) + ' mm) é maior que a AFD da planta nova: no começo do ciclo o pivô vai ligar tarde</span>' : '') + '</div>';
    }
  }
  if (tx) h += '<div class="sugestao"><div><b>Referência pra solo ' + esc(tx[1].charAt(0).toLowerCase() + tx[1].slice(1)) + ':</b> capacidade de campo ' + tx[2] + '%, ponto de murcha ' + tx[3] + '%, densidade ' + String(tx[4]).replace('.', ',') + ' g/cm³ (% de volume).<div class="muted">Serve enquanto não há análise do solo. O laudo do laboratório manda.</div></div>' + (dis ? '' : '<button type="button" class="btn btn-outline btn-sm" data-act="usar-textura">Usar</button>') + '</div>';
  if (!dis) h += '<details class="det" id="solo-laudo"><summary>Tenho o laudo do laboratório (converter % de peso em % de volume)</summary>' +
    '<p class="muted" style="margin:6px 0">Laudos costumam dar a umidade em % de peso (g/g). O app precisa de % de volume: peso × densidade do solo. Com duas camadas, faço a média pesada pela raiz máxima.</p>' +
    '<div class="grid2"><div><label for="l-cc1">CC 0–20 cm (% peso)</label><input id="l-cc1" inputmode="decimal" placeholder="ex.: 28"></div><div><label for="l-pmp1">PMP 0–20 cm (% peso)</label><input id="l-pmp1" inputmode="decimal" placeholder="ex.: 17"></div>' +
    '<div><label for="l-cc2">CC 20–40 cm (% peso)</label><input id="l-cc2" inputmode="decimal" placeholder="opcional"></div><div><label for="l-pmp2">PMP 20–40 cm (% peso)</label><input id="l-pmp2" inputmode="decimal" placeholder="opcional"></div>' +
    '<div><label for="l-dens">Densidade do solo (g/cm³)</label><input id="l-dens" inputmode="decimal" placeholder="ex.: 1,2" value="' + esc(($('#p_densidade', f) && $('#p_densidade', f).value) || '') + '"></div><div style="display:flex;align-items:flex-end"><button type="button" class="btn btn-outline btn-sm" data-act="converter-laudo">Converter e preencher</button></div></div>' +
    '<p class="muted" id="l-laudo-info"></p></details>';
  box.innerHTML = h;
}
function converterLaudo(f) {
  const v = (id) => numBR($('#' + id, f).value);
  const d = v('l-dens'), cc1 = v('l-cc1'), pmp1 = v('l-pmp1'), cc2 = v('l-cc2'), pmp2 = v('l-pmp2'), z = numBR($('#p_raizMaxCm', f).value) || 40;
  if (d == null || isNaN(d) || d <= 0.5 || d > 2.2) return toast('Informe a densidade do solo (0,8 a 2,0 g/cm³).', true);
  if (cc1 == null || isNaN(cc1) || pmp1 == null || isNaN(pmp1)) return toast('Informe CC e PMP da camada 0–20 cm.', true);
  // média pesada pela profundidade da raiz: os primeiros 20 cm e o que sobra até a raiz máxima na 2ª camada
  const temC2 = cc2 != null && !isNaN(cc2) && pmp2 != null && !isNaN(pmp2);
  const p1 = temC2 ? Math.min(20, z) / Math.min(z, 40) : 1, p2 = 1 - p1;
  const ccV = (cc1 * p1 + (temC2 ? cc2 : 0) * p2) * d, pmpV = (pmp1 * p1 + (temC2 ? pmp2 : 0) * p2) * d;
  $('#p_cc', f).value = String(Math.round(ccV * 10) / 10).replace('.', ','); $('#p_pmp', f).value = String(Math.round(pmpV * 10) / 10).replace('.', ',');
  if ($('#p_densidade', f)) $('#p_densidade', f).value = String(d).replace('.', ',');
  const info = $('#l-laudo-info', f); if (info) info.textContent = 'CC ' + br(ccV, 1) + '% e PMP ' + br(pmpV, 1) + '% em volume' + (temC2 ? ' (média das duas camadas pesada pela raiz de ' + br(z, 0) + ' cm)' : '') + '. Confira e salve.';
  infoSolo(f);
  toast('CC e PMP preenchidos em % de volume. Confira e salve.');
}
/** Abaixo do Equipamento: o que o pivô entrega com esses dados (lâmina e volta por percentímetro). */
function infoEquip(f) {
  const box = $('#equip-info', f); if (!box) return;
  const v = (k) => ($('#p_' + k, f) ? $('#p_' + k, f).value : '');
  const c = capacidadeDe({ raioM: v('raioM'), anguloGraus: v('anguloGraus'), vazaoM3h: v('vazaoM3h'), velocidadeUltimaTorreMMin: v('velocidadeUltimaTorreMMin'), lamina100Mm: v('lamina100Mm'), tempoVolta100H: v('tempoVolta100H') });
  const ef = numBR(v('eficienciaPct')) || 85, pmin = numBR(v('percentimetroMinPct')) || 10;
  if (!c) { box.innerHTML = '<p class="muted" style="margin-top:8px">Preencha <b>raio</b>, <b>vazão</b> e <b>tempo da volta a 100%</b>. Com isso o app estima a lâmina e o tempo de cada porcentagem do percentímetro.</p>'; return; }
  const pcts = [100, 70, 50, 30, pmin].filter((x, i, a) => a.indexOf(x) === i && x >= pmin).sort((a, b) => b - a);
  box.innerHTML = '<div class="solo-calc"><b>Com esses dados:</b> área ' + br(c.areaHa, 1) + ' ha · vazão ' + br(c.vazao, 0) + ' m³/h · a 100%: <b>' + br(c.l100, 1) + ' mm</b> brutos (' + br(c.l100 * ef / 100, 1) + ' líquidos) em <b>' + horas(c.t100) + '</b>' +
    '<div class="tbl-wrap" style="margin-top:6px"><table><thead><tr><th>Percentímetro</th><th>Lâmina bruta</th><th>Líquida (' + br(ef, 0) + '%)</th><th>Volta</th></tr></thead><tbody>' +
    pcts.map((pc) => '<tr><td>' + pc + '%</td><td>' + br(c.l100 / (pc / 100), 1) + ' mm</td><td>' + br((c.l100 / (pc / 100)) * ef / 100, 1) + ' mm</td><td>' + horas(c.t100 / (pc / 100)) + '</td></tr>').join('') + '</tbody></table></div></div>';
}
function infoLocal(f, texto) {
  const box = $('#loc-info', f); if (!box) return;
  let c = null; try { c = JSON.parse($('#p_contorno', f).value || 'null'); } catch (e) { c = null; }
  box.textContent = texto || (Array.isArray(c) && c.length ? 'Contorno do KMZ com ' + c.length + ' pontos.' : 'Sem contorno: o mapa desenha um círculo com o raio do equipamento.');
}
V.pivos_depois = function () {
  if (V.pivos_depois_lista) V.pivos_depois_lista();
  const f = $('#f-pivo'); if (!f) return;
  infoCultura(f); infoLocal(f);
  // talhão: esconde equipamento e decisão; solo fica opcional (vazio = só o relatório do ciclo)
  const tipoEl = $('#p_tipo', f);
  const ajustarTipo = () => {
    const talhao = tipoEl && /^t/i.test(tipoEl.value);
    ['Decisão', 'Equipamento'].forEach((g) => { const fs = f.querySelector('fieldset[data-grupo="' + g + '"]'); if (fs) fs.hidden = !!talhao; });
    const info = $('#tipo-info', f);
    if (info) info.textContent = talhao ? 'Talhão sem pivô: cultura e plantio bastam pro relatório do ciclo (graus-dia, luz, chuva). Preencha o solo só se quiser o balanço hídrico.' : '';
  };
  if (tipoEl) { tipoEl.addEventListener('change', ajustarTipo); ajustarTipo(); }
  // trocou a fazenda: a lista de piscinões é a da fazenda nova
  const fazEl = $('#p_fazenda', f), fonteEl = $('#p_fonte', f);
  if (fazEl && fonteEl && fazEl.tagName === 'SELECT') fazEl.addEventListener('change', () => { fonteEl.parentElement.outerHTML = campoPivo('fonte', 'Fonte de água', '', !ehAdmin()); });
  f.addEventListener('click', (ev) => {
    if (!ev.target.closest('[data-act="gps"]')) return;
    if (!navigator.geolocation) { toast('Este aparelho não informa a posição.', true); return; }
    infoLocal(f, 'Pegando a posição do aparelho…');
    navigator.geolocation.getCurrentPosition((pos) => {
      $('#p_latitude', f).value = String(Math.round(pos.coords.latitude * 1e6) / 1e6).replace('.', ',');
      $('#p_longitude', f).value = String(Math.round(pos.coords.longitude * 1e6) / 1e6).replace('.', ',');
      infoLocal(f, 'Posição do aparelho (precisão ' + Math.round(pos.coords.accuracy) + ' m). Fique no centro do pivô ao usar.');
    }, (e) => infoLocal(f, 'Não consegui a posição: ' + e.message), { enableHighAccuracy: true, timeout: 15000 });
  });
  const arq = $('#p_arquivo', f);
  if (arq) arq.addEventListener('change', async () => {
    const file = arq.files[0]; if (!file) return;
    try {
      const des = await lerKml(file);
      const d = (des.length > 1 && pivoDoDesenho($('#p_nome', f).value, des.map((x) => ({ nome: x.nome })))) ? des.find((x) => x.nome === pivoDoDesenho($('#p_nome', f).value, des.map((y) => ({ nome: y.nome }))).nome) : des[0];
      $('#p_latitude', f).value = String(d.centro[0]).replace('.', ','); $('#p_longitude', f).value = String(d.centro[1]).replace('.', ',');
      $('#p_contorno', f).value = d.pontos ? JSON.stringify(d.pontos) : '';
      const raio = $('#p_raioM', f); if (d.raioM && raio && !raio.value) raio.value = String(d.raioM);
      infoLocal(f, 'Desenho "' + d.nome + '"' + (des.length > 1 ? ' (de ' + des.length + ' no arquivo)' : '') + (d.raioM ? ' · raio ≈ ' + d.raioM + ' m' : '') + (d.pontos ? ' · ' + d.pontos.length + ' pontos' : '') + '. Salve para gravar.');
    } catch (e) { toast(e.message, true); }
  });
  ['#p_cultura', '#p_cicloDias', '#p_plantio'].forEach((q) => { const el = $(q, f); if (el) el.addEventListener('change', () => infoCultura(f)); });
  infoSolo(f); infoEquip(f);
  ['#p_raioM', '#p_anguloGraus', '#p_vazaoM3h', '#p_velocidadeUltimaTorreMMin', '#p_lamina100Mm', '#p_tempoVolta100H', '#p_eficienciaPct', '#p_percentimetroMinPct'].forEach((q) => { const el = $(q, f); if (el) el.addEventListener('input', () => infoEquip(f)); });
  ['#p_cc', '#p_pmp', '#p_raizMaxCm', '#p_fatorFixo', '#p_laminaMinimaMm'].forEach((q) => { const el = $(q, f); if (el) el.addEventListener('input', () => { const ab = $('#solo-laudo', f) && $('#solo-laudo', f).open; const vals = ['l-cc1', 'l-pmp1', 'l-cc2', 'l-pmp2', 'l-dens'].map((id) => ($('#' + id, f) || {}).value); infoSolo(f); if (ab && $('#solo-laudo', f)) { $('#solo-laudo', f).open = true; ['l-cc1', 'l-pmp1', 'l-cc2', 'l-pmp2', 'l-dens'].forEach((id, i) => { if ($('#' + id, f) && vals[i] != null) $('#' + id, f).value = vals[i]; }); } }); });
  const txEl = $('#p_textura', f); if (txEl) txEl.addEventListener('change', () => infoSolo(f));
  f.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act="usar-textura"],[data-act="converter-laudo"]'); if (!b) return;
    if (b.dataset.act === 'converter-laudo') return converterLaudo(f);
    const tx = texturaRef($('#p_textura', f).value); if (!tx) return;
    $('#p_cc', f).value = String(tx[2]); $('#p_pmp', f).value = String(tx[3]); if ($('#p_densidade', f)) $('#p_densidade', f).value = String(tx[4]).replace('.', ',');
    if ($('#p_umidadeInicialPct', f) && !$('#p_umidadeInicialPct', f).value) $('#p_umidadeInicialPct', f).value = String(tx[2]);
    infoSolo(f); toast('Preenchido com a referência do solo ' + tx[1].charAt(0).toLowerCase() + tx[1].slice(1) + '. Confira com o agrônomo e salve.');
  });
  f.addEventListener('click', (ev) => {
    if (!ev.target.closest('[data-act="sugestao"]')) return;
    const c = cultura($('#p_cultura', f).value); if (!c || !c.sugestao) return;
    const sg = c.sugestao, por = (k, v) => { const el = $('#p_' + k, f); if (el) el.value = v == null ? '' : String(v).replace('.', ','); };
    por('raizMaxCm', sg.raizMaxCm); por('diasRaiz', sg.diasRaiz); por('fatorFixo', sg.fatorDeplecaoFixo == null ? '' : sg.fatorDeplecaoFixo);
    if (sg.tensaoIrrigarKpa != null) por('tensaoIrrigarKpa', sg.tensaoIrrigarKpa);
    toast('Preenchido com a sugestão da Embrapa — confira com o agrônomo e salve.');
  });
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dados = {}; $$('[name]', f).forEach((el) => { dados[el.name] = el.value; });
    dados.fazendaOriginal = f.dataset.fazendaOriginal || '';
    const btn = $('button[type=submit]', f); btn.disabled = true; btn.textContent = 'Salvando…';
    try {
      const r = await chamar('POST', null, { __pivo: { dados, original: f.dataset.original || null } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
      DADOS.cadastro = r.cadastro; if (r.recalculo && r.recalculo.resumo) DADOS.resumo = r.recalculo.resumo; DADOS.hash = ''; grava(DADOS_KEY, DADOS);
      toast('✅ Pivô salvo e decisão recalculada.'); location.hash = '#/pivos'; puxar(true);
    } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'Salvar na planilha'; }
  });
};

/* ================= AJUSTES (sincronizar) ================= */
/* ================= AVISOS NO CELULAR (notificação local) ================= */
const NOTIF_KEY = 'irrigacao_avisos';
function avisosCfg() { return ler(NOTIF_KEY, { on: false, ultimo: '' }); }
function avisosSuportado() { return 'Notification' in window; }
function avisosPermitido() { return avisosSuportado() && Notification.permission === 'granted'; }
/** Mostra uma notificação (pelo service worker quando há; senão direto). */
async function notificar(titulo, corpo, tag) {
  if (!avisosPermitido()) return false;
  const opts = { body: corpo, tag: tag || 'manejo', icon: 'icon-192.png', badge: 'icon-192.png', data: { url: location.pathname + '#/hoje' } };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg && reg.showNotification) { await reg.showNotification(titulo, opts); return true; }
  } catch (e) { /* cai no modo direto */ }
  try { new Notification(titulo, opts); return true; } catch (e) { return false; }
}
/** Depois de cada sincronização: dia novo com pivô pedindo irrigação (ou piscinão no vermelho) → aviso. Uma vez por dia. */
function avisarSePrecisa() {
  const cfg = avisosCfg(); if (!cfg.on || !avisosPermitido() || !DADOS || !DADOS.resumo) return;
  const r = DADOS.resumo, pivos = (r.pivos || []).filter((p) => p.decisao === 'IRRIGAR');
  const res = (r.reservatorios || []).filter((b) => b.semaforo === 'ruim');
  const chave = r.dia + '|' + pivos.map((p) => p.nome).join(',') + '|' + res.map((b) => b.nome).join(',');
  if (chave === cfg.ultimo) return;
  grava(NOTIF_KEY, Object.assign(cfg, { ultimo: chave }));
  if (!pivos.length && !res.length) return;
  const porFaz = {}; pivos.forEach((p) => { (porFaz[p.fazenda || ''] = porFaz[p.fazenda || ''] || []).push(p); });
  const linhas = Object.keys(porFaz).map((f) => (fazendas().length > 1 && f ? f + ': ' : '') + porFaz[f].map((p) => p.nome + (p.rec ? ' ' + br(p.rec.percentimetroPct, 0) + '%' : '') + ' (' + br(p.deficit, 0) + ' mm)').join(', '));
  res.forEach((b) => linhas.push('🏞 ' + b.nome + ': ' + (b.alertas && b.alertas[0] ? b.alertas[0] : 'água no limite')));
  const titulo = pivos.length ? '🚿 Irrigar ' + (pivos.length === 1 ? '1 pivô' : pivos.length + ' pivôs') + ' · ' + dataBr(r.dia) : '🏞 Piscinão no limite · ' + dataBr(r.dia);
  notificar(titulo, linhas.join('\n'), 'manejo-' + r.dia);
}
/** Guarda o endereço /exec no IndexedDB: o service worker (que não lê o localStorage) usa pra buscar o alerta. */
function guardarExecIdb() {
  try {
    const req = indexedDB.open('manejo-irrigacao', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('cfg'); };
    req.onsuccess = () => { try { req.result.transaction('cfg', 'readwrite').objectStore('cfg').put(syncUrl(), 'exec'); } catch (e) {} };
  } catch (e) { /* sem IndexedDB */ }
}
function pushSuportado() { return 'serviceWorker' in navigator && 'PushManager' in window && avisosSuportado(); }
function b64urlParaBytes(s) { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }
/** Inscreve este aparelho no push da planilha (a chave pública vem com os dados). */
async function inscreverPush() {
  if (!pushSuportado()) return { ok: false, erro: 'Este navegador não recebe push. No iPhone, instale o app na tela de início e abra por lá.' };
  const publica = DADOS && DADOS.push && DADOS.push.publica;
  if (!publica) return { ok: false, erro: 'A planilha ainda não tem a chave de push (atualize o Code.gs e faça Puxar agora).' };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlParaBytes(publica) });
  guardarExecIdb();
  const r = await chamar('POST', null, { __push: { inscricao: sub.toJSON ? sub.toJSON() : { endpoint: sub.endpoint } } });
  if (!r || !r.ok) return { ok: false, erro: (r && r.erro) || 'A planilha não respondeu.' };
  return { ok: true };
}
async function sairPush() {
  try {
    const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { await chamar('POST', null, { __pushSair: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
  } catch (e) { /* já saiu */ }
}
function cardAvisos() {
  const cfg = avisosCfg(), sup = avisosSuportado(), perm = sup ? Notification.permission : 'unsupported';
  const estado = !sup ? 'Este navegador não mostra notificações. No iPhone, instale o app na tela de início (Compartilhar → Adicionar à Tela de Início) e abra por lá.'
    : perm === 'denied' ? 'Notificações bloqueadas pelo celular. Libere nas configurações do navegador/site e volte aqui.'
    : cfg.on && perm === 'granted' ? (cfg.push ? 'Ligado: todo dia, depois das 18h, a planilha manda o aviso pra este celular, mesmo com o app fechado. E sempre que o app sincroniza um dia novo com pivô pedindo irrigação, avisa também.' : 'Ligado só com o app aberto (este navegador não recebe push com o app fechado).')
    : 'Desligado. Ligando, este celular recebe o aviso do manejo todo dia depois das 18h, com o app fechado' + (pushSuportado() ? '.' : ' (neste navegador, só com o app aberto).');
  return '<div class="card"><div class="row"><h2>' + ico('alerta') + ' Avisos no celular</h2>' +
    (sup && perm !== 'denied' ? '<label class="chave"><input type="checkbox" id="avisos-on"' + (cfg.on && perm === 'granted' ? ' checked' : '') + '><span></span></label>' : '') + '</div>' +
    '<p class="muted" style="margin-top:6px" id="avisos-estado">' + esc(estado) + '</p>' +
    (sup && perm === 'granted' && cfg.on ? '<div class="toolbar"><button type="button" class="btn btn-outline btn-sm" data-act="avisos-teste">Testar aviso</button></div>' : '') +
    '<p class="muted">No iPhone: instale o app na tela de início (Compartilhar → Adicionar à Tela de Início) e ligue por lá. Cada celular liga o seu.</p></div>';
}
V.sync = function () {
  const u = sessUsuario(), f = fila(), log = ler(LOG_KEY, []);
  return '<div class="card"><h2>Endereço da planilha</h2><p class="muted" style="margin-top:4px">Na planilha: menu 💧 Manejo → 📱 Endereço para o app. Termina em <b>/exec</b>.</p>' +
    '<label for="s-url">Endereço (/exec)</label><input id="s-url" value="' + esc(syncUrl()) + '" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false">' +
    '<div class="toolbar" style="margin-top:12px"><button class="btn btn-primary" data-act="salvar-url">Salvar</button><button class="btn btn-outline" data-act="puxar">↓ Puxar agora</button>' +
    (f.length ? '<button class="btn btn-outline" data-act="enviar">↑ Enviar fila (' + f.length + ')</button>' : '') +
    (syncUrl() ? '<a class="btn btn-outline" target="_blank" rel="noopener" href="' + esc(syncUrl() + '?acao=hash') + '">🔎 Testar endereço</a>' : '') + '</div>' +
    (syncUrl() ? '<p class="muted">🔎 Testar endereço abre a planilha numa aba nova. Certo = aparece um texto com <b>"login":true</b> ou <b>"ok":true</b>. Tela de login do Google = falta "Qualquer pessoa" na implantação. "Arquivo não existe" = endereço errado.</p>' : '') +
    '<p class="muted">Estado: ' + esc(estado.st === 'ok' ? 'sincronizado' : estado.st === 'err' ? 'erro — ' + (estado.msg || '') : estado.st === 'busy' ? 'sincronizando…' : 'parado') +
    (DADOS && DADOS.versao ? ' · planilha v' + esc(DADOS.versao) : '') + ' · app v' + APP_VERSION + '</p></div>' +
    cardAvisos() +
    '<div class="card"><h2>Aparência</h2><div class="seg seg-3" role="tablist" style="margin-top:10px">' + [['claro', 'Claro'], ['escuro', 'Escuro'], ['auto', 'Automático']].map((t) => '<button type="button" data-act="tema" data-tema="' + t[0] + '" class="' + (temaAtual() === t[0] ? 'on' : '') + '">' + t[1] + '</button>').join('') + '</div><p class="muted">Automático segue o ajuste do celular (escuro à noite).</p></div>' +
    (f.some((x) => x.erro) ? '<div class="card"><h2>Recusados pela planilha</h2><ul class="lista">' + f.filter((x) => x.erro).map((x) => '<li><div class="t">' + esc(x.op === 'apagar' ? 'Apagar ' + x.id : x.d.pivo + ' ' + dataBr(x.d.data)) + '<div class="muted" style="color:var(--red)">' + esc(x.erro) + '</div></div><button class="btn btn-danger btn-sm" data-act="descartar" data-id="' + esc(x.id) + '" data-op="' + esc(x.op) + '">Descartar</button></li>').join('') + '</ul></div>' : '') +
    '<div class="card"><h2>Conta</h2><div class="toolbar" style="margin-top:10px">' +
    (u ? '<a class="btn btn-outline" href="#/conta">👤 ' + esc(u.nome) + ' (' + (u.perfil === 'ADMIN' ? 'administrador' : 'operador') + ')</a>' + (u.perfil === 'ADMIN' ? '<a class="btn btn-outline" href="#/usuarios">👥 Usuários</a>' : '')
      : '<a class="btn btn-primary" href="#/login">Entrar</a>') + '</div></div>' +
    '<div class="card"><h2>Conversas com a planilha</h2><div class="log" style="margin-top:8px">' + (log.length ? log.slice(0, 40).map((l) => '<div class="' + (l.ok ? '' : 'e') + '">' + esc(l.t) + ' · ' + (l.ok ? '✔' : '✖') + ' ' + esc(l.oque) + (l.det ? ' — ' + esc(l.det) : '') + '</div>').join('') : '<div>Nada ainda.</div>') + '</div></div>';
};

/* ================= ENTRAR / CONTA / USUÁRIOS ================= */
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (ev) => { if (ev.data && ev.data.tipo === 'reinscrever' && avisosCfg().push) inscreverPush().catch(() => {}); });
V.sync_depois = function () {
  guardarExecIdb();
  const av = $('#avisos-on');
  if (av) av.addEventListener('change', async () => {
    if (av.checked) {
      let perm = Notification.permission;
      if (perm !== 'granted') { try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; } }
      if (perm !== 'granted') { av.checked = false; toast('O celular não liberou as notificações.', true); route({ manterRolagem: true }); return; }
      let push = false;
      try { const r = await inscreverPush(); push = r.ok; if (!r.ok && pushSuportado()) toast(r.erro, true); } catch (e) { toast('Push não ligou: ' + e.message, true); }
      grava(NOTIF_KEY, Object.assign(avisosCfg(), { on: true, push, ultimo: '' }));
      toast(push ? 'Avisos ligados neste celular.' : 'Avisos ligados (só com o app aberto).'); route({ manterRolagem: true }); avisarSePrecisa();
    } else { grava(NOTIF_KEY, Object.assign(avisosCfg(), { on: false, push: false })); await sairPush(); route({ manterRolagem: true }); }
  });
};
V.login = function () {
  return '<div class="entrar card"><div class="logo">💧</div><h2>Manejo de Irrigação</h2><p class="muted" style="text-align:center">Fazenda Água Viva</p>' +
    '<form id="f-login" autocomplete="on"><label for="lg-login">Login</label><input id="lg-login" autocomplete="username" autocapitalize="none" required>' +
    '<label for="lg-pin">PIN</label><input id="lg-pin" type="password" inputmode="numeric" autocomplete="current-password" required>' +
    '<button class="btn btn-primary btn-block" type="submit">Entrar</button></form>' +
    '<p class="muted" style="margin-top:12px;text-align:center"><a href="#/sync">⚙️ Endereço da planilha</a></p></div>';
};
V.login_depois = function () {
  $('#f-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!syncUrl()) { toast('Primeiro cole o endereço da planilha em Ajustes.', true); location.hash = '#/sync'; return; }
    const btn = $('#f-login button'); btn.disabled = true; btn.textContent = 'Entrando…';
    try {
      const r = await chamar('POST', null, { __login: { login: $('#lg-login').value, pin: $('#lg-pin').value } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'Não foi possível entrar.');
      grava(SESS_KEY, { token: r.token, usuario: r.usuario });
      logAdd(true, 'Entrar', r.usuario.nome);
      toast('Olá, ' + r.usuario.nome + '!'); location.hash = '#/hoje'; await puxar(true); enviarFila();
    } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'Entrar'; }
  });
};
V.conta = function () {
  const u = sessUsuario(); if (!u) return '<div class="card vazio"><a class="btn btn-primary" href="#/login">Entrar</a></div>';
  return '<div class="card"><h2>' + esc(u.nome) + '</h2><p class="muted">Login ' + esc(u.login) + ' · ' + (u.perfil === 'ADMIN' ? 'administrador' : 'operador') + '</p>' +
    '<form id="f-pin" autocomplete="off"><div class="grid2"><div><label for="pin-atual">PIN atual</label><input id="pin-atual" type="password" inputmode="numeric"></div><div><label for="pin-novo">PIN novo (4 a 6 números)</label><input id="pin-novo" type="password" inputmode="numeric"></div></div>' +
    '<button class="btn btn-primary btn-block" type="submit">Trocar PIN</button></form><button class="btn btn-danger btn-block" data-act="sair">Sair deste aparelho</button></div>';
};
V.conta_depois = function () {
  const f = $('#f-pin'); if (!f) return;
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await chamar('POST', null, { __trocarPin: { atual: $('#pin-atual').value, novo: $('#pin-novo').value } });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'Não foi possível trocar.');
      const s = sessao(); s.token = r.token; grava(SESS_KEY, s); toast('PIN trocado.'); route();
    } catch (e) { toast(e.message, true); }
  });
};
let USUARIOS = null;
V.usuarios = function () {
  if (!ehAdmin()) return '<div class="card vazio">Só o administrador gerencia usuários.</div>';
  return '<div class="card"><h2>Novo ou editar</h2><p class="muted">Para editar, use o mesmo login. PIN em branco mantém o atual.</p><form id="f-user" autocomplete="off"><div class="grid2">' +
    '<div><label for="u-nome">Nome</label><input id="u-nome" required></div><div><label for="u-login">Login</label><input id="u-login" autocapitalize="none" required></div>' +
    '<div><label for="u-perfil">Perfil</label><select id="u-perfil"><option value="OPERADOR">Operador (vê e lança)</option><option value="ADMIN">Administrador (tudo)</option></select></div>' +
    '<div><label for="u-ativo">Ativo</label><select id="u-ativo"><option value="SIM">Sim</option><option value="NÃO">Não</option></select></div>' +
    (fazendas().length > 1 ? '<div><label for="u-faz">Fazendas que vê (vazio = todas)</label><select id="u-faz" multiple size="' + Math.min(4, fazendas().length) + '">' + fazendas().map((fz) => '<option value="' + esc(fz.nome) + '">' + esc(fz.nome) + '</option>').join('') + '</select></div>' : '') +
    '<div><label for="u-pin">PIN (4 a 6 números)</label><input id="u-pin" type="password" inputmode="numeric"></div></div>' +
    '<button class="btn btn-primary btn-block" type="submit">Salvar usuário</button></form></div>' +
    '<div class="card"><h2>Usuários</h2><ul class="lista" id="l-users" style="margin-top:6px"><li class="vazio">Carregando…</li></ul></div>';
};
V.usuarios_depois = async function () {
  if (!ehAdmin()) return;
  const desenhar = () => {
    $('#l-users').innerHTML = (USUARIOS || []).map((u) => '<li><div class="t"><b>' + esc(u.nome) + '</b> · ' + esc(u.login) + '<div class="muted">' + (u.perfil === 'ADMIN' ? 'Administrador' : 'Operador') + (u.ativo ? '' : ' · inativo') + (u.temPin ? '' : ' · sem PIN') + (u.fazendas && u.fazendas.length ? ' · ' + esc(u.fazendas.join(', ')) : fazendas().length > 1 ? ' · todas as fazendas' : '') + '</div></div>' +
      '<span class="toolbar" style="margin:0"><button class="btn btn-outline btn-sm" data-act="user-editar" data-login="' + esc(u.login) + '">Editar</button><button class="btn btn-danger btn-sm" data-act="user-excluir" data-login="' + esc(u.login) + '">Excluir</button></span></li>').join('') || '<li class="vazio">Nenhum.</li>';
  };
  $('#f-user').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const salvar = { nome: $('#u-nome').value, login: $('#u-login').value, perfil: $('#u-perfil').value, ativo: $('#u-ativo').value };
    if ($('#u-faz')) salvar.fazendas = Array.from($('#u-faz').selectedOptions).map((o) => o.value);
    if ($('#u-pin').value) salvar.pin = $('#u-pin').value;
    try { const r = await chamar('POST', null, { __usuario: { salvar } }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro'); USUARIOS = r.usuarios; desenhar(); ev.target.reset(); toast('Usuário salvo.'); }
    catch (e) { toast(e.message, true); }
  });
  try { const r = await chamar('GET', { acao: 'usuarios' }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro'); USUARIOS = r.usuarios; desenhar(); }
  catch (e) { $('#l-users').innerHTML = '<li class="vazio">' + esc(e.message) + '</li>'; }
};

function temaAtual() { try { return localStorage.getItem('irrigacao_tema') || 'claro'; } catch (e) { return 'claro'; } }
function aplicarTema(t) { try { localStorage.setItem('irrigacao_tema', t); } catch (e) { /* sem espaço */ } document.documentElement.dataset.tema = t; }

/* ================= ações (data-act) ================= */
document.addEventListener('click', async (ev) => {
  const go = ev.target.closest('[data-go]'); if (go) { location.hash = go.dataset.go; return; }
  const a = ev.target.closest('[data-act]'); if (!a || a.tagName === 'SELECT') return;
  const act = a.dataset.act;
  if (act === 'tipo') { tipoLanc = a.dataset.tipo; route({ manterRolagem: true }); }
  else if (act === 'abrir-card') {
    if (ev.target.closest('a,button,details,summary')) return;
    alternarCard(a.dataset.chave);
    const card = a.closest('.card'), corpo = card.querySelector('.card-corpo'), ab = cardAberto(a.dataset.chave);
    corpo.hidden = !ab; card.classList.toggle('aberto', ab); a.setAttribute('aria-expanded', ab ? 'true' : 'false');
  }
  else if (act === 'lancar-nivel') { tipoLanc = 'nivel'; }
  else if (act === 'avisos-teste') { notificar('🚿 Teste do manejo', 'Assim chega o aviso de irrigar.', 'teste').then((ok) => toast(ok ? 'Aviso enviado.' : 'Não consegui mostrar o aviso.', !ok)); }
  else if (act === 'ndvi-fonte') { grava(NDVI_KEY, Object.assign(ndviCfg(), { fonte: a.dataset.fonte })); $$('[data-act="ndvi-fonte"]').forEach((b) => b.classList.toggle('on', b === a)); if (window.aplicarNdvi) window.aplicarNdvi(); }
  else if (act === 'ndvi-indice') { grava(NDVI_KEY, Object.assign(ndviCfg(), { indice: a.dataset.indice })); $$('[data-act="ndvi-indice"]').forEach((b) => b.classList.toggle('on', b === a)); if (window.aplicarNdvi) window.aplicarNdvi(); }
  else if (act === 'modo-lanc') { modoLanc = a.dataset.modo; route({ manterRolagem: true }); }
  else if (act === 'tema') { aplicarTema(a.dataset.tema); route({ manterRolagem: true }); }
  else if (act === 'rosa-periodo') rosaPeriodo($('#r-de').value, $('#r-ate').value, $('#r-hde').value, $('#r-hate').value);
  else if (act === 'rosa-24h') { ROSA = null; route({ manterRolagem: true }); }
  else if (act === 'hist-csv') { if (HIST) csvHist(HIST); }
  else if (act === 'lancei') { const c = a.parentElement.querySelector('.lancei-conf'); c.hidden = !c.hidden; a.hidden = !c.hidden; }
  else if (act === 'tab-chuva') { grava(TAB_CHUVA_KEY, a.checked); route({ manterRolagem: true }); }
  else if (act === 'medicao-lancar') { PREENCHER_LANC = { pivo: a.dataset.pivo, mm: Number(a.dataset.mm), data: a.dataset.data, obs: 'pela medição de ' + dataBr(a.dataset.med) }; location.hash = '#/lancar'; }
  else if (act === 'lancei-nao') { const w = a.closest('.lancei'); w.querySelector('.lancei-conf').hidden = true; w.querySelector('[data-act="lancei"]').hidden = false; }
  else if (act === 'lancei-ok') {
    const w = a.closest('.lancei'), pivo = w.dataset.pivo;
    const d = { id: novoId(), tipo: 'irrigacao', pivo, data: hojeIso(), fazenda: chaveAtual(), mm: a.dataset.mm || '', percentimetro: a.dataset.mm ? '' : a.dataset.pct, obs: 'pelo cartão Hoje' };
    const fi = fila(); fi.push({ op: 'lancar', id: d.id, d }); salvaFila(fi);
    toast(navigator.onLine === false ? '📴 Guardado no celular. Sobe quando a internet voltar.' : '✅ Lançado. Enviando para a planilha…');
    route({ manterRolagem: true }); enviarFila();
  }
  else if (act === 'cal-mes') { CAL_MES = a.dataset.mes; const c = $('.cal-card'); if (c && HIST) c.outerHTML = calendarioHist(HIST); }
  else if (act === 'pdf') {
    a.disabled = true; const antes = a.innerHTML; a.textContent = 'Gerando…';
    try {
      const r = await chamar('GET', { acao: 'pdf', fazenda: chaveAtual() });
      if (!r || !r.ok) throw new Error((r && r.erro) || 'A planilha não respondeu.');
      const bin = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0)), blob = new Blob([bin], { type: 'application/pdf' }), url = URL.createObjectURL(blob);
      const l = document.createElement('a'); l.href = url; l.download = r.nome; document.body.appendChild(l); l.click();
      setTimeout(() => { URL.revokeObjectURL(url); l.remove(); }, 2000);
      toast('📄 ' + r.nome + ' pronto. Também está na pasta RELATORIOS do Drive.');
    } catch (e) { toast(e.message, true); }
    a.disabled = false; a.innerHTML = antes;
  }
  else if (act === 'hist-cols') { colsHist = !colsHist; if (HIST) { $('#tab-hist').innerHTML = tabelaHist(HIST); $('#resumo-hist').innerHTML = resumoHist(HIST) + barrasHist(HIST) + calendarioHist(HIST); } }
  else if (act === 'irricontrol') {
    a.disabled = true; a.textContent = 'Importando…';
    try {
      const r = await chamar('POST', null, { __irricontrol: {} }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro');
      const im = r.importacao || {}; const ok = im.importados || []; const erros = im.erros || [];
      if (!im.arquivos) toast('A pasta IRRICONTROL do Drive não tem nenhum arquivo .xlsx.', true);
      else toast(ok.map((x) => x.pivo + ': ' + x.dias + ' dia(s), ' + br(x.mmLiquidos, 1) + ' mm' + (x.comManual && x.comManual.length ? ' (⚠ ' + x.comManual.length + ' dia(s) já tinham lançamento manual)' : '')).concat(erros.map((x) => '❌ ' + x.arquivo + ': ' + x.erro)).join(' · ') || 'Nada novo para importar.', erros.length > 0);
      DADOS.hash = ''; await puxar(true);
    } catch (e) { toast(e.message, true); }
    a.disabled = false; a.textContent = 'Importar agora';
  }
  else if (act === 'recalcular') {
    a.disabled = true; a.textContent = 'Recalculando…';
    try { const r = await chamar('POST', null, { __recalcular: {} }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro'); if (r.aviso) toast(r.aviso, true); else toast('Recalculado.'); await puxar(true); }
    catch (e) { toast(e.message, true); a.disabled = false; a.innerHTML = ico('refresh') + ' Recalcular'; }
  }
  else if (act === 'previsao') {
    a.disabled = true; a.textContent = 'Buscando…';
    try {
      // primeiro pelo celular (o Open-Meteo bloqueia os endereços do Google com 429); se não der, a planilha tenta
      const r1 = await previsaoPeloCelular(true);
      if (r1.ok) toast('Previsão atualizada pelo celular' + (r1.avisos ? ' com avisos: ' + r1.avisos : '.'), !!r1.avisos);
      else {
        if (!ehAdmin()) throw new Error('Não consegui buscar a previsão pelo celular: ' + r1.erro);
        const r = await chamar('POST', null, { __previsao: {} }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro');
        if (r.atualizou) toast('Previsão atualizada pela planilha' + (r.log && r.log.status !== 'ok' ? ' com avisos: ' + r.log.detalhe : '.'), r.log && r.log.status !== 'ok');
        else toast('A planilha não conseguiu buscar a previsão: ' + (r.log ? r.log.detalhe : 'sem detalhe no LOG'), true);
      }
      DADOS.hash = ''; await puxar(true);
    } catch (e) { toast(e.message, true); a.disabled = false; a.innerHTML = ico('refresh') + ' Atualizar'; }
  }
  else if (act === 'boletim-pdf') { const inp = $('#bol-arquivo'); if (inp) inp.click(); }
  else if (act === 'boletim-enviar') { const sel = $('#bol-cidade'); if (sel && sel.value) await enviarBoletim(sel.value); }
  else if (act === 'apagar') {
    const id = a.dataset.id;
    if (!confirm('Apagar este lançamento?')) return;
    if (a.dataset.pend === '1') { salvaFila(fila().filter((x) => x.id !== id)); route({ manterRolagem: true }); return; }
    const fi = fila(); fi.push({ op: 'apagar', id }); salvaFila(fi); route({ manterRolagem: true }); enviarFila();
  }
  else if (act === 'salvar-url') {
    const u = $('#s-url').value.trim();
    if (u && !/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(u)) { toast('O endereço deve começar com https://script.google.com/ e terminar em /exec.', true); return; }
    grava(SYNC_KEY, u || null); DADOS = null; grava(DADOS_KEY, null); toast(u ? 'Endereço salvo.' : 'Endereço apagado.');
    if (u) { await puxar(true); location.hash = sessToken() || (DADOS && DADOS.exigido === false) ? '#/hoje' : '#/login'; } else route();
  }
  else if (act === 'puxar') { await puxar(true); route(); }
  else if (act === 'enviar') { await enviarFila(); route(); }
  else if (act === 'descartar') { salvaFila(fila().filter((x) => !(x.id === a.dataset.id && x.op === a.dataset.op))); route(); }
  else if (act === 'sair') { grava(SESS_KEY, null); toast('Você saiu.'); location.hash = '#/login'; }
  else if (act === 'user-editar') {
    const u = (USUARIOS || []).find((x) => x.login === a.dataset.login); if (!u) return;
    $('#u-nome').value = u.nome; $('#u-login').value = u.login; $('#u-perfil').value = u.perfil; $('#u-ativo').value = u.ativo ? 'SIM' : 'NÃO'; $('#u-pin').value = ''; window.scrollTo(0, 0);
    if ($('#u-faz')) Array.from($('#u-faz').options).forEach((o) => { o.selected = (u.fazendas || []).some((c) => c === o.value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()); });
  }
  else if (act === 'user-excluir') {
    if (!confirm('Excluir o usuário ' + a.dataset.login + '?')) return;
    try { const r = await chamar('POST', null, { __usuario: { excluir: a.dataset.login } }); if (!r || !r.ok) throw new Error((r && r.erro) || 'erro'); USUARIOS = r.usuarios; route(); }
    catch (e) { toast(e.message, true); }
  }
});
document.addEventListener('change', (ev) => { if (ev.target.dataset.act === 'hist') carregarHist(); });

/* ================= início ================= */
// Link do menu da planilha (📱 Endereço para o app / QR Code): ?exec=<endereço /exec> já configura o app.
(function () {
  try {
    const p = new URLSearchParams(location.search), u = (p.get('exec') || '').trim();
    if (!u) return;
    history.replaceState(null, '', location.pathname + (location.hash || '#/login'));
    if (!/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(u)) { setTimeout(() => toast('O link não tem um endereço de planilha válido.', true), 300); return; }
    if (u !== syncUrl()) { grava(SYNC_KEY, u); DADOS = null; grava(DADOS_KEY, null); }
    setTimeout(() => toast('✅ App ligado à planilha. Entre com seu login e PIN.'), 300);
  } catch (e) {}
})();
$('#app-ver').textContent = 'v' + APP_VERSION;
$('#btn-update').addEventListener('click', async () => {
  // tira o worker e as cópias guardadas: a próxima carga vem inteira da rede
  try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map((r) => r.unregister())); } catch (e) {}
  try { const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); } catch (e) {}
  location.reload();
});
window.addEventListener('online', () => { enviarFila(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { enviarFila(); puxar(false); } });
setInterval(() => { if (document.visibilityState === 'visible') { if (fila().length) enviarFila(); else puxar(false); } }, 60000);
route();
if (syncUrl()) { enviarFila(); puxar(!DADOS); }
setStatus(syncUrl() ? '' : '');
