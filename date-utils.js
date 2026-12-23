// ════════════════════════════════════════════════════════════════════════════
// date-utils.js — funções puras de data/saldo compartilhadas entre index.html
// e tests.html. Extraídas do arquivo único de propósito: testar o código de
// verdade (sem build), em vez de duplicar cópias que podem divergir.
//
// Todas as funções aqui são puras: recebem parâmetros, devolvem valor, nunca
// tocam `state` nem o DOM. Isso que as torna seguras de extrair sem mexer no
// resto da arquitetura single-file do app.
// ════════════════════════════════════════════════════════════════════════════

// Parseia uma data "YYYY-MM-DD" em horário LOCAL. new Date("YYYY-MM-DD")
// interpreta a string como UTC meia-noite, o que em fusos negativos (Brasil)
// pode "voltar" um dia — usar sempre isto no lugar de new Date(string) pra
// datas vindas do banco (extrato.data, lancamentos, etc).
function parseData(dataStr) {
  if (!dataStr) return null;
  if (dataStr instanceof Date) return dataStr;
  const [ano, mes, dia] = String(dataStr).split('-').map(Number);
  if (!ano || !mes || !dia) return null;
  return new Date(ano, mes - 1, dia);
}

// Par simétrico de parseData(): formata um Date em "YYYY-MM-DD" usando os
// getters LOCAIS (getFullYear/getMonth/getDate), nunca toISOString(). Um
// Date com hora (ex: criado às 21h30 em GMT-3) via toISOString().split('T')[0]
// grava o dia seguinte, porque toISOString() converte pra UTC antes de
// cortar a hora fora. Usar sempre isto pra gravar `data` no banco.
function formatarData(d) {
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function ultimoDiaDoMes(ano, mes) {
  return new Date(ano, mes, 0).getDate();
}

// Data de vencimento de um cartão no mês informado, travando no último dia
// válido do mês (ex: vencimento configurado como dia 31 numa fatura de
// fevereiro cai no dia 28/29, não estoura pra março).
function calcularDataVencimento(ano, mes, diaVencimento) {
  const dia = Math.min(diaVencimento || 10, ultimoDiaDoMes(ano, mes));
  return new Date(ano, mes - 1, dia);
}

const _MES_MAP = {Mar:3,Abr:4,Mai:5,Jun:6,Jul:7,Ago:8,Set:9,Out:10,Nov:11,Dez:12,Jan:1,Fev:2};

function mesNomeToAnoMes(mesNome) {
  const [nome, ano] = mesNome.split('-');
  return [Number(ano), _MES_MAP[nome]];
}

// Retorna o índice (ano*12+mes) do mês de VENCIMENTO de uma compra no cartão.
// Regra: se dia <= fechamento → fatura fecha neste mês; senão → fecha no mês seguinte.
// Vencimento: se vencimento >= fechamento → mesmo mês do fechamento; senão → mês seguinte.
function getVencimentoIdx(dataStr, fechamento, vencimento) {
  const [ano, mes, dia] = dataStr.split('-').map(Number);
  const fec = fechamento || 1;
  const ven = vencimento  || 10;
  let fecMes = mes, fecAno = ano;
  if (dia > fec) { fecMes++; if (fecMes > 12) { fecMes = 1; fecAno++; } }
  let venMes = fecMes, venAno = fecAno;
  if (ven < fec)  { venMes++; if (venMes > 12) { venMes = 1; venAno++; } }
  return venAno * 12 + venMes;
}

// Vencimento (índice) da parcela N (0-based) de um lancamento parcelado/fixo via cartão
function getInstVencIdx(lan, offset, fec, ven) {
  const baseIdx = Number(lan.ano_ini) * 12 + Number(lan.mes_ini);
  const absIdx  = baseIdx + offset;
  const instMes = ((absIdx - 1) % 12) + 1;
  const instAno = (absIdx - instMes) / 12;
  const dia     = Math.min(Number(lan.dia_ini) || 1, new Date(instAno, instMes, 0).getDate());
  const dateStr = `${instAno}-${String(instMes).padStart(2,'0')}-${String(dia).padStart(2,'0')}`;
  return getVencimentoIdx(dateStr, fec, ven);
}

// Calcula saldo atual de uma conta com base em todos os dados históricos.
// Pura: recebe os arrays já carregados, não busca nada sozinha.
//
// conta.data_inicial ('YYYY-MM-DD' ou null/undefined): corte de marco zero.
// Quando presente, saldo_inicial já embute tudo que aconteceu até essa data
// — então nenhuma ocorrência (lançamento recorrente, linha de extrato,
// transferência) anterior a ela pode ser somada de novo, ou o saldo conta
// tudo duas vezes. O corte é aplicado na OCORRÊNCIA, não no registro: um
// lançamento fixo/parcelado/receita começado antes do corte continua válido
// e ativo — só os meses/parcelas anteriores ao corte é que não entram; os
// posteriores (inclusive futuros) continuam contando normal. Com
// data_inicial nulo (conta sem marco zero aplicado), o comportamento é
// idêntico ao de antes desse parâmetro existir — coberto em tests.html.
//
// `hoje` é parâmetro opcional só pra permitir teste determinístico de
// lançamentos recorrentes sem depender da data real do relógio; em
// produção o app nunca passa esse argumento (sempre usa o default).
//
// `realizados` (array opcional de {lancamento_id, ano, mes}, já filtrado
// pelo chamador só pros CONFIRMADOS): ocorrências de Fixo/Parcelado que a
// Pluggy reconheceu como pagas (ou que o usuário marcou manualmente como
// pagas) — ver Decisões no CLAUDE.md, "conciliar Fixo/Parcelado com
// realizado" e "Pendentes do mês (Mobills)".
//
// REGRA INVERTIDA a partir da segunda mudança (pedido explícito, referência
// Mobills): despesa PENDENTE do mês corrente conta em Saídas
// (`calcularResumo()`, que NÃO usa este parâmetro dessa forma — despesa é
// "gasto do mês", não "saída de caixa", as duas funções divergem de
// propósito por decisão, não por descuido), mas NÃO desconta do
// saldo/patrimônio aqui enquanto não tiver vínculo em `realizados` — o
// dinheiro ainda está na conta até o usuário confirmar ou marcar como paga.
//
// O corte é só no MÊS CORRENTE — meses PASSADOS continuam pelo cálculo em
// bloco de sempre (`valor * quantidade de meses`), assumindo que já
// aconteceram de verdade. Sem esse corte, todo o histórico "voltaria a
// dever" retroativamente só porque o mecanismo de vínculo é novo e nunca
// foi preenchido pra meses antigos. Com `realizados` vazio (nenhum vínculo
// em lugar nenhum), o mês corrente também nunca desconta — byte-idêntico
// ao comportamento de antes deste parâmetro existir só quando NADA está
// ativo no mês corrente; quando há Fixo/Parcelado ativo no mês corrente e
// nenhum vínculo, o saldo fica MAIOR que antes por construção (a mudança
// pedida), não mais um caso de regressão a testar como "idêntico".
function calcularSaldo(conta, lancamentos, extrato, transferencias, hoje = new Date(), realizados = []) {
  let saldo = Number(conta.saldo_inicial || 0);
  const nome = conta.nome;

  const anoHoje  = hoje.getFullYear();
  const mesHoje  = hoje.getMonth() + 1;
  const nowIdx   = anoHoje * 12 + mesHoje;

  const dataInicial = conta.data_inicial || null;
  const cutoffIdx = dataInicial
    ? (() => { const [ay, am] = String(dataInicial).split('-').map(Number); return ay * 12 + am; })()
    : -Infinity;

  // Corte no DIA, não só no mês: uma ocorrência do próprio mês do corte cujo dia
  // é anterior ao dia do corte já está embutida no saldo_inicial (a Pluggy
  // capturou o saldo depois dela) — contar de novo dobra. Ocorrência no dia do
  // corte conta (mesma regra do extrato: só `data < data_inicial` sai).
  const diaCorte = dataInicial ? Number(String(dataInicial).split('-')[2]) : 0;
  const antesDoCorte = (lan, idx) => {
    if (!dataInicial || idx !== cutoffIdx) return false;
    const m = ((idx - 1) % 12) + 1, a = (idx - m) / 12;
    return Math.min(Number(lan.dia_ini || 1), new Date(a, m, 0).getDate()) < diaCorte;
  };

  const realizadosSet = new Set((realizados || []).map(r => `${r.lancamento_id}|${r.ano}-${r.mes}`));

  for (const lan of lancamentos) {
    if (lan.conta_nome !== nome || !lan.ativo) continue;
    const mesIni   = Number(lan.mes_ini || 1);
    const anoIni   = Number(lan.ano_ini || anoHoje);
    const startIdx = anoIni * 12 + mesIni;
    if (startIdx > nowIdx) continue;
    const tipo  = (lan.tipo || '').toLowerCase().trim();
    const valor = Number(lan.valor || 0);

    if (tipo === 'receita única' || tipo === 'receita unica') {
      if (startIdx >= cutoffIdx && !antesDoCorte(lan, startIdx)) saldo += valor;
    } else if (tipo === 'receita') {
      const anoFim = lan.ano_fim ? Number(lan.ano_fim) : anoHoje;
      const mesFim = lan.mes_fim ? Number(lan.mes_fim) : mesHoje;
      const endIdx = Math.min(anoFim * 12 + mesFim, nowIdx);
      let efetivoInicio = Math.max(startIdx, cutoffIdx);
      if (antesDoCorte(lan, efetivoInicio)) efetivoInicio++;
      saldo += valor * Math.max(0, endIdx - efetivoInicio + 1);
    } else if (tipo === 'fixo' || tipo === 'variável' || tipo === 'variavel') {
      const anoFim = lan.ano_fim ? Number(lan.ano_fim) : anoHoje;
      const mesFim = lan.mes_fim ? Number(lan.mes_fim) : mesHoje;
      const endIdx = Math.min(anoFim * 12 + mesFim, nowIdx);
      let efetivoInicio = Math.max(startIdx, cutoffIdx);
      if (antesDoCorte(lan, efetivoInicio)) efetivoInicio++;
      // Duas regras diferentes por mês, nunca a mesma pra todos — por isso
      // é loop mês a mês, não mais fórmula em bloco:
      // (1) MÊS CORRENTE: regra invertida (estilo Mobills, pedido
      //     explícito) — despesa pendente NÃO desconta do saldo até ter
      //     vínculo em `realizados` (automático, casou com a Pluggy; ou
      //     manual, usuário marcou como paga). Sem vínculo, o dinheiro
      //     "ainda está na conta". Ver calcularResumo() (não muda — Saídas
      //     é gasto do mês, não saída de caixa; as duas funções divergem
      //     de propósito por decisão, ver Decisões no CLAUDE.md).
      // (2) MESES PASSADOS: continuam contando por padrão (assume que já
      //     aconteceu de verdade — sem isso o histórico inteiro "voltaria
      //     a dever" retroativamente), EXCETO quando têm vínculo
      //     CONFIRMADO — nesse caso a transação real já foi importada
      //     numa conta diferente da cadastrada e contada no loop de
      //     `extrato` abaixo; contar a fantasma de novo dobraria o débito
      //     (motivo original do mecanismo, "conciliar Fixo/Parcelado com
      //     realizado" — continua valendo pra qualquer mês, não só o
      //     corrente).
      for (let idx = efetivoInicio; idx <= endIdx; idx++) {
        const mAtual = ((idx - 1) % 12) + 1;
        const aAtual = (idx - mAtual) / 12;
        const temVinculo = realizadosSet.has(`${lan.id}|${aAtual}-${mAtual}`);
        if (idx === nowIdx) {
          if (temVinculo) saldo -= valor;
        } else if (!temVinculo) {
          saldo -= valor;
        }
      }
    } else if (tipo === 'parcelado') {
      const parcelas = Number(lan.parcelas || 1);
      const ultimaParcelaIdx = startIdx + parcelas - 1;
      let efetivoInicio = Math.max(startIdx, cutoffIdx);
      if (antesDoCorte(lan, efetivoInicio)) efetivoInicio++;
      const efetivoFim    = Math.min(ultimaParcelaIdx, nowIdx);
      // Mesma regra dupla do Fixo acima (mês corrente exige vínculo; meses
      // passados descontam por padrão, exceto vínculo confirmado).
      for (let idx = efetivoInicio; idx <= efetivoFim; idx++) {
        const mAtual = ((idx - 1) % 12) + 1;
        const aAtual = (idx - mAtual) / 12;
        const temVinculo = realizadosSet.has(`${lan.id}|${aAtual}-${mAtual}`);
        if (idx === nowIdx) {
          if (temVinculo) saldo -= valor;
        } else if (!temVinculo) {
          saldo -= valor;
        }
      }
    }
  }

  for (const tx of extrato) {
    if (tx.conta_nome !== nome) continue;
    if (dataInicial && tx.data < dataInicial) continue;
    saldo += tx.tipo === 'receita' ? Number(tx.valor || 0) : -Number(tx.valor || 0);
  }

  for (const tr of transferencias) {
    if (dataInicial && tr.data < dataInicial) continue;
    const v = Number(tr.valor || 0);
    if (tr.conta_dest   === nome) saldo += v;
    if (tr.conta_origem === nome) saldo -= v;
  }

  return saldo;
}

// ─── Lista de meses da navegação ────────────────────────────────────────────
// INÍCIO FIXO em Mar/2026: o índice 0 é Mar/2026 para sempre, então todo código
// que usa o índice do mês (state.currentMonth, chave de fatura, acumulado do
// patrimônio desde o índice 0...) continua apontando para o mesmo mês de
// antes. O FIM acompanha o relógio: mês de `hoje` + `mesesFuturos` — antes eram
// 12 literais (Mar/2026–Fev/2027) e o app parava de funcionar em 01/03/2027.
// Uma janela móvel foi descartada de propósito: faria o índice mudar de
// significado ao longo do tempo (ver Decisões no CLAUDE.md).
// Formato de texto igual ao dos literais antigos: MESES = "Mar/2026" (rótulo),
// MESES_NOMES = "Mar-2026" (chave; entra em extrato.parcela e no localStorage).
const _ABREV_MESES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
const _LISTA_MESES_INI_ANO = 2026;
const _LISTA_MESES_INI_MES = 3; // 1-based

function gerarListaMeses(hoje = new Date(), mesesFuturos = 12) {
  const iniIdx = _LISTA_MESES_INI_ANO * 12 + (_LISTA_MESES_INI_MES - 1);
  const fimIdx = hoje.getFullYear() * 12 + hoje.getMonth() + mesesFuturos;
  // Nunca menor que os 12 meses originais (relógio errado/antes de 2026).
  const total = Math.max(fimIdx - iniIdx + 1, 12);
  const MESES = [], MESES_NOMES = [];
  for (let k = 0; k < total; k++) {
    const idx = iniIdx + k;
    const ano = Math.floor(idx / 12);
    const ab = _ABREV_MESES[idx % 12];
    MESES.push(`${ab}/${ano}`);
    MESES_NOMES.push(`${ab}-${ano}`);
  }
  return { MESES, MESES_NOMES };
}

// ─── Saldo de caixinha ligada a uma reserva da Pluggy ──────────────────────
// Uma caixinha com `pluggy_reserva_id` mostra o valor da reserva (espelho
// `pluggy_reservas`, gravado pela sync) em vez do saldo calculado à mão. Sem
// reserva correspondente (sync nunca rodou, reserva sumiu, id errado) cai no
// saldo calculado — NUNCA zera em silêncio. Devolve { saldo, reserva }.
function resolverSaldoCaixinha(caixinha, saldoCalculado, reservas) {
  if (!caixinha || !caixinha.pluggy_reserva_id) return { saldo: saldoCalculado, reserva: null };
  const r = (reservas || []).find(x => x.identificacao === caixinha.pluggy_reserva_id);
  return r ? { saldo: Number(r.valor), reserva: r } : { saldo: saldoCalculado, reserva: null };
}

// ─── Agenda de lembretes ───────────────────────────────────────────────────
// Ocorrências de lembretes (tabela `agenda_lembretes`) em um ano/mês.
// fixa = todo mês de (mes_ini,ano_ini) até (mes_fim,ano_fim) se houver;
// parcelada = `parcelas` meses seguidos; avulsa = só no mês de início.
// `dia` em mês curto vira o último dia. Devolve [{ lembrete, dia, parcela, total }]
// ordenado por dia. Só lembrete visual: não toca saldo nem relatório.
function ocorrenciasAgenda(lembretes, ano, mes) {
  const idx = ano * 12 + mes;
  const ultimoDia = new Date(ano, mes, 0).getDate();
  const out = [];
  for (const l of (lembretes || [])) {
    if (!l || l.ativo === false) continue;
    const ini = Number(l.ano_ini) * 12 + Number(l.mes_ini);
    if (idx < ini) continue;
    let parcela = null, total = null;
    if (l.tipo === 'avulsa') {
      if (idx !== ini) continue;
    } else if (l.tipo === 'parcelada') {
      total = Number(l.parcelas || 1);
      if (idx - ini >= total) continue;
      parcela = idx - ini + 1;
    } else { // fixa
      if (l.ano_fim && l.mes_fim && idx > Number(l.ano_fim) * 12 + Number(l.mes_fim)) continue;
    }
    out.push({ lembrete: l, dia: Math.min(Number(l.dia) || 1, ultimoDia), parcela, total });
  }
  return out.sort((a, b) => a.dia - b.dia || String(a.lembrete.descricao).localeCompare(String(b.lembrete.descricao)));
}

// Competência (índice ano*12+mês do vencimento) de uma compra de CARTÃO em `extrato`.
// Se a linha já tem `fatura_venc` (vencimento real da fatura, vindo da Pluggy via billId), vale ele;
// senão estima pelo fechamento cadastrado (getVencimentoIdx). Fonte única: os fechamentos reais variam
// de mês a mês (XP: 17, 18, 19...), então o dia fixo erra compras na fronteira.
function competenciaCompraCartao(tx, fechamento, vencimento) {
  if (tx && tx.fatura_venc) {
    const [a, m] = String(tx.fatura_venc).slice(0, 10).split('-').map(Number);
    if (a && m) return a * 12 + m;
  }
  return getVencimentoIdx(String(tx.data).slice(0, 10), fechamento, vencimento);
}
