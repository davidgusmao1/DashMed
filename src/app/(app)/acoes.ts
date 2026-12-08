"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { COOKIE_DO_CLIENTE } from "@/lib/config";
import { supabaseServidor } from "@/lib/supabase/server";

/** A equipe da plataforma troca o cliente em que está trabalhando. A RLS
 *  confere: cliente que ele não enxerga não entra no cookie. */
export async function escolherCliente(id: string): Promise<void> {
  const supabase = await supabaseServidor();
  const { data } = await supabase.from("clientes").select("id").eq("id", id).is("deleted_at", null).maybeSingle();
  if (!data) return;
  // httpOnly falso desde 08/12/26: a sessão é lida no navegador (lib/sessao.tsx) e ele precisa saber o cliente em
  // foco. O cookie só guarda o id; quem decide o que se lê continua sendo a RLS.
  (await cookies()).set(COOKIE_DO_CLIENTE, id, { path: "/", httpOnly: false, sameSite: "lax", secure: true, maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
}

/** O cliente em foco gravado antes de 08/12/26 (cookie só do servidor): o navegador não o enxerga e pede aqui. */
export async function clienteDoCookie(): Promise<string | null> {
  return (await cookies()).get(COOKIE_DO_CLIENTE)?.value ?? null;
}
