# Regras do projeto DashMed

Leia o `HANDOFF.md` antes de começar: lá estão o que existe, como publicar e o porquê de cada regra.

## Next.js 16
Esta versão tem mudanças grandes, de API e de convenção: `middleware.ts` virou `proxy.ts`, e `cookies()`/`params` são assíncronos. Antes de usar uma API do Next, leia o guia em `node_modules/next/dist/docs/` e respeite os avisos de depreciação.

## Invariantes de engenharia
1. **"Só um X por Y" vira índice único no Postgres**, nunca só checagem no código. Trate o `unique_violation` registrando o descarte.
2. **Falha silenciosa é bug duplo.** O que impede algo de acontecer aparece para quem esperava: motivo na API, aviso na tela ou achado do vigia. `console.error` sozinho não conta.
3. **Estado mostrado vem da fonte da verdade**, com todos os campos que mudam a leitura.
4. **Humano ganha do robô, por construção.** A automação não atropela quem está agindo.
5. **O vigia guarda a invariante que não cabe no banco.** Invariante nova = check novo no vigia.
6. **Dado de negócio só tem soft delete** (`deleted_at` + filtro). Usuário sai por ban no Auth, nunca por `deleteUser`. Segredo se apaga de verdade.

## Telas montadas no navegador (desde 08/12/26)
A área logada é montada no navegador (Jorge, 08/12/26: as telas têm de abrir na hora, sem esperar o servidor): a página é estática, o link a traz antes do clique e ela abre na hora; os dados vêm depois, direto do banco, pela RLS de quem está logado.
- Tela nova em `src/app/(app)`: `"use client"`. Quem está logado e o cliente em foco vêm de `useSessao()` (`src/lib/sessao.tsx`, lido uma vez por sessão); os dados da tela, de `useDados(carregar, chave)` (`src/lib/dados.tsx`), com o `supabase` de `src/lib/supabase/client.ts`. Enquanto carrega, `<Carregando />` (`src/app/(app)/loading.tsx`).
- Não use `usuarioAtual()`/`clientesDe()`/`supabaseServidor()` em página nem em componente de tela: eles levam a tela de volta para o servidor e cada clique volta a esperar o banco. Eles continuam valendo nas server actions e nas rotas.
- Depois de gravar (server action ou edge function), chame `recarregar()` de `useRecarregar()`: ele substitui o `router.refresh()`, que não busca de novo os dados de uma tela montada no navegador. O `revalidatePath` da server action também não atualiza a tela: no `useActionState`, use `comRecarga(recarregar, acao)` (`src/lib/dados.tsx`).
- Filtro na URL: `useSearchParams()` com a página embrulhada em `<Suspense>` (exigência do Next numa página estática); id da rota: `useParams()`.

## Multi-cliente e segurança
- Toda tabela de dado de cliente: `cliente_id` + RLS `vejo_cliente(cliente_id)` + `revoke all ... from anon`.
- Função `security definer` nova: `revoke execute ... from public, anon` + `grant ... to authenticated`.
- A chave de serviço só existe nas edge functions. No front, só a chave anon (pública) em `src/lib/config.ts`.
- Nunca imprima, logue nem faça commit de segredo.
- PostgREST devolve no máximo 1.000 linhas: para contar use `count: "exact", head: true`; para listas grandes, pagine.

## Estilo
- Nomes, textos da interface, comentários e mensagens de commit em português do Brasil.
- O comentário explica o porquê (pedido, incidente, data).
- Migração nova = arquivo novo `supabase/migrations/NNNN_nome.sql`; nunca edite uma já aplicada.
- Antes de publicar: `npm run typecheck` e `npm run build`.
