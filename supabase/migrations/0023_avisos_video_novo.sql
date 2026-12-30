-- DashMed — vídeo novo avisa quem perguntou (David, 30/12/26: "Pode
-- construir", sobre a sugestão de avisar, nos comentários, quem já tinha
-- perguntado o que o vídeo novo responde).
--
-- Caminho: a varredura vê o vídeo novo no catálogo (0017); a IA procura nos
-- comentários antigos quem perguntou aquilo (yt_avisos, "sugerido"); o médico
-- tira quem não faz sentido e manda preparar; a IA escreve e o texto entra em
-- "Respostas para revisar". Nada é publicado sem ele.
--
-- Onde o aviso é escrito:
--   quem ainda não teve resposta: no próprio comentário. A resposta que faltava
--     já sai indicando o vídeo (uma mensagem só, não duas);
--   quem já foi respondido: numa linha nova de yt_comentarios que aponta para o
--     original (aviso_de). Assim a resposta antiga fica como está, a fila, a
--     publicação e o histórico do lead funcionam iguais, e a varredura segue a
--     conversa se a pessoa responder ao aviso.
--   aviso_video_id marca as duas: é aviso, e deste vídeo.
--
-- Regra 1: no máximo um aviso por pessoa por vídeo é índice único, contando os
--   que o médico tirou (procurar de novo não traz de volta quem ele tirou).
-- Regra 4: resposta que o médico editou ou marcou como revisada não é trocada;
--   quem ele ignorou não entra; uma resposta por vez para cada pessoa.
-- Regra 5: o vigia leva para a fila o aviso que a IA não terminou de escrever.
-- LGPD: a pessoa entra só pelo hash do canal (o mesmo da 0018); anonimizar o
--   lead tira os avisos dela.
-- Número 0023 avisado à sessão "DM - Pacientes".

alter table yt_videos
  -- quando a IA procurou quem perguntou sobre este vídeo; vazio = ainda não
  add column avisos_em timestamptz,
  -- o que a procura fez ou por que falhou (aparece na tela)
  add column avisos_msg text,
  add column avisos_falhou boolean not null default false;

alter table yt_comentarios
  -- a resposta desta linha avisa deste vídeo (id no YouTube)
  add column aviso_video_id text,
  -- linha criada só para o aviso: o comentário original, que já foi respondido
  add column aviso_de uuid references yt_comentarios(id),
  add constraint yt_comentarios_aviso_tem_video check (aviso_de is null or aviso_video_id is not null);
create index yt_comentarios_aviso_idx on yt_comentarios (cliente_id, aviso_video_id) where aviso_video_id is not null;
-- (sem grant de update: só o robô escreve)

create table yt_avisos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id),
  video_id text not null,
  -- o comentário em que a pessoa perguntou
  comentario uuid not null references yt_comentarios(id),
  -- hash_autor_youtube(cliente, canal): a pessoa, sem guardar quem é
  pessoa_hash text not null,
  -- o que ela queria saber, em poucas palavras (a IA)
  porque text not null default '' check (length(porque) <= 300),
  estado text not null default 'sugerido' check (estado in ('sugerido', 'preparado')),
  -- por que não deu para preparar (continua sugerido)
  msg text,
  -- a linha de yt_comentarios com o texto do aviso: o estado dele é o dela (regra 3)
  resposta_id uuid references yt_comentarios(id),
  preparado_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (cliente_id, video_id) references yt_videos (cliente_id, video_id),
  check (estado <> 'preparado' or resposta_id is not null)
);
-- regra 1: um aviso por pessoa por vídeo, inclusive os que o médico tirou
create unique index yt_avisos_um_por_pessoa on yt_avisos (cliente_id, video_id, pessoa_hash);
create index yt_avisos_abertos_idx on yt_avisos (cliente_id, estado) where deleted_at is null;
create index yt_avisos_comentario_idx on yt_avisos (comentario);
create trigger yt_avisos_atualizado before update on yt_avisos
  for each row execute function tocar_atualizado_em();
alter table yt_avisos enable row level security;
create policy yt_avisos_ler on yt_avisos for select to authenticated
  using (deleted_at is null and vejo_cliente(cliente_id));
revoke all on yt_avisos from anon;
-- quem escreve é a edge (chave de serviço); a equipe tira pela função abaixo
revoke insert, update, delete on yt_avisos from authenticated;

-- Tirar da lista quem não faz sentido avisar. Por função porque o update de
-- deleted_at pela sessão esbarra na política de leitura (lição da 0016).
create or replace function tirar_avisos(p_avisos uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  update yt_avisos set deleted_at = now()
  where id = any(p_avisos) and estado = 'sugerido' and deleted_at is null and vejo_cliente(cliente_id);
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'Nada para tirar: já foi preparado, já saiu da lista ou sem acesso.' using errcode = 'P0002';
  end if;
  return n;
end $$;
revoke execute on function tirar_avisos(uuid[]) from public, anon;
grant execute on function tirar_avisos(uuid[]) to authenticated;

-- Preparar: decide onde o aviso é escrito, liga a pessoa ao lead (para o texto
-- sair com o código YT) e deixa a linha em "redigir" para a IA. Uma transação;
-- o que não puder ser preparado volta com o motivo e continua na lista.
-- Só a edge youtube-responder chama, depois de conferir o acesso de quem pediu.
create or replace function preparar_avisos(p_cliente uuid, p_avisos uuid[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a record;
  c yt_comentarios%rowtype;
  v_msg text;
  v_linha uuid;
  v_lig jsonb;
  v_linhas uuid[] := '{}';
  v_pulados jsonb := '[]'::jsonb;
begin
  -- um preparo por vez em cada cliente: dois cliques, ou dois vídeos com a
  -- mesma pessoa, não furam a regra de uma resposta por vez
  perform pg_advisory_xact_lock(hashtextextended('yt_avisos:' || p_cliente::text, 0));

  for a in
    select av.id, av.video_id, av.comentario, av.pessoa_hash, (v.deleted_at is not null) as video_saiu
    from yt_avisos av join yt_videos v on v.cliente_id = av.cliente_id and v.video_id = av.video_id
    where av.id = any(p_avisos) and av.cliente_id = p_cliente and av.estado = 'sugerido' and av.deleted_at is null
    order by av.criado_em, av.id
    for update of av
  loop
    v_msg := null;
    v_linha := null;
    select * into c from yt_comentarios where id = a.comentario and cliente_id = p_cliente for update;

    if a.video_saiu then
      v_msg := 'O vídeo não está mais público no canal.';
    elsif c.id is null or c.deleted_at is not null or c.autor_canal_id is null
      or exists (select 1 from yt_bloqueados b where b.cliente_id = p_cliente and b.autor_hash = a.pessoa_hash) then
      v_msg := 'O comentário não está mais disponível (apagado ou anonimizado).';
    elsif not c.pode_responder then
      v_msg := 'O YouTube não deixa responder este comentário.';
    elsif c.resposta = 'publicando' then
      v_msg := 'Uma resposta para este comentário está sendo publicada agora.';
    elsif exists (select 1 from yt_comentarios x where x.cliente_id = p_cliente and x.autor_canal_id = c.autor_canal_id and x.id <> c.id
                    and x.deleted_at is null and x.resposta in ('redigir', 'rascunho', 'falhou', 'publicando')) then
      v_msg := 'Já há outra resposta para esta pessoa na fila. Publique ou ignore aquela antes.';
    elsif exists (select 1 from yt_comentarios x where x.cliente_id = p_cliente and x.autor_canal_id = c.autor_canal_id
                    and x.deleted_at is null and x.resposta = 'publicada' and x.publicada_em > now() - interval '7 days') then
      v_msg := 'Você respondeu esta pessoa há menos de 7 dias. Espere um pouco, para não parecer spam.';
    elsif not (c.resposta = 'publicada' or c.ja_respondido) and c.resposta in ('rascunho', 'falhou') and (c.rascunho_editado or c.revisada_em is not null) then
      v_msg := 'Você já revisou a resposta desta pessoa; ela está na fila do jeito que você deixou.';
    elsif not c.ja_respondido and c.resposta = 'ignorada' then
      v_msg := 'Você ignorou este comentário.';
    end if;

    if v_msg is null then
      -- antes de escrever: sem lead não há código YT no texto
      v_lig := ligar_lead_ao_comentario(c.id);
      if c.resposta = 'publicada' or c.ja_respondido then
        insert into yt_comentarios (cliente_id, canal_id, thread_id, comentario_id, video_id, video_titulo, autor_nome, autor_canal_id, autor_foto_url,
                                    texto, publicado_em, curtidas, triagem, probabilidade, categoria, procedimentos, resumo, triado_em,
                                    consulta_pct, cirurgia_pct, socio_pct, socio_motivo, pct_em, resposta, lead_id, aviso_video_id, aviso_de)
        values (p_cliente, c.canal_id, 'aviso:' || a.video_id || ':' || a.pessoa_hash, c.comentario_id, c.video_id, c.video_titulo, c.autor_nome, c.autor_canal_id, c.autor_foto_url,
                c.texto, c.publicado_em, c.curtidas, 'feita', c.probabilidade, c.categoria, c.procedimentos, c.resumo, c.triado_em,
                c.consulta_pct, c.cirurgia_pct, c.socio_pct, c.socio_motivo, coalesce(c.pct_em, now()), 'redigir', (v_lig->>'lead_id')::uuid, a.video_id, c.id)
        on conflict (cliente_id, thread_id) do nothing
        returning id into v_linha;
        if v_linha is null then v_msg := 'Esta pessoa já tem um aviso deste vídeo.'; end if;
      else
        update yt_comentarios set resposta = 'redigir', aviso_video_id = a.video_id, rascunho_editado = false, revisada_em = null, resposta_msg = null
        where id = c.id;
        v_linha := c.id;
      end if;
    end if;

    if v_msg is null then
      update yt_avisos set estado = 'preparado', resposta_id = v_linha, preparado_em = now(), msg = null where id = a.id;
      v_linhas := v_linhas || v_linha;
    else
      update yt_avisos set msg = v_msg where id = a.id;
      v_pulados := v_pulados || jsonb_build_object('id', a.id, 'msg', v_msg);
    end if;
  end loop;

  return jsonb_build_object('linhas', to_jsonb(v_linhas), 'pulados', v_pulados);
end $$;
revoke execute on function preparar_avisos(uuid, uuid[]) from public, anon, authenticated;
grant execute on function preparar_avisos(uuid, uuid[]) to service_role;

-- ── funções que já existiam, com a linha do aviso levada em conta ──────
-- Copiadas da versão em produção (md5 conferido em 30/12/26); o que mudou
-- está marcado com 0023.

create or replace function buscar_comentarios(p_cliente uuid, p_filtro jsonb, p_limite int default 50, p_pular int default 0)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  f jsonb := case when jsonb_typeof(p_filtro) = 'object' then p_filtro else '{}'::jsonb end;
  v_de timestamptz;
  v_ate timestamptz;
  v_cats text[] := lista_de_textos(f->'categorias');
  v_vids text[] := lista_de_textos(f->'videos');
  v_sit text[] := lista_de_textos(f->'situacao');
  v_vtit text := normalizar_busca(f->>'video_titulo');
  v_autor text := normalizar_busca(f->>'autor');
  v_urg boolean := case f->>'urgente' when 'true' then true when 'false' then false end;
  v_lead boolean := case f->>'lead' when 'true' then true when 'false' then false end;
  v_conv boolean := case f->>'conversa' when 'true' then true when 'false' then false end;
  v_todos boolean := coalesce(f->>'todos', '') = 'true';
  v_ordem text := coalesce(f->>'ordem', 'recentes');
  v_prob_min int; v_cons_min int; v_cons_max int; v_cir_min int; v_cir_max int; v_soc_min int; v_soc_max int;
  v_grupos jsonb;
  v_sem text;
  v_limite int := least(greatest(coalesce(p_limite, 50), 1), 100);
  v_pular int := least(greatest(coalesce(p_pular, 0), 0), 10000);
  v_total int;
  v_itens jsonb;
begin
  if not coalesce(vejo_cliente(p_cliente), false) then
    raise exception 'Sem acesso a este cliente.' using errcode = '42501';
  end if;

  begin
    v_de := (nullif(f->>'de', '')::date)::timestamp at time zone 'America/Sao_Paulo';
    v_ate := ((nullif(f->>'ate', '')::date) + 1)::timestamp at time zone 'America/Sao_Paulo';
  exception when others then
    raise exception 'Data inválida na busca (use AAAA-MM-DD).' using errcode = '22007';
  end;

  -- número de 0 a 100 ou nada
  select (case when f->>'probabilidade_min' ~ '^\d{1,3}$' then (f->>'probabilidade_min')::int end),
         (case when f->>'consulta_min' ~ '^\d{1,3}$' then (f->>'consulta_min')::int end),
         (case when f->>'consulta_max' ~ '^\d{1,3}$' then (f->>'consulta_max')::int end),
         (case when f->>'cirurgia_min' ~ '^\d{1,3}$' then (f->>'cirurgia_min')::int end),
         (case when f->>'cirurgia_max' ~ '^\d{1,3}$' then (f->>'cirurgia_max')::int end),
         (case when f->>'socio_min' ~ '^\d{1,3}$' then (f->>'socio_min')::int end),
         (case when f->>'socio_max' ~ '^\d{1,3}$' then (f->>'socio_max')::int end)
    into v_prob_min, v_cons_min, v_cons_max, v_cir_min, v_cir_max, v_soc_min, v_soc_max;

  -- cada grupo vira {rx: termos numa expressão só, procs: procedimentos}; grupo
  -- vazio sai. Grupo com termos que não sobram (só símbolos) não acha nada
  -- ('a^' nunca bate), em vez de sumir e alargar a busca.
  select coalesce(jsonb_agg(jsonb_build_object('rx', coalesce(rx, case when cardinality(termos) > 0 then 'a^' end), 'procs', to_jsonb(procs))), '[]'::jsonb)
    into v_grupos
  from (
    select (select string_agg(p, '|') from (select padrao_busca(t) as p from unnest(lista_de_textos(g->'termos')) t) x where p is not null) as rx,
           lista_de_textos(g->'termos') as termos,
           lista_de_textos(g->'procedimentos') as procs
    from jsonb_array_elements(case when jsonb_typeof(f->'grupos') = 'array' then f->'grupos' else '[]'::jsonb end) g
  ) y
  where cardinality(termos) > 0 or cardinality(procs) > 0;

  select string_agg(p, '|') into v_sem
  from (select padrao_busca(t) as p from unnest(lista_de_textos(f->'sem')) t) x where p is not null;

  -- uma consulta só: "achados" é calculado uma vez e serve à contagem (sem
  -- limite) e à página (com limite)
  with achados as (
    select c.id, c.publicado_em, c.probabilidade, c.consulta_pct, c.cirurgia_pct, c.socio_pct, c.curtidas
    from yt_comentarios c
    cross join lateral (select normalizar_busca(c.texto || ' ' || coalesce(c.resumo, '')) as alvo) a
    where c.cliente_id = p_cliente and c.deleted_at is null
      and c.aviso_de is null -- 0023: a linha do aviso repete o comentário original
      and (v_de is null or c.publicado_em >= v_de)
      and (v_ate is null or c.publicado_em < v_ate)
      and (cardinality(v_cats) = 0 or c.categoria = any(v_cats))
      and ((cardinality(v_vids) = 0 and v_vtit = '')
           or c.video_id = any(v_vids)
           or (v_vtit <> '' and strpos(normalizar_busca(c.video_titulo), v_vtit) > 0))
      and (v_autor = '' or strpos(normalizar_busca(c.autor_nome), v_autor) > 0)
      and (v_urg is null or c.urgente = v_urg)
      and (v_lead is null or (c.lead_id is not null) = v_lead)
      and (v_conv is null or (c.conversa_de is not null) = v_conv)
      and (cardinality(v_sit) = 0
           or ('fila' = any(v_sit) and c.resposta in ('redigir', 'rascunho', 'falhou', 'publicando'))
           or ('respondido' = any(v_sit) and (c.resposta = 'publicada' or c.ja_respondido))
           or ('sem_resposta' = any(v_sit) and c.resposta = 'nenhuma' and not c.ja_respondido)
           or ('ignorado' = any(v_sit) and c.resposta = 'ignorada'))
      and (v_prob_min is null or c.probabilidade >= v_prob_min)
      and (v_cons_min is null or c.consulta_pct >= v_cons_min)
      and (v_cons_max is null or c.consulta_pct <= v_cons_max)
      and (v_cir_min is null or c.cirurgia_pct >= v_cir_min)
      and (v_cir_max is null or c.cirurgia_pct <= v_cir_max)
      and (v_soc_min is null or c.socio_pct >= v_soc_min)
      and (v_soc_max is null or c.socio_pct <= v_soc_max)
      and (jsonb_array_length(v_grupos) = 0
           or case when v_todos
             then not exists (select 1 from jsonb_array_elements(v_grupos) g
                              where not ((g->>'rx' is not null and a.alvo ~ (g->>'rx'))
                                         or c.procedimentos && lista_de_textos(g->'procs')))
             else exists (select 1 from jsonb_array_elements(v_grupos) g
                          where (g->>'rx' is not null and a.alvo ~ (g->>'rx'))
                             or c.procedimentos && lista_de_textos(g->'procs'))
           end)
      and (v_sem is null or not a.alvo ~ v_sem)
  ),
  pagina as (
    select o.id, o.ordem from (
      select id, row_number() over (order by
               case when v_ordem = 'antigos' then publicado_em end asc,
               case v_ordem when 'probabilidade' then probabilidade when 'consulta' then consulta_pct
                            when 'cirurgia' then cirurgia_pct when 'socio' then socio_pct when 'curtidas' then curtidas end desc nulls last,
               publicado_em desc, id) as ordem
      from achados
    ) o
    where o.ordem > v_pular and o.ordem <= v_pular + v_limite
  )
  select (select count(*) from achados),
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', c.id, 'comentario_id', c.comentario_id, 'video_id', c.video_id, 'video_titulo', c.video_titulo,
                    'autor_nome', c.autor_nome, 'texto', c.texto, 'resumo', c.resumo, 'publicado_em', c.publicado_em,
                    'curtidas', c.curtidas, 'triagem', c.triagem, 'probabilidade', c.probabilidade, 'categoria', c.categoria,
                    'procedimentos', to_jsonb(c.procedimentos), 'urgente', c.urgente, 'resposta', c.resposta,
                    'ja_respondido', c.ja_respondido, 'lead_id', c.lead_id, 'conversa_de', c.conversa_de,
                    'consulta_pct', c.consulta_pct, 'cirurgia_pct', c.cirurgia_pct, 'socio_pct', c.socio_pct,
                    'socio_motivo', c.socio_motivo, 'codigo', l.codigo) order by p.ordem)
           from pagina p
           join yt_comentarios c on c.id = p.id and c.cliente_id = p_cliente and c.deleted_at is null
           left join leads l on l.id = c.lead_id and l.cliente_id = p_cliente and l.deleted_at is null
         ), '[]'::jsonb)
    into v_total, v_itens;

  return jsonb_build_object('total', v_total, 'itens', v_itens);
end $$;

create or replace function funil_youtube(p_cliente uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb;
begin
  if not vejo_cliente(p_cliente) then
    raise exception 'Sem acesso a este cliente.' using errcode = '42501';
  end if;

  with l as (
    select ld.id, ld.etapa, ld.procedimentos,
      (ld.etapa <> 'novo' or exists (select 1 from yt_comentarios c where c.lead_id = ld.id and c.resposta = 'publicada')) as respondido,
      (ld.etapa in ('conversando', 'agendado', 'tratamento')
        or exists (select 1 from lead_eventos e where e.lead_id = ld.id and e.tipo in ('whatsapp', 'ligacao', 'consulta'))) as contato,
      (ld.etapa in ('agendado', 'tratamento')
        or exists (select 1 from lead_eventos e where e.lead_id = ld.id and e.tipo = 'consulta')) as agendado,
      ld.etapa = 'tratamento' as tratamento
    from leads ld
    where ld.cliente_id = p_cliente and ld.deleted_at is null
  ),
  c as (
    select video_id, video_titulo, lead_id, resposta
    from yt_comentarios
    where cliente_id = p_cliente and deleted_at is null and conversa_de is null and aviso_de is null -- 0023
  )
  select jsonb_build_object(
    'totais', (select jsonb_build_object(
        'comentarios', (select count(*) from c),
        'leads', count(*),
        'respondidos', count(*) filter (where respondido),
        'contato', count(*) filter (where contato),
        'agendado', count(*) filter (where agendado),
        'tratamento', count(*) filter (where tratamento),
        'perdidos', count(*) filter (where etapa = 'perdido'))
      from l),
    'por_video', coalesce((select jsonb_agg(x order by (x->>'leads')::int desc, (x->>'comentarios')::int desc) from (
        select jsonb_build_object(
          'video_id', c.video_id, 'titulo', max(c.video_titulo), 'comentarios', count(*),
          'leads', count(distinct c.lead_id), 'respondidos', count(*) filter (where c.resposta = 'publicada'),
          'contato', count(distinct l.id) filter (where l.contato), 'agendado', count(distinct l.id) filter (where l.agendado),
          'tratamento', count(distinct l.id) filter (where l.tratamento)) as x
        from c left join l on l.id = c.lead_id
        group by c.video_id
        order by count(distinct c.lead_id) desc, count(*) desc
        limit 25) t), '[]'::jsonb),
    'por_procedimento', coalesce((select jsonb_agg(x order by (x->>'leads')::int desc) from (
        select jsonb_build_object(
          'procedimento', p, 'leads', count(*), 'contato', count(*) filter (where contato),
          'agendado', count(*) filter (where agendado), 'tratamento', count(*) filter (where tratamento)) as x
        from l, unnest(l.procedimentos) as p
        group by p) t), '[]'::jsonb)
  ) into r;
  return r;
end $$;

create or replace function resumo_youtube(p_cliente uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not vejo_cliente(p_cliente) then
    raise exception 'Sem acesso a este cliente.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    -- 0023: a linha do aviso não é comentário lido
    'comentarios', (select count(*) from yt_comentarios where cliente_id = p_cliente and deleted_at is null and aviso_de is null),
    -- 0023: pessoas que perguntaram o que um vídeo novo responde, esperando o médico decidir
    'avisos', (select count(*) from yt_avisos where cliente_id = p_cliente and estado = 'sugerido' and deleted_at is null),
    'triagem_pendente', (select count(*) from yt_comentarios where cliente_id = p_cliente and triagem = 'pendente' and deleted_at is null),
    'para_revisar', (select count(*) from yt_comentarios where cliente_id = p_cliente and resposta in ('rascunho', 'falhou') and deleted_at is null),
    'redigir', (select count(*) from yt_comentarios where cliente_id = p_cliente and resposta = 'redigir' and deleted_at is null),
    'publicadas', (select count(*) from yt_comentarios where cliente_id = p_cliente and resposta = 'publicada' and deleted_at is null),
    'publicadas_hoje', (select count(*) from yt_comentarios where cliente_id = p_cliente and resposta = 'publicada'
                          and publicada_em >= date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'),
    'leads', (select count(*) from leads where cliente_id = p_cliente and deleted_at is null),
    'cota_hoje', (select coalesce(sum(unidades), 0) from yt_cota where cliente_id = p_cliente and dia = (now() at time zone 'America/Los_Angeles')::date),
    'edicoes_novas', (select count(*) from yt_comentarios where cliente_id = p_cliente and resposta = 'publicada' and deleted_at is null
                        and aprendido_em is null and editou_de_verdade(sugestao_ia, rascunho))
  );
end $$;

create or replace function anonimizar_lead(p_lead uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v leads%rowtype;
  v_coments uuid[];
  v_eventos uuid[];
begin
  select * into v from leads where id = p_lead and deleted_at is null for update;
  if not found or not coalesce(administro_cliente(v.cliente_id), false) then
    raise exception 'Lead não encontrado ou sem permissão (só o administrador do cliente anonimiza).' using errcode = '42501';
  end if;
  if v.anonimizado_em is not null then
    return jsonb_build_object('ja_estava', true);
  end if;

  -- novos comentários desta pessoa deixam de ser lidos
  if v.autor_canal_id is not null then
    insert into yt_bloqueados (cliente_id, autor_hash)
    values (v.cliente_id, hash_autor_youtube(v.cliente_id, v.autor_canal_id))
    on conflict (cliente_id, autor_hash) do nothing;
  end if;

  -- todos os comentários dela: os ligados ao lead e os do mesmo canal que não qualificaram
  select coalesce(array_agg(id), '{}') into v_coments from yt_comentarios
  where cliente_id = v.cliente_id
    and (lead_id = v.id or (v.autor_canal_id is not null and autor_canal_id = v.autor_canal_id));
  update yt_comentarios set
    autor_nome = 'Anonimizado', autor_canal_id = null, autor_foto_url = null,
    texto = '[comentário anonimizado a pedido da pessoa (LGPD)]',
    resumo = null,
    rascunho = case when rascunho is null then null else '[anonimizado]' end,
    sugestao_ia = case when sugestao_ia is null then null else '[anonimizado]' end,
    resposta_msg = null,
    -- 0019: a estimativa socioeconômica sai; pct_em preenchido para a varredura não recalcular
    socio_pct = null, socio_motivo = null, pct_em = coalesce(pct_em, now()),
    -- nada mais a responder para quem pediu para sair
    resposta = case when resposta in ('nenhuma', 'redigir', 'rascunho', 'falhou') then 'ignorada' else resposta end,
    triagem = case when triagem = 'pendente' then 'feita' else triagem end
  where id = any(v_coments);

  select coalesce(array_agg(id), '{}') into v_eventos from lead_eventos where lead_id = v.id;
  update lead_eventos set texto = '[anonimizado]' where lead_id = v.id and texto <> '';

  update leads set
    nome = 'Anonimizado', foto_url = null, autor_canal_id = null, telefone = null, notas = '',
    proximo_passo_em = null, anonimizado_em = now(),
    -- sai do quadro ativo; quem já fez tratamento continua contando no funil
    etapa = case when etapa = 'tratamento' then etapa else 'perdido' end
  where id = v.id;

  insert into lead_eventos (cliente_id, lead_id, tipo, texto)
  values (v.cliente_id, v.id, 'nota', 'Dados pessoais anonimizados a pedido da pessoa (LGPD).');

  -- pautas de conteúdo que citavam um comentário dela como exemplo
  update yt_pautas set exemplos = coalesce((
      select jsonb_agg(e) from jsonb_array_elements(exemplos) e
      where not coalesce((e->>'id')::uuid = any(v_coments), false)), '[]'::jsonb)
  where cliente_id = v.cliente_id
    and exists (select 1 from jsonb_array_elements(exemplos) e where coalesce((e->>'id')::uuid = any(v_coments), false));

  -- 0023: avisos de vídeo novo para ela saem da lista, sem o que ela perguntou
  update yt_avisos set porque = '', msg = null, deleted_at = coalesce(deleted_at, now())
  where cliente_id = v.cliente_id and (comentario = any(v_coments) or resposta_id = any(v_coments));

  -- a auditoria guarda o valor antigo de cada campo mudado (inclusive os que
  -- acabamos de apagar): o registro de quem mudou e quando fica, o dado pessoal sai
  update auditoria set antes = redigir_jsonb(antes, array['nome', 'foto_url', 'autor_canal_id', 'telefone', 'notas'])
  where tabela = 'leads' and registro_id = v.id and antes is not null;
  update auditoria set antes = redigir_jsonb(antes, array['texto'])
  where tabela = 'lead_eventos' and registro_id = any(v_eventos) and antes is not null;

  return jsonb_build_object('comentarios', coalesce(array_length(v_coments, 1), 0), 'eventos', coalesce(array_length(v_eventos, 1), 0));
end $$;

create or replace function ligar_lead_ao_comentario(p_comentario uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v record;
  v_lead uuid;
  v_descartados int := 0;
begin
  select id, cliente_id, autor_canal_id, autor_nome, autor_foto_url, probabilidade, procedimentos, texto, lead_id, resposta, rascunho, publicada_por, aviso_de
    into v from yt_comentarios where id = p_comentario and deleted_at is null for update;
  if not found then raise exception 'Comentário não encontrado.'; end if;

  v_lead := v.lead_id;
  if v_lead is null then
    -- sem o canal do autor não há pessoa (comentário anonimizado pela LGPD)
    if v.autor_canal_id is null then
      return jsonb_build_object('lead_id', null, 'codigo', null, 'motivo', 'O comentário não tem o canal do autor (dados apagados a pedido): não vira lead.', 'descartados', 0);
    end if;
    -- quem pediu para apagar os dados (0018) não volta a ser lead
    if exists (select 1 from yt_bloqueados b where b.cliente_id = v.cliente_id and b.autor_hash = hash_autor_youtube(v.cliente_id, v.autor_canal_id)) then
      return jsonb_build_object('lead_id', null, 'codigo', null, 'motivo', 'Esta pessoa pediu para apagar os dados (LGPD): não vira lead.', 'descartados', 0);
    end if;
    v_lead := garantir_lead(v.cliente_id, v.autor_canal_id, v.autor_nome, v.autor_foto_url, coalesce(v.probabilidade, 0), coalesce(v.procedimentos, '{}'));
    update yt_comentarios set lead_id = v_lead where id = v.id;
  end if;

  -- o comentário no histórico do lead (uma vez só: índice único). A linha do
  -- aviso (0023) repete o texto do original, que já está no histórico.
  if v.aviso_de is null then
    begin
      insert into lead_eventos (cliente_id, lead_id, tipo, texto, comentario_id, feito_por)
      values (v.cliente_id, v_lead, 'comentario', left(v.texto, 4000), v.id, null);
    exception when unique_violation then
      v_descartados := v_descartados + 1;
    end;
  end if;

  -- já respondido: a resposta no histórico e o lead em "respondido"
  if v.resposta = 'publicada' then
    begin
      insert into lead_eventos (cliente_id, lead_id, tipo, texto, comentario_id, feito_por)
      values (v.cliente_id, v_lead, 'resposta', left(coalesce(v.rascunho, ''), 4000), v.id, v.publicada_por);
    exception when unique_violation then
      v_descartados := v_descartados + 1;
    end;
    update leads set etapa = 'respondido' where id = v_lead and etapa = 'novo';
  end if;

  return jsonb_build_object('lead_id', v_lead, 'codigo', (select codigo from leads where id = v_lead), 'motivo', null, 'descartados', v_descartados);
end $$;

create or replace function vigiar() returns void
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_lig jsonb;
begin
  -- pesquisa: a edge roda no máximo 150 s (plano Free) / 400 s (pagos)
  with travadas as (
    update conteudos set pesquisa_estado = 'erro',
      pesquisa_msg = 'A busca passou de 5 minutos sem terminar e foi interrompida. Clique em "Buscar de novo".',
      pesquisa_terminada_em = now()
    where pesquisa_estado = 'buscando' and pesquisa_iniciada_em < now() - interval '5 minutes'
    returning id, cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'pesquisa_travada', 'conteudos', id, 'Busca de referências parada há mais de 5 minutos; marcada como erro.', true, now()
  from travadas;

  -- roteiro: cada passo leva no máximo alguns minutos
  with parados as (
    update roteiros set estado = 'erro',
      msg = 'A escrita parou no meio. Clique em "Continuar" para retomar de onde parou.'
    where estado in ('estrutura', 'escrevendo') and atualizado_em < now() - interval '15 minutes'
    returning id, cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'roteiro_parado', 'roteiros', id, 'Roteiro sem avanço há mais de 15 minutos; marcado como erro.', true, now()
  from parados;

  -- vídeo: o envio à HeyGen nunca confirmou
  with perdidos as (
    update videos set estado = 'falhou',
      msg = 'O envio para a HeyGen não confirmou em 10 minutos. Confira na sua conta da HeyGen antes de gerar de novo, para não pagar duas vezes.'
    where estado = 'enviando' and atualizado_em < now() - interval '10 minutes'
    returning id, cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'video_envio_perdido', 'videos', id, 'Envio à HeyGen sem confirmação em 10 minutos; marcado como falhou.', true, now()
  from perdidos;

  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe)
  select v.cliente_id, 'video_demorado', 'videos', v.id, 'Vídeo em processamento na HeyGen há mais de 3 horas.'
  from videos v
  where v.estado = 'processando' and v.deleted_at is null and v.criado_em < now() - interval '3 hours'
  on conflict (regra, alvo_id) where fechado_em is null do nothing;

  update achados a set fechado_em = now()
  where a.regra = 'video_demorado' and a.fechado_em is null
    and not exists (select 1 from videos v where v.id = a.alvo_id and v.estado = 'processando' and v.deleted_at is null);

  -- YouTube: varredura sem avanço (cada passo leva no máximo 150 s)
  with paradas as (
    update yt_varreduras set estado = 'erro',
      msg = 'A varredura parou no meio. Clique em "Varrer agora" para continuar de onde parou.'
    where estado = 'rodando' and atualizado_em < now() - interval '15 minutes'
    returning cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'youtube_varredura_parada', 'yt_varreduras', cliente_id, 'Varredura do YouTube sem avanço há mais de 15 minutos; marcada como erro.', true, now()
  from paradas;

  -- YouTube: resposta que ficou "publicando" — não se sabe se saiu. Não tenta
  -- de novo sozinha (resposta em dobro é pior que nenhuma): avisa o médico.
  with incertas as (
    update yt_comentarios set resposta = 'falhou',
      resposta_msg = 'Não sei se a resposta saiu (a publicação não confirmou). Confira no YouTube antes de publicar de novo.'
    where resposta = 'publicando' and atualizado_em < now() - interval '10 minutes'
    returning id, cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'youtube_resposta_incerta', 'yt_comentarios', id, 'Publicação no YouTube sem confirmação em 10 minutos; marcada como falhou.', true, now()
  from incertas;

  -- YouTube: quem a DashMed respondeu é lead, menos o agradecimento de
  -- elogio (0021). A publicação liga na
  -- hora; se a ligação falhou depois de publicar, liga aqui. O erro de um
  -- comentário vira achado aberto e não para o resto do vigia.
  for r in select id, cliente_id from yt_comentarios
           where resposta = 'publicada' and lead_id is null and autor_canal_id is not null and deleted_at is null
             and coalesce(categoria, '') <> 'elogio'
             and publicada_em < now() - interval '10 minutes'
           order by publicada_em limit 100
  loop
    begin
      v_lig := ligar_lead_ao_comentario(r.id);
      if v_lig->>'lead_id' is not null then
        insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
        values (r.cliente_id, 'youtube_respondido_sem_lead', 'yt_comentarios', r.id,
                'Comentário respondido pela DashMed sem lead; o lead foi ligado e a resposta entrou no histórico.', true, now());
      else
        insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe)
        values (r.cliente_id, 'youtube_respondido_sem_lead', 'yt_comentarios', r.id, coalesce(v_lig->>'motivo', 'Comentário respondido sem lead.'))
        on conflict (regra, alvo_id) where fechado_em is null do nothing;
      end if;
    exception when others then
      insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe)
      values (r.cliente_id, 'youtube_respondido_sem_lead', 'yt_comentarios', r.id, 'Comentário respondido sem lead e não consegui ligar: ' || sqlerrm)
      on conflict (regra, alvo_id) where fechado_em is null do nothing;
    end;
  end loop;
  -- o achado aberto fecha quando o comentário ganhou lead
  update achados a set fechado_em = now(), consertado = true
  where a.regra = 'youtube_respondido_sem_lead' and a.fechado_em is null
    and exists (select 1 from yt_comentarios c where c.id = a.alvo_id and c.lead_id is not null);

  -- YouTube: aviso de vídeo novo que a IA não terminou de escrever (0023). Sem
  -- isto ficaria em "redigir", fora da fila, até alguém varrer. Vai para a fila
  -- com o motivo e o botão de refazer.
  with parados as (
    update yt_comentarios set resposta = 'falhou',
      resposta_msg = 'A IA parou antes de escrever este aviso. Clique em "Refazer".'
    where resposta = 'redigir' and aviso_video_id is not null and deleted_at is null and atualizado_em < now() - interval '15 minutes'
    returning id, cliente_id)
  insert into achados (cliente_id, regra, alvo_tabela, alvo_id, detalhe, consertado, fechado_em)
  select cliente_id, 'youtube_aviso_parado', 'yt_comentarios', id, 'Aviso de vídeo novo sem texto há mais de 15 minutos; foi para a fila como problema.', true, now()
  from parados;

  -- OAuth: estado de ida e volta não serve depois de 15 minutos
  delete from oauth_estados where criado_em < now() - interval '1 day';
end $$;

-- os grants destas funções não mudam com create or replace; repetidos por clareza
revoke execute on function buscar_comentarios(uuid, jsonb, int, int) from public, anon;
revoke execute on function funil_youtube(uuid) from public, anon;
revoke execute on function resumo_youtube(uuid) from public, anon;
revoke execute on function anonimizar_lead(uuid) from public, anon;
grant execute on function buscar_comentarios(uuid, jsonb, int, int), funil_youtube(uuid), resumo_youtube(uuid), anonimizar_lead(uuid) to authenticated;
revoke execute on function ligar_lead_ao_comentario(uuid) from public, anon, authenticated;
grant execute on function ligar_lead_ao_comentario(uuid) to service_role;
revoke execute on function vigiar() from public, anon, authenticated;
