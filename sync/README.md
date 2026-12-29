# Planilha e ponte com o app (Apps Script)

Tudo roda no Google, sem servidor nem PC ligado: a planilha guarda os dados e o Apps Script coleta a estação, calcula e manda o relatório.

## Instalar (uma vez, ~10 min)

1. No Google Drive da conta que vai ser dona do sistema, crie uma pasta (ex.: `05_MANEJO_IRRIGACAO_APP`) e, dentro dela, uma planilha em branco (ex.: `MANEJO_IRRIGACAO`).
2. Na planilha: **Extensões → Apps Script**.
3. No editor:
   - Apague o conteúdo do `Código.gs` que vem pronto e cole o conteúdo de [`Code.gs`](Code.gs).
   - Clique em **+ → Script**, chame de `Motor` e cole o conteúdo de [`Motor.gs`](Motor.gs).
   - Em **Configurações do projeto** (engrenagem), marque "Mostrar o arquivo de manifesto appsscript.json" e cole o conteúdo de [`appsscript.json`](appsscript.json) no arquivo que aparecer.
   - Salve (ícone de disquete).
4. Volte para a planilha e recarregue a página. Vai aparecer o menu **💧 Manejo**.
5. **💧 Manejo → 1. Instalar / atualizar**. O Google vai pedir autorização (planilha, Drive, e-mail, acesso à internet para a Ecowitt). Aceite. Isso cria as abas, as pastas `BACKUP` e `RELATORIOS` ao lado da planilha e os gatilhos.
6. **💧 Manejo → 2. Configurar chaves Ecowitt**: cole as chaves **novas** (as antigas ficaram expostas na planilha MASTER). Elas ficam guardadas nas propriedades do script, não aparecem na planilha nem nos backups.
7. Revise as abas:
   - **FAZENDAS**: uma linha por fazenda (criada no Instalar a partir da antiga ESTACAO). Em cada linha: nome, **MAC da
     estação Ecowitt** (vazio = fazenda sem estação: o clima do ciclo vem do Open-Meteo), latitude, **longitude**,
     altitude, altura do anemômetro, fuso (Mato Grosso = `America/Cuiaba`), **e-mails do relatório**, o **código IBGE
     do município** (Formoso-MG = 3126208) para a previsão do INMET, chuva mínima e horário de ponta. Para uma segunda
     fazenda (ex.: Novo Pago) basta acrescentar a linha; cada fazenda tem a sua coleta, previsão, PAINEL e relatório.
   - **RESERVATORIOS** (também pelo app, em Pivôs → Fontes de água → **+ Novo piscinão**): um piscinão por linha — fazenda, nome, **volume útil (m³)**, **bomba de reposição (m³/h)**,
     **horas de bomba por dia** e **reserva mínima (m³)**. Na PIVOS, a coluna **Fonte de água** liga o pivô ao
     piscinão (vazio = abastecimento direto do rio/poço). O operador lança o **nível (%)** pelo app (Lançar → Nível
     do piscinão; aba `NIVEL RESERVATORIO`), de preferência no fim do dia. A planilha estima o volume de hoje
     (nível lançado + bomba × dias − o que os pivôs ligados puxaram, lâmina ÷ eficiência × área), o consumo diário
     dos pivôs (ETc), se o que tem cobre a irrigação de hoje e **pra quantos dias de irrigação dá** com a reposição.
     Vai no relatório, no PAINEL e num cartão na tela Hoje.
   - **PIVOS** tem as colunas **Fazenda** e **Tipo (pivô/talhão)**. Um *talhão* é área sem pivô: não entra no balanço
     hídrico, só ganha o **relatório do ciclo da cultura** (graus-dia, fotoperíodo, horas de sol, chuva, ET₀, extremos).
   - **PIVOS**: uma linha por pivô. A linha do Pivô 2 é **exemplo** — troque pelos dados reais (plantio, solo, equipamento).
     Na coluna **Cultura** vale `soja`, `soja precoce`, `milho`, `sorgo`, `feijao`, `feijao pd`, `trigo` ou `algodao` (ver `docs/CULTURAS.md`).
     A coluna **Ciclo (dias, vazio = padrão)** é opcional: preenchida, estica/encurta a curva de Kc para a cultivar plantada.
   - Ainda na FAZENDAS: **Chuva mínima que conta** (padrão 2 mm — chuva menor fica na folha) e o **horário de ponta**
     da energia (padrão 18–21 h), usado no custo e na hora sugerida de ligar o pivô.
   - Equipamento: o jeito simples é **Raio + Vazão + Tempo da volta a 100% (h)**. A coluna **Velocidade última torre**
     substitui o tempo, e **Lâmina bruta a 100% (mm, da placa — opcional)** substitui a vazão; preenchidos, os dados
     da placa valem sobre os calculados.
   - Colunas opcionais da PIVOS **Textura do solo** e **Densidade do solo (g/cm³)**: só documentação do cadastro
     (o balanço usa CC e PMP em % de volume; o app ajuda a converter o laudo).
   - Colunas opcionais da PIVOS: **Tarifa na ponta** (R$/kWh; preenchida, o app mostra "ligar às 21:00" e o custo nas
     duas tarifas) e **Graus-dia do ciclo** da cultivar (preenchido, o estádio anda pela soma térmica, não por dias).
   - **LEITURAS** ganhou a coluna **Extras (JSON)**: tudo o mais que a estação manda em cada coleta (UV, rajada, direção,
     pressão, orvalho, sensores de solo, raios…), já em unidades SI. Coluna opcional da PIVOS **Sensor de solo da
     estação (canal 1-8)** liga um sensor WH51 ao pivô: aparece no cartão (só informativo, não entra no balanço).
   - O **relatório das 18h** vai por e-mail em texto (cabe no WhatsApp) e em HTML (cores do semáforo, tabelinha por
     pivô): resumo do dia (pivôs em cada estado, água em m³, energia e custo), clima da janela (com aviso vermelho
     **Estação parada** quando a última leitura gravada é de mais de 3 h antes das 18h), previsão, e por pivô
     déficit × AFD × lâmina mínima, ajuste do pivô, hora de ligar, próxima irrigação (sem chuva e, quando a chuva prevista com chance ≥ 50 % muda o dia, "com a chuva de dd/mm, aguenta até dd/mm"), última irrigação/medição,
     o déficit dos últimos 7 dias e, por pivô ou talhão, o ciclo da cultura (graus-dia acumulados e % do ciclo,
     fotoperíodo e horas de sol, chuva e ET₀ do ciclo, dias quentes/frios). Com mais de uma fazenda, sai um
     relatório por fazenda para os e-mails dela. O mesmo relatório vai em **PDF** anexo ao e-mail e fica em `RELATORIOS/AAAA-MM-DD.pdf`
     (também pelo menu **📄 Relatório de hoje em PDF** e pelo botão PDF do app).
   - **PREVISAO** é preenchida sozinha a cada 3 h (gatilho `atualizarPrevisao`) ou pelo menu **🌧 Atualizar previsão do tempo**:
     Open-Meteo (pela latitude/longitude) com **9 modelos** — melhor ajuste, ECMWF (Europa), GFS (EUA), ICON
     (Alemanha), GEM (Canadá), Météo-France, UKMO (Reino Unido), JMA (Japão) e ECMWF AIFS (IA) — mais o texto
     do INMET (pelo município) e, quando o app manda, o **ensemble do ECMWF** (51 rodadas): a chance de chuva
     passa a ser contada nas rodadas (≥ 1 mm) e a aba ganha p10/p50/p90 e a chance do modelo. **Placar dos modelos:** cada rodada grava
     na aba **PREVISAO MODELOS** o que cada modelo previu (1 a 7 dias à frente, 37 dias guardados) e compara com
     a aba CLIMA da fazenda (`Motor.calcularPesos`: erro médio de chuva e de temperatura, ponderado pela idade com
     meia-vida de 7 dias, janela de 30 dias); a aba **PESOS MODELOS** mostra o placar e, com 5 dias medidos, a
     previsão gravada passa a ser o consenso ponderado (`Motor.aplicarPesos`). **Estação INMET do município:** coluna
     "Estação INMET (código, ex.: A036)" na aba FAZENDAS; o menu **🌧 Estações INMET próximas** lista as 5
     estações automáticas mais perto de cada fazenda (apitempo.inmet.gov.br) e **🌧 Baixar medições do INMET**
     grava chuva, Tmax e Tmin por dia local na aba **CLIMA INMET** (40 dias; a rodada da previsão baixa sozinha uma
     vez por dia). **A chuva do balanço é sempre a da estação**: num dia em que ela não mediu (menos de 100
     leituras) a chuva entra como 0 mm e o balanço só avisa o que o INMET (dia com 20 h ou mais medidas) ou o
     Open‑Meteo registraram, para a dona conferir e lançar uma medição de umidade se choveu. No placar, a estação da fazenda manda e o INMET preenche os dias em que ela falhou; o app mostra
     a tabela "Chuva confirmada pelo INMET" (fazenda × INMET, últimos 7 dias). **Sinais da estação** (saber local:
     vento de oeste e pressão caindo avisam chuva; vento do norte, NNW a NNE, avisa seca): a cada rodada, `atualizarSinais_` resume por dia as leituras
     ao vivo (direção do vento e pressão ficam no JSON de extras) na aba **SINAIS ESTACAO** — % do dia com vento de
     SW a NW, % com vento do norte, setor predominante, pressão média, variação em 24 h e, quando os dois dias já fecharam, a chuva dos
     2 dias seguintes (aba CLIMA; 120 dias para trás na primeira vez). `Motor.aprenderSinais` mede quanto cada
     sinal muda a chance de chover nos 2 dias seguintes (razão de verossimilhança suavizada; sem histórico vale um
     palpite ×1,5 oeste, ×1,3 pressão e ×0,7 norte, que perde peso até 40 dias) e `Motor.aplicarSinais` corrige a chance de
     amanhã e depois de amanhã (a dos modelos fica em `sinalEstacao.probModelosPct` e na coluna "Probabilidade
     modelos (%)" do PREVISAO HISTORICO). Limiares na CONFIG APP: **SINAL VENTO OESTE %** (40), **SINAL VENTO NORTE %** (40) e **SINAL QUEDA
     PRESSAO HPA** (2). Menu **🌧 Sinais da estação** mostra o resumo. O app manda também a
     **previsão sazonal do NCEP CFSv2** (61 dias, média de 4 rodadas): a aba **PREVISAO 60 DIAS** junta os dias
     dos modelos com o sazonal; sem sazonal na rodada, fica o da rodada anterior. Com um **boletim da Rural Clima**
     importado pelo app (`__boletim`, aba **BOLETIM**, um por fazenda), o RC-Model entra como mais um modelo nos
     14 dias e cobre do 15º ao 45º dia no lugar do sazonal ("boletim (Rural Clima)"); o relatório das 18h avisa
     veranico (7 dias ou mais sem chuva) e boletim velho. Por dia: chuva, chance,
     tempo, faixa mín–máx entre os modelos e quantos veem chuva, Tmin/Tmax, UR, vento, rajada, ET₀, radiação,
     sol e UV, até 14 dias. Se o pedido com modelos falhar, repete só com o melhor ajuste (anota no LOG). A
     previsão só avisa — não entra no balanço. Cada rodada também grava em **PREVISAO HISTORICO** o que
     disse sobre cada dia previsto (uma linha por fazenda × dia da rodada × dia previsto, 45 dias guardados);
     dessa aba sai a **tendência** de cada dia (89% → 60% → 50%: caindo) e o índice de confiança que o app e
     o relatório das 18h mostram. As horas previstas (48 h, pulverização) vêm marcadas com luz = sim/não
     (primeira à última luz do dia, calculadas pela latitude/longitude) e a previsão traz o nascer/pôr dos
     próximos 4 dias: a aplicação aérea só entra nas janelas com luz. Quando o Open-Meteo responde "muitos pedidos" (429) ou
     está fora do ar (5xx), a planilha espera e tenta até 3 vezes; se mesmo assim as 48 h falharem, ficam as
     da rodada anterior (o LOG avisa "mantive as horas da rodada …"); a previsão diária boa anterior também fica quando o
     Open-Meteo falha (só o texto do INMET se renova). Como o Open-Meteo bloqueia os endereços do Google com
     frequência, o **app busca o Open-Meteo no celular** e manda as respostas (`__previsaoDados`): a planilha
     só lê o INMET e grava. A URL que o app usa vai em `estacoes[].previsaoUrls`. **Desempenho:** dentro de um mesmo pedido, FAZENDAS, CONFIG APP, o CACHE e as últimas LEITURAS são
     lidas uma vez só (memória por pedido, `MEMO_`, zerada no início de cada doGet/doPost); o `hash` não varre
     a aba LEITURAS; e o app recebe a previsão enxuta (`previsaoParaApp_`: dias de ontem em diante, 10 dias de
     modelos, 8 rodadas de tendência, 50 horas a partir de agora, sem os 60 dias). O cache (aba CACHE, JSON do resumo e das
     previsões) é gravado em pedaços de 40.000 caracteres, coluna a coluna, porque uma célula do Sheets não
     aceita mais de 50.000.
   - `doGet?acao=fis&pivo=&indice=&fim=`: a planilha pede ao Sentinel Hub (FIS) as estatísticas do índice dentro do
     polígono do pivô (10 m, 90 dias, até 60 % de nuvem) quando o celular não consegue chamar o Copernicus direto;
     é o que alimenta o "Pivô em foco" do mapa.
   - **CONFIG APP → COPERNICUS INSTANCE ID** (opcional): liga o NDVI Sentinel-2 (10 m) no mapa do app. Crie uma
     conta gratuita em dataspace.copernicus.eu, abra o **Sentinel Hub Dashboard → Configuration Utility → New
     configuration** (pode partir de um template com Sentinel-2 L2A), garanta uma camada com o ID **NDVI** e copie o
     **Instance ID** para a célula. Vazio = só o NDVI MODIS da NASA (250 m, sem cadastro). O Instance ID não é senha,
     mas gasta a cota mensal da sua conta: não publique.
   - **Aviso no celular pelo próprio app** (Web Push): nada a configurar na planilha. A chave VAPID é criada sozinha
     nas propriedades do script (`VAPID_PRIVADA`); a aba oculta **PUSH** guarda os aparelhos inscritos (endpoint, login,
     último envio, falhas). Às 18h, junto com o relatório, a planilha manda um push por aparelho; endpoint morto (404/410)
     é apagado. O LOG registra "push · enviado · N aparelho(s)".
   - **Alerta no celular pelo Telegram** (opcional, alternativa): no Telegram, fale com o **@BotFather**, mande `/newbot`, dê um nome
     e um usuário (termina em `bot`) e copie o **token**. Na planilha: **💧 Manejo → 📲 Telegram: configurar bot** e cole o
     token (fica nas propriedades do script, não na planilha). Abra o bot no Telegram e mande "oi" (ou coloque o bot num
     grupo da fazenda e mande uma mensagem lá). **📲 Telegram: descobrir chat ID** lista os chats; cole o ID na coluna
     **Telegram (chat ID)** da linha da fazenda na aba FAZENDAS (vários IDs separados por vírgula; grupo tem ID negativo).
     **📲 Telegram: enviar teste** confirma. Todo dia, junto com o relatório das 18h, chega um alerta curto: pivôs a
     irrigar com percentímetro, volta e hora de ligar, pivôs em estresse, piscinão no vermelho e o link do app.
8. Teste: **Coletar leitura agora** (mostra a leitura na tela e grava em LEITURAS; se der erro, mostra o motivo — use **Testar conexão Ecowitt** para ver o que a estação responde) e **Calcular agora (sem enviar)** (veja o PAINEL).
9. Para trazer o histórico: **Recuperar buracos (período)** a partir de 08/02/2026, e/ou **Importar METEO de outra planilha** com o link da `MANEJO_IRRIGACAO_MASTER`.

## Ligar o app do celular (GitHub Pages)

O app fica em `https://favbalanca-ai.github.io/MONITORAMENTO-DE-IRRIGA-O/` (ver `app/README.md`) e conversa com
esta planilha pelo Apps Script, igual ao Planejamento.

1. No editor do Apps Script: **Implantar → Nova implantação** → engrenagem → **App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa** (quem protege é o login com PIN)
   - **Implantar** e autorize. Copie o endereço que termina em **/exec** (também aparece em **💧 Manejo → 📱 Endereço para o app**).
   - **Nunca** coloque esse endereço no GitHub.
2. **💧 Manejo → 👤 Criar administrador do app**: nome, login e PIN (4 a 6 números).
3. No celular, abra o app, toque em **⚙️ Ajustes**, cole o endereço /exec, **Salvar** e entre com o login e PIN.
4. Para virar ícone: Chrome → menu ⋮ → **Adicionar à tela inicial** · iPhone (Safari) → Compartilhar → **Adicionar à Tela de Início**.
5. Outras pessoas: o administrador cria em **Ajustes → 👥 Usuários** (Operador vê e lança; Administrador também edita pivôs e usuários).
   Com mais de uma fazenda, marque no usuário **quais fazendas ele vê** (coluna FAZENDAS da aba `USUÁRIOS APP`; vazio = todas).

Toda vez que o `Code.gs` ou o `Motor.gs` mudar: cole os arquivos e vá em **Implantar → Gerenciar implantações → lápis →
Versão: Nova versão → Implantar**. O endereço /exec continua o mesmo.

### Como a ponte funciona (técnico)

- `doGet ?acao=dados` devolve resumo do dia, cadastro, últimos lançamentos e um `hash`; `?acao=hash` só o hash (o app
  baixa tudo apenas quando ele muda); `?acao=historico&pivo=&dias=`; `?acao=usuarios` (admin). Sessão em `&s=`.
- `doPost` (corpo JSON em `text/plain`, um tipo por pedido, sessão em `s`): `__login {login, pin}`,
  `__lancamento {id, tipo: irrigacao|umidade, pivo, data, …}` (mesmo id = regrava, não duplica), `__apagar {id}`,
  `__recalcular`, `__pivo {dados, original}` (admin), `__usuario {salvar|excluir}` (admin), `__trocarPin {atual, novo}`.
  Toda gravação usa trava (`LockService`); planilha ocupada responde `{ocupado:true}` e o app tenta de novo.
- Abas criadas sozinhas: **USUÁRIOS APP** (NOME · LOGIN · PERFIL · PIN NOVO · PIN · ATIVO · VERSÃO · ÚLTIMO ACESSO) e
  **CONFIG APP** (`EXIGIR LOGIN` = SIM). Um PIN digitado em PIN NOVO vira hash no primeiro login e some da planilha.
  Trocar PIN, desativar ou mudar perfil derruba as sessões antigas daquela pessoa. 5 PINs errados bloqueiam por 10 min.
- IRRIGACOES e UMIDADE ganham as colunas **Por** (quem lançou) e **ID**. Lançamentos digitados à mão na planilha ganham ID
  na próxima leitura do app.

## O que roda sozinho

| Quando | O quê |
|---|---|
| a cada 10 min | lê a estação (aba LEITURAS) |
| de hora em hora | busca no histórico da Ecowitt o que faltou nas últimas 48 h |
| de hora em hora | importa os Excel novos da pasta **IRRICONTROL** do Drive (irrigações dos pivôs, ver abaixo) |
| ~18:05–18:35 | tapa buracos do dia, calcula todos os pivôs ativos, atualiza PAINEL/BALANCO/CLIMA, salva o relatório em `RELATORIOS/AAAA-MM-DD.txt` e manda o e-mail |
| 4h | cópia da planilha em `BACKUP` (guarda as 30 mais novas) |

Se o relatório falhar, chega um e-mail "⚠️ Manejo: relatório não saiu" com o motivo. Tudo fica registrado na aba **LOG**.

## No dia a dia

- **IRRIGACOES**: data, pivô, lâmina líquida aplicada (mm).
- **UMIDADE**: data, pivô, umidade na raiz (%), camada profunda (%), tensão (kPa), fonte. A medição substitui o déficit calculado daquele dia. A diferença entre a conta e a medição (+ = solo mais úmido) vai na coluna Alertas do BALANCO quando passa de 5 mm e segue para o app em `resumo.pivos[].ultimaMedicao.diferencaMm`, que sugere lançar a irrigação que faltou.
- Lançou algo atrasado? **Enviar relatório agora** recalcula tudo e reenvia.
- **Irrigações pela Irricontrol** (pivôs com controlador Irricontrol): na plataforma, abra o pivô → Resumo de Operações →
  **EXCEL** e salve o arquivo na pasta **IRRICONTROL** do Drive (qualquer lugar do Drive da conta dona da planilha; se não
  existir, a instalação cria uma ao lado da planilha; havendo mais de uma, vale a que tem `.xlsx`). Pasta em **outra conta**
  ou com outro nome: compartilhe-a com a conta dona da planilha e cole o link em `CONFIG APP → PASTA IRRICONTROL`. De hora em hora o script lê os arquivos novos ou alterados (aba "Consumo Irrigado") e grava
  uma linha por pivô e dia em IRRIGACOES, com `Por = Irricontrol` e id `irc-<pivô>-<AAAAMMDD>` — reimportar o mesmo
  arquivo regrava a mesma linha, nunca duplica. Conta:
  - a lâmina da Irricontrol vale só no pedaço do círculo percorrido; a lâmina do dia é `lâmina × graus percorridos ÷ 360`
    (ou ÷ ângulo do pivô, se setorial), somando as voltas; líquida = bruta × eficiência do cadastro;
  - a volta entra no dia em que termina; terminou depois das 18h, entra no dia seguinte (janela do balanço);
  - o relatório não diz o sentido do giro: se "para a frente" daria uma velocidade impossível (acima de 360° ÷ tempo da
    volta a 100% com 25% de folga, ou 60°/h sem cadastro), o pivô andou de ré e vale o ângulo de ré; se nem de ré cabe,
    a linha é um ajuste e é descartada.
  - O nome do pivô vem da aba "Infos" do arquivo e casa com a aba PIVOS ignorando acento, maiúsculas e a palavra
    "pivô" ("Pivô 120" = "PIVO 120" = "P120"). Pivô desconhecido ou arquivo que não é o Resumo vai para o LOG como erro.
  - Dias que já tinham lançamento manual do mesmo pivô são avisados no LOG (e no app), mas nada é apagado: decida
    você qual fica. Menu **💧 Manejo → ⬇ Importar irrigações da Irricontrol** e o botão no app importam tudo de novo
    na hora (`doPost {__irricontrol}`, só administrador).

## Atualizar o cálculo

`Motor.gs` é gerado a partir do código testado em `src/` (`npm run gerar:apps-script`). Não edite à mão: mude o TypeScript, rode `npm run check` e cole o `Motor.gs` novo no editor.
