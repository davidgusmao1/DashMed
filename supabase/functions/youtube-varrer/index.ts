// Varredura do canal do YouTube (David, 12/11/26: "pegar os comentários ...
// começando pelos comentários mais recentes aos mais antigos").
//
// Um passo por execução (o relógio da edge é curto), encadeados:
//   ler_novos → [videos, 1x/dia] → conversas → triar (lotes de 40) → redigir (lotes de 6) → [estimar] → [avisos] → ler_historico → ...
// - ler_novos: do topo até o comentário mais novo já lido;
// - ler_historico: a próxima página para trás, guardada em historico_token;
// - triar: a IA dá probabilidade, procedimento, urgência; quem qualifica vira
//   lead (um por pessoa) e entra na fila de resposta;
// - redigir: a IA escreve a resposta; fica como rascunho para o médico publicar;
// - estimar: as porcentagens de consulta, cirurgia e socioeconômica (0019) dos
//   comentários triados antes delas; acaba quando todos têm (pct_em);
// - avisos: para cada vídeo novo, quem já tinha perguntado aquilo (0023). Só
//   sugere; preparar o aviso é o médico, na tela.
// Teto de passos por rodada (custo de IA previsível); a rodada seguinte (cron
// de hora em hora ou botão) continua de onde parou. Travou? O vigia marca erro.
//
// Quem pode chamar: o médico (sessão), a própria função (chave de serviço) e o
// cron do banco (cabeçalho x-dashmed-cron). Sem JWT no gateway: a função
// confere as três formas.
import {
  admin, chamadaInterna, chamarFuncaoInterna, CORS, corpoJson, ehUuid, emSegundoPlano, enxerga, Falha, lerSegredo, quemPediu,
  responder, respostaDeErro, VIOLACAO_UNICA,
} from "../_shared/base.ts";
import { type Avaliacao, carregarConfig, estimarPorcentagens, gravarRedacao, paraRedigir, qualifica, redigir, triar } from "../_shared/seller.ts";
import { canalConectado, gastarCota, lerPagina, mensagensDaConversa, tokenDeAcesso, type ComentarioLido, videosDoCanal } from "../_shared/youtube.ts";
import { procurarNosVideosNovos, temVideoSemProcura } from "../_shared/avisos.ts";
import { gravarLidos, semBloqueados } from "../_shared/leitura.ts";
import { mensagensDepoisDoCanal } from "../_shared/texto.ts";

const MAX_PASSOS = 16;
const LOTE_TRIAGEM = 40;
const LOTE_REDACAO = 6;
const LOTE_PORCENTAGENS = 50;
const PAGINAS_NOVOS = 5;
const PAGINAS_HISTORICO = 3;
const CONVERSAS_POR_PASSO = 30;
// catálogo de vídeos do canal (para a resposta sugerir um): relido 1x por dia
const CATALOGO_VALE_MS = 24 * 3600_000;
// elogio só ganha agradecimento se for recente: agradecer comentário de anos
// atrás parece robô (o histórico do canal é lido para trás)
const ELOGIO_RECENTE_MS = 30 * 86_400_000;

function iguais(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

type Varredura = {
  cliente_id: string;
  estado: string;
  passo: string | null;
  passos: number;
  mais_novo_em: string | null;
  historico_token: string | null;
  historico_completo: boolean;
  lidos_total: number;
  videos_em: string | null;
};

async function contar(clienteId: string, campo: "triagem" | "resposta", valor: string): Promise<number> {
  const { count } = await admin.from("yt_comentarios").select("id", { count: "exact", head: true })
    .eq("cliente_id", clienteId).eq(campo, valor).is("deleted_at", null);
  return count ?? 0;
}

/** Comentários triados antes da 0019, ainda sem as três porcentagens. */
function semPorcentagens(clienteId: string, campos: string, cabeca = false) {
  return admin.from("yt_comentarios").select(campos, cabeca ? { count: "exact", head: true } : undefined)
    .eq("cliente_id", clienteId).eq("triagem", "feita").is("pct_em", null).is("deleted_at", null);
}

async function lerNovos(v: Varredura, canalId: string, token: string): Promise<string> {
  let pagina: string | null = null;
  const novos: ComentarioLido[] = [];
  let chegou = false;
  const primeiraLeitura = !v.mais_novo_em;
  let proximaDoTopo: string | null = null;
  for (let i = 0; i < (primeiraLeitura ? 1 : PAGINAS_NOVOS) && !chegou; i++) {
    await gastarCota(v.cliente_id, 1);
    const r = await lerPagina(token, canalId, pagina);
    for (const c of r.itens) {
      if (v.mais_novo_em && c.publicado_em <= v.mais_novo_em) { chegou = true; break; }
      novos.push(c);
    }
    proximaDoTopo = r.proxima;
    pagina = r.proxima;
    if (!pagina) { chegou = true; break; }
  }
  const gravados = await gravarLidos(v.cliente_id, canalId, token, novos);
  const maisNovo = novos.reduce<string | null>((m, c) => (!m || c.publicado_em > m ? c.publicado_em : m), v.mais_novo_em);
  const mudanca: Record<string, unknown> = { mais_novo_em: maisNovo, lidos_total: v.lidos_total + gravados };
  if (primeiraLeitura) {
    // primeira leitura: o histórico começa logo depois da primeira página
    mudanca.historico_token = proximaDoTopo;
    mudanca.historico_completo = !proximaDoTopo;
    mudanca.historico_ate = novos.length ? novos[novos.length - 1].publicado_em : null;
  }
  await admin.from("yt_varreduras").update(mudanca).eq("cliente_id", v.cliente_id);
  if (primeiraLeitura) {
    return `Primeira leitura: os ${gravados} comentário(s) mais recente(s). Os mais antigos vêm em seguida, página a página.`;
  }
  return `${gravados} comentário(s) novo(s) lido(s).${!chegou ? " Muitos comentários novos: o resto entra na próxima rodada." : ""}`;
}

async function lerHistorico(v: Varredura, canalId: string, token: string): Promise<string> {
  let pagina = v.historico_token;
  let gravados = 0;
  let ate: string | null = null;
  for (let i = 0; i < PAGINAS_HISTORICO && pagina; i++) {
    await gastarCota(v.cliente_id, 1);
    let r;
    try {
      r = await lerPagina(token, canalId, pagina);
    } catch (e) {
      // página antiga que o YouTube não aceita mais: recomeça o histórico do topo
      // (os já lidos não duplicam)
      if (e instanceof Falha && /pageToken|invalid/i.test(e.message)) {
        await admin.from("yt_varreduras").update({ historico_token: null, historico_completo: false }).eq("cliente_id", v.cliente_id);
        return "A página do histórico venceu; o histórico recomeça do topo na próxima rodada.";
      }
      throw e;
    }
    gravados += await gravarLidos(v.cliente_id, canalId, token, r.itens);
    if (r.itens.length) ate = r.itens[r.itens.length - 1].publicado_em;
    pagina = r.proxima;
  }
  await admin.from("yt_varreduras").update({
    historico_token: pagina, historico_completo: !pagina, ...(ate ? { historico_ate: ate } : {}), lidos_total: v.lidos_total + gravados,
  }).eq("cliente_id", v.cliente_id);
  return `${gravados} comentário(s) antigo(s) lido(s)${ate ? ` (até ${new Date(ate).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })})` : ""}.${!pagina ? " Histórico do canal lido por inteiro." : ""}`;
}

/** Seguir a conversa (David, 14/11/26): nas conversas em que o canal respondeu
 *  nos últimos 30 dias, o que chegou depois da última resposta do canal vira
 *  mensagem de continuação (conversa_de) e passa pela triagem. 1 unidade por
 *  conversa. */
async function lerConversas(clienteId: string, canalId: string, token: string): Promise<string> {
  const desde = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { data } = await admin.from("yt_comentarios")
    .select("id, comentario_id, video_id, video_titulo, lead_id, autor_canal_id")
    .eq("cliente_id", clienteId).is("conversa_de", null).is("deleted_at", null)
    .or(`and(resposta.eq.publicada,publicada_em.gte.${desde}),and(ja_respondido.eq.true,publicado_em.gte.${desde})`)
    .order("conversa_checada_em", { ascending: true, nullsFirst: true }).limit(CONVERSAS_POR_PASSO);
  const topos = data ?? [];
  if (!topos.length) return "Nenhuma conversa para conferir.";
  let novas = 0;
  for (const t of topos) {
    await gastarCota(clienteId, 1);
    const depois = mensagensDepoisDoCanal(await mensagensDaConversa(token, t.comentario_id), canalId);
    if (depois.length) {
      const { data: ja } = await admin.from("yt_comentarios").select("thread_id").eq("cliente_id", clienteId).in("thread_id", depois.map((m) => m.id));
      const conhecidas = new Set((ja ?? []).map((x) => x.thread_id as string));
      const ineditas = await semBloqueados(clienteId, depois.filter((m) => !conhecidas.has(m.id)));
      if (ineditas.length) {
        // a pessoa escreveu de novo: sugestão antiga desta conversa, não
        // editada, sai da fila (uma resposta por conversa, para a mais nova)
        await admin.from("yt_comentarios").update({ resposta: "nenhuma", resposta_msg: "Substituída: chegou mensagem mais nova nesta conversa." })
          .eq("conversa_de", t.id).in("resposta", ["redigir", "rascunho", "falhou"]).eq("rascunho_editado", false);
        const linhas = ineditas.map((m) => ({
          cliente_id: clienteId, canal_id: canalId, thread_id: m.id, comentario_id: t.comentario_id, video_id: t.video_id,
          video_titulo: t.video_titulo, autor_nome: m.autor_nome, autor_canal_id: m.autor_canal_id, autor_foto_url: m.autor_foto_url,
          texto: m.texto, publicado_em: m.publicado_em, conversa_de: t.id,
          // o lead da conversa só se quem escreveu é a mesma pessoa
          lead_id: m.autor_canal_id && m.autor_canal_id === t.autor_canal_id ? t.lead_id : null,
        }));
        const { data: ins, error } = await admin.from("yt_comentarios").upsert(linhas, { onConflict: "cliente_id,thread_id", ignoreDuplicates: true }).select("id");
        if (error) throw new Falha(`Não consegui gravar as mensagens novas da conversa (${error.message}).`, 500);
        novas += ins?.length ?? 0;
      }
    }
    await admin.from("yt_comentarios").update({ conversa_checada_em: new Date().toISOString() }).eq("id", t.id);
  }
  return `${topos.length} conversa(s) conferida(s): ${novas} mensagem(ns) nova(s) de quem você respondeu.`;
}

async function passoTriar(clienteId: string): Promise<string> {
  const c = await carregarConfig(clienteId);
  const { data } = await admin.from("yt_comentarios")
    .select("id, texto, autor_nome, autor_canal_id, autor_foto_url, video_titulo, ja_respondido, pode_responder, conversa_de, lead_id, publicado_em, resposta, rascunho, publicada_por")
    .eq("cliente_id", clienteId).eq("triagem", "pendente").is("deleted_at", null)
    .order("publicado_em", { ascending: false }).limit(LOTE_TRIAGEM);
  const lote = data ?? [];
  if (!lote.length) return "Nada para triar.";
  const avaliacoes = await triar(clienteId, lote, c);
  let leads = 0;
  let paraResponder = 0;
  let agradecimentos = 0;
  let descartados = 0;
  /** regra 1 (0021): um evento de cada tipo por comentário no histórico do lead;
   *  o repetido (o médico ligou pela busca ao mesmo tempo) é descartado e contado */
  const noHistorico = async (evento: Record<string, unknown>) => {
    const { error } = await admin.from("lead_eventos").insert(evento);
    if (error?.code === VIOLACAO_UNICA) descartados++;
    else if (error) throw new Falha(`Não consegui gravar o histórico do lead (${error.message}).`, 500);
  };
  for (const x of lote) {
    const a: Avaliacao | undefined = avaliacoes.get(x.id);
    if (!a) {
      await admin.from("yt_comentarios").update({ triagem: "erro", resumo: "A IA não avaliou este comentário." }).eq("id", x.id);
      continue;
    }
    let leadId: string | null = null;
    // já ligado a um lead (continuação de conversa de quem é lead, ou o médico
    // respondeu pela busca antes da triagem — 0021) continua lead
    const ehLead = (qualifica(a, c) || !!x.lead_id) && !!x.autor_canal_id;
    if (ehLead) {
      const { data: id, error } = await admin.rpc("garantir_lead", {
        p_cliente: clienteId, p_autor: x.autor_canal_id, p_nome: x.autor_nome, p_foto: x.autor_foto_url, p_prob: a.probabilidade, p_procs: a.procedimentos,
      });
      if (error) throw new Falha(`Não consegui criar o lead (${error.message}).`, 500);
      leadId = id as string;
      leads++;
      await noHistorico({ cliente_id: clienteId, lead_id: leadId, tipo: "comentario", texto: x.texto.slice(0, 4000), comentario_id: x.id, feito_por: null });
      // o médico já respondeu no YouTube: o lead já está em conversa
      if (x.ja_respondido) await admin.from("leads").update({ etapa: "respondido" }).eq("id", leadId).eq("etapa", "novo");
      // respondeu pela busca antes da triagem (15/11/26): a resposta entra no
      // histórico do lead e o lead já está respondido
      if (x.resposta === "publicada") {
        await noHistorico({ cliente_id: clienteId, lead_id: leadId, tipo: "resposta", texto: String(x.rascunho ?? "").slice(0, 4000), comentario_id: x.id, feito_por: x.publicada_por });
        await admin.from("leads").update({ etapa: "respondido" }).eq("id", leadId).eq("etapa", "novo");
      }
      // a pessoa respondeu à resposta: a conversa andou
      if (x.conversa_de) await admin.from("leads").update({ etapa: "conversando" }).eq("id", leadId).in("etapa", ["novo", "respondido"]);
    }
    // o médico já mexeu na resposta pela busca (escreveu, pediu à IA,
    // publicou ou ignorou): a triagem não troca (regra 4)
    let responder = ehLead && !x.ja_respondido && x.pode_responder && x.resposta === "nenhuma";
    if (responder && x.conversa_de) {
      // na conversa, só a mensagem mais nova ganha resposta, e só se pede algo
      // (não para "obrigada", elogio ou spam)
      const { count: maisNovas } = await admin.from("yt_comentarios").select("id", { count: "exact", head: true })
        .eq("conversa_de", x.conversa_de).gt("publicado_em", x.publicado_em);
      responder = !maisNovas && (a.urgente || !["elogio", "spam", "critica", "outro"].includes(a.categoria));
    }
    // elogio recente (David, 15/11/26: "os comentários que são varridos e são
    // elogios ... botar uma mensagem mais simples de agradecimento e já botar a
    // barrinha verde"): vai para a fila; a redação agradece em poucas frases e
    // marca como revisada. Agradecer não é oferta: a pessoa não vira lead.
    const agradecer = !responder && !ehLead && !x.conversa_de && a.categoria === "elogio" && !a.urgente && !x.ja_respondido
      && x.pode_responder && x.resposta === "nenhuma" && Date.now() - new Date(x.publicado_em).getTime() < ELOGIO_RECENTE_MS;
    await admin.from("yt_comentarios").update({
      triagem: "feita", probabilidade: a.probabilidade, categoria: a.categoria, procedimentos: a.procedimentos, urgente: a.urgente,
      resumo: a.resumo, triado_em: new Date().toISOString(),
      // não desliga o lead que o médico ligou pela busca enquanto a IA triava (regra 4)
      ...(leadId ? { lead_id: leadId } : {}),
      consulta_pct: a.consulta, cirurgia_pct: a.cirurgia, socio_pct: a.socio, socio_motivo: a.socio_motivo, pct_em: new Date().toISOString(),
    }).eq("id", x.id);
    // só entra na fila se ninguém mexeu na resposta enquanto a IA triava
    if (responder || agradecer) {
      const { data: foi } = await admin.from("yt_comentarios").update({ resposta: "redigir" }).eq("id", x.id).eq("resposta", "nenhuma").select("id");
      if (foi?.length) {
        if (responder) paraResponder++;
        else agradecimentos++;
      }
    }
  }
  if (descartados) console.warn(`youtube-varrer: ${descartados} registro(s) repetido(s) do histórico do lead descartado(s) na triagem`);
  return `${lote.length} comentário(s) triado(s): ${leads} lead(s), ${paraResponder} para responder${agradecimentos ? `, ${agradecimentos} elogio(s) para agradecer` : ""}${descartados ? `; ${descartados} registro(s) repetido(s) no histórico descartado(s)` : ""}.`;
}

/** As três porcentagens (0019) dos comentários triados antes delas: primeiro
 *  os de leads (a fila inteira está aqui), depois o resto, do mais novo ao
 *  mais antigo. Só grava as porcentagens; triagem, lead e fila não mudam. */
async function passoEstimar(clienteId: string): Promise<string> {
  const c = await carregarConfig(clienteId);
  const campos = "id, texto, autor_nome, video_titulo";
  type Linha = { id: string; texto: string; autor_nome: string; video_titulo: string | null };
  const { data: deLeads, error: e1 } = await semPorcentagens(clienteId, campos).not("lead_id", "is", null)
    .order("publicado_em", { ascending: false }).limit(LOTE_PORCENTAGENS);
  if (e1) throw new Falha(`Não consegui ler os comentários sem porcentagem (${e1.message}).`, 500);
  let lote = (deLeads ?? []) as unknown as Linha[];
  if (lote.length < LOTE_PORCENTAGENS) {
    const { data: outros, error: e2 } = await semPorcentagens(clienteId, campos).is("lead_id", null)
      .order("publicado_em", { ascending: false }).limit(LOTE_PORCENTAGENS - lote.length);
    if (e2) throw new Falha(`Não consegui ler os comentários sem porcentagem (${e2.message}).`, 500);
    lote = [...lote, ...((outros ?? []) as unknown as Linha[])];
  }
  if (!lote.length) return "Nada para calcular.";
  const mapa = await estimarPorcentagens(clienteId, lote, c);
  const agora = new Date().toISOString();
  let semAvaliacao = 0;
  for (const x of lote) {
    const p = mapa.get(x.id);
    // a IA pulou: marca assim mesmo (senão o passo repetiria para sempre) e conta na mensagem
    if (!p) semAvaliacao++;
    const { error } = await admin.from("yt_comentarios").update(p
      ? { consulta_pct: p.consulta, cirurgia_pct: p.cirurgia, socio_pct: p.socio, socio_motivo: p.socio_motivo, pct_em: agora }
      : { pct_em: agora }).eq("id", x.id).is("pct_em", null);
    if (error) throw new Falha(`Não consegui gravar as porcentagens (${error.message}).`, 500);
  }
  return `Porcentagens calculadas para ${lote.length - semAvaliacao} comentário(s) já triado(s)${semAvaliacao ? `; a IA não avaliou ${semAvaliacao}, que ficam sem porcentagem` : ""}.`;
}

/** Uma resposta pendente por pessoa (David, 12/11/26: "vamos ajustar" — na
 *  primeira rodada a mesma pessoa recebeu duas respostas em comentários
 *  diferentes, o que no YouTube parece spam). Se a pessoa já tem resposta na
 *  fila, sendo publicada, ou publicada há menos de 7 dias, este comentário fica
 *  no histórico do lead sem gerar outra resposta. O aviso de vídeo novo (0023)
 *  não conta: pergunta nova da pessoa vale mais que o aviso. */
async function jaTemRespostaDaPessoa(leadId: string, comentarioId: string): Promise<boolean> {
  const seteDias = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { count } = await admin.from("yt_comentarios").select("id", { count: "exact", head: true })
    .eq("lead_id", leadId).neq("id", comentarioId).is("deleted_at", null).is("aviso_de", null)
    .or(`resposta.in.(rascunho,falhou,publicando),and(resposta.eq.publicada,publicada_em.gte.${seteDias})`);
  return (count ?? 0) > 0;
}

async function passoRedigir(clienteId: string): Promise<string> {
  const c = await carregarConfig(clienteId);
  const candidatos = await paraRedigir({ clienteId, limite: LOTE_REDACAO * 3 });
  if (!candidatos.length) return "Nada para redigir.";
  const itens: typeof candidatos = [];
  const pessoasDoLote = new Set<string>();
  let juntados = 0;
  for (const it of candidatos) {
    if (itens.length >= LOTE_REDACAO) break;
    // continuação de conversa: a regra é uma por conversa (aplicada ao ler);
    // aviso de vídeo novo: já conferida ao preparar (preparar_avisos, 0023)
    if (!it.conversa_de && !it.aviso && it.lead_id && (pessoasDoLote.has(it.lead_id) || await jaTemRespostaDaPessoa(it.lead_id, it.id))) {
      juntados++;
      await admin.from("yt_comentarios").update({
        resposta: "nenhuma", resposta_msg: "Mesma pessoa de outro comentário que já tem resposta (na fila ou publicada há menos de 7 dias): uma resposta por vez.",
      }).eq("id", it.id).eq("resposta", "redigir");
      continue;
    }
    if (it.lead_id) pessoasDoLote.add(it.lead_id);
    itens.push(it);
  }
  if (!itens.length) return `${juntados} comentário(s) de quem já tem resposta: sem resposta nova.`;
  // só grava no que continua "redigir": o médico pode ter respondido pela busca enquanto a IA escrevia
  const r = await gravarRedacao(itens, await redigir(clienteId, itens, c), ["redigir"]);
  // agradecimento de elogio (15/11/26): já fica com a barra verde, quase pronto
  // para publicar; o que deu problema fica sem a barra, com o motivo
  const elogios = itens.filter((i) => i.categoria === "elogio").map((i) => i.id);
  if (elogios.length) {
    const { error } = await admin.from("yt_comentarios").update({ revisada_em: new Date().toISOString() })
      .in("id", elogios).eq("resposta", "rascunho").is("revisada_em", null);
    if (error) throw new Falha(`Não consegui marcar os agradecimentos como prontos (${error.message}).`, 500);
  }
  return `${r.ok} resposta(s) pronta(s) para revisar${r.problemas ? `, ${r.problemas} com problema (ver na fila)` : ""}${juntados ? `; ${juntados} de quem já tem resposta` : ""}${r.pulados ? `; ${r.pulados} você já tinha respondido pela busca` : ""}.`;
}

/** Relê os vídeos públicos do canal: novos entram, os que saíram são
 *  arquivados (deleted_at), os que voltaram reaparecem. */
async function atualizarCatalogo(clienteId: string, canalId: string, token: string): Promise<string> {
  // reserva a cota antes (1.000 vídeos = 21 unidades no máximo)
  await gastarCota(clienteId, 21);
  // a playlist de uploads pode repetir um vídeo entre páginas (visto na 1ª
  // leitura, 14/11/26): um por video_id, senão o upsert recusa o lote
  const { videos: lidos } = await videosDoCanal(token, canalId);
  const videos = [...new Map(lidos.map((v) => [v.video_id, v])).values()];
  const agora = new Date().toISOString();
  for (let i = 0; i < videos.length; i += 200) {
    const { error } = await admin.from("yt_videos").upsert(
      videos.slice(i, i + 200).map((v) => ({ cliente_id: clienteId, ...v, visto_em: agora, deleted_at: null })),
      { onConflict: "cliente_id,video_id" },
    );
    if (error) throw new Falha(`Não consegui gravar a lista de vídeos (${error.message}).`, 500);
  }
  // só arquiva quando a leitura veio inteira: lista vazia é mais provável erro do que canal sem vídeo
  let arquivados = 0;
  if (videos.length) {
    const { data } = await admin.from("yt_videos").update({ deleted_at: agora })
      .eq("cliente_id", clienteId).is("deleted_at", null).lt("visto_em", agora).select("id");
    arquivados = data?.length ?? 0;
  }
  await admin.from("yt_varreduras").update({ videos_em: agora }).eq("cliente_id", clienteId);
  return `Lista de vídeos do canal atualizada: ${videos.length} público(s)${arquivados ? `, ${arquivados} saíram` : ""}.`;
}

/** Um passo da rodada e o disparo do seguinte. */
async function passo(clienteId: string): Promise<void> {
  const { data } = await admin.from("yt_varreduras").select("*").eq("cliente_id", clienteId).maybeSingle();
  const v = data as Varredura | null;
  if (!v || v.estado !== "rodando") return;
  try {
    const canal = await canalConectado(clienteId);
    if (!(await lerSegredo(clienteId, "anthropic"))) {
      throw new Falha("Falta a chave da Anthropic (Claude) para a triagem. Coloque em Configurações → Chaves de API.", 412);
    }
    const atual = v.passo ?? "ler_novos";
    let msg: string;
    if (atual === "ler_novos" || atual === "ler_historico" || atual === "conversas" || atual === "videos") {
      const token = await tokenDeAcesso(clienteId);
      msg = atual === "ler_novos" ? await lerNovos(v, canal.canal_id, token)
        : atual === "conversas" ? await lerConversas(clienteId, canal.canal_id, token)
        : atual === "videos" ? await atualizarCatalogo(clienteId, canal.canal_id, token)
        : await lerHistorico(v, canal.canal_id, token);
    } else if (atual === "triar") {
      msg = await passoTriar(clienteId);
    } else if (atual === "estimar") {
      msg = await passoEstimar(clienteId);
    } else if (atual === "avisos") {
      msg = await procurarNosVideosNovos(clienteId);
    } else {
      msg = await passoRedigir(clienteId);
    }
    const passos = v.passos + 1;
    // o que fazer a seguir: primeiro esvaziar a triagem, depois a redação, as
    // porcentagens dos já triados (0019), os vídeos novos (0023), e então avançar no histórico
    const { data: depois } = await admin.from("yt_varreduras").select("historico_token, historico_completo").eq("cliente_id", clienteId).single();
    let proximo: string | null = null;
    const catalogoVelho = !v.videos_em || Date.now() - Date.parse(v.videos_em) > CATALOGO_VALE_MS;
    if (atual === "ler_novos") proximo = catalogoVelho ? "videos" : "conversas";
    else if (atual === "videos") proximo = "conversas";
    else if (await contar(clienteId, "triagem", "pendente")) proximo = "triar";
    else if (await contar(clienteId, "resposta", "redigir")) proximo = "redigir";
    else if ((await semPorcentagens(clienteId, "id", true)).count) proximo = "estimar";
    // depois da triagem: a procura usa a categoria de cada comentário
    else if (await temVideoSemProcura(clienteId)) proximo = "avisos";
    else if (!depois?.historico_completo && depois?.historico_token) proximo = "ler_historico";

    if (!proximo || passos >= MAX_PASSOS) {
      const fim = !proximo ? "Rodada concluída." : "Rodada encerrada no limite de passos; a próxima continua de onde parou.";
      await admin.from("yt_varreduras").update({ estado: "parada", passo: null, passos, msg: `${msg} ${fim}`, terminada_em: new Date().toISOString() }).eq("cliente_id", clienteId);
      return;
    }
    await admin.from("yt_varreduras").update({ passo: proximo, passos, msg }).eq("cliente_id", clienteId);
    await chamarFuncaoInterna("youtube-varrer", { acao: "continuar", cliente_id: clienteId });
  } catch (e) {
    const msg = e instanceof Falha ? e.message : `Erro inesperado: ${e instanceof Error ? e.message : String(e)}`;
    console.error("youtube-varrer", clienteId, msg);
    await admin.from("yt_varreduras").update({ estado: "erro", msg, terminada_em: new Date().toISOString() }).eq("cliente_id", clienteId);
  }
}

/** Começa uma rodada se não houver outra andando (troca de estado atômica). */
async function comecar(clienteId: string): Promise<boolean> {
  await admin.from("yt_varreduras").upsert({ cliente_id: clienteId }, { onConflict: "cliente_id", ignoreDuplicates: true });
  const parada = new Date(Date.now() - 15 * 60_000).toISOString();
  const { data } = await admin.from("yt_varreduras").update({
    estado: "rodando", passo: "ler_novos", passos: 0, msg: "Lendo comentários novos…", iniciada_em: new Date().toISOString(), terminada_em: null,
  }).eq("cliente_id", clienteId).or(`estado.neq.rodando,atualizado_em.lt.${parada}`).select("cliente_id");
  return !!data?.length;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new Falha("Use POST.", 405);
    const cron = iguais(req.headers.get("x-dashmed-cron") ?? "", Deno.env.get("DASHMED_CRON_TOKEN") ?? "");
    const interno = chamadaInterna(req);
    const eu = cron || interno ? null : await quemPediu(req);
    const p = await corpoJson<{ acao?: string; cliente_id?: string }>(req);

    if (p.acao === "cron") {
      if (!cron) throw new Falha("Só o agendador chama esta ação.", 403);
      const { data: ativos } = await admin.from("seller_config").select("cliente_id").eq("automatico", true);
      const { data: conectados } = await admin.from("integracoes").select("cliente_id").eq("provedor", "youtube");
      const comCanal = new Set((conectados ?? []).map((c) => c.cliente_id));
      const alvos = (ativos ?? []).map((a) => a.cliente_id as string).filter((id) => comCanal.has(id));
      for (const id of alvos) {
        if (!(await comecar(id))) continue;
        try {
          await chamarFuncaoInterna("youtube-varrer", { acao: "continuar", cliente_id: id });
        } catch (e) {
          await admin.from("yt_varreduras").update({ estado: "erro", msg: `A rodada automática não começou: ${e instanceof Error ? e.message : e}` }).eq("cliente_id", id);
        }
      }
      return responder({ ok: true, clientes: alvos.length });
    }

    if (!ehUuid(p.cliente_id)) throw new Falha("Cliente inválido.");
    if (eu && !enxerga(eu, p.cliente_id)) throw new Falha("Você não tem acesso a este cliente.", 403);

    if (p.acao === "varrer") {
      if (!cron && !interno && !eu) throw new Falha("Sem permissão.", 401);
      await canalConectado(p.cliente_id);
      if (!(await comecar(p.cliente_id))) throw new Falha("Já há uma varredura andando. Espere ela terminar.", 409);
      emSegundoPlano(passo(p.cliente_id));
      return responder({ ok: true, mensagem: "Varredura começou. Os comentários aparecem aos poucos." }, 202);
    }
    if (p.acao === "continuar") {
      if (!interno) throw new Falha("Só a própria varredura continua a si mesma.", 403);
      emSegundoPlano(passo(p.cliente_id));
      return responder({ ok: true }, 202);
    }
    throw new Falha("Ação desconhecida.", 400);
  } catch (e) {
    return respostaDeErro(e);
  }
});
