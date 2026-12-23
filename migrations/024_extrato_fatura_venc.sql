-- Competência de compra de cartão pela FATURA REAL (Pluggy), não pelo dia de fechamento cadastrado.
-- extrato.fatura_venc = vencimento (due_date) da fatura a que a compra pertence, preenchido quando a
-- Pluggy informa o billId. Nulo = ainda sem fatura (usa o fechamento cadastrado como estimativa).
-- Aditiva e nullable; o app funciona sem ela (usa só o fechamento).
alter table extrato add column if not exists fatura_venc date;

-- Preenchimento do histórico (idempotente).
update extrato e set fatura_venc = f.due_date
from pluggy_transacoes t
join pluggy_faturas f on f.bill_id = t.metadata->'creditCardMetadata'->>'billId'
where t.transacao_id = e.id and t.transacao_fonte = 'extrato'
  and e.origem = 'cartao' and e.fatura_venc is null;
