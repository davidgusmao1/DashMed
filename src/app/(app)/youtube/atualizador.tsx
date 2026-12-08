"use client";

import { useRecarregar } from "@/lib/dados";
import { useEffect } from "react";

/** Enquanto a varredura anda, relê a página a cada 5 s: o que a tela mostra
 *  é o estado do banco. */
export default function Atualizador({ ativo }: { ativo: boolean }) {
  const recarregar = useRecarregar();
  useEffect(() => {
    if (!ativo) return;
    const t = setInterval(() => recarregar(), 5000);
    return () => clearInterval(t);
  }, [ativo, recarregar]);
  return null;
}
