"use client";

import { useDados } from "@/lib/dados";
import { chamarFuncao } from "@/lib/funcoes";
import { useSessao } from "@/lib/sessao";
import Carregando from "../loading";
import Gestao, { type Conta } from "./gestao";

// Usuários (David, 11/11/26: "criar a tela de usuários ... Assim você mesmo
// cria e desativa as contas delas" — as secretárias do CRM). Só o admin do
// cliente e a equipe da plataforma; a edge function `usuarios` confere de novo.
export default function Usuarios() {
  const { eu, emFoco, admin } = useSessao();
  const pode = !!emFoco && admin;
  const { dados } = useDados(async () => {
    if (!emFoco || !pode) return null;
    return await chamarFuncao<{ usuarios: Conta[] }>("usuarios", { acao: "listar", cliente_id: emFoco.id });
  }, [emFoco?.id, pode]);

  if (!emFoco) return <p className="text-sm text-zinc-500">Nenhum cliente cadastrado.</p>;
  if (!pode) {
    return <p className="cartao max-w-md p-6 text-sm text-zinc-600">Só o administrador do cliente ou a equipe da plataforma gerencia as contas.</p>;
  }
  if (!dados) return <Carregando />;
  const erro = dados.ok ? null : dados.erro;

  return (
    <div className="max-w-4xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Usuários</h1>
        <p className="text-sm text-zinc-500">Quem entra na DashMed do cliente {emFoco.nome}</p>
      </div>
      {erro && <p className="rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-900">Não consegui listar as contas: {erro}</p>}
      <Gestao clienteId={emFoco.id} contas={dados.ok ? dados.dados.usuarios ?? [] : []} euId={eu.id} euPlataforma={eu.plataforma} />
    </div>
  );
}
