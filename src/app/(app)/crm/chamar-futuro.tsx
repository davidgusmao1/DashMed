"use client";

// Rodapé do cartão na coluna "Chamar futuro" (David, 27/11/26: "quando o
// cardzinho do paciente for no chamar futuro, dentro do card tem um botão
// acrescentar no meu calendário Google ... ele vai acrescentar no calendário
// de quem está logado"). A data é o retornar_em da terapia; o botão abre o
// Google Agenda de quem está logado com o lembrete daquele dia preenchido.
import { useRecarregar } from "@/lib/dados";
import { useEffect, useState, useTransition } from "react";
import { CalendarPlus } from "lucide-react";
import { linkGoogleAgenda } from "@/lib/google-agenda";
import { telefoneBR } from "@/lib/telefone";
import { definirRetorno } from "./acoes";

const TETO = "2100-12-31";

export default function ChamarFuturo({ terapiaId, paciente, telefone, retornarEm, hoje, conta }: {
  terapiaId: string; paciente: string; telefone: string | null; retornarEm: string | null; hoje: string; conta: string;
}) {
  const recarregar = useRecarregar();
  const [dia, setDia] = useState(retornarEm ?? "");
  // a última data que o banco confirmou: o botão do calendário só usa esta
  const [salvo, setSalvo] = useState(retornarEm ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, iniciar] = useTransition();

  // a data mudou no banco (esta tela salvou, ou outra pessoa mexeu): a tela segue o banco
  const [vinda, setVinda] = useState(retornarEm);
  if (retornarEm !== vinda) {
    setVinda(retornarEm);
    setDia(retornarEm ?? "");
    setSalvo(retornarEm ?? "");
  }

  // o endereço da DashMed (para o link da ficha) só existe no navegador
  const [origem, setOrigem] = useState("");
  useEffect(() => { setOrigem(window.location.origin); }, []);

  function mudar(novo: string) {
    setDia(novo);
    setErro(null);
    // Ao digitar o ano, o campo passa por datas como 0002-03-15: só salva
    // data de hoje em diante (é "chamar no futuro") ou o campo vazio.
    if (novo && (novo < hoje || novo > TETO)) return;
    iniciar(async () => {
      const r = await definirRetorno(terapiaId, novo);
      if (r.ok) { setSalvo(novo); recarregar(); } else setErro(r.texto);
    });
  }

  const pronto = !!dia && dia === salvo && dia >= hoje && !salvando && !!origem;
  const href = pronto
    ? linkGoogleAgenda({
        titulo: `Ligar para ${paciente} (DashMed)`,
        dia,
        // Só o que é preciso para ligar. O procedimento e as anotações são
        // dado de saúde e ficam na DashMed: o link abre a ficha.
        detalhes: [
          "Paciente quer fazer o tratamento mais para frente: ligar neste dia.",
          telefone ? `Telefone: ${telefoneBR(telefone)}` : null,
          `Ficha na DashMed: ${origem}/agenda/${terapiaId}`,
        ].filter(Boolean).join("\n"),
        conta,
      })
    : null;

  return (
    // os cliques aqui não abrem a janela do cartão
    <div className="mt-2 space-y-1.5 border-t border-zinc-100 pt-2" onClick={(e) => e.stopPropagation()}>
      <label className="flex items-center gap-2 text-xs text-zinc-600">
        <span className="shrink-0">Chamar em</span>
        <input type="date" value={dia} min={hoje} max={TETO} onChange={(e) => mudar(e.target.value)}
          className="campo min-w-0 flex-1 px-2 py-1 text-xs" />
      </label>
      {erro && <p className="text-xs text-red-700">{erro}</p>}
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" title={`Abre o Google Agenda de ${conta} com o lembrete preenchido`}
          className="botao-claro w-full px-2 py-1.5 text-xs">
          <CalendarPlus size={14} className="shrink-0" /> Acrescentar no meu calendário Google
        </a>
      ) : (
        <p className={`text-[11px] ${dia && dia < hoje ? "text-red-700" : "text-zinc-500"}`}>
          {salvando ? "Salvando a data…"
            : !dia ? "Escolha a data para pôr no seu calendário Google."
            : dia < hoje ? "Essa data já passou: escolha uma nova para pôr no calendário."
            : erro ? "A data não foi salva."
            : "…"}
        </p>
      )}
    </div>
  );
}
