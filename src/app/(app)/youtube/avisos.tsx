"use client";

// Vídeo novo avisa quem perguntou (David, 30/12/26: "Pode construir"): a cada
// vídeo publicado, a IA acha nos comentários antigos quem já tinha perguntado
// aquilo. O médico tira quem não faz sentido e manda preparar; os textos vão
// para "Respostas para revisar" e só saem quando ele publicar.
import { useRecarregar } from "@/lib/dados";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BellRing, ExternalLink, LoaderCircle, Search, Sparkles, X } from "lucide-react";
import { dataHora } from "@/lib/conteudo";
import { chamarFuncao } from "@/lib/funcoes";
import { LINK_VIDEO } from "@/lib/youtube";
import { tirarAvisos } from "./acoes";

export type PessoaAviso = {
  id: string;
  estado: "sugerido" | "preparado";
  porque: string;
  /** por que não deu para preparar da última vez */
  msg: string | null;
  autor_nome: string;
  texto: string;
  publicado_em: string;
  video_titulo: string | null;
  link: string;
  /** o que a pessoa já recebeu até aqui */
  situacao: string;
  /** o estado do aviso, lido da resposta (fonte da verdade); null = ainda não preparado */
  aviso: string | null;
};
export type VideoAviso = {
  video_id: string; titulo: string; publicado_em: string | null;
  avisos_em: string | null; avisos_msg: string | null; avisos_falhou: boolean;
  pessoas: PessoaAviso[];
};

// a edge escreve até 18 por chamada (MAX_AVISOS, supabase/functions/_shared/avisos.ts)
const POR_CHAMADA = 18;
const MOSTRAR = 6;
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** "3 na fila, 5 publicados": os já preparados, contados pelo estado da resposta. */
function contarPreparados(pessoas: PessoaAviso[]): string {
  const n = new Map<string, number>();
  for (const p of pessoas) if (p.aviso) n.set(p.aviso, (n.get(p.aviso) ?? 0) + 1);
  return [...n].map(([estado, q]) => `${q} ${estado}`).join(", ");
}

// O recado (resultado da procura ou do preparo) fica na página, não no cartão:
// com o resultado o vídeo muda de seção, e um recado guardado no cartão sumiria
// junto (foi o que aconteceu no primeiro teste, 30/12/26).
type Recado = { ok: boolean; texto: string; fila: boolean };
type AoRecado = (videoId: string, r: Recado | null) => void;

function useProcurar(clienteId: string, videoId: string, aoRecado: AoRecado) {
  const recarregar = useRecarregar();
  const [procurando, setProcurando] = useState(false);
  async function procurar() {
    setProcurando(true);
    aoRecado(videoId, null);
    const r = await chamarFuncao<{ mensagem: string }>("youtube-responder", { acao: "avisos_procurar", cliente_id: clienteId, video_id: videoId });
    setProcurando(false);
    aoRecado(videoId, { ok: r.ok, texto: r.ok ? r.dados.mensagem : r.erro, fila: false });
    recarregar();
  }
  return { procurar, procurando };
}

function BotaoProcurar({ v, procurar, procurando }: { v: VideoAviso; procurar: () => void; procurando: boolean }) {
  return (
    <button className="botao-claro shrink-0 px-3 py-1.5 text-xs" onClick={procurar} disabled={procurando}>
      {procurando ? <><LoaderCircle size={13} className="animate-spin" /> Procurando… (até 2 min)</> : <><Search size={13} /> {v.avisos_em ? "Procurar de novo" : "Procurar quem perguntou"}</>}
    </button>
  );
}

type PropsVideo = { v: VideoAviso; clienteId: string; recado: Recado | null; aoRecado: AoRecado };

function CartaoVideo({ v, clienteId, recado, aoRecado }: PropsVideo) {
  const recarregar = useRecarregar();
  const { procurar, procurando } = useProcurar(clienteId, v.video_id, aoRecado);
  const cartao = useRef<HTMLLIElement>(null);
  // acabou de mudar de seção (achou gente, ou preparou todos): traz para a vista
  const [chegou] = useState(!!recado);
  useEffect(() => { if (chegou) cartao.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [chegou]);
  const [todas, setTodas] = useState(false);
  const [tirando, setTirando] = useState<string | null>(null);
  const [andamento, setAndamento] = useState<{ feitos: number; total: number } | null>(null);
  const setAviso = (r: Recado | null) => aoRecado(v.video_id, r);
  const abertas = v.pessoas.filter((p) => p.estado === "sugerido");
  const visiveis = todas ? abertas : abertas.slice(0, MOSTRAR);
  const preparados = contarPreparados(v.pessoas);
  const ocupado = !!andamento || !!tirando || procurando;

  async function tirar(ids: string[], quem: string) {
    setTirando(quem);
    setAviso(null);
    const r = await tirarAvisos(ids);
    setTirando(null);
    if (!r.ok) setAviso({ ok: false, texto: r.msg, fila: false });
    recarregar();
  }

  async function preparar() {
    const ids = abertas.map((p) => p.id);
    let prontos = 0, problemas = 0, pulados = 0, erro: string | null = null;
    setAviso(null);
    for (let i = 0; i < ids.length && !erro; i += POR_CHAMADA) {
      setAndamento({ feitos: i, total: ids.length });
      const r = await chamarFuncao<{ prontos: number; problemas: number; pulados: unknown[] }>("youtube-responder", {
        acao: "avisos_preparar", cliente_id: clienteId, avisos: ids.slice(i, i + POR_CHAMADA),
      });
      if (r.ok) { prontos += r.dados.prontos; problemas += r.dados.problemas; pulados += r.dados.pulados.length; } else erro = r.erro;
    }
    setAndamento(null);
    setAviso({
      ok: !erro && prontos > 0,
      fila: prontos + problemas > 0,
      texto: [
        prontos + problemas > 0 ? `${plural(prontos + problemas, "aviso foi", "avisos foram")} para "Respostas para revisar"${problemas ? ` (${problemas} com problema, com o motivo)` : ""}.` : null,
        pulados ? `${plural(pulados, "pessoa continua", "pessoas continuam")} na lista; o motivo está em cada nome.` : null,
        erro ? `Parou com erro: ${erro}` : null,
      ].filter(Boolean).join(" ") || "Nada para preparar.",
    });
    recarregar();
  }

  return (
    <li ref={cartao} className="cartao space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <a href={LINK_VIDEO(v.video_id)} target="_blank" rel="noreferrer" className="font-semibold hover:underline">{v.titulo} <ExternalLink size={12} className="inline" /></a>
          <div className="text-xs text-zinc-500">
            {v.publicado_em ? `Publicado em ${dataHora(v.publicado_em)}` : ""}
            {preparados && <> · avisos: {preparados}</>}
          </div>
        </div>
        <BotaoProcurar v={v} procurar={procurar} procurando={procurando} />
      </div>
      {v.avisos_falhou && v.avisos_msg && <p className="rounded-lg bg-zinc-100 px-3 py-2 text-sm">A última procura falhou: {v.avisos_msg}</p>}

      {abertas.length > 0 && (
        <>
          <p className="flex items-center gap-2 text-sm font-medium"><BellRing size={16} className="text-teal-700" /> {plural(abertas.length, "pessoa perguntou", "pessoas perguntaram")} sobre isto</p>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {visiveis.map((p) => (
              <li key={p.id} className="flex items-start gap-3 p-3 text-sm">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
                    <b className="text-sm text-zinc-900">{p.autor_nome}</b>
                    <span>{dataHora(p.publicado_em)}</span>
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700">{p.situacao}</span>
                    <a href={p.link} target="_blank" rel="noreferrer" className="hover:underline">ver no YouTube <ExternalLink size={10} className="inline" /></a>
                  </div>
                  {p.porque && <p className="text-zinc-800">{p.porque}</p>}
                  <p className="line-clamp-2 whitespace-pre-line text-xs text-zinc-500">“{p.texto}”</p>
                  {p.msg && <p className="text-xs font-medium text-zinc-900">Não preparei: {p.msg}</p>}
                </div>
                <button className="botao-claro shrink-0 px-2 py-1 text-xs" onClick={() => tirar([p.id], p.id)} disabled={ocupado} aria-label={`Tirar ${p.autor_nome} da lista`}>
                  {tirando === p.id ? <LoaderCircle size={13} className="animate-spin" /> : <X size={13} />} Tirar
                </button>
              </li>
            ))}
          </ul>
          {abertas.length > MOSTRAR && (
            <button className="text-xs text-zinc-600 underline" onClick={() => setTodas(!todas)}>{todas ? "mostrar menos" : `ver todas as ${abertas.length}`}</button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button className="botao" onClick={preparar} disabled={ocupado}>
              {andamento ? <><LoaderCircle size={16} className="animate-spin" /> Escrevendo {Math.min(andamento.feitos + POR_CHAMADA, andamento.total)} de {andamento.total}…</>
                : <><Sparkles size={16} /> Preparar respostas ({abertas.length})</>}
            </button>
            <button className="botao-claro" onClick={() => tirar(abertas.map((p) => p.id), "todas")} disabled={ocupado}>{tirando === "todas" ? "…" : "Não avisar ninguém"}</button>
            <span className="text-xs text-zinc-500">Nada é publicado agora: os textos vão para a sua revisão.</span>
          </div>
        </>
      )}
      {recado && !(v.avisos_falhou && recado.texto === v.avisos_msg) && (
        <p role="status" className={`rounded-lg px-3 py-2 text-sm ${recado.ok ? "bg-teal-50 text-teal-900" : "bg-zinc-100 text-zinc-900"}`}>
          {recado.texto} {recado.fila && <Link href="/youtube?aba=fila&f=aviso" className="underline">Revisar os avisos</Link>}
        </p>
      )}
    </li>
  );
}

function LinhaVideo({ v, clienteId, recado, aoRecado }: PropsVideo) {
  const { procurar, procurando } = useProcurar(clienteId, v.video_id, aoRecado);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
      <div className="min-w-0 flex-1">
        <a href={LINK_VIDEO(v.video_id)} target="_blank" rel="noreferrer" className="hover:underline">{v.titulo}</a>
        <div className="text-xs text-zinc-500">
          {v.publicado_em ? dataHora(v.publicado_em) : ""} · {recado?.texto ?? (v.avisos_em ? v.avisos_msg : "ainda não procurei")}
        </div>
      </div>
      <BotaoProcurar v={v} procurar={procurar} procurando={procurando} />
    </li>
  );
}

export default function Avisos({ clienteId, videos, cortou }: { clienteId: string; videos: VideoAviso[]; cortou: boolean }) {
  const [recados, setRecados] = useState<Record<string, Recado | null>>({});
  const props = (v: VideoAviso): PropsVideo => ({ v, clienteId, recado: recados[v.video_id] ?? null, aoRecado: (id, r) => setRecados((x) => ({ ...x, [id]: r })) });
  const cartao = (v: VideoAviso) => <CartaoVideo key={v.video_id} {...props(v)} />;
  // com gente para avisar, já avisados ou com erro: cartão; o resto, uma linha
  const comGente = videos.filter((v) => v.pessoas.some((p) => p.estado === "sugerido") || v.avisos_falhou);
  const avisados = videos.filter((v) => !comGente.includes(v) && v.pessoas.length > 0);
  const outros = videos.filter((v) => !comGente.includes(v) && !avisados.includes(v));

  return (
    <div className="space-y-4">
      <div className="cartao space-y-0.5 p-4 text-sm">
        <div className="font-medium">Quem já tinha perguntado o que o seu vídeo novo responde</div>
        <p className="text-zinc-600">
          A cada varredura, a IA confere os vídeos dos últimos 14 dias e procura nos comentários antigos quem fez aquela pergunta, mesmo quem você já respondeu.
          Tire quem não faz sentido e clique em &quot;Preparar respostas&quot;: o aviso cita o título do vídeo, sem link, e vai para a sua revisão.
        </p>
      </div>
      {cortou && <p className="text-xs text-zinc-500">Mostrando os 1.000 avisos mais recentes.</p>}
      {comGente.length === 0 && (
        <p className="cartao p-5 text-sm text-zinc-500">Ninguém para avisar agora. Vídeo novo aparece aqui depois de &quot;Varrer agora&quot;.</p>
      )}
      {comGente.length > 0 && <ul className="space-y-3">{comGente.map(cartao)}</ul>}
      {avisados.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Já preparados</h2>
          <ul className="space-y-3">{avisados.map(cartao)}</ul>
        </section>
      )}
      {outros.length > 0 && (
        <details className="cartao">
          <summary className="cursor-pointer p-4 text-sm font-medium">Outros vídeos dos últimos 30 dias ({outros.length})</summary>
          <ul className="divide-y divide-zinc-100 border-t border-zinc-100">{outros.map((v) => <LinhaVideo key={v.video_id} {...props(v)} />)}</ul>
        </details>
      )}
    </div>
  );
}
