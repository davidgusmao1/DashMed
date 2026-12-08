"use client";

// Área logada, montada no navegador (desenho do painel do RSI; Jorge, 08/12/26: "ajusta o dashmed para ser igual ao
// restaurantsi"). O layout não busca nada no servidor: a sessão é lida uma vez (lib/sessao.tsx) e cada tela busca os
// próprios dados (lib/dados.tsx). Assim a página é estática, o link já a traz antes do clique e ela abre na hora.
import { RecarregarProvider } from "@/lib/dados";
import { SessaoProvider, useSessao } from "@/lib/sessao";
import Carregando from "./loading";
import MenuLateral from "./menu-lateral";
import SemAcesso from "./sem-acesso";

function Moldura({ children }: { children: React.ReactNode }) {
  const { eu, clientes, emFoco, admin } = useSessao();
  return (
    <div className="flex min-h-screen max-md:flex-col">
      <MenuLateral nome={eu.nome} email={eu.email} plataforma={eu.plataforma} admin={admin} clientes={clientes} emFoco={emFoco} />
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}

export default function LayoutDoApp({ children }: { children: React.ReactNode }) {
  return (
    <SessaoProvider
      semAcesso={<SemAcesso />}
      carregando={<div className="min-h-screen p-4 md:p-8"><Carregando /></div>}
    >
      <RecarregarProvider>
        <Moldura>{children}</Moldura>
      </RecarregarProvider>
    </SessaoProvider>
  );
}
