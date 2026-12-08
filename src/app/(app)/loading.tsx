// Sem este arquivo, clicar num item do menu deixava a tela parada até o servidor terminar a página nova (o usuário,
// os clientes e as consultas da tela, tudo no servidor). Com ele, o Next mostra o esqueleto na hora e troca pela
// tela quando ela chega; o menu lateral fica onde está.
export default function Carregando() {
  return (
    <div className="animate-pulse space-y-6" aria-busy="true" aria-label="Carregando">
      <div className="space-y-2">
        <div className="h-7 w-48 rounded bg-zinc-200" />
        <div className="h-4 w-72 rounded bg-zinc-100" />
      </div>
      <div className="max-w-4xl space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-16 rounded-xl bg-zinc-100" />
        ))}
      </div>
    </div>
  );
}
