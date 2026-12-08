"use client";

import { useDados } from "@/lib/dados";
import { useSessao } from "@/lib/sessao";
import { supabase } from "@/lib/supabase/client";
import AlertasYoutube from "./alertas-youtube";

// Início em branco por enquanto: o cliente em foco e o estado da plataforma
// (a edge function "saude" responde — Supabase, edge e Vercel ligados).
// Montado no navegador desde 08/12/26 (lib/sessao.tsx): a tela abre na hora e o "no ar" chega depois.
export default function Inicio() {
  const { eu, emFoco } = useSessao();
  const { dados } = useDados(async () => {
    const { data: saude, error } = await supabase.functions.invoke<{ ok: boolean; banco: boolean; em: string }>("saude", { method: "GET" });
    return { noAr: !error && !!saude?.ok && !!saude?.banco, erro: error?.message ?? null };
  }, []);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Olá, {eu.nome.split(" ")[0]}</h1>
        <p className="text-sm text-zinc-500">{emFoco ? `Cliente: ${emFoco.nome}` : "Nenhum cliente cadastrado"}</p>
        {/* Marca de teste da publicação a cada push (David, 10/11/26: "escrevendo
            teste2 na tela principal"). Sai quando o teste acabar. */}
        <p className="mt-2 text-sm font-semibold text-teal-700">teste2</p>
      </div>
      {emFoco && <AlertasYoutube clienteId={emFoco.id} />}
      <div className="cartao max-w-md p-5">
        <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">Plataforma</div>
        <div className="mt-2 flex items-center gap-2 text-sm">
          <span className={`size-2.5 rounded-full ${dados?.noAr ? "bg-teal-600" : "bg-zinc-400"}`} />
          {!dados ? "Conferindo…" : dados.noAr ? "Banco e funções no ar" : `Funções sem resposta${dados.erro ? ` (${dados.erro})` : ""}`}
        </div>
      </div>
    </div>
  );
}
