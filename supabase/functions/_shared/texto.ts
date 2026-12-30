// Regras de texto do módulo Conteúdos, sem rede nem banco, para o teste em
// supabase/tests/conteudos.ts conferir em segundos.

/** Ritmo de fala de vídeo explicativo (o mesmo que usamos para estimar a
 *  duração): 15 minutos ≈ 2.250 palavras. */
export const PALAVRAS_POR_MINUTO = 150;

/** A HeyGen aceita no máximo 5.000 caracteres de roteiro por cena
 *  (developers.heygen.com/docs/usage-limits, consultado em 10/11/26). Ficamos
 *  com folga. */
export const LIMITE_CENA = 4800;

/** A HeyGen aceita no máximo 50 cenas por vídeo. */
export const MAX_CENAS = 50;

export function contarPalavras(texto: string): number {
  const t = texto.trim();
  return t ? t.split(/\s+/).length : 0;
}

export function minutosDeFala(palavras: number): number {
  return Math.round((palavras / PALAVRAS_POR_MINUTO) * 10) / 10;
}

const ENTIDADES: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " ",
};

/** O resumo da Europe PMC vem com HTML (<h4>Objective</h4>...). */
export function limparResumo(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<\/(h\d|p|div|li)>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTIDADES[e.toLowerCase()] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** O que vai para a voz do avatar: sem marcação, sem colchetes (indicações de
 *  cena ou PMIDs não são falados), parágrafos preservados. */
export function limparParaFala(texto: string): string {
  return texto
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[*_#`>]+/g, " ")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

function cortarNoLimite(trecho: string, limite: number): string[] {
  const partes: string[] = [];
  let resto = trecho.trim();
  while (resto.length > limite) {
    let corte = resto.lastIndexOf(" ", limite);
    if (corte < limite / 2) corte = limite;
    partes.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) partes.push(resto);
  return partes;
}

/** Junta pedaços até o limite, sem quebrar o pedaço no meio. */
function juntar(pedacos: string[], limite: number, separador: string): string[] {
  const saida: string[] = [];
  let atual = "";
  for (const p of pedacos) {
    const candidato = atual ? atual + separador + p : p;
    if (candidato.length <= limite) {
      atual = candidato;
    } else {
      if (atual) saida.push(atual);
      atual = p;
    }
  }
  if (atual) saida.push(atual);
  return saida;
}

/** Divide uma fala em cenas de até `limite` caracteres: primeiro por
 *  parágrafo, depois por frase, e só em último caso no espaço. */
export function dividirFala(fala: string, limite = LIMITE_CENA): string[] {
  const texto = fala.trim();
  if (!texto) return [];
  if (texto.length <= limite) return [texto];
  const pedacos: string[] = [];
  for (const paragrafo of texto.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    if (paragrafo.length <= limite) {
      pedacos.push(paragrafo);
      continue;
    }
    const frases = paragrafo.split(/(?<=[.!?…])\s+/).flatMap((f) => (f.length <= limite ? [f] : cortarNoLimite(f, limite)));
    pedacos.push(...juntar(frases, limite, " "));
  }
  return juntar(pedacos, limite, "\n\n");
}

/** Cada bloco do roteiro vira uma ou mais cenas da HeyGen. */
export function dividirEmCenas(falas: string[], limite = LIMITE_CENA): string[] {
  return falas.flatMap((f) => dividirFala(limparParaFala(f), limite));
}

// ── evidência ──────────────────────────────────────────────────────────
const PESO_TIPO: [RegExp, number][] = [
  [/meta-analysis/i, 5],
  [/systematic review/i, 5],
  [/guideline/i, 5],
  [/randomized controlled trial/i, 4],
  [/clinical trial/i, 3],
  [/^review$/i, 2],
];

/** Peso do tipo de estudo na hierarquia de evidência (5 = mais forte). */
export function pesoEvidencia(tipos: string[]): number {
  let peso = 1;
  for (const t of tipos) for (const [re, p] of PESO_TIPO) if (re.test(t) && p > peso) peso = p;
  return peso;
}

/** Rótulo curto em português para o tipo de estudo mais forte. */
export function rotuloEvidencia(tipos: string[]): string {
  const juntos = tipos.join(" | ");
  if (/meta-analysis/i.test(juntos)) return "Meta-análise";
  if (/systematic review/i.test(juntos)) return "Revisão sistemática";
  if (/guideline/i.test(juntos)) return "Diretriz";
  if (/randomized controlled trial/i.test(juntos)) return "Ensaio randomizado";
  if (/clinical trial/i.test(juntos)) return "Ensaio clínico";
  if (/(^|\| )review( \||$)/i.test(juntos)) return "Revisão";
  return "Estudo";
}

const FILTRO_EVIDENCIA =
  '(PUB_TYPE:"Meta-Analysis" OR PUB_TYPE:"Systematic Review" OR PUB_TYPE:"Randomized Controlled Trial" OR PUB_TYPE:"Practice Guideline" OR PUB_TYPE:"Guideline")';

export type BuscaEuropePmc = { rotulo: string; query: string; pageSize: number; ordem: string | null };

/** Para cada consulta da IA, duas buscas na Europe PMC só em registros do
 *  PubMed (SRC:MED, todos com PMID): a evidência forte dos últimos 10 anos,
 *  pelos mais citados (os estudos de referência do tema), e o que saiu nos
 *  últimos 3 anos, por relevância. */
export function montarBuscas(consulta: string, anoAtual: number): BuscaEuropePmc[] {
  const base = `(${consulta.trim()}) AND SRC:MED AND HAS_ABSTRACT:Y`;
  return [
    { rotulo: "evidência forte, 10 anos", query: `${base} AND ${FILTRO_EVIDENCIA} AND PUB_YEAR:[${anoAtual - 10} TO ${anoAtual}]`, pageSize: 15, ordem: "CITED desc" },
    { rotulo: "recentes, 3 anos", query: `${base} AND PUB_YEAR:[${anoAtual - 3} TO ${anoAtual}]`, pageSize: 8, ordem: null },
  ];
}

/** A IA só pode citar o que veio da busca (regra 3): descarta PMID inventado. */
export function soPmidsConhecidos(pmids: unknown, conhecidos: Set<string>): string[] {
  if (!Array.isArray(pmids)) return [];
  const vistos = new Set<string>();
  for (const p of pmids) {
    const s = String(p).trim();
    if (conhecidos.has(s)) vistos.add(s);
  }
  return [...vistos];
}

/** Uma consulta da IA vai para a Europe PMC: corta o que é grande demais e
 *  os filtros que o código já põe. */
export function consultaSegura(consulta: unknown): string | null {
  if (typeof consulta !== "string") return null;
  const limpa = consulta
    .replace(/\b(SRC|PUB_TYPE|PUB_YEAR|HAS_ABSTRACT):(\[[^\]]*\]|"[^"]*"|[^\s()]+)/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    // o filtro tirado deixa conector solto ("dor AND"), que quebra a busca
    .replace(/^((AND|OR|NOT)\s+)+|(\s+(AND|OR|NOT))+$/g, "")
    .replace(/\(\s*(AND|OR|NOT)\s+/g, "(")
    .replace(/\s+(AND|OR|NOT)\s*\)/g, ")");
  if (limpa.length < 3 || limpa.length > 400) return null;
  // parênteses e aspas desbalanceados quebram a consulta inteira
  const abre = (limpa.match(/\(/g) ?? []).length;
  const fecha = (limpa.match(/\)/g) ?? []).length;
  const aspas = (limpa.match(/"/g) ?? []).length;
  if (abre !== fecha || aspas % 2 !== 0) return null;
  return limpa;
}

// ── YouTube Seller: conferência da resposta antes de virar rascunho ─────
// (David, 12/11/26). A resposta sai em nome do médico, então o que é fato
// (telefone, endereço) só pode vir das configurações dele (regra 3).

/** Tamanho máximo da resposta sugerida (o YouTube aceita mais; resposta curta
 *  é lida e não parece spam). */
export const LIMITE_RESPOSTA = 900;

/** Telefones de um texto, só os dígitos (8 ou mais), sem o +55. */
export function telefonesDoTexto(texto: string): string[] {
  const achados = texto.match(/(?:\+?\d[\d\s().-]{6,}\d)/g) ?? [];
  return achados
    .map((t) => t.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, ""))
    .filter((d) => d.length >= 8);
}

/** Todo telefone da resposta tem de estar nas configurações (compara os 8
 *  últimos dígitos, que não mudam com DDD ou +55 escrito de outro jeito). */
export function telefonesInventados(resposta: string, configuracao: string[]): string[] {
  const conhecidos = new Set(configuracao.flatMap(telefonesDoTexto).map((d) => d.slice(-8)));
  return telefonesDoTexto(resposta).filter((d) => !conhecidos.has(d.slice(-8)));
}

export function temLink(texto: string): boolean {
  return /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|com\.br|net|org|br|me|ly)\b/i.test(texto);
}

/** Se a resposta manda para algum telefone e não diz o código do lead, o
 *  código vai no fim (é ele que liga a ligação ao comentário no CRM). */
export function garantirCodigo(resposta: string, codigo: string): string {
  const t = resposta.trim();
  if (!codigo || !telefonesDoTexto(t).length || t.toUpperCase().includes(codigo.toUpperCase())) return t;
  return `${t} (informe o código ${codigo})`;
}

/** Confere a resposta sugerida pela IA. Devolve o motivo se não puder virar
 *  rascunho; null se está boa. */
export function problemaNaResposta(resposta: string, configuracao: string[]): string | null {
  const t = resposta.trim();
  if (t.length < 20) return "A IA devolveu uma resposta vazia ou curta demais.";
  if (t.length > LIMITE_RESPOSTA + 60) return `A resposta passou de ${LIMITE_RESPOSTA} caracteres.`;
  if (temLink(t)) return "A IA pôs um link na resposta (o YouTube costuma segurar como spam).";
  const inventados = telefonesInventados(t, configuracao);
  if (inventados.length) return `A IA escreveu um telefone que não está nas suas configurações (${inventados.join(", ")}).`;
  return null;
}

/** O médico mudou a resposta de verdade (não só espaço ou maiúscula)? A mesma
 *  regra da função editou_de_verdade() do banco (0012). */
export function editouDeVerdade(sugestao: string | null | undefined, publicado: string | null | undefined): boolean {
  if (sugestao == null || publicado == null) return false;
  const norma = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return norma(sugestao) !== norma(publicado);
}

/** Seguir a conversa (14/11/26): as mensagens de outras pessoas que chegaram
 *  DEPOIS da última resposta do canal. Se o canal nunca respondeu na conversa,
 *  não há o que seguir (o comentário de topo é tratado pela leitura normal). */
export function mensagensDepoisDoCanal<T extends { autor_canal_id: string | null; publicado_em: string; texto: string }>(
  msgs: T[], canalId: string,
): T[] {
  const doCanal = msgs.filter((m) => m.autor_canal_id === canalId).map((m) => m.publicado_em).sort();
  const ultima = doCanal[doCanal.length - 1];
  if (!ultima) return [];
  return msgs.filter((m) => m.autor_canal_id !== canalId && m.publicado_em > ultima && m.texto.trim() !== "");
}

// ── vídeo do canal para indicar na resposta (14/11/26) ─────────────────
// Pré-seleção barata, sem IA: as palavras raras que o comentário divide com o
// título (e um pouco com a descrição) de cada vídeo. Palavra que aparece em
// quase todo título ("quadril") pesa pouco; rara ("luxação") pesa muito. A IA
// escolhe entre os 5 melhores, ou nenhum.
const PARADAS = new Set(["para", "como", "porque", "quando", "depois", "antes", "muito", "mais", "isso", "esse", "essa", "este", "esta", "tenho", "fazer", "doutor", "voce", "voces", "minha", "meu", "sobre", "pode", "posso", "estou", "ainda", "tambem", "entao", "qual", "quais", "aqui", "dele", "dela", "nao", "sim", "obrigado", "obrigada", "boa", "bom", "tarde", "noite", "gusmao", "david", "davi"]);

export function palavrasChave(texto: string): Set<string> {
  const limpo = texto.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const ps = limpo.split(/[^a-z0-9]+/).filter((p) => p.length >= 4 && !PARADAS.has(p) && !/^\d+$/.test(p));
  // plural simples: "proteses" e "protese" contam como a mesma palavra
  return new Set(ps.map((p) => (p.length > 4 && p.endsWith("s") ? p.slice(0, -1) : p)));
}

export type VideoCatalogo = { video_id: string; titulo: string; descricao: string };

export function videosParecidos(texto: string, catalogo: VideoCatalogo[], excluir: string | null, n = 5): VideoCatalogo[] {
  if (!catalogo.length) return [];
  const doc = catalogo.map((v) => ({ v, titulo: palavrasChave(v.titulo), descricao: palavrasChave(v.descricao) }));
  const df = new Map<string, number>();
  for (const d of doc) for (const p of new Set([...d.titulo, ...d.descricao])) df.set(p, (df.get(p) ?? 0) + 1);
  const idf = (p: string) => Math.log((catalogo.length + 1) / ((df.get(p) ?? 0) + 0.5));
  const alvo = palavrasChave(texto);
  return doc
    .filter((d) => d.v.video_id !== excluir)
    .map((d) => {
      let nota = 0;
      for (const p of alvo) {
        if (d.titulo.has(p)) nota += idf(p);
        else if (d.descricao.has(p)) nota += 0.3 * idf(p);
      }
      return { v: d.v, nota };
    })
    .filter((x) => x.nota >= 2)
    .sort((a, b) => b.nota - a.nota)
    .slice(0, n)
    .map((x) => x.v);
}

// ── vídeo novo avisa quem perguntou (30/12/26) ─────────────────────────
// O contrário de videosParecidos: dado o vídeo, que comentários antigos falam
// do assunto dele? Também sem IA e só para reduzir a lista: a IA lê os
// escolhidos e confirma quem perguntou mesmo aquilo. Por isso aqui sobra gente
// de propósito; o que ficar de fora a IA nem vê.

/** As primeiras letras da palavra: "caminhada", "caminhar" e "caminho" contam
 *  como a mesma (no comentário a pessoa usa o verbo; no título, o nome). */
const radical = (p: string) => p.slice(0, 6);
const radicais = (texto: string) => new Set([...palavrasChave(texto)].map(radical));

export function perguntasParecidas<T extends { texto: string; resumo: string | null }>(
  video: { titulo: string; descricao: string }, comentarios: T[], n = 100,
): T[] {
  if (!comentarios.length) return [];
  // o resumo da IA ajuda com comentário em outra língua ou com erro de escrita
  const doc = comentarios.map((c) => ({ c, tem: radicais(`${c.texto} ${c.resumo ?? ""}`) }));
  const df = new Map<string, number>();
  for (const d of doc) for (const p of d.tem) df.set(p, (df.get(p) ?? 0) + 1);
  const idf = (p: string) => Math.log((comentarios.length + 1) / ((df.get(p) ?? 0) + 0.5));
  const titulo = radicais(video.titulo);
  const descricao = radicais(video.descricao);
  return doc
    .map(({ c, tem }) => {
      let nota = 0;
      let noTitulo = false;
      for (const p of tem) {
        if (titulo.has(p)) { nota += idf(p); noTitulo = true; }
        else if (descricao.has(p)) nota += 0.3 * idf(p);
      }
      return { c, nota: noTitulo ? nota : 0 };
    })
    .filter((x) => x.nota >= 1.5)
    .sort((a, b) => b.nota - a.nota)
    .slice(0, n)
    .map((x) => x.c);
}

/** O aviso só faz sentido se disser qual é o vídeo: pelo menos metade das
 *  palavras do título tem de estar no texto (a IA pode encurtar o título
 *  tirando nome do médico, emoji e número do episódio). */
export function citaTitulo(texto: string, titulo: string): boolean {
  const doTitulo = palavrasChave(titulo);
  // título só de palavras curtas: tem de estar escrito como é
  if (!doTitulo.size) return texto.toLowerCase().includes(titulo.trim().toLowerCase());
  const noTexto = palavrasChave(texto);
  return [...doTitulo].filter((p) => noTexto.has(p)).length >= doTitulo.size / 2;
}
