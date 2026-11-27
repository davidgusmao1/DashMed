-- DashMed — coluna "Chamar futuro" no CRM de resgate (David, 27/11/26: "Entre
-- a coluna em conversa e agendado, colocar uma coluna extra chamada chamar
-- futuro, que é o paciente basicamente diz que ele quer fazer, mas quer fazer
-- no futuro").
--
-- - etapa nova da terapia: chamar_futuro (entre em_conversa e agendado). O dia
--   de chamar é o retornar_em que já existe ("ligar de novo em"); o cartão
--   dessa coluna tem o campo da data e o botão que abre o Google Agenda de
--   quem está logado com o lembrete preenchido (feito na tela, sem tabela nova);
-- - resultado novo de ligação: quer_futuro ("Quer fazer mais para frente"),
--   que leva o cartão para essa coluna.
-- Só alarga as duas listas: nenhum dado existente muda.

alter table terapias drop constraint terapias_situacao_check;
alter table terapias add constraint terapias_situacao_check
  check (situacao in ('a_chamar', 'tentativa', 'em_conversa', 'chamar_futuro', 'agendado', 'realizado', 'nao_renovar'));

alter table contatos drop constraint contatos_resultado_check;
alter table contatos add constraint contatos_resultado_check
  check (resultado in (
    'nao_atendeu', 'caixa_postal', 'numero_invalido', 'falou', 'pediu_retorno', 'quer_futuro', 'agendou', 'ja_realizou', 'nao_quer'));
