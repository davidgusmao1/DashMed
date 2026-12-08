import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";
import { COOKIE_DO_CLIENTE, SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/config";

// Cliente de servidor ligado à sessão (cookies): tudo passa pela RLS de quem
// está logado.
export async function supabaseServidor() {
  const cookieStore = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (lista) => {
        try {
          for (const { name, value, options } of lista) cookieStore.set(name, value, options);
        } catch {
          // Server Component não escreve cookie; o proxy renova a sessão.
        }
      },
    },
  });
}

export type Usuario = { id: string; nome: string; email: string; papel: "admin" | "membro"; plataforma: boolean; cliente_id: string | null };
export type Cliente = { id: string; nome: string };

/**
 * Quem está logado, ou null. Conta sem linha em usuarios (ou inativa) não entra.
 *
 * UMA leitura por clique (cache do React; Jorge, 08/12/26: "a dashmed é igual", as telas demoram a abrir): o
 * layout e a página chamavam isto cada um por si, e o mesmo usuário era lido duas vezes no banco antes de a tela
 * sair. O cache vale dentro de um render; numa server action ele não guarda nada e a função roda igual.
 */
export const usuarioAtual = cache(async function usuarioAtual(): Promise<Usuario | null> {
  const supabase = await supabaseServidor();
  const { data } = await supabase.auth.getClaims();
  const id = data?.claims?.sub;
  if (!id) return null;
  const { data: u } = await supabase.from("usuarios").select("id, nome, email, papel, plataforma, cliente_id, ativo")
    .eq("id", id).is("deleted_at", null).maybeSingle();
  return u?.ativo ? (u as Usuario) : null;
});

/** Os clientes que a RLS deixa enxergar, uma leitura por clique. Não depende de quem é: o layout a pede junto
 *  com o usuarioAtual, em vez de esperar o usuário chegar para só então ir ao banco de novo. */
export const listaDeClientes = cache(async function listaDeClientes(): Promise<Cliente[]> {
  const supabase = await supabaseServidor();
  const { data } = await supabase.from("clientes").select("id, nome").is("deleted_at", null).order("nome");
  return (data ?? []) as Cliente[];
});

/** Os clientes que ele enxerga (a RLS decide) e o que está em foco: o do
 *  cookie, se ele enxerga; senão o dele; senão o primeiro. */
export const clientesDe = cache(async function clientesDe(eu: Usuario): Promise<{ clientes: Cliente[]; emFoco: Cliente | null }> {
  const clientes = await listaDeClientes();
  const escolhido = (await cookies()).get(COOKIE_DO_CLIENTE)?.value;
  const emFoco = clientes.find((c) => c.id === escolhido) ?? clientes.find((c) => c.id === eu.cliente_id) ?? clientes[0] ?? null;
  return { clientes, emFoco };
});
