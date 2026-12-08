"use client";

// A sessão de quem usa a DashMed, lida UMA vez no navegador (o desenho do painel do RSI; Jorge, 08/12/26: "ajusta o
// dashmed para ser igual ao restaurantsi"). Antes, cada clique ia ao servidor, que lia o usuário e os clientes de novo
// antes de mandar a tela; agora o layout é estático, a tela troca na hora e os dados vêm direto do banco pela RLS de
// quem está logado (a mesma regra de antes: o navegador só lê o que a RLS deixa).
//
// O proxy continua mandando quem não está logado para o /login; aqui, sessão que sumiu no meio do caminho também volta
// para lá.
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { COOKIE_DO_CLIENTE } from "@/lib/config";
import { supabase } from "@/lib/supabase/client";
import type { Cliente, Usuario } from "@/lib/supabase/server";
import { clienteDoCookie, escolherCliente } from "@/app/(app)/acoes";

export type Sessao = {
  eu: Usuario;
  clientes: Cliente[];
  emFoco: Cliente | null;
  /** admin do cliente em foco ou equipe da plataforma (quem gerencia Usuários) */
  admin: boolean;
  /** a equipe da plataforma troca o cliente em que está trabalhando */
  trocarCliente: (id: string) => Promise<void>;
};

const Ctx = createContext<Sessao | null>(null);

export function useSessao(): Sessao {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSessao fora do SessaoProvider");
  return s;
}

function cookieDoNavegador(nome: string): string | null {
  for (const parte of document.cookie.split("; ")) {
    const i = parte.indexOf("=");
    if (i > 0 && parte.slice(0, i) === nome) return decodeURIComponent(parte.slice(i + 1));
  }
  return null;
}

type Lido = { eu: Usuario; clientes: Cliente[]; escolhido: string | null } | "sem-sessao" | "sem-acesso";

async function ler(): Promise<Lido> {
  const { data: { session } } = await supabase.auth.getSession();
  const id = session?.user?.id;
  if (!id) return "sem-sessao";
  // o usuário e a lista de clientes saem juntos: nenhum depende do outro
  const [{ data: u }, { data: cs }] = await Promise.all([
    supabase.from("usuarios").select("id, nome, email, papel, plataforma, cliente_id, ativo").eq("id", id).is("deleted_at", null).maybeSingle(),
    supabase.from("clientes").select("id, nome").is("deleted_at", null).order("nome"),
  ]);
  if (!u?.ativo) return "sem-acesso";
  const eu = u as Usuario & { ativo: boolean };
  // O cliente escolhido pela equipe da plataforma fica num cookie. Desde 08/12/26 o navegador o lê; o gravado antes
  // (só o servidor lia) vem pela server action, e só para quem escolhe cliente.
  let escolhido = cookieDoNavegador(COOKIE_DO_CLIENTE);
  if (!escolhido && eu.plataforma) escolhido = await clienteDoCookie().catch(() => null);
  return { eu, clientes: (cs ?? []) as Cliente[], escolhido };
}

export function SessaoProvider({ children, carregando, semAcesso }: {
  children: React.ReactNode; carregando: React.ReactNode; semAcesso: React.ReactNode;
}) {
  const router = useRouter();
  const [lido, setLido] = useState<Lido | null>(null);
  const [escolhido, setEscolhido] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    ler().then(
      (r) => {
        if (!vivo) return;
        if (r === "sem-sessao") { router.replace("/login"); return; }
        setLido(r);
        if (typeof r === "object") setEscolhido(r.escolhido);
      },
      () => { if (vivo) setLido("sem-acesso"); },
    );
    // sessão que acaba (saiu em outra aba, venceu sem renovar) volta para a entrada
    const { data: { subscription } } = supabase.auth.onAuthStateChange((evento) => {
      if (evento === "SIGNED_OUT") router.replace("/login");
    });
    return () => { vivo = false; subscription.unsubscribe(); };
  }, [router]);

  const trocarCliente = useCallback(async (id: string) => {
    await escolherCliente(id);
    setEscolhido(id);
  }, []);

  const sessao = useMemo<Sessao | null>(() => {
    if (!lido || typeof lido !== "object") return null;
    const { eu, clientes } = lido;
    // o do cookie, se ele enxerga; senão o dele; senão o primeiro (a mesma regra do clientesDe do servidor)
    const emFoco = clientes.find((c) => c.id === escolhido) ?? clientes.find((c) => c.id === eu.cliente_id) ?? clientes[0] ?? null;
    return { eu, clientes, emFoco, admin: eu.plataforma || (eu.papel === "admin" && eu.cliente_id === emFoco?.id), trocarCliente };
  }, [lido, escolhido, trocarCliente]);

  if (lido === "sem-acesso") return <>{semAcesso}</>;
  if (!sessao) return <>{carregando}</>;
  return <Ctx.Provider value={sessao}>{children}</Ctx.Provider>;
}
