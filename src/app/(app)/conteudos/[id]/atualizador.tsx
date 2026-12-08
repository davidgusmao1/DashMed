"use client";

import { useRecarregar } from "@/lib/dados";
import { useEffect } from "react";

/** Enquanto algo está andando (busca, roteiro, vídeo), relê a página a cada
 *  5 s para a tela mostrar o estado verdadeiro do banco. */
export default function Atualizador({ ativo }: { ativo: boolean }) {
  const recarregar = useRecarregar();
  useEffect(() => {
    if (!ativo) return;
    const t = setInterval(() => recarregar(), 5000);
    return () => clearInterval(t);
  }, [ativo, recarregar]);
  return null;
}
