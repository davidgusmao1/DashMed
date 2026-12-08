"use client";

import Link from "next/link";
import { dataHora } from "@/lib/conteudo";
import { useDados } from "@/lib/dados";
import { useSessao } from "@/lib/sessao";
import { supabase } from "@/lib/supabase/client";
import Carregando from "../loading";
import NovoConteudo from "./novo-conteudo";

// Conteúdos para mídias sociais (David, 10/11/26): assunto → referências →
// roteiro de ~15 min → vídeo com o avatar do médico.
const PASSO_PESQUISA: Record<string, string> = {
  nao_iniciada: "Referências: não buscadas",
  buscando: "Referências: buscando…",
  pronta: "Referências prontas",
  erro: "Referências: erro",
};
const PASSO_ROTEIRO: Record<string, string> = {
  estrutura: "Roteiro: planejando…",
  escrevendo: "Roteiro: escrevendo…",
  pronto: "Roteiro pronto",
  erro: "Roteiro: parou",
};
const PASSO_VIDEO: Record<string, string> = {
  enviando: "Vídeo: enviando…",
  processando: "Vídeo: na HeyGen…",
  pronto: "Vídeo pronto",
  falhou: "Vídeo: falhou",
};

async function carregar(clienteId: string) {
  const { data: conteudos } = await supabase.from("conteudos")
    .select("id, assunto, pesquisa_estado, criado_em, atualizado_em")
    .eq("cliente_id", clienteId).is("deleted_at", null).order("criado_em", { ascending: false }).limit(100);
  const ids = (conteudos ?? []).map((c) => c.id);
  const [{ data: roteiros }, { data: videos }] = ids.length
    ? await Promise.all([
      supabase.from("roteiros").select("id, conteudo_id, versao, estado").in("conteudo_id", ids).is("deleted_at", null).order("versao", { ascending: false }),
      supabase.from("videos").select("roteiro_id, estado, criado_em").eq("cliente_id", clienteId).is("deleted_at", null).order("criado_em", { ascending: false }).limit(500),
    ])
    : [{ data: [] }, { data: [] }];
  return { conteudos, roteiros, videos };
}

// Montada no navegador desde 08/12/26 (lib/sessao.tsx, lib/dados.tsx): a tela abre na hora e a lista chega depois.
export default function Conteudos() {
  const { emFoco } = useSessao();
  const { dados } = useDados(async () => (emFoco ? await carregar(emFoco.id) : null), [emFoco?.id]);
  if (!emFoco) return <p className="text-sm text-zinc-500">Nenhum cliente cadastrado.</p>;
  if (!dados) return <Carregando />;
  const { conteudos, roteiros, videos } = dados;
  // o roteiro mais novo de cada conteúdo e o vídeo mais novo de cada roteiro
  const roteiroDe = new Map<string, { id: string; versao: number; estado: string }>();
  for (const r of roteiros ?? []) if (!roteiroDe.has(r.conteudo_id)) roteiroDe.set(r.conteudo_id, r);
  const videoDe = new Map<string, string>();
  for (const v of videos ?? []) if (!videoDe.has(v.roteiro_id)) videoDe.set(v.roteiro_id, v.estado);

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Conteúdos para mídias sociais</h1>
        <p className="text-sm text-zinc-500">Assunto → referências médicas → roteiro de ~15 minutos → vídeo com o seu avatar.</p>
        {/* atalho para as pautas tiradas das perguntas do YouTube (14/11/26) */}
        <Link href="/youtube?aba=pautas" className="text-sm text-teal-700 underline">Sem assunto? Veja o que o público mais pergunta no YouTube</Link>
      </div>
      <NovoConteudo />
      <div className="space-y-2">
        {(conteudos ?? []).length === 0 && <p className="text-sm text-zinc-500">Nenhum conteúdo ainda. Comece pelo assunto acima.</p>}
        {(conteudos ?? []).map((c) => {
          const r = roteiroDe.get(c.id);
          const v = r ? videoDe.get(r.id) : undefined;
          const passos = [PASSO_PESQUISA[c.pesquisa_estado], r && `${PASSO_ROTEIRO[r.estado]} (v${r.versao})`, v && PASSO_VIDEO[v]].filter(Boolean);
          return (
            <Link key={c.id} href={`/conteudos/${c.id}`} className="cartao block p-4 transition hover:border-zinc-300">
              <div className="font-medium">{c.assunto}</div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500">
                {passos.map((p) => <span key={p as string}>{p}</span>)}
                <span className="text-zinc-400">criado em {dataHora(c.criado_em)}</span>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
