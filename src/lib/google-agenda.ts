// Link "adicionar ao Google Agenda": abre o Google Agenda no navegador com o
// evento já preenchido, e a pessoa confere e salva. Não usa API nem guarda
// credencial do Google na DashMed: o evento entra na conta em que a pessoa
// está logada no Google (David, 27/11/26: "ele vai acrescentar no calendário
// de quem está logado").
import { somarDias } from "@/lib/datas";

export function linkGoogleAgenda(e: {
  titulo: string;
  /** dia do lembrete, "AAAA-MM-DD" (evento de dia inteiro) */
  dia: string;
  detalhes?: string;
  /** e-mail da conta Google em que o evento deve entrar. Com mais de uma
   *  conta aberta no navegador, o Google usa esta; se ela não estiver
   *  aberta, pede o login dela. */
  conta?: string;
}): string {
  const semTraco = (d: string) => d.replace(/-/g, "");
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: e.titulo,
    // dia inteiro: o fim é o dia seguinte (não incluso)
    dates: `${semTraco(e.dia)}/${semTraco(somarDias(e.dia, 1))}`,
  });
  if (e.detalhes) p.set("details", e.detalhes);
  if (e.conta) p.set("authuser", e.conta);
  return `https://calendar.google.com/calendar/render?${p}`;
}
