"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import type { Integracao, Perfil } from "@/lib/conteudo";
import { useDados } from "@/lib/dados";
import { useSessao } from "@/lib/sessao";
import { supabase } from "@/lib/supabase/client";
import Carregando from "../loading";
import type { SellerConfig } from "@/lib/youtube";
import Chaves from "./chaves";
import PerfilForm from "./perfil-form";
import SellerForm from "./seller-form";
import Treinos, { type Treino } from "./treinos";
import YoutubeConexao from "./youtube-conexao";

// Configurações do cliente em foco: perfil para os roteiros e chaves de API
// (David, 10/11/26: "já nas configurações do sistema faça um local onde eu
// posso colocar as APIs/tokens necessárias").
async function carregar(clienteId: string) {
  const [{ data: integracoes }, { data: perfil }, { data: seller }, { data: treinos }, { data: usuarios }] = await Promise.all([
    supabase.from("integracoes").select("provedor, final, parametros, teste_ok, teste_msg, testada_em, atualizado_em").eq("cliente_id", clienteId),
    supabase.from("perfis_conteudo").select("nome_exibicao, especialidade, crm, rqe, publico, tom, chamada_final").eq("cliente_id", clienteId).maybeSingle(),
    supabase.from("seller_config").select("automatico, procedimentos, telemedicina, porto_alegre, sao_paulo, telefone_estimativa, instrucoes, prob_minima, limite_diario")
      .eq("cliente_id", clienteId).maybeSingle(),
    supabase.from("seller_treinos").select("id, texto, origem, ativo, criado_em, criado_por, comentario_id")
      .eq("cliente_id", clienteId).order("criado_em", { ascending: false }).limit(200),
    supabase.from("usuarios").select("id, nome"),
  ]);
  return { integracoes, perfil, seller, treinos, usuarios };
}

// Montada no navegador desde 08/12/26 (lib/sessao.tsx, lib/dados.tsx): a tela abre na hora e os dados chegam depois.
function Tela() {
  // volta do Google ao conectar o canal (edge youtube-oauth)
  const busca = useSearchParams();
  const volta = busca.get("youtube");
  const msg = busca.get("msg");
  const retornoYoutube = volta === "ok" ? { ok: true, texto: "Canal do YouTube conectado." }
    : volta === "erro" ? { ok: false, texto: msg || "A conexão com o YouTube não deu certo." } : null;
  const { eu, emFoco } = useSessao();
  const { dados } = useDados(async () => (emFoco ? await carregar(emFoco.id) : null), [emFoco?.id]);
  if (!emFoco) return <p className="text-sm text-zinc-500">Nenhum cliente cadastrado.</p>;
  if (!dados) return <Carregando />;
  const { integracoes, perfil, seller, treinos, usuarios } = dados;
  const lista = (integracoes ?? []) as Integracao[];
  const nomes = new Map((usuarios ?? []).map((u) => [u.id as string, u.nome as string]));
  const listaTreinos: Treino[] = (treinos ?? []).map((t) => ({
    id: t.id, texto: t.texto, origem: t.origem, ativo: t.ativo, criado_em: t.criado_em,
    autor: t.criado_por ? nomes.get(t.criado_por) ?? null : null, do_comentario: !!t.comentario_id,
  }));
  const podeEditar = eu.plataforma || (eu.papel === "admin" && eu.cliente_id === emFoco.id);

  return (
    <div className="max-w-5xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Configurações</h1>
        <p className="text-sm text-zinc-500">Cliente: {emFoco.nome}</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Chaves de API</h2>
        <p className="max-w-3xl text-sm text-zinc-600">
          As chaves ficam guardadas cifradas no cofre do banco. Depois de salvas, ninguém as vê de novo, nem esta tela: aparecem só os 4 últimos caracteres.
          Cada chave é testada com o provedor antes de ser guardada.
        </p>
        <Chaves clienteId={emFoco.id} integracoes={lista.filter((i) => i.provedor === "anthropic" || i.provedor === "heygen")} podeEditar={podeEditar} />
        <div className="cartao p-5 text-sm">
          <div className="font-semibold">Publicações médicas: Europe PMC (PubMed)</div>
          <p className="text-zinc-600">Não precisa de chave. A busca usa só artigos indexados no PubMed, com PMID, para cada referência poder ser conferida.</p>
        </div>
      </section>

      <section id="youtube" className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">YouTube Seller</h2>
        <p className="max-w-3xl text-sm text-zinc-600">
          O robô lê os comentários do seu canal, separa quem tem chance de virar consulta ou procedimento e escreve uma resposta para você revisar e publicar.
          Usa a chave da Claude acima para a triagem e as respostas.
        </p>
        <YoutubeConexao
          clienteId={emFoco.id}
          google={lista.find((i) => i.provedor === "google")}
          youtube={lista.find((i) => i.provedor === "youtube")}
          podeEditar={podeEditar}
          retorno={retornoYoutube}
        />
        <SellerForm config={(seller ?? null) as SellerConfig | null} podeEditar={podeEditar} />
        <Treinos clienteId={emFoco.id} treinos={listaTreinos} podeEditar={podeEditar} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Roteiros</h2>
        <PerfilForm perfil={(perfil ?? null) as Perfil | null} podeEditar={podeEditar} />
      </section>

      <section className="cartao space-y-2 p-5 text-sm text-zinc-700">
        <div className="font-semibold">Para gerar o vídeo com a sua imagem</div>
        <ol className="list-decimal space-y-1 pl-5">
          <li>No app da HeyGen, crie o seu <b>gêmeo digital</b> (Digital Twin): um vídeo seu falando para a câmera e um vídeo curto de consentimento.</li>
          <li>Clone a sua <b>voz</b> na HeyGen, para o avatar falar com a sua voz em português.</li>
          <li>Coloque saldo na <b>carteira de API</b> da HeyGen e cole a chave acima.</li>
          <li>Clique em &quot;Carregar meus avatares e vozes&quot; e escolha os seus.</li>
        </ol>
        <p className="text-xs text-zinc-500">
          Custo aproximado de um vídeo de 15 minutos com avatar próprio pela API da HeyGen (preço público em 10/11/26, pode mudar): Avatar IV ≈ US$ 72; Avatar III ≈ US$ 9.
          O roteiro com a Claude custa centavos a cerca de US$ 1.
        </p>
      </section>
    </div>
  );
}

// useSearchParams numa página estática pede o Suspense
export default function Configuracoes() {
  return <Suspense fallback={<Carregando />}><Tela /></Suspense>;
}
