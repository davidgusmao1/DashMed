// Vídeo novo avisa quem perguntou (David, 30/12/26: "Pode construir"): quando
// sai um vídeo, acha nos comentários antigos quem já tinha perguntado aquilo e
// deixa um aviso pronto para cada pessoa. Tabelas e regras na 0023.
//
// procurarQuemPerguntou: palavras raras reduzem a lista (texto.ts) e a IA lê
//   os escolhidos e confirma quem perguntou mesmo o que o vídeo responde. Só
//   sugere: quem tira e quem manda preparar é o médico, na tela.
// prepararAvisos: o banco decide onde cada aviso é escrito (preparar_avisos) e
//   a IA escreve; os textos entram em "Respostas para revisar".
import { admin, Falha } from "./base.ts";
import { claudeDoCliente, pedirJson } from "./claude.ts";
import { hashAutor, semBloqueados } from "./leitura.ts";
import { carregarConfig, CATEGORIAS_PERGUNTA, gravarRedacao, paraRedigir, redigir } from "./seller.ts";
import { perguntasParecidas } from "./texto.ts";

/** A varredura procura sozinha para os vídeos publicados há até 14 dias; os
 *  mais antigos, só pelo botão da tela (custo de IA previsível). */
const DIAS_VIDEO_NOVO = 14;
/** Pergunta de mais de um ano não recebe aviso: parece robô. */
const DIAS_PERGUNTA = 365;
/** Medido em 30/12/26 com as perguntas reais: em "a perna ficou mais
 *  comprida?", 100 pegavam 17 das 22 do assunto; 200 pegam 21. */
const MAX_PARA_IA = 200;
/** Avisos por chamada: 3 lotes de 6 ao mesmo tempo cabem no relógio da edge. */
export const MAX_AVISOS = 18;
const LOTE = 6;

const SISTEMA_AVISOS = `Você ajuda um médico ortopedista (quadril) a avisar, no YouTube, quem já tinha perguntado nos comentários o que o vídeo novo dele responde.
Você recebe o VÍDEO NOVO (título e começo da descrição) e comentários antigos do canal (q1, q2, ...).
Devolva em pessoas só os comentários cuja PERGUNTA o vídeo novo responde diretamente: quem escreveu ficaria contente de receber "gravei um vídeo sobre o que você me perguntou".
Ficam de fora:
- quem só usa a mesma palavra, mas quer saber outra coisa;
- quem pergunta algo mais amplo ou vizinho do assunto, que o título não promete responder;
- quem só quer marcar consulta, saber preço ou convênio, elogia ou reclama;
- quem conta que já resolveu.
Se o título não diz que pergunta o vídeo responde (live com vários assuntos, título genérico), devolva a lista vazia. Na dúvida, deixe a pessoa de fora.
porque: em até 12 palavras, o que a pessoa quer saber, para o médico conferir de relance (ex.: "quer voltar a andar de moto depois da prótese"). Sem o nome dela.`;

const ESQUEMA_AVISOS = {
  type: "object",
  properties: {
    pessoas: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, porque: { type: "string" } },
        required: ["id", "porque"],
        additionalProperties: false,
      },
    },
  },
  required: ["pessoas"],
  additionalProperties: false,
};

type Video = { video_id: string; titulo: string; descricao: string; publicado_em: string };
type Pergunta = { id: string; texto: string; resumo: string | null; autor_canal_id: string; publicado_em: string };

/** As perguntas feitas antes do vídeo, em outros vídeos do canal. */
async function perguntasAntes(clienteId: string, v: Video): Promise<Pergunta[]> {
  const desde = new Date(Date.parse(v.publicado_em) - DIAS_PERGUNTA * 86_400_000).toISOString();
  const todas: Pergunta[] = [];
  // o PostgREST devolve no máximo 1.000 linhas por vez
  for (let i = 0; ; i += 1000) {
    const { data, error } = await admin.from("yt_comentarios")
      .select("id, texto, resumo, autor_canal_id, publicado_em, resposta, ja_respondido")
      .eq("cliente_id", clienteId).eq("triagem", "feita").eq("pode_responder", true).is("deleted_at", null).is("aviso_de", null)
      .not("autor_canal_id", "is", null).in("categoria", CATEGORIAS_PERGUNTA)
      .neq("video_id", v.video_id).lt("publicado_em", v.publicado_em).gte("publicado_em", desde)
      .order("id").range(i, i + 999);
    if (error) throw new Falha(`Não consegui ler os comentários antigos (${error.message}).`, 500);
    // o que o médico ignorou fica de fora (regra 4); "ignorada" com
    // ja_respondido é a que ele respondeu direto no YouTube
    for (const c of data ?? []) if ((c.resposta !== "ignorada" || c.ja_respondido) && String(c.texto).trim().length >= 10) todas.push(c as Pergunta);
    if ((data ?? []).length < 1000) return todas;
  }
}

async function procurar(clienteId: string, v: Video): Promise<{ novos: number; msg: string }> {
  const perguntas = await perguntasAntes(clienteId, v);
  // quem já está na lista deste vídeo (ou foi tirado dela) não volta
  const { data: ja, error: e1 } = await admin.from("yt_avisos").select("pessoa_hash").eq("cliente_id", clienteId).eq("video_id", v.video_id).limit(1000);
  if (e1) throw new Falha(`Não consegui ler os avisos deste vídeo (${e1.message}).`, 500);
  const conhecidas = new Set((ja ?? []).map((a) => a.pessoa_hash as string));
  const parecidas = perguntasParecidas(v, perguntas, Number.MAX_SAFE_INTEGER);
  const candidatas: (Pergunta & { hash: string })[] = [];
  for (const p of await semBloqueados(clienteId, parecidas.slice(0, MAX_PARA_IA))) {
    const hash = await hashAutor(clienteId, p.autor_canal_id);
    if (!conhecidas.has(hash)) candidatas.push({ ...p, hash });
  }
  if (!candidatas.length) return { novos: 0, msg: "Nenhuma pergunta antiga parecida com este vídeo." };

  const claude = await claudeDoCliente(clienteId, 100_000);
  const r = await pedirJson<{ pessoas: { id: string; porque: string }[] }>(claude, {
    sistema: SISTEMA_AVISOS,
    pedido: `VÍDEO NOVO: "${v.titulo}"\nDESCRIÇÃO: ${v.descricao.slice(0, 400) || "(sem descrição)"}\n\nCOMENTÁRIOS:\n${
      candidatas.map((c, i) => `q${i + 1}: ${c.texto.replace(/\s+/g, " ").slice(0, 500)}`).join("\n")}`,
    esquema: ESQUEMA_AVISOS, esforco: "medium", maxTokens: 12000, timeoutMs: 95_000,
  });
  // uma por pessoa: fica a pergunta mais recente dela
  const porPessoa = new Map<string, { c: Pergunta & { hash: string }; porque: string }>();
  for (const p of r.pessoas ?? []) {
    const c = candidatas[Number(String(p.id).replace(/\D/g, "")) - 1];
    if (!c) continue;
    const atual = porPessoa.get(c.hash);
    if (!atual || c.publicado_em > atual.c.publicado_em) porPessoa.set(c.hash, { c, porque: String(p.porque ?? "").trim().slice(0, 300) });
  }
  let novos = 0;
  if (porPessoa.size) {
    // regra 1: duas procuras ao mesmo tempo não repetem a pessoa (índice único)
    const { data, error } = await admin.from("yt_avisos").upsert(
      [...porPessoa.values()].map(({ c, porque }) => ({ cliente_id: clienteId, video_id: v.video_id, comentario: c.id, pessoa_hash: c.hash, porque })),
      { onConflict: "cliente_id,video_id,pessoa_hash", ignoreDuplicates: true },
    ).select("id");
    if (error) throw new Falha(`A IA achou quem perguntou, mas não consegui gravar (${error.message}).`, 500);
    novos = data?.length ?? 0;
    if (novos < porPessoa.size) console.warn(`avisos: ${porPessoa.size - novos} pessoa(s) já estavam na lista do vídeo ${v.video_id}; descartadas`);
  }
  // o corte aparece (regra 2)
  const corte = parecidas.length > MAX_PARA_IA ? ` (as ${MAX_PARA_IA} mais parecidas de ${parecidas.length})` : "";
  return { novos, msg: `A IA leu ${candidatas.length} pergunta(s) parecida(s)${corte} e achou ${novos} pessoa(s) para avisar.` };
}

/** Procura quem perguntou o que este vídeo responde e grava as sugestões. O
 *  que aconteceu (ou por que falhou) fica no vídeo, para a tela mostrar. */
export async function procurarQuemPerguntou(clienteId: string, videoId: string): Promise<{ novos: number; msg: string }> {
  const { data: v } = await admin.from("yt_videos").select("video_id, titulo, descricao, publicado_em")
    .eq("cliente_id", clienteId).eq("video_id", videoId).is("deleted_at", null).maybeSingle();
  if (!v) throw new Falha("Vídeo não encontrado na lista do canal. Faça uma varredura para atualizar a lista.", 404);
  if (!v.publicado_em) throw new Falha("O YouTube não informou a data deste vídeo; não dá para saber quem perguntou antes.", 409);
  const marcar = async (msg: string, falhou: boolean) => {
    const { error } = await admin.from("yt_videos").update({ avisos_em: new Date().toISOString(), avisos_msg: msg, avisos_falhou: falhou })
      .eq("cliente_id", clienteId).eq("video_id", videoId);
    if (error) throw new Falha(`Não consegui gravar o resultado da procura (${error.message}).`, 500);
  };
  let r: { novos: number; msg: string };
  try {
    r = await procurar(clienteId, v as Video);
  } catch (e) {
    await marcar(e instanceof Falha ? e.message : `Erro inesperado: ${e instanceof Error ? e.message : String(e)}`, true);
    throw e;
  }
  await marcar(r.msg, false);
  return r;
}

function videosSemProcura(clienteId: string, cabeca: boolean) {
  const desde = new Date(Date.now() - DIAS_VIDEO_NOVO * 86_400_000).toISOString();
  return admin.from("yt_videos").select("video_id", cabeca ? { count: "exact", head: true } : undefined)
    .eq("cliente_id", clienteId).is("deleted_at", null).is("avisos_em", null).gte("publicado_em", desde);
}

export async function temVideoSemProcura(clienteId: string): Promise<boolean> {
  return ((await videosSemProcura(clienteId, true)).count ?? 0) > 0;
}

/** Passo da varredura: os próximos 3 vídeos novos, ao mesmo tempo. Vídeo que
 *  falhou fica marcado com o motivo e o botão de tentar de novo na tela; não
 *  trava a rodada nem se repete sozinho. */
export async function procurarNosVideosNovos(clienteId: string): Promise<string> {
  const { data, error } = await videosSemProcura(clienteId, false).order("publicado_em", { ascending: false }).limit(3);
  if (error) throw new Falha(`Não consegui ler os vídeos novos (${error.message}).`, 500);
  const videos = (data ?? []) as { video_id: string }[];
  if (!videos.length) return "Nenhum vídeo novo para conferir.";
  const rs = await Promise.allSettled(videos.map((v) => procurarQuemPerguntou(clienteId, v.video_id)));
  const falhas = rs.filter((r) => r.status === "rejected").length;
  const pessoas = rs.reduce((n, r) => n + (r.status === "fulfilled" ? r.value.novos : 0), 0);
  return `${videos.length} vídeo(s) novo(s) conferido(s): ${pessoas} pessoa(s) já tinham perguntado${falhas ? `; ${falhas} com erro (ver em Vídeos novos)` : ""}.`;
}

export type Preparo = { prontos: number; problemas: number; pulados: { id: string; msg: string }[] };

/** Prepara os avisos escolhidos: o texto entra na fila de revisão. */
export async function prepararAvisos(clienteId: string, ids: string[]): Promise<Preparo> {
  const { data, error } = await admin.rpc("preparar_avisos", { p_cliente: clienteId, p_avisos: ids });
  if (error) throw new Falha(`Não consegui preparar os avisos (${error.message}).`, 500);
  const { linhas, pulados } = data as { linhas: string[]; pulados: { id: string; msg: string }[] };
  if (!linhas.length) return { prontos: 0, problemas: 0, pulados };

  // daqui para a frente a linha já está em "redigir": se a escrita falhar, ela
  // vai para a fila com o motivo (regra 2), em vez de sumir das duas telas
  const semTexto = async (quais: string[], e: unknown) => {
    const motivo = e instanceof Error ? e.message : String(e);
    const { data: d, error: e2 } = await admin.from("yt_comentarios")
      .update({ resposta: "falhou", resposta_msg: `A IA não escreveu este aviso (${motivo}). Clique em "Refazer".` })
      .in("id", quais).eq("resposta", "redigir").select("id");
    if (e2) throw new Falha(`A IA não escreveu e não consegui registrar o motivo (${e2.message}).`, 500);
    return d?.length ?? 0;
  };
  try {
    const config = await carregarConfig(clienteId);
    const itens = await paraRedigir({ clienteId, ids: linhas, limite: linhas.length });
    const lotes = Array.from({ length: Math.ceil(itens.length / LOTE) }, (_, i) => itens.slice(i * LOTE, (i + 1) * LOTE));
    const rs = await Promise.all(lotes.map(async (lote) => {
      try {
        return await gravarRedacao(lote, await redigir(clienteId, lote, config), ["redigir"]);
      } catch (e) {
        return { ok: 0, problemas: await semTexto(lote.map((i) => i.id), e), pulados: 0 };
      }
    }));
    return { prontos: rs.reduce((n, r) => n + r.ok, 0), problemas: rs.reduce((n, r) => n + r.problemas, 0), pulados };
  } catch (e) {
    return { prontos: 0, problemas: await semTexto(linhas, e), pulados };
  }
}
