"use client";

// Os dados de cada tela, buscados no navegador (08/12/26). A tela abre na hora (é estática) e os
// dados chegam do banco pela RLS de quem está logado.
//
// recarregar() substitui o router.refresh() de antes: com a tela montada no servidor, o refresh pedia a página de novo;
// agora ele manda cada useDados da tela buscar de novo. Os dados velhos ficam na tela até os novos chegarem (sem piscar).
import { createContext, useCallback, useContext, useEffect, useState } from "react";

type Versao = { versao: number; recarregar: () => void };
const Ctx = createContext<Versao>({ versao: 0, recarregar: () => {} });

export function RecarregarProvider({ children }: { children: React.ReactNode }) {
  const [versao, setVersao] = useState(0);
  const recarregar = useCallback(() => setVersao((v) => v + 1), []);
  return <Ctx.Provider value={{ versao, recarregar }}>{children}</Ctx.Provider>;
}

/** Busca de novo os dados de todas as telas abertas (depois de gravar algo). */
export function useRecarregar(): () => void {
  return useContext(Ctx).recarregar;
}

/**
 * A server action que grava e, quando ela termina, busca de novo os dados das telas abertas. O revalidatePath da action
 * não atualiza uma tela montada no navegador; isto atualiza. Serve direto no useActionState:
 * `useActionState(comRecarga(recarregar, salvar), null)`. Action que redireciona não recarrega (a tela nova já busca).
 */
export function comRecarga<A extends unknown[], R>(recarregar: () => void, acao: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const r = await acao(...args);
    recarregar();
    return r;
  };
}

export type Estado<T> = { dados: T | undefined; erro: string | null; carregando: boolean };

/**
 * Carrega os dados da tela. `chave`: o que muda a busca (cliente em foco, id, filtros da URL); mudou, busca de novo.
 * Erro na primeira carga aparece em `erro`; numa recarga, a tela fica com o que tinha e mostra o erro também.
 */
export function useDados<T>(carregar: () => Promise<T>, chave: unknown[]): Estado<T> {
  const { versao } = useContext(Ctx);
  const [estado, setEstado] = useState<Estado<T>>({ dados: undefined, erro: null, carregando: true });
  useEffect(() => {
    let vivo = true;
    setEstado((s) => ({ ...s, carregando: true }));
    carregar().then(
      (dados) => { if (vivo) setEstado({ dados, erro: null, carregando: false }); },
      (e: unknown) => {
        if (vivo) setEstado((s) => ({ ...s, erro: e instanceof Error ? e.message : String(e), carregando: false }));
      },
    );
    return () => { vivo = false; };
    // a busca muda pela chave e pela versão (recarregar); a função é nova a cada render de propósito
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versao, ...chave]);
  return estado;
}
