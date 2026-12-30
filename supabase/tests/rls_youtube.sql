-- Teste da RLS e das funções do YouTube Seller (0009_youtube_seller.sql).
-- Cria um cliente de teste com dados, confere o que cada papel enxerga e
-- consegue fazer, e DESFAZ TUDO no fim (rollback). Rodar:
--   npx supabase db query --remote --yes -f supabase/tests/rls_youtube.sql
-- Troque :plataforma pelo id de um usuário da equipe da plataforma.
begin;

create temp table resultado (teste text, ok boolean, detalhe text) on commit drop;
grant all on resultado to authenticated, anon;

insert into clientes (id, nome) values ('00000000-0000-4000-8000-0000000000c2', 'Cliente de teste YouTube');
insert into seller_config (cliente_id, telemedicina) values ('00000000-0000-4000-8000-0000000000c2', 'WhatsApp (51) 99999-1234');
insert into yt_varreduras (cliente_id, canal_id) values ('00000000-0000-4000-8000-0000000000c2', 'UCteste');
insert into integracoes (cliente_id, provedor, final, parametros) values ('00000000-0000-4000-8000-0000000000c2', 'youtube', 'este', '{"canal_id":"UCteste"}');
insert into oauth_estados (cliente_id, usuario_id, provedor, retorno)
  select '00000000-0000-4000-8000-0000000000c2', id, 'youtube', 'https://dashmed-app.vercel.app/configuracoes' from usuarios where plataforma limit 1;

-- garantir_lead (como o robô): a mesma pessoa vira o mesmo lead
create temp table ids (nome text, id uuid) on commit drop;
grant all on ids to authenticated;
insert into ids select 'a', garantir_lead('00000000-0000-4000-8000-0000000000c2', 'UCpessoa', 'Maria', null, 50, array['Prótese de quadril']);
insert into ids select 'b', garantir_lead('00000000-0000-4000-8000-0000000000c2', 'UCpessoa', 'Maria S.', null, 80, array['Ácido hialurônico']);
insert into ids select 'c', garantir_lead('00000000-0000-4000-8000-0000000000c2', 'UCoutra', 'João', null, 30, '{}');
insert into resultado select 'mesma pessoa = mesmo lead', (select id from ids where nome = 'a') = (select id from ids where nome = 'b'), '';
insert into resultado select 'pessoas diferentes = leads diferentes', (select id from ids where nome = 'a') <> (select id from ids where nome = 'c'), '';
insert into resultado select 'lead guarda a maior probabilidade e soma procedimentos',
  probabilidade = 80 and procedimentos @> array['Prótese de quadril', 'Ácido hialurônico'], probabilidade::text || ' ' || procedimentos::text
  from leads where id = (select id from ids where nome = 'a');
insert into resultado select 'códigos diferentes por lead', count(distinct codigo) = 2, string_agg(codigo, ',') from leads where cliente_id = '00000000-0000-4000-8000-0000000000c2';

insert into yt_comentarios (id, cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, autor_canal_id, texto, publicado_em, triagem, probabilidade, resposta, rascunho, lead_id,
                            consulta_pct, cirurgia_pct, socio_pct, socio_motivo, pct_em)
  select '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th1', 'cm1', 'v1', 'Maria', 'UCpessoa',
         'Doutor, quanto custa a prótese?', now(), 'feita', 80, 'rascunho', 'Oi, Maria!', id,
         85, 70, 60, 'escrita formal; tem convênio', now() from ids where nome = 'a';
insert into lead_eventos (cliente_id, lead_id, tipo, texto) select '00000000-0000-4000-8000-0000000000c2', id, 'comentario', 'comentou' from ids where nome = 'a';

-- uma resposta publicada que o médico editou (aprender com as edições, 0012)
insert into yt_comentarios (cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, texto, publicado_em, triagem, resposta, sugestao_ia, rascunho, publicada_em)
  values ('00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th2', 'cm2', 'v1', 'João', 'Atende convênio?', now(), 'feita', 'publicada',
          'Olá! Agende pelo WhatsApp.', 'Olá, João! Atendo particular. Agende pelo WhatsApp com a secretária.', now());
insert into resultado select 'edição de verdade é reconhecida', editou_de_verdade('Olá! Agende.', 'Olá, João! Agende com a secretária.') and not editou_de_verdade('Olá!  Agende.', 'olá! agende.'), '';

insert into seller_treinos (id, cliente_id, texto) values ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000c2', 'Comece agradecendo a pergunta.');

-- pautas de conteúdo (0015): duas pautas do cliente de teste
insert into yt_pautas (id, cliente_id, titulo, porque, comentarios, exemplos) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c2', 'Quando posso dirigir depois da prótese?', 'Muitos perguntam.', 3,
   '[{"id":"00000000-0000-4000-8000-0000000000e1","texto":"Doutor, quando volto a dirigir?"}]'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000c2', 'Ácido hialurônico dura quanto tempo?', '', 2, '[]');

-- catálogo de vídeos do canal (0017)
insert into yt_videos (cliente_id, video_id, titulo) values ('00000000-0000-4000-8000-0000000000c2', 'v1', 'Prótese de quadril: quando posso dirigir?');
do $$ begin
  insert into yt_videos (cliente_id, video_id, titulo) values ('00000000-0000-4000-8000-0000000000c2', 'v1', 'repetido');
  insert into resultado values ('vídeo repetido é recusado', false, 'entrou');
exception when unique_violation then insert into resultado values ('vídeo repetido é recusado', true, '');
end $$;

-- busca por frase (0020): comentários com datas, palavras e procedimentos conhecidos
insert into yt_comentarios (id, cliente_id, canal_id, thread_id, comentario_id, video_id, video_titulo, autor_nome, texto, resumo, publicado_em,
                            triagem, probabilidade, categoria, procedimentos, consulta_pct, cirurgia_pct, socio_pct, pct_em) values
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'bs1', 'bc1', 'v9', 'Tudo sobre Artrose | Quarta do Quadril #224',
   'Ana', 'Doutor, minha prótese dói muito à noite', null, '2026-11-11 12:00-03', 'feita', 60, 'sintoma', '{}', 50, 20, 40, now()),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'bs2', 'bc2', 'v9', 'Tudo sobre Artrose | Quarta do Quadril #224',
   'Bia', 'Adorei o vídeo, doutor!', null, '2026-11-11 23:30-03', 'feita', 5, 'elogio', '{}', 5, 0, null, now()),
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'bs3', 'bc3', 'v1', 'Prótese de quadril: quando posso dirigir?',
   'Caio', 'Tenho dores no quadril e faço infiltração', null, '2026-11-03 09:00-03', 'feita', 55, 'tratamento', '{"Ácido hialurônico"}', 60, 30, 50, now()),
  ('00000000-0000-4000-8000-0000000000d4', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'bs4', 'bc4', 'v1', 'Prótese de quadril: quando posso dirigir?',
   'Davi', 'Quanto custa a cirurgia?', null, '2026-10-20 10:00-03', 'feita', 90, 'preco', '{"Prótese de quadril"}', 90, 80, 70, now()),
  ('00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'bs5', 'bc5', 'v1', 'Prótese de quadril: quando posso dirigir?',
   'Eve', 'My hip hurts a lot', 'Dor forte no quadril, pergunta sobre tratamento', '2026-11-12 10:00-03', 'feita', 40, 'sintoma', '{}', 40, 20, null, now());
create temp table busca (nome text, filtro jsonb) on commit drop;
grant all on busca to authenticated;
insert into busca values
  ('sem acento', '{"grupos":[{"termos":["protese"],"procedimentos":[]}]}'),
  ('dor inteira', '{"grupos":[{"termos":["dor"],"procedimentos":[]}]}'),
  ('dor e variações', '{"grupos":[{"termos":["dor","dores","dói"],"procedimentos":[]}]}'),
  ('prefixo', '{"grupos":[{"termos":["infiltr*"],"procedimentos":[]}]}'),
  ('dia', '{"de":"2026-11-11","ate":"2026-11-11"}'),
  ('todos', '{"grupos":[{"termos":["prótese"],"procedimentos":[]},{"termos":["dói"],"procedimentos":[]}],"todos":true}'),
  ('qualquer', '{"grupos":[{"termos":["prótese"],"procedimentos":[]},{"termos":["dói"],"procedimentos":[]}],"todos":false}'),
  ('procedimento', '{"grupos":[{"termos":["artroplastia"],"procedimentos":["Prótese de quadril"]}]}'),
  ('sem palavra', '{"grupos":[{"termos":["prótese"],"procedimentos":[]}],"sem":["custa"]}'),
  ('consulta', '{"consulta_min":80}'),
  ('socio baixo', '{"socio_max":45}'),
  ('vídeo', '{"videos":["v9"]}'),
  ('título', '{"video_titulo":"quarta do quadril"}'),
  ('categoria', '{"categorias":["preco"]}'),
  ('resumo', '{"grupos":[{"termos":["tratamento"],"procedimentos":[]}]}'),
  ('injeção', '{"grupos":[{"termos":["'') or 1=1 --"],"procedimentos":[]}]}'),
  ('símbolos', '{"grupos":[{"termos":[".*","(("],"procedimentos":[]}]}'),
  ('antigos', '{"de":"2026-10-01","ordem":"antigos"}');
create function pg_temp.achou(p_nome text) returns text
language sql as $$
  select coalesce(string_agg(right(x->>'id', 2), ',' order by o), '')
  from jsonb_array_elements((select buscar_comentarios('00000000-0000-4000-8000-0000000000c2', filtro, 50, 0)->'itens' from busca where nome = p_nome)) with ordinality t(x, o)
  where x->>'id' like '00000000-0000-4000-8000-0000000000d%'
$$;
grant execute on function pg_temp.achou(text) to authenticated;

-- LGPD (0018): o hash do canal é o mesmo no banco e na edge (hashAutor, youtube-varrer)
insert into resultado select 'hash do autor igual no banco e na edge', hash_autor_youtube('00000000-0000-4000-8000-0000000000c2', 'UCpessoa') = 'd7d77630deae2db23f9cf1e1e8831ae558cf68906b8fc5ef6749e7a8b56241c9', '';

-- A anonimização só pode tocar a auditoria do próprio lead e dos eventos dele
-- (pedido da sessão "DM - Pacientes", 14/11/26): a de outro lead e a de
-- paciente ficam intactas, mesmo com o lead ligado ao paciente (o dado clínico
-- tem outra base legal e não sai com o lead).
update leads set nome = 'João P.' where id = (select id from ids where nome = 'c');
insert into pacientes (id, cliente_id, nome) values ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c2', 'Maria Paciente');
update pacientes set nome = 'Maria Paciente S.' where id = '00000000-0000-4000-8000-0000000000b1';
update leads set paciente_id = '00000000-0000-4000-8000-0000000000b1' where id = (select id from ids where nome = 'a');
create temp table auditoria_retrato on commit drop as
  select id, antes from auditoria
  where (tabela = 'leads' and registro_id = (select id from ids where nome = 'c')) or (tabela = 'pacientes' and registro_id = '00000000-0000-4000-8000-0000000000b1');

-- o mesmo comentário não entra duas vezes
do $$ begin
  insert into yt_comentarios (cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, texto, publicado_em)
  values ('00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th1', 'cm1', 'v1', 'Maria', 'repetido', now());
  insert into resultado values ('comentário repetido é recusado', false, 'entrou');
exception when unique_violation then insert into resultado values ('comentário repetido é recusado', true, '');
end $$;

-- cota: reserva até o teto e recusa depois
insert into resultado select 'cota reserva até 9.000', gastar_cota_youtube('00000000-0000-4000-8000-0000000000c2', 8999), '';
insert into resultado select 'cota recusa passar de 9.000', not gastar_cota_youtube('00000000-0000-4000-8000-0000000000c2', 2), '';

-- ── 1. usuário de FORA: vê zero ──
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000dead","role":"authenticated"}';
insert into resultado select 'fora vê 0 seller_config', count(*) = 0, count(*)::text from seller_config where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'fora vê 0 varreduras', count(*) = 0, count(*)::text from yt_varreduras where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'fora vê 0 cota', count(*) = 0, count(*)::text from yt_cota where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'fora vê 0 leads', count(*) = 0, count(*)::text from leads where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'fora vê 0 eventos', count(*) = 0, count(*)::text from lead_eventos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'fora vê 0 comentários', count(*) = 0, count(*)::text from yt_comentarios where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  perform resumo_youtube('00000000-0000-4000-8000-0000000000c2');
  insert into resultado values ('fora não lê o resumo', false, 'leu');
exception when others then insert into resultado values ('fora não lê o resumo', true, sqlerrm);
end $$;
do $$ begin
  update leads set etapa = 'perdido' where cliente_id = '00000000-0000-4000-8000-0000000000c2';
  insert into resultado values ('fora não move lead', not found, 'moveu');
end $$;
insert into resultado select 'fora vê 0 treinamentos', count(*) = 0, count(*)::text from seller_treinos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  insert into seller_treinos (cliente_id, texto) values ('00000000-0000-4000-8000-0000000000c2', 'invasão');
  insert into resultado values ('fora não treina a IA', false, 'treinou');
exception when others then insert into resultado values ('fora não treina a IA', true, sqlerrm);
end $$;
insert into resultado select 'fora vê 0 pautas', count(*) = 0, count(*)::text from yt_pautas where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  perform criar_conteudo_da_pauta('00000000-0000-4000-8000-0000000000a1');
  insert into resultado values ('fora não cria conteúdo da pauta', false, 'criou');
exception when others then insert into resultado values ('fora não cria conteúdo da pauta', true, sqlerrm);
end $$;
do $$ begin
  perform descartar_pauta('00000000-0000-4000-8000-0000000000a2');
  insert into resultado values ('fora não descarta pauta', false, 'descartou');
exception when others then insert into resultado values ('fora não descarta pauta', true, sqlerrm);
end $$;
do $$ begin
  perform funil_youtube('00000000-0000-4000-8000-0000000000c2');
  insert into resultado values ('fora não lê o funil', false, 'leu');
exception when others then insert into resultado values ('fora não lê o funil', true, sqlerrm);
end $$;
insert into resultado select 'fora vê 0 vídeos do canal', count(*) = 0, count(*)::text from yt_videos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  perform buscar_comentarios('00000000-0000-4000-8000-0000000000c2', '{}', 50, 0);
  insert into resultado values ('fora não busca comentários', false, 'buscou');
exception when others then insert into resultado values ('fora não busca comentários', true, sqlerrm);
end $$;
do $$ begin
  perform anonimizar_lead((select id from ids where nome = 'a'));
  insert into resultado values ('fora não anonimiza lead', false, 'anonimizou');
exception when others then insert into resultado values ('fora não anonimiza lead', true, sqlerrm);
end $$;

-- ── 2. equipe da PLATAFORMA ──
set local request.jwt.claims = '{"sub":":plataforma","role":"authenticated"}';
insert into resultado select 'plataforma vê os 2 leads', count(*) = 2, count(*)::text from leads where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'plataforma vê o comentário', count(*) = 1, count(*)::text from yt_comentarios where id = '00000000-0000-4000-8000-0000000000e1';
insert into resultado select 'plataforma lê o resumo', (resumo_youtube('00000000-0000-4000-8000-0000000000c2')->>'leads')::int = 2, '';
-- busca (0020): cada linha diz quais dos comentários d1..d5 a busca achou, na ordem
insert into resultado select 'busca: protese acha prótese', pg_temp.achou('sem acento') = 'd1', pg_temp.achou('sem acento');
insert into resultado select 'busca: dor não pega adorei, doutor nem dores', pg_temp.achou('dor inteira') = 'd5', pg_temp.achou('dor inteira');
insert into resultado select 'busca: variações de dor', pg_temp.achou('dor e variações') = 'd5,d1,d3', pg_temp.achou('dor e variações');
insert into resultado select 'busca: infiltr* pega infiltração', pg_temp.achou('prefixo') = 'd3', pg_temp.achou('prefixo');
insert into resultado select 'busca: um dia no horário de Brasília', pg_temp.achou('dia') = 'd2,d1', pg_temp.achou('dia');
insert into resultado select 'busca: todos os assuntos juntos', pg_temp.achou('todos') = 'd1', pg_temp.achou('todos');
insert into resultado select 'busca: qualquer assunto', pg_temp.achou('qualquer') = 'd1', pg_temp.achou('qualquer');
insert into resultado select 'busca: procedimento marcado pela triagem', pg_temp.achou('procedimento') = 'd4', pg_temp.achou('procedimento');
insert into resultado select 'busca: sem a palavra', pg_temp.achou('sem palavra') = 'd1', pg_temp.achou('sem palavra');
insert into resultado select 'busca: consulta 80% ou mais', pg_temp.achou('consulta') = 'd4', pg_temp.achou('consulta');
insert into resultado select 'busca: socioeconômica até 45% (sem estimativa fica de fora)', pg_temp.achou('socio baixo') = 'd1', pg_temp.achou('socio baixo');
insert into resultado select 'busca: por vídeo', pg_temp.achou('vídeo') = 'd2,d1', pg_temp.achou('vídeo');
insert into resultado select 'busca: por trecho do título', pg_temp.achou('título') = 'd2,d1', pg_temp.achou('título');
insert into resultado select 'busca: por tipo', pg_temp.achou('categoria') = 'd4', pg_temp.achou('categoria');
insert into resultado select 'busca: olha o resumo da IA', pg_temp.achou('resumo') = 'd5', pg_temp.achou('resumo');
insert into resultado select 'busca: termo com aspas não vira SQL', pg_temp.achou('injeção') = '', pg_temp.achou('injeção');
insert into resultado select 'busca: só símbolos não acha tudo', pg_temp.achou('símbolos') = '', pg_temp.achou('símbolos');
insert into resultado select 'busca: mais antigos primeiro', pg_temp.achou('antigos') = 'd4,d3,d1,d2,d5', pg_temp.achou('antigos');
insert into resultado select 'busca: conta tudo e devolve a página',
  (r->>'total')::int >= 7 and jsonb_array_length(r->'itens') = 2, r->>'total'
  from (select buscar_comentarios('00000000-0000-4000-8000-0000000000c2', '{}', 2, 0) as r) x;
do $$ begin
  perform buscar_comentarios('00000000-0000-4000-8000-0000000000c2', '{"de":"ontem"}', 50, 0);
  insert into resultado values ('busca: data inválida dá erro com motivo', false, 'aceitou');
exception when others then insert into resultado values ('busca: data inválida dá erro com motivo', sqlerrm like 'Data inválida%', sqlerrm);
end $$;
do $$ begin
  update yt_comentarios set rascunho = 'Oi, Maria! Editado.', rascunho_editado = true, resposta = 'rascunho' where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('plataforma edita o rascunho', found, '');
end $$;
do $$ begin
  update yt_comentarios set resposta = 'publicada' where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('sessão não marca "publicada" sem o YouTube', false, 'marcou');
exception when others then insert into resultado values ('sessão não marca "publicada" sem o YouTube', true, sqlerrm);
end $$;
do $$ begin
  update yt_comentarios set probabilidade = 100 where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('sessão não muda a triagem', false, 'mudou');
exception when insufficient_privilege then insert into resultado values ('sessão não muda a triagem', true, sqlerrm);
end $$;
-- as porcentagens (0019) são do robô, como a probabilidade
do $$ begin
  update yt_comentarios set socio_pct = 100 where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('sessão não muda as porcentagens', false, 'mudou');
exception when insufficient_privilege then insert into resultado values ('sessão não muda as porcentagens', true, sqlerrm);
end $$;
do $$ begin
  update leads set codigo = 'YT0000' where cliente_id = '00000000-0000-4000-8000-0000000000c2';
  insert into resultado values ('sessão não muda o código do lead', false, 'mudou');
exception when insufficient_privilege then insert into resultado values ('sessão não muda o código do lead', true, sqlerrm);
end $$;
do $$ begin
  update leads set etapa = 'conversando', notas = 'chamou no WhatsApp' where id = (select id from ids where nome = 'a');
  insert into resultado values ('plataforma move o lead', found, '');
end $$;
insert into resultado select 'mudança de etapa entra no histórico sozinha', count(*) = 1, count(*)::text
  from lead_eventos where lead_id = (select id from ids where nome = 'a') and tipo = 'etapa' and texto = 'novo → conversando';
do $$ begin
  insert into lead_eventos (cliente_id, lead_id, tipo, texto)
  select '00000000-0000-4000-8000-0000000000c2', id, 'whatsapp', 'mandou o código' from ids where nome = 'a';
  insert into resultado values ('plataforma registra contato', true, '');
exception when others then insert into resultado values ('plataforma registra contato', false, sqlerrm);
end $$;
do $$ begin
  insert into lead_eventos (cliente_id, lead_id, tipo, texto)
  select '00000000-0000-4000-8000-0000000000c2', id, 'resposta', 'falsa' from ids where nome = 'a';
  insert into resultado values ('sessão não forja "resposta publicada"', false, 'forjou');
exception when others then insert into resultado values ('sessão não forja "resposta publicada"', true, sqlerrm);
end $$;
do $$ begin
  delete from lead_eventos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
  insert into resultado values ('sessão não apaga histórico', false, 'apagou');
exception when insufficient_privilege then insert into resultado values ('sessão não apaga histórico', true, sqlerrm);
end $$;
do $$ begin
  perform 1 from oauth_estados limit 1;
  insert into resultado values ('sessão não lê o estado do OAuth', false, 'leu');
exception when insufficient_privilege then insert into resultado values ('sessão não lê o estado do OAuth', true, sqlerrm);
end $$;
do $$ begin
  perform garantir_lead('00000000-0000-4000-8000-0000000000c2', 'UCx', 'x', null, 1, '{}');
  insert into resultado values ('sessão não cria lead pela função do robô', false, 'criou');
exception when insufficient_privilege then insert into resultado values ('sessão não cria lead pela função do robô', true, sqlerrm);
end $$;
do $$ begin
  perform gastar_cota_youtube('00000000-0000-4000-8000-0000000000c2', 1);
  insert into resultado values ('sessão não mexe na cota', false, 'mexeu');
exception when insufficient_privilege then insert into resultado values ('sessão não mexe na cota', true, sqlerrm);
end $$;
do $$ begin
  update yt_varreduras set estado = 'parada' where cliente_id = '00000000-0000-4000-8000-0000000000c2';
  insert into resultado values ('sessão não mexe na varredura', false, 'mexeu');
exception when insufficient_privilege then insert into resultado values ('sessão não mexe na varredura', true, sqlerrm);
end $$;

insert into resultado select 'resumo conta 1 edição nova', (resumo_youtube('00000000-0000-4000-8000-0000000000c2')->>'edicoes_novas')::int = 1,
  resumo_youtube('00000000-0000-4000-8000-0000000000c2')->>'edicoes_novas';
do $$ begin
  update yt_comentarios set sugestao_ia = 'troquei' where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('sessão não altera a sugestão original da IA', false, 'alterou');
exception when insufficient_privilege then insert into resultado values ('sessão não altera a sugestão original da IA', true, sqlerrm);
end $$;
do $$ begin
  update yt_comentarios set aprendido_em = now() where id = '00000000-0000-4000-8000-0000000000e1';
  insert into resultado values ('sessão não marca edição como analisada', false, 'marcou');
exception when insufficient_privilege then insert into resultado values ('sessão não marca edição como analisada', true, sqlerrm);
end $$;
do $$ begin
  insert into seller_treinos (cliente_id, texto, origem) values ('00000000-0000-4000-8000-0000000000c2', 'Diga que atende particular.', 'edicao');
  insert into resultado values ('plataforma salva regra aprendida das edições', true, '');
exception when others then insert into resultado values ('plataforma salva regra aprendida das edições', false, sqlerrm);
end $$;
insert into resultado select 'plataforma vê o treinamento', count(*) = 1, count(*)::text from seller_treinos where id = '00000000-0000-4000-8000-0000000000f1';
do $$ begin
  insert into seller_treinos (cliente_id, texto, origem) values ('00000000-0000-4000-8000-0000000000c2', 'Não fale de SUS.', 'voz');
  insert into resultado values ('plataforma treina a IA (voz)', true, '');
exception when others then insert into resultado values ('plataforma treina a IA (voz)', false, sqlerrm);
end $$;
do $$ begin
  update seller_treinos set ativo = false where id = '00000000-0000-4000-8000-0000000000f1';
  insert into resultado values ('plataforma desativa treinamento', found, '');
end $$;
do $$ begin
  update seller_treinos set cliente_id = '00000000-0000-4000-8000-0000000000c1' where id = '00000000-0000-4000-8000-0000000000f1';
  insert into resultado values ('sessão não muda o cliente do treinamento', false, 'mudou');
exception when insufficient_privilege then insert into resultado values ('sessão não muda o cliente do treinamento', true, sqlerrm);
end $$;
do $$ begin
  delete from seller_treinos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
  insert into resultado values ('sessão não apaga treinamento', false, 'apagou');
exception when insufficient_privilege then insert into resultado values ('sessão não apaga treinamento', true, sqlerrm);
end $$;
-- funil (0014) e pautas (0015)
insert into resultado select 'plataforma lê o funil', (funil_youtube('00000000-0000-4000-8000-0000000000c2')->'totais'->>'leads')::int = 2, '';
insert into ids select 'conteudo1', criar_conteudo_da_pauta('00000000-0000-4000-8000-0000000000a1');
insert into ids select 'conteudo2', criar_conteudo_da_pauta('00000000-0000-4000-8000-0000000000a1');
insert into resultado select 'pauta vira um só conteúdo (clique duplo)',
  (select id from ids where nome = 'conteudo1') = (select id from ids where nome = 'conteudo2'), '';
insert into resultado select 'conteúdo nasce com as perguntas reais', orientacoes like '%quando volto a dirigir%', left(orientacoes, 60)
  from conteudos where id = (select id from ids where nome = 'conteudo1');
insert into resultado select 'pauta aponta para o conteúdo', conteudo_id = (select id from ids where nome = 'conteudo1'), ''
  from yt_pautas where id = '00000000-0000-4000-8000-0000000000a1';
do $$ begin
  insert into yt_pautas (cliente_id, titulo) values ('00000000-0000-4000-8000-0000000000c2', 'invasão');
  insert into resultado values ('sessão não escreve pauta', false, 'escreveu');
exception when insufficient_privilege then insert into resultado values ('sessão não escreve pauta', true, sqlerrm);
end $$;
do $$ begin
  update yt_pautas set titulo = 'mudado' where id = '00000000-0000-4000-8000-0000000000a2';
  insert into resultado values ('sessão não muda a pauta direto', false, 'mudou');
exception when insufficient_privilege then insert into resultado values ('sessão não muda a pauta direto', true, sqlerrm);
end $$;
do $$ begin
  perform descartar_pauta('00000000-0000-4000-8000-0000000000a1');
  insert into resultado values ('pauta que virou conteúdo não é descartada', false, 'descartou');
exception when others then insert into resultado values ('pauta que virou conteúdo não é descartada', true, sqlerrm);
end $$;
select descartar_pauta('00000000-0000-4000-8000-0000000000a2');
insert into resultado select 'pauta descartada some da lista', count(*) = 1, count(*)::text from yt_pautas where cliente_id = '00000000-0000-4000-8000-0000000000c2';

insert into resultado select 'plataforma vê o vídeo do canal', count(*) = 1, count(*)::text from yt_videos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  insert into yt_videos (cliente_id, video_id, titulo) values ('00000000-0000-4000-8000-0000000000c2', 'v9', 'invasão');
  insert into resultado values ('sessão não escreve no catálogo', false, 'escreveu');
exception when insufficient_privilege then insert into resultado values ('sessão não escreve no catálogo', true, sqlerrm);
end $$;

-- LGPD (0018): anonimizar a pedido da pessoa
select anonimizar_lead((select id from ids where nome = 'a'));
insert into resultado select 'anonimizar apaga o que identifica o lead',
  nome = 'Anonimizado' and foto_url is null and telefone is null and autor_canal_id is null and notas = '' and anonimizado_em is not null and etapa = 'perdido',
  nome || ' ' || etapa from leads where id = (select id from ids where nome = 'a');
insert into resultado select 'comentário anonimizado e resposta cancelada',
  texto like '[comentário anonimizado%' and autor_nome = 'Anonimizado' and autor_canal_id is null and resposta = 'ignorada' and rascunho = '[anonimizado]', resposta
  from yt_comentarios where id = '00000000-0000-4000-8000-0000000000e1';
insert into resultado select 'busca não acha o comentário anonimizado pelo texto antigo',
  not exists (select 1 from jsonb_array_elements(buscar_comentarios('00000000-0000-4000-8000-0000000000c2', '{"grupos":[{"termos":["quanto custa"],"procedimentos":[]}]}', 50, 0)->'itens') x
              where x->>'id' = '00000000-0000-4000-8000-0000000000e1'), '';
-- 0019: a estimativa socioeconômica é perfil da pessoa e sai; consulta e cirurgia ficam para o funil
insert into resultado select 'anonimizar apaga a estimativa socioeconômica',
  socio_pct is null and socio_motivo is null and pct_em is not null and consulta_pct = 85 and cirurgia_pct = 70,
  coalesce(socio_pct::text, 'null') || ' ' || coalesce(socio_motivo, 'null')
  from yt_comentarios where id = '00000000-0000-4000-8000-0000000000e1';
insert into resultado select 'histórico do lead sem texto pessoal',
  bool_and(texto in ('[anonimizado]', 'Dados pessoais anonimizados a pedido da pessoa (LGPD).') or tipo = 'etapa'), string_agg(texto, ' | ')
  from lead_eventos where lead_id = (select id from ids where nome = 'a');
insert into resultado select 'pauta perde o exemplo da pessoa', jsonb_array_length(exemplos) = 0, exemplos::text
  from yt_pautas where id = '00000000-0000-4000-8000-0000000000a1';
insert into resultado select 'anonimizar de novo não refaz', (anonimizar_lead((select id from ids where nome = 'a'))->>'ja_estava')::boolean, '';


-- ── 3. anon ──
set local role anon;
do $$ begin
  perform 1 from leads limit 1;
  insert into resultado values ('anon não lê leads', false, 'leu');
exception when insufficient_privilege then insert into resultado values ('anon não lê leads', true, sqlerrm);
end $$;

reset role;
insert into resultado select 'auditoria sem o nome antigo do lead', count(*) = 0, count(*)::text from auditoria
  where antes::text ilike '%maria%' and ((tabela = 'leads' and registro_id = (select id from ids where nome = 'a'))
    or (tabela = 'lead_eventos' and registro_id in (select id from lead_eventos where lead_id = (select id from ids where nome = 'a'))));
insert into resultado select 'pessoa anonimizada não volta a ser lida', count(*) = 1, count(*)::text from yt_bloqueados
  where cliente_id = '00000000-0000-4000-8000-0000000000c2' and autor_hash = 'd7d77630deae2db23f9cf1e1e8831ae558cf68906b8fc5ef6749e7a8b56241c9';
insert into resultado select 'auditoria de outro lead e do paciente intacta',
  count(*) = (select count(*) from auditoria_retrato) and count(*) filter (where a.antes is distinct from r.antes) = 0
  and bool_or(r.antes::text like '%João%') and bool_or(r.antes::text like '%Maria Paciente%'),
  count(*)::text || ' linha(s)'
  from auditoria_retrato r join auditoria a using (id);
insert into resultado select 'paciente ligado ao lead não é anonimizado', nome = 'Maria Paciente S.', nome
  from pacientes where id = '00000000-0000-4000-8000-0000000000b1';
insert into resultado select 'auditoria prova quem anonimizou e quando', count(*) = 1, count(*)::text from auditoria
  where tabela = 'leads' and registro_id = (select id from ids where nome = 'a') and 'anonimizado_em' = any(campos) and usuario_id = ':plataforma';
-- a auditoria (LGPD) registrou o lead e a mudança de etapa
insert into resultado select 'auditoria registrou o lead', count(*) >= 2, count(*)::text
  from auditoria where tabela = 'leads' and registro_id = (select id from ids where nome = 'a');

-- ── 4. quem o médico responde vira lead; barra verde (0021) ──
insert into yt_comentarios (id, cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, autor_canal_id, texto, publicado_em,
                            triagem, probabilidade, categoria, resposta, rascunho, publicada_em) values
  ('00000000-0000-4000-8000-0000000000e7', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th7', 'cm7', 'v1', 'Ana', 'UCana',
   'Doutor, dói o joelho ao subir escada.', now(), 'feita', 15, 'sintoma', 'publicada', 'Oi, Ana! Vale avaliar.', now()),
  ('00000000-0000-4000-8000-0000000000e8', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th8', 'cm8', 'v1', 'Ana', 'UCana',
   'E o quadril?', now(), 'pendente', null, null, 'nenhuma', null, null),
  ('00000000-0000-4000-8000-0000000000e9', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'th9', 'cm9', 'v1', 'Anonimizado', null,
   '[comentário anonimizado a pedido]', now(), 'feita', 0, 'outro', 'nenhuma', null, null),
  ('00000000-0000-4000-8000-0000000000ea', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'tha', 'cma', 'v1', 'Bia', 'UCbia',
   'Que vídeo ótimo!', now(), 'feita', 2, 'elogio', 'publicada', 'Obrigado, Bia!', now() - interval '20 minutes'),
  ('00000000-0000-4000-8000-0000000000eb', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'thb', 'cmb', 'v1', 'Carla', 'UCcarla',
   'Faz infiltração?', now(), 'feita', 30, 'tratamento', 'publicada', 'Oi, Carla!', now() - interval '20 minutes'),
  ('00000000-0000-4000-8000-0000000000ec', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'thc', 'cmc', 'v1', 'Dora', 'UCdora',
   'Atende em São Paulo?', now(), 'feita', 60, 'agendamento', 'rascunho', 'Oi, Dora!', null);
create temp table lig (nome text, r jsonb) on commit drop;
insert into lig select 'ana', ligar_lead_ao_comentario('00000000-0000-4000-8000-0000000000e7');
insert into lig select 'ana2', ligar_lead_ao_comentario('00000000-0000-4000-8000-0000000000e7');
insert into lig select 'ana3', ligar_lead_ao_comentario('00000000-0000-4000-8000-0000000000e8');
insert into lig select 'anon', ligar_lead_ao_comentario('00000000-0000-4000-8000-0000000000e9');
insert into resultado select 'respondido vira lead com código', r->>'lead_id' is not null and r->>'codigo' like 'YT%' and (r->>'descartados')::int = 0, r::text
  from lig where nome = 'ana';
insert into resultado select 'comentário fica ligado ao lead', lead_id::text = (select r->>'lead_id' from lig where nome = 'ana'), coalesce(lead_id::text, 'sem lead')
  from yt_comentarios where id = '00000000-0000-4000-8000-0000000000e7';
insert into resultado select 'comentário e resposta entram no histórico, uma vez', count(*) filter (where tipo = 'comentario') = 1 and count(*) filter (where tipo = 'resposta') = 1,
  count(*)::text from lead_eventos where comentario_id = '00000000-0000-4000-8000-0000000000e7';
insert into resultado select 'lead respondido vai para "respondido"', etapa = 'respondido', etapa from leads where id = (select (r->>'lead_id')::uuid from lig where nome = 'ana');
insert into resultado select 'ligar de novo não repete o histórico (descarte contado)', (r->>'lead_id') = (select r->>'lead_id' from lig where nome = 'ana') and (r->>'descartados')::int = 2, r::text
  from lig where nome = 'ana2';
insert into resultado select 'outro comentário da mesma pessoa = mesmo lead', (r->>'lead_id') = (select r->>'lead_id' from lig where nome = 'ana'), r::text from lig where nome = 'ana3';
insert into resultado select 'comentário anonimizado não vira lead (com motivo)', r->>'lead_id' is null and r->>'motivo' is not null, r::text from lig where nome = 'anon';
do $$ begin
  insert into lead_eventos (cliente_id, lead_id, tipo, texto, comentario_id)
  select '00000000-0000-4000-8000-0000000000c2', (r->>'lead_id')::uuid, 'comentario', 'de novo', '00000000-0000-4000-8000-0000000000e7' from lig where nome = 'ana';
  insert into resultado values ('histórico recusa o mesmo comentário duas vezes', false, 'entrou');
exception when unique_violation then insert into resultado values ('histórico recusa o mesmo comentário duas vezes', true, '');
end $$;
select vigiar();
insert into resultado select 'vigia liga ao lead o respondido sem lead', lead_id is not null, coalesce(lead_id::text, 'sem lead')
  from yt_comentarios where id = '00000000-0000-4000-8000-0000000000eb';
insert into resultado select 'vigia registra o conserto', count(*) = 1, count(*)::text from achados
  where regra = 'youtube_respondido_sem_lead' and alvo_id = '00000000-0000-4000-8000-0000000000eb' and consertado;
insert into resultado select 'agradecimento de elogio não vira lead', lead_id is null, coalesce(lead_id::text, 'sem lead')
  from yt_comentarios where id = '00000000-0000-4000-8000-0000000000ea';

set local role authenticated;
set local request.jwt.claims = '{"sub":":plataforma","role":"authenticated"}';
do $$ declare n int; begin
  update yt_comentarios set revisada_em = now() where id = '00000000-0000-4000-8000-0000000000ec';
  get diagnostics n = row_count;
  insert into resultado values ('plataforma marca a resposta como revisada', n = 1, n::text);
exception when others then insert into resultado values ('plataforma marca a resposta como revisada', false, sqlerrm);
end $$;
do $$ begin
  perform ligar_lead_ao_comentario('00000000-0000-4000-8000-0000000000ec');
  insert into resultado values ('sessão não liga lead pela função do robô', false, 'ligou');
exception when insufficient_privilege then insert into resultado values ('sessão não liga lead pela função do robô', true, sqlerrm);
end $$;
reset role;

-- ── 5. vídeo novo avisa quem perguntou (0023) ──
insert into yt_videos (cliente_id, video_id, titulo, publicado_em, deleted_at) values
  ('00000000-0000-4000-8000-0000000000c2', 'v20', 'Prótese de quadril: quando posso voltar a andar de moto?', now(), null),
  ('00000000-0000-4000-8000-0000000000c2', 'v21', 'Vídeo que saiu do canal', now(), now()),
  ('00000000-0000-4000-8000-0000000000c2', 'v22', 'Outro vídeo novo', now(), null);
insert into yt_comentarios (id, cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, autor_canal_id, texto, publicado_em,
                            triagem, probabilidade, categoria, resposta, rascunho, publicada_em, revisada_em) values
  ('00000000-0000-4000-8000-000000000f01', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av1', 'ac1', 'v1', 'Nina', 'UCnina',
   'Quando posso andar de moto?', now() - interval '40 days', 'feita', 30, 'duvida_geral', 'nenhuma', null, null, null),
  ('00000000-0000-4000-8000-000000000f02', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av2', 'ac2', 'v1', 'Otto', 'UCotto',
   'Moto depois da prótese, pode?', now() - interval '40 days', 'feita', 50, 'pos_operatorio', 'publicada', 'Oi, Otto! Depende da avaliação.', now() - interval '35 days', null),
  ('00000000-0000-4000-8000-000000000f03', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av3', 'ac3', 'v1', 'Pia', 'UCpia',
   'E moto?', now() - interval '40 days', 'feita', 50, 'pos_operatorio', 'rascunho', 'Oi, Pia! Texto que o médico revisou.', null, now()),
  ('00000000-0000-4000-8000-000000000f04', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av4', 'ac4', 'v1', 'Rui', 'UCrui',
   'Volto a andar de moto quando?', now() - interval '40 days', 'feita', 50, 'pos_operatorio', 'publicada', 'Oi, Rui!', now() - interval '2 days', null),
  ('00000000-0000-4000-8000-000000000f05', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av5', 'ac5', 'v1', 'Sol', 'UCsol',
   'Moto?', now() - interval '40 days', 'feita', 50, 'pos_operatorio', 'ignorada', null, null, null);
insert into yt_avisos (id, cliente_id, video_id, comentario, pessoa_hash, porque)
  select x.id::uuid, '00000000-0000-4000-8000-0000000000c2', x.video, x.com::uuid, hash_autor_youtube('00000000-0000-4000-8000-0000000000c2', x.canal), 'quer saber da moto'
  from (values ('00000000-0000-4000-8000-000000000a11', 'v20', '00000000-0000-4000-8000-000000000f01', 'UCnina'),
               ('00000000-0000-4000-8000-000000000a12', 'v20', '00000000-0000-4000-8000-000000000f02', 'UCotto'),
               ('00000000-0000-4000-8000-000000000a13', 'v20', '00000000-0000-4000-8000-000000000f03', 'UCpia'),
               ('00000000-0000-4000-8000-000000000a14', 'v20', '00000000-0000-4000-8000-000000000f04', 'UCrui'),
               ('00000000-0000-4000-8000-000000000a15', 'v20', '00000000-0000-4000-8000-000000000f05', 'UCsol'),
               ('00000000-0000-4000-8000-000000000a16', 'v21', '00000000-0000-4000-8000-000000000f01', 'UCnina'),
               ('00000000-0000-4000-8000-000000000a17', 'v22', '00000000-0000-4000-8000-000000000f02', 'UCotto')) x(id, video, com, canal);
do $$ begin
  insert into yt_avisos (cliente_id, video_id, comentario, pessoa_hash) values ('00000000-0000-4000-8000-0000000000c2', 'v20', '00000000-0000-4000-8000-000000000f01',
    hash_autor_youtube('00000000-0000-4000-8000-0000000000c2', 'UCnina'));
  insert into resultado values ('aviso: a mesma pessoa duas vezes no mesmo vídeo é recusada', false, 'entrou');
exception when unique_violation then insert into resultado values ('aviso: a mesma pessoa duas vezes no mesmo vídeo é recusada', true, '');
end $$;

create temp table prep (nome text, r jsonb) on commit drop;
insert into prep select 'um', preparar_avisos('00000000-0000-4000-8000-0000000000c2', array(select id from yt_avisos where cliente_id = '00000000-0000-4000-8000-0000000000c2' and video_id = 'v20'));
insert into resultado select 'aviso: prepara 2 e devolve o motivo dos outros 3', jsonb_array_length(r->'linhas') = 2 and jsonb_array_length(r->'pulados') = 3, r::text from prep where nome = 'um';
insert into resultado select 'aviso: quem não tinha resposta usa o próprio comentário', a.resposta_id = c.id and c.resposta = 'redigir' and c.aviso_video_id = 'v20' and c.aviso_de is null and c.lead_id is not null, c.resposta
  from yt_avisos a join yt_comentarios c on c.id = '00000000-0000-4000-8000-000000000f01' where a.id = '00000000-0000-4000-8000-000000000a11';
insert into resultado select 'aviso: quem já foi respondido ganha uma linha própria', c.aviso_de = '00000000-0000-4000-8000-000000000f02' and c.resposta = 'redigir' and c.aviso_video_id = 'v20'
    and c.comentario_id = 'ac2' and c.conversa_de is null and c.lead_id is not null, c.thread_id
  from yt_avisos a join yt_comentarios c on c.id = a.resposta_id where a.id = '00000000-0000-4000-8000-000000000a12';
insert into resultado select 'aviso: a resposta antiga fica intacta', resposta = 'publicada' and rascunho = 'Oi, Otto! Depende da avaliação.' and aviso_video_id is null, resposta
  from yt_comentarios where id = '00000000-0000-4000-8000-000000000f02';
insert into resultado select 'aviso: não troca a resposta que o médico revisou', c.rascunho = 'Oi, Pia! Texto que o médico revisou.' and c.revisada_em is not null and a.estado = 'sugerido' and a.msg like 'Você já revisou%', coalesce(a.msg, '')
  from yt_avisos a join yt_comentarios c on c.id = a.comentario where a.id = '00000000-0000-4000-8000-000000000a13';
insert into resultado select 'aviso: respondido há menos de 7 dias espera', estado = 'sugerido' and msg like '%menos de 7 dias%', coalesce(msg, '') from yt_avisos where id = '00000000-0000-4000-8000-000000000a14';
insert into resultado select 'aviso: comentário que o médico ignorou fica de fora', estado = 'sugerido' and msg like 'Você ignorou%', coalesce(msg, '') from yt_avisos where id = '00000000-0000-4000-8000-000000000a15';
insert into prep select 'de novo', preparar_avisos('00000000-0000-4000-8000-0000000000c2', array['00000000-0000-4000-8000-000000000a11', '00000000-0000-4000-8000-000000000a12']::uuid[]);
insert into resultado select 'aviso: clicar duas vezes não prepara de novo', jsonb_array_length(r->'linhas') = 0, r::text from prep where nome = 'de novo';
insert into prep select 'saiu', preparar_avisos('00000000-0000-4000-8000-0000000000c2', array['00000000-0000-4000-8000-000000000a16']::uuid[]);
insert into resultado select 'aviso: vídeo que saiu do canal não é avisado', r->'pulados'->0->>'msg' like 'O vídeo não está%', r::text from prep where nome = 'saiu';
insert into prep select 'dois vídeos', preparar_avisos('00000000-0000-4000-8000-0000000000c2', array['00000000-0000-4000-8000-000000000a17']::uuid[]);
insert into resultado select 'aviso: uma resposta por vez para a mesma pessoa', r->'pulados'->0->>'msg' like 'Já há outra resposta%', r::text from prep where nome = 'dois vídeos';
insert into prep select 'outro cliente', preparar_avisos('00000000-0000-4000-8000-0000000000c1', array['00000000-0000-4000-8000-000000000a17']::uuid[]);
insert into resultado select 'aviso: não prepara aviso de outro cliente', jsonb_array_length(r->'linhas') = 0 and jsonb_array_length(r->'pulados') = 0, r::text from prep where nome = 'outro cliente';

-- publicado o aviso: a resposta entra no histórico, o comentário não se repete
update yt_comentarios set resposta = 'publicada', rascunho = 'Oi, Otto! Gravei um vídeo sobre isso.', publicada_em = now() where aviso_de = '00000000-0000-4000-8000-000000000f02';
select ligar_lead_ao_comentario(id) from yt_comentarios where aviso_de = '00000000-0000-4000-8000-000000000f02';
insert into resultado select 'aviso: histórico do lead tem 1 comentário e 2 respostas', count(*) filter (where tipo = 'comentario') = 1 and count(*) filter (where tipo = 'resposta') = 2,
  string_agg(tipo, ',') from lead_eventos where lead_id = (select lead_id from yt_comentarios where id = '00000000-0000-4000-8000-000000000f02');

-- o vigia tira do limbo o aviso que a IA não escreveu
insert into yt_comentarios (id, cliente_id, canal_id, thread_id, comentario_id, video_id, autor_nome, autor_canal_id, texto, publicado_em, triagem, resposta, aviso_video_id, atualizado_em)
  values ('00000000-0000-4000-8000-000000000f06', '00000000-0000-4000-8000-0000000000c2', 'UCteste', 'av6', 'ac6', 'v1', 'Tom', 'UCtom', 'Moto?', now(), 'feita', 'redigir', 'v20', now() - interval '20 minutes');
select vigiar();
insert into resultado select 'vigia: aviso parado vai para a fila com o motivo', resposta = 'falhou' and resposta_msg like 'A IA parou%', resposta from yt_comentarios where id = '00000000-0000-4000-8000-000000000f06';
insert into resultado select 'vigia: aviso recém-preparado fica como está', resposta = 'redigir', resposta from yt_comentarios where id = '00000000-0000-4000-8000-000000000f01';
insert into resultado select 'vigia: registra o aviso parado', count(*) = 1, count(*)::text from achados where regra = 'youtube_aviso_parado' and alvo_id = '00000000-0000-4000-8000-000000000f06';

-- quem é de fora
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000dead","role":"authenticated"}';
insert into resultado select 'fora vê 0 avisos', count(*) = 0, count(*)::text from yt_avisos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
do $$ begin
  perform tirar_avisos(array['00000000-0000-4000-8000-000000000a15']::uuid[]);
  insert into resultado values ('fora não tira aviso', false, 'tirou');
exception when others then insert into resultado values ('fora não tira aviso', sqlstate = 'P0002', sqlerrm);
end $$;

-- a equipe
set local request.jwt.claims = '{"sub":":plataforma","role":"authenticated"}';
insert into resultado select 'plataforma vê os avisos', count(*) = 7, count(*)::text from yt_avisos where cliente_id = '00000000-0000-4000-8000-0000000000c2';
insert into resultado select 'plataforma tira quem não faz sentido', tirar_avisos(array['00000000-0000-4000-8000-000000000a15']::uuid[]) = 1, '';
insert into resultado select 'quem foi tirado some da lista', count(*) = 0, count(*)::text from yt_avisos where id = '00000000-0000-4000-8000-000000000a15';
do $$ begin
  perform tirar_avisos(array['00000000-0000-4000-8000-000000000a11']::uuid[]);
  insert into resultado values ('aviso já preparado não sai pela lista', false, 'tirou');
exception when others then insert into resultado values ('aviso já preparado não sai pela lista', sqlstate = 'P0002', sqlerrm);
end $$;
do $$ begin
  update yt_avisos set estado = 'preparado' where id = '00000000-0000-4000-8000-000000000a13';
  insert into resultado values ('sessão não escreve em yt_avisos', false, 'escreveu');
exception when insufficient_privilege then insert into resultado values ('sessão não escreve em yt_avisos', true, sqlerrm);
end $$;
do $$ begin
  update yt_comentarios set aviso_video_id = 'v20' where id = '00000000-0000-4000-8000-000000000f03';
  insert into resultado values ('sessão não marca aviso no comentário', false, 'marcou');
exception when insufficient_privilege then insert into resultado values ('sessão não marca aviso no comentário', true, sqlerrm);
end $$;
do $$ begin
  perform preparar_avisos('00000000-0000-4000-8000-0000000000c2', array['00000000-0000-4000-8000-000000000a13']::uuid[]);
  insert into resultado values ('sessão não prepara pela função do robô', false, 'preparou');
exception when insufficient_privilege then insert into resultado values ('sessão não prepara pela função do robô', true, sqlerrm);
end $$;
insert into resultado select 'resumo conta os avisos esperando', (r->>'avisos')::int = 4, r->>'avisos' from (select resumo_youtube('00000000-0000-4000-8000-0000000000c2') r) x;
insert into resultado select 'resumo e funil não contam a linha do aviso como comentário',
    (resumo_youtube('00000000-0000-4000-8000-0000000000c2')->>'comentarios')::int = n and (funil_youtube('00000000-0000-4000-8000-0000000000c2')->'totais'->>'comentarios')::int = n, n::text
  from (select count(*)::int n from yt_comentarios where cliente_id = '00000000-0000-4000-8000-0000000000c2' and aviso_de is null) x;
insert into resultado select 'busca não repete o comentário do aviso', (r->>'total')::int = 1, r->>'total'
  from (select buscar_comentarios('00000000-0000-4000-8000-0000000000c2', '{"autor":"Otto"}', 50, 0) r) x;
insert into resultado select 'anonimizar aceita o lead que recebeu aviso', (anonimizar_lead(lead_id)->>'comentarios')::int = 2, '' from yt_comentarios where id = '00000000-0000-4000-8000-000000000f02';
insert into resultado select 'LGPD: avisos da pessoa somem da lista', count(*) = 0, count(*)::text from yt_avisos where comentario = '00000000-0000-4000-8000-000000000f02';
reset role;
insert into resultado select 'LGPD: o que ela perguntou sai do aviso', bool_and(porque = '' and deleted_at is not null), count(*)::text from yt_avisos where comentario = '00000000-0000-4000-8000-000000000f02';
insert into resultado select 'LGPD: o texto do aviso sai junto', texto like '[comentário anonimizado%' and rascunho = '[anonimizado]' and autor_canal_id is null, texto
  from yt_comentarios where aviso_de = '00000000-0000-4000-8000-000000000f02';
set local role anon;
do $$ begin
  perform 1 from yt_avisos limit 1;
  insert into resultado values ('anon não lê avisos', false, 'leu');
exception when insufficient_privilege then insert into resultado values ('anon não lê avisos', true, sqlerrm);
end $$;
reset role;

select teste, ok, left(detalhe, 70) as detalhe from resultado order by ok, teste;
rollback;
