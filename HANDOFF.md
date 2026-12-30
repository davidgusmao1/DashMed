# DashMed — handoff para o desenvolvedor

> Situação em 10/11/2026. Este documento é para quem assume o desenvolvimento a partir de agora:
> o que existe, como está montado, como publicar e as regras de engenharia que usamos nos nossos
> projetos (Prospekt, Motorcore, Grupo TE2). As regras curtas estão também em `AGENTS.md`, que as
> ferramentas de IA leem sozinhas.

---

## 1. O que é

A DashMed é uma **plataforma web multi-cliente**, com um painel no desenho do Prospekt/Motorcore:
- menu à esquerda;
- cada cliente com os seus dados isolados;
- uma equipe da plataforma que enxerga todos os clientes.

Hoje existe só o **esqueleto**, de propósito: login, troca de cliente, menu com "Início" e "Minha conta". Os itens do menu entram aos poucos, combinados com o Jorge e o David.

- Produção: **https://dashmed-app.vercel.app**. O `dashmed.vercel.app` é de outro projeto da Vercel, de terceiros, e não dá para usar.
- Primeiro cliente: **David Gusmão**.
- Usuários: **jorge@motorleads.co** e **davidgusmao@gmail.com**. Os dois são equipe da plataforma e admin do cliente David Gusmão.

## 2. Acessos de que você precisa

Peça ao David, que é o dono das três contas:

| Onde | O quê | Observação |
|---|---|---|
| GitHub | colaborador em `davidgusmao1/DashMed` | branch principal: `main` |
| Supabase | membro da organização **DashMed**, projeto `yjwhhkzqmsouvnryiwde` (São Paulo) | Developer ou Administrator |
| Vercel | membro do time **David's projects** (`davids-projects-a75e8135`), projeto `dashmed-app` | |
| Plataforma | um usuário seu na própria DashMed | criado pela equipe da plataforma (ver 6.3) |

Nenhum segredo está neste documento nem no repositório. A **chave de serviço** (service_role/secret) do Supabase:
- fica no painel do Supabase, em Project Settings → API Keys;
- só existe dentro das edge functions;
- nunca vai para o navegador, a Vercel, o git ou o chat.

## 3. Tecnologias

| Camada | Tecnologia | Versão |
|---|---|---|
| Front + servidor | **Next.js** (App Router), React | next 16.3.5, react 19.2.8 |
| Estilo | **Tailwind CSS v4** (config no `globals.css`), ícones **lucide-react** | |
| Banco | **Supabase Postgres** com **RLS** em todas as tabelas | |
| Autenticação | **Supabase Auth**: link no e-mail (sem senha) e e-mail + senha | |
| Regras com segredo / escrita | **Supabase Edge Functions** (Deno) | |
| Hospedagem | **Vercel** (projeto `dashmed-app`) | |
| Linguagem | TypeScript estrito | |

**Atenção ao Next 16:** ele tem mudanças grandes em relação ao que a maioria conhece.
- O antigo `middleware.ts` agora se chama **`proxy.ts`** (`src/proxy.ts`).
- APIs como `cookies()` e `params` são assíncronas.
- Antes de usar uma API do Next, leia o guia em `node_modules/next/dist/docs/`, que é o da versão instalada, e respeite os avisos de depreciação. Não confie em exemplo antigo da internet.

## 4. Estrutura do código

```
src/
  proxy.ts                     renova a sessão a cada request; quem não está logado vai para /login
  lib/config.ts                URL + chave PÚBLICA (anon) do Supabase e o nome do cookie do cliente
  lib/supabase/client.ts       cliente do navegador
  lib/supabase/server.ts       cliente do servidor (sessão por cookie), usuarioAtual(), clientesDe()
  app/layout.tsx               raiz (fonte Geist, pt-BR)
  app/globals.css              tema e classes de componente: .campo .rotulo .botao .botao-claro .cartao
  app/login/page.tsx           entrada: e-mail + senha, ou "Receber link de acesso por e-mail"
  app/auth/callback/route.ts   volta do link do e-mail (troca o código pela sessão, PKCE)
  app/(app)/layout.tsx         telas logadas: confere o usuário e monta o menu
  app/(app)/menu-lateral.tsx   MENU DA ESQUERDA (lista ITENS) + seletor de cliente + rodapé com o usuário
  app/(app)/acoes.ts           server action escolherCliente (cookie dashmed-cliente)
  app/(app)/inicio/page.tsx    Início (em branco + estado da plataforma pela edge "saude")
  app/(app)/conta/             Minha conta (definir senha)
  app/(app)/sem-acesso.tsx     conta sem cadastro ativo
supabase/
  migrations/0001_inicio.sql   esquema: clientes, usuarios, funções da RLS e políticas
  functions/saude/index.ts     edge function de saúde (prova banco + edge + Vercel ligados)
  config.toml                  project_id e verify_jwt de cada função
```

## 5. Modelo de dados e segurança (o mais importante)

### 5.1 Multi-cliente
- `clientes`: cada cliente da plataforma.
- `usuarios`: liga a conta do Auth (`id = auth.users.id`) a um **`cliente_id`**. Também guarda:
  - `papel`: `admin` ou `membro`;
  - `plataforma`: a equipe da plataforma vê todos os clientes;
  - `ativo` e `deleted_at`.
- Funções da RLS (`security definer`):
  - `eu_plataforma()`;
  - `meu_cliente()`;
  - `vejo_cliente(cliente_id)`: plataforma ou o próprio cliente.
- Cliente em foco: a equipe da plataforma escolhe no seletor do menu, e a escolha fica no cookie `dashmed-cliente`. O usuário de um cliente só vê o dele.

### 5.2 Regra de ouro para TODA tabela nova de dado de cliente
1. Coluna `cliente_id uuid not null references clientes(id)`.
2. `alter table ... enable row level security;`
3. Política de leitura: `using (deleted_at is null and vejo_cliente(cliente_id))`.
4. Escrita: pela **edge function** com a chave de serviço, conferindo quem pediu, ou por política de escrita explícita que também use `vejo_cliente(cliente_id)`.
5. `revoke all on <tabela> from anon;`
6. Toda função `security definer` nova: `revoke execute ... from public, anon;` e `grant execute ... to authenticated`. Ela nasce executável por qualquer um se você não fizer isso.
7. Teste a RLS com dois papéis: um usuário do cliente vê o dele, e um usuário de fora vê zero. Por SQL:
   ```sql
   begin;
   set local role authenticated;
   set local request.jwt.claims = '{"sub":"<uuid do usuário>","role":"authenticated"}';
   select count(*) from <tabela>;
   rollback;
   ```

Modelo de migração para uma tabela nova:
```sql
create table pacientes (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id),
  nome text not null,
  criado_em timestamptz not null default now(),
  deleted_at timestamptz
);
create index pacientes_cliente_idx on pacientes (cliente_id) where deleted_at is null;
alter table pacientes enable row level security;
create policy pacientes_ler on pacientes for select to authenticated
  using (deleted_at is null and vejo_cliente(cliente_id));
revoke all on pacientes from anon;
```

### 5.3 Autenticação
- O cadastro aberto está **desligado** no Supabase: só entra quem tem conta, criada pela plataforma.
- Entrada:
  - por senha (`signInWithPassword`);
  - ou por link no e-mail (`signInWithOtp` com `shouldCreateUser: false`, que volta em `/auth/callback`).
- A senha se define em **Minha conta**: clique no nome, no rodapé do menu.
- Endereços permitidos no Auth: `https://dashmed-app.vercel.app/**` e `http://localhost:3000/**`. Domínio novo → acrescente em Auth → URL Configuration.
- **E-mail:** hoje é o e-mail padrão do Supabase, que tem três limites:
  - só entrega para membros da organização;
  - manda no máximo **2 por hora**;
  - o modelo não pode ser editado, então o texto fica em inglês.
  - **Antes de entrar cliente de fora:** configure um SMTP próprio (Resend, por exemplo) e traduza os modelos de e-mail.

## 6. Como trabalhar

### 6.1 Rodar local
```bash
git clone https://github.com/davidgusmao1/DashMed.git && cd DashMed
npm install
npm run dev            # http://localhost:3000 (usa o Supabase de produção — cuidado com escrita)
npm run typecheck      # tsc --noEmit
npm run build          # o mesmo build da Vercel
```

### 6.2 Banco: migrações
- Toda mudança de esquema vira um arquivo novo `supabase/migrations/NNNN_nome.sql` em sequência (`0002_...`, `0003_...`). Nunca edite uma migração já aplicada.
- A `0001_inicio.sql` foi aplicada direto pela API de gestão do Supabase e marcada como aplicada no histórico em 10/11/26 (`migration repair`). Da `0002` em diante, tudo vai por `db push`:
  ```bash
  npx supabase login
  npx supabase link --project-ref yjwhhkzqmsouvnryiwde
  npx supabase migration list --remote   # confira o que falta
  npx supabase db push --remote
  ```
- O CLI pede confirmação para mexer na produção; num agente, só com `--yes` depois de combinar.
- O comentário no topo da migração diz **por que** ela existe (pedido, data, incidente). Isso é o histórico do projeto.

### 6.3 Edge functions
- Ficam em `supabase/functions/<nome>/index.ts`. O `verify_jwt` de cada uma fica em `supabase/config.toml`.
- Publicar:
  ```bash
  npx supabase functions deploy <nome> --project-ref yjwhhkzqmsouvnryiwde --use-api
  ```
- Padrão de uma função que escreve, como a `usuarios` do Grupo TE2:
  1. lê o token do `Authorization` e confere com `admin.auth.getUser(token)`;
  2. confere na tabela `usuarios` se a pessoa está ativa e tem o papel certo (plataforma ou admin daquele cliente);
  3. só então usa a chave de serviço;
  4. responde `{ erro: "motivo claro" }` com o status certo. Nunca falha calada.
- **`usuarios`** (feita em 11/11/26) abastece a tela "Usuários" (`/usuarios`, só admin do cliente e plataforma):
  - cria a conta no Auth com `email_confirm: true` e a linha em `usuarios`;
  - gera o **link de primeiro acesso** (`generateLink` → `hashed_token` → `/auth/confirm` da DashMed → Minha conta para definir a senha). Vale 1 hora (`mailer_otp_exp`), uma vez. O admin do cliente só gera para quem nunca entrou; para quem já entrou, só a plataforma (o link entra na conta sem senha);
  - desativa com `ban` no Auth e `ativo = false`, nunca `deleteUser` (a única exceção é desfazer uma conta recém-criada cujo cadastro falhou); reativa; troca o papel;
  - ninguém mexe na própria conta, e conta da plataforma só a plataforma mexe. Regras em `_shared/regras-usuarios.ts`, teste `supabase/tests/usuarios.ts`. Toda ação vai para a `auditoria`.

### 6.4 Front
- **Novo item no menu:** acrescente em `ITENS` (`src/app/(app)/menu-lateral.tsx`) e crie `src/app/(app)/<rota>/page.tsx`.
- **Telas logadas:** são server components que leem pelo `supabaseServidor()`, ou seja, pela RLS de quem está logado. Interação fica em componente `"use client"` separado. Ação que muda dado vai por server action ou edge function.
- **Cliente em foco:** toda tela de dado de cliente lê `clientesDe(eu).emFoco` e filtra por esse `cliente_id`. A RLS é a garantia, e o filtro é a tela certa.
- **Desenho:** zinc + teal (`teal-700`), cartões `.cartao`, campos `.campo`, botões `.botao` / `.botao-claro`. Siga o que existe.
  - No celular (menos de 768 px) o menu vira barra no topo. Toda tela nova tem de funcionar nos dois.
- **Idioma:** textos da interface em português do Brasil, com o tom da equipe.

### 6.5 Publicar
- **Front: publica a cada push.** A Vercel está ligada ao `davidgusmao1/DashMed` desde 10/11/26 (app da Vercel instalado no GitHub do David, só neste repositório):
  - push na `main` vai para produção;
  - pull request ganha URL de preview.
- **Publicar à mão** (só se o push não servir): `npx vercel deploy --prod` na pasta do projeto, logado numa conta do time "David's projects".
- **Commits:** precisam sair com um e-mail que seja membro do time da Vercel, senão a Vercel bloqueia o deploy ("commit author email … not valid").
- **Banco e funções:** pelo CLI do Supabase (6.2 e 6.3). A Vercel não publica isso.

## 7. Regras de engenharia (as mesmas dos nossos projetos)

São lições que já custaram bug em produção no Prospekt. Valem desde o primeiro dia:

1. **"Só um X por Y" vira índice único no Postgres**, nunca só checagem no código. Duas requisições no mesmo milissegundo passam pela checagem de aplicação. No insert, trate o `unique_violation` registrando o descarte, sem explodir nem engolir o erro.
2. **Falha silenciosa é bug duplo.** Toda condição que impede algo de acontecer aparece para quem esperava: recusa na API com motivo claro, aviso na tela ou achado do vigia (regra 5). `console.error` sozinho não conta, porque ninguém olha.
3. **O que a tela afirma vem da fonte da verdade**, com todos os campos que mudam a leitura. Antes de afirmar algo sobre estado externo (banco, integração), confira se há um segundo campo que inverte a conclusão.
4. **Humano ganha do robô, por construção.** Quando houver automação, ela não atropela o que uma pessoa está fazendo. Todo recurso automático responde: "o que acontece se a pessoa agir no meio?"
5. **O vigia guarda as invariantes que não cabem no banco.** Crie um cron (ex.: `/api/cron/vigia`, de hora em hora) que:
   - procura regra violada;
   - conserta o que tem conserto inequívoco;
   - registra tudo numa tabela de achados: achado novo abre linha, condição sanada fecha com data.
   Invariante nova no sistema = check novo no vigia.
6. **Dado de negócio só tem soft delete:** `deleted_at` + filtro nas listagens. Usuário sai por bloqueio no Auth (ban), nunca por `deleteUser`, para o histórico continuar apontando para gente com nome. A exceção é segredo e credencial (chave de API, token): esses se apagam de verdade.

E mais:

- **Segredo nunca aparece:** não vai em log, em commit, em print nem em mensagem.
  - Só a chave anon (pública) está no código, em `src/lib/config.ts`. Quem protege os dados é a RLS.
  - Chave de serviço e chaves de integração moram nos secrets das edge functions (`supabase secrets set`).
- **A RLS é a segurança, a tela não.** Nunca confie em esconder botão. Toda leitura passa pela RLS de quem está logado, e toda escrita sensível passa pela edge function que confere quem pediu.
- **Teto de 1.000 linhas do PostgREST:** uma consulta pela API devolve no máximo 1.000 linhas, sem avisar. Para contar, use `count: "exact", head: true`. Para listas grandes, pagine.
- **Fuso:** a operação é em `America/Sao_Paulo`. Grave `timestamptz` e converta na exibição.
- **Nomes em português**, no mesmo estilo do código (`clientes`, `usuarioAtual`, `criado_em`).
- **Comentário explica o PORQUÊ, não o quê:** o pedido ou o incidente que gerou a regra, com data. É assim que o próximo dev entende por que algo é do jeito que é.
- **Mensagem de commit em português** dizendo o que mudou e por quê, com o pedido que motivou (ex.: `Senha: Minha conta define a senha… (Jorge, 10/11/26: "onde coloco a senha?")`).
- **Testes:**
  - para regra de negócio, um script em `supabase/tests/<regra>.ts` (Deno, `deno run --allow-read`) que confere o código e os casos da regra. É o padrão dos nossos projetos: barato e roda em segundos;
  - para RLS, o teste por SQL da seção 5.2;
  - antes de publicar, sempre `npm run typecheck` e `npm run build`.
- **Produção é produção:** não rode teste de carga, não faça disparo em massa e não apague dado sem combinar antes.
- **Antes de apagar ou sobrescrever, olhe o alvo.** Prefira desativar a apagar.
- **Mudança pequena, publicada e verificada:** faça, publique, confira no ar e só então diga que está pronto. Diga só o que foi verificado.

## 8. Estado atual e próximos passos sugeridos

Feito e no ar:
- [x] Esquema multi-cliente + RLS (`0001_inicio.sql`), testado: o usuário do cliente vê o dele, e um de fora vê zero.
- [x] Login por senha e por link, cadastro aberto desligado, Minha conta com definir senha.
- [x] Menu da esquerda (recolhe, e vira barra no celular), seletor de cliente para a plataforma.
- [x] Edge function `saude` + card "Banco e funções no ar" no Início.
- [x] Produção em https://dashmed-app.vercel.app.
- [x] Vercel ligada ao GitHub (6.5): push na `main` publica, PR ganha preview (10/11/26).
- [x] **Conteúdos para mídias sociais** e **Configurações** (10/11/26) — ver 8.1.
- [x] **Vigia** (regra 5): função SQL `vigiar()` rodando no pg_cron a cada 10 min (`dashmed-vigia`), achados na tabela `achados`.
- [x] **Agenda** (10/11/26): terapias para renovar e quem precisa ser chamado, com importação da planilha de indicações — ver 8.2.
- [x] **CRM de resgate** em Kanban (11/11/26), com a lista de 2025 do Apolo importada (559 pacientes, 803 terapias) — ver 8.3.
- [x] **Procedimentos já realizados** (11/11/26): quem já operou sai do resgate, AH renova 6 meses após a aplicação, bilateral com um lado só continua — ver 8.4.
- [x] Funções da Vercel em **gru1** (São Paulo), junto do banco (`vercel.json`): dado de paciente processado no Brasil e menos latência.
- [x] **YouTube Seller** (12/11/26): o robô lê e tria os comentários do canal, cria leads e escreve a resposta; o médico revisa e publica; CRM de leads — ver 8.5.
- [x] **`vejo_cliente()` nunca devolve NULL** (0010, 12/11/26): ver o incidente em 8.5.

Sugestão de ordem:
1. **SMTP próprio** (Resend) + modelos de e-mail em português (5.3). Precisa de um domínio verificado no Resend; depois disso, convite e "esqueci a senha" podem sair por e-mail (hoje o primeiro acesso vai por link copiado/WhatsApp).
2. ~~Usuários~~ — feito em 11/11/26 (6.3).
3. **Clientes:** tela só da plataforma (criar e editar cliente; soft delete).
4. **Auditoria:** a tabela `auditoria` (gatilho `auditar()`, 0003) já registra quem criou e mudou pacientes, terapias e indicações; falta ligar nas próximas tabelas de negócio e registrar quem **viu** dado de paciente.
5. **Plano Pro do Supabase** antes de uso real: o Free pausa o projeto após 7 dias parado, limita a edge function a 150 s e arquivo a 50 MB.
6. Ambiente de **homologação** (um segundo projeto Supabase ou branch) antes de dado real de paciente.
7. Os demais itens do menu da DashMed, combinados com o David.

### 8.1 Conteúdos para mídias sociais
Pedido do David (10/11/26): assunto → referências em publicações médicas → roteiro de ~15 min → vídeo com o avatar dele.

| Passo | Onde | Como |
|---|---|---|
| Referências | edge `conteudos-pesquisa` (segundo plano) | Claude monta 2–4 buscas em inglês → **Europe PMC** (só PubMed, `SRC:MED`, com resumo; sem chave) → Claude dá relevância, nota e síntese. Só entra artigo que veio da busca (PMID real); PMID inventado é descartado (`soPmidsConhecidos`). O médico marca o que usa. |
| Roteiro | edge `conteudos-roteiro` | Estrutura (6–8 blocos, 14–16 min) e depois **um bloco por execução**, cada passo chamando o seguinte (o relógio da edge é curto). Parou? A tela mostra "Continuar" e o vigia marca erro em 15 min. Bloco editado pelo médico não é sobrescrito sem confirmação. Regras do CFM 2.336/2023 no prompt. |
| Vídeo | edge `conteudos-video` + `heygen-retorno` | HeyGen v3, `type: "studio"`: uma cena de avatar por trecho (≤ 4.800 caracteres; a HeyGen aceita 5.000 e 50 cenas). Só envia com "confirmo o custo" e `Idempotency-Key` = id do vídeo. O retorno da HeyGen só "cutuca": o estado é sempre lido em `GET /v3/videos/{id}`. Link do arquivo expira, então não é guardado. |
| Chaves | edge `integracoes` + Vault | Chave testada com o provedor antes de guardar; valor no Vault (`dashmed:<cliente>:<provedor>`), lido só por `ler_segredo` (service_role). A tela vê os 4 últimos caracteres. |

- Modelo: `claude-opus-5-5`, com `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) para recusa por engano em tema médico, e saída em JSON por esquema.
- Testes: `deno run --allow-read supabase/tests/conteudos.ts` (regras de texto) e `supabase/tests/rls_conteudos.sql` (RLS, roda em transação desfeita).
- Custos (públicos em 10/11/26): HeyGen Avatar IV ≈ US$ 4,83/min (~US$ 72 por vídeo de 15 min), Avatar III ≈ US$ 0,60/min; Claude: centavos a ~US$ 1 por roteiro.
- O avatar (gêmeo digital) e a voz clonada são criados pelo médico no app da HeyGen; a DashMed só escolhe entre os que a conta tem.

### 8.2 Agenda (renovação de terapias)
Pedido do David (10/11/26): "um menu na esquerda que vamos chamar de agenda onde todos os pacientes que precisam renovar suas terapias precisam ser chamados".

- **Modelo** (`0003_agenda.sql`): `pacientes` → `terapias` (paciente + procedimento, única por par; tem `vence_em` e `situacao`: `a_chamar`, `agendado`, `nao_renovar`) → `indicacoes` (uma por consulta: data, tipo de atendimento, trecho da evolução). `importacoes` guarda cada importação; `auditoria` registra criação e mudança por gatilho.
- **Origem dos dados:** a planilha de indicações que o David já usa (exemplo: `indicacoes-protese-ah-hidrogel-ago-out-2026.xlsx`; colunas Paciente, Data, Procedimento, e se houver Horário, Tipo atendimento, Trecho evolução, Telefone, Vencimento). Tela `/agenda/importar`: prévia sem gravar → prazo em meses por procedimento → função `importar_planilha` (uma transação, `security invoker`, RLS de quem importa).
- **Regras combinadas:** vencimento = data da última indicação + prazo do procedimento, ou a data digitada (`vence_em_manual`: a importação não recalcula por cima); "(incerto)"/"(histórico)" entram com `revisar` e só vão para a chamada depois de confirmados; telefone é digitado na ficha (a planilha não tem); reimportar não duplica (paciente pelo nome normalizado em `chave_importacao`, indicação única por terapia + data).
- **Limitação conhecida:** sem CPF/id na planilha, dois pacientes homônimos viram um só na importação.
- **Próximo passo:** a chamada vai pelo sistema do parceiro **Prospekt** (a API ainda vai ser passada). A Agenda já separa quem chamar; falta mandar a lista e receber o resultado de cada contato.
- Teste: `npx supabase db query --remote --file supabase/tests/agenda.sql` (transação desfeita; 20 checagens de RLS e importação).
- Desde a 0004, "A chamar" da Agenda = terapias **com vencimento** em etapa de contato ou já realizadas (renovação). Sem vencimento, o lugar é o CRM (8.3).

### 8.3 CRM de resgate (Kanban)
Pedido do David (11/11/26): "organizar um CRM estilo kanban para que minhas secretárias entrem em contato com os pacientes que ainda não fizeram cirurgias ... resgatar pacientes que tiveram um tratamento indicado e não realizaram".

- **Tela** `/crm`: uma coluna por etapa da terapia (`situacao`: `a_chamar` "A contatar", `tentativa`, `em_conversa`, `chamar_futuro` "Chamar futuro", `agendado`, `realizado`, `nao_renovar` "Não vai fazer"). Abre filtrado nas cirurgias (`ehCirurgia` em `src/lib/crm.ts`: ATQ/MAKO, VAQ, prótese…). Arrasta no computador; no celular move pelo registro da ligação. 60 cartões por coluna, com o total e aviso quando há mais.
- **Chamar futuro** (0022, David em 27/11/26: "o paciente ... quer fazer, mas quer fazer no futuro"): coluna entre "Em conversa" e "Agendado"; o resultado de ligação `quer_futuro` ("Quer fazer mais para frente") leva o cartão para lá. O cartão dessa coluna tem o campo **Chamar em** (grava `retornar_em` pela ação `definirRetorno`; só salva data de hoje em diante) e o botão **Acrescentar no meu calendário Google** (`src/app/(app)/crm/chamar-futuro.tsx`). O botão é um link do Google Agenda (`linkGoogleAgenda` em `src/lib/google-agenda.ts`: `calendar.google.com/calendar/render?action=TEMPLATE…`, evento de dia inteiro, `authuser` = e-mail de quem está logado na DashMed): abre o evento preenchido e a pessoa salva. Não há API nem credencial do Google na DashMed, então a DashMed **não sabe** se o evento foi salvo. O evento leva só o nome, o telefone e o link da ficha (procedimento e anotações são dado de saúde e ficam na DashMed). Para gravar sem o clique de confirmar seria preciso a API do Google Agenda com OAuth por usuário.
- **Ligações** (`contatos`, 0004): resultado + anotação, via `registrar_contato` (uma transação: grava a ligação, move a etapa, marca "ligar de novo em"). É histórico: sem update nem delete. O resumo na terapia (`contatos_qtd`, `ultimo_contato_em`, `ultimo_resultado`) é escrito por gatilho. Responsável por cartão (`responsavel_id`).
- **Importação v2/v3** lê a planilha do Apolo Ninsaúde (`indicacoes-2025-apolo.xlsx`: abas Indicações e Candidatos; categoria "ATQ/MAKO, AH" vira duas terapias; celular principal + todos os números; e-mail; nascimento, que entra na chave do paciente e separa homônimos; candidatos marcados; "AH aplicado no dia" = Realizado). Prazo opcional: sem prazo, a terapia fica sem vencimento.
- **Etapa automática** (0005): enquanto ninguém mexeu no cartão (`situacao_auto` e nenhuma ligação), a etapa segue a consulta mais nova da planilha. Arrastar, ligar ou mudar na ficha desliga isso: a importação não muda mais aquela etapa. O gatilho sabe que é importação pela variável de transação `dashmed.importando`.
- **Estado em 11/11/26:** lista de 2025 importada com AH = 6 meses; AH 126 Realizado / 205 A contatar; ATQ/MAKO 227 e VAQ 28 a contatar; 63 terapias de candidatos marcadas para revisar.
- **Falta:** a integração com o Prospekt para as ligações. As contas das secretárias se criam na tela Usuários (feita em 11/11/26).
- Teste: `npx supabase db query --remote --file supabase/tests/crm.sql` (transação desfeita; 29 checagens).
- **Abrir ficha no Apolo Ninsaúde** (12/11/26): botão no cartão e na ficha. O Apolo não tem link para a ficha; ela só abre pela função interna `openWin({viewName: "cadastro_paciente", urlParam: {id}})`. O script `public/dashmed-apolo.user.js` (Tampermonkey, uma vez por computador; passo a passo em `/apolo`) lê `#dashmed-paciente=<código>` ou `#dashmed-telefone=<número>` em `apolo.ninsaude.com/inicial/` e chama essa função. O código fica em `pacientes.apolo_id` (0008, único por cliente). Em 12/11/26, 551 dos 559 pacientes ganharam o código, buscado no próprio Apolo pelo telefone, conferindo nome e nascimento, e gravado fora do git. Os 8 sem código têm cadastro duplicado no Apolo e caem na busca pelo telefone. Paciente novo da planilha entra sem código, e o botão usa o telefone.

### 8.4 Procedimentos já realizados (tira do resgate quem já fez)
Pedido do David (11/11/26), com a lista "2025_2026 - ATQ, ATJ, AH, VISCO, PRP e Hidrogel.xlsx": "Se a data ... passou de 6 meses, ele é candidato a ser chamado novamente. Se o paciente já fez cirurgia, ele não precisa ser chamado ... Se ... foi indicado fazer a terapia bilateral, a gente tem que levar isso em consideração."

- **Onde:** a mesma tela `/agenda/importar` reconhece a lista de realizados pela coluna "Data de Realização" (`ehListaDeRealizados` em `src/lib/planilha.ts`). O texto livre vira família (`familiasDe`: "Visco" = AH, "Visco BMAC" = AH + BMAC, "AH e Hidrogel" = os dois), lado (`ladoDe`: bilateral/unilateral; "JOELHOS"/"QUADRIS" = bilateral) e articulação. A lista à parte de BMAC numa coluna sem título ("nome – dd/mm/aaaa – BMAC") também é lida.
- **Banco** (0006, 0007): tabela `realizacoes` (histórico sem edição; única por paciente + família + data + articulação), `terapias.ultima_realizacao_em` e `lado_pendente`, `importacoes.tipo`/`resumo`, `familia_procedimento()` e `importar_realizados(p_cliente, p_arquivo, p_linhas, p_erros, p_meses_ah, p_simular)`. Com `p_simular` a função faz tudo dentro de um bloco que termina num erro de propósito (`DMSIM`) e desfaz a gravação, devolvendo os números: é a **prévia** da tela.
- **Regras:** casa pelo nome (a lista não tem nascimento) e **só com quem já está no CRM**; o resto vira "paciente não está no CRM" com o nº da linha. Cirurgia feita → Realizado; indicação bilateral (texto da terapia ou nota) com um lado só feito → continua a contatar, `lado_pendente`. AH vence `p_meses_ah` (6) depois da **última aplicação**; o quadro mostra em "A contatar" o realizado com vencimento passado (selo "renovação"), sem cron. Hidrogel/PRP/BMAC feitos → Realizado. Etapa só muda se `situacao_auto` e nenhuma ligação (humano ganha).
- **Por que `importar_realizados` é security definer** (0007): com RLS, a prévia levou 13 s e o banco cancelou (limite de 8 s de quem está logado): a RLS rodava `vejo_cliente()` em cada linha lida e bloqueava índice em expressão não "leakproof". A função confere `vejo_cliente(p_cliente)` uma vez e filtra tudo por `p_cliente`; ficou em 0,12 s. Use o mesmo cuidado em função nova que varre muitas linhas.
- **Estado em 11/11/26:** lista importada: 206 realizações de 178 pacientes; 84 pacientes casaram com o CRM, 101 linhas ficaram fora; 6 ATQ saíram do resgate; 58 AH com data (48 para renovar, 10 em dia); 11 bilaterais com um lado pendente; 6 Hidrogel/PRP/BMAC realizados; 13 realizações sem terapia correspondente (ex.: ATJ). Não há VAQ na lista — as videoartroscopias feitas precisam de outra fonte (o relatório "Mapa de agendamentos" do Apolo deve trazer).
- **Para olhar com o David:** os 101 de fora do CRM (grafia diferente do nome? não tiveram indicação em 2025?) e as 2 terapias ainda a contatar de quem já fez ATQ (ex.: AH no quadril operado).
- Teste: `npx supabase db query --remote --file supabase/tests/realizacoes.sql` (transação desfeita; 21 checagens).

### 8.5 YouTube Seller (social seller do canal)
Pedido do David (12/11/26): "esse bot vai pegar os comentários do YouTube que tenham maior probabilidade de marcar consulta e realizar algum procedimento ... começando pelos comentários mais recentes aos mais antigos ... fazer uma resposta ... e oferecer ... telemedicina, presencial em Porto Alegre, ou presencial em São Paulo, ou ... uma estimativa de custo ... com um telefone específico ... montando um acompanhamento de um CRM".

- **Quem publica é o médico.** As políticas da API do YouTube proíbem comentar "sem o consentimento prévio, específico e expresso" e dão ao usuário a "autoridade final" sobre o que é publicado; a política de spam proíbe comentário repetitivo ou em massa. Por isso: a IA lê, tria, cria o lead e **redige**; o médico revisa e clica em **Publicar** (com confirmação). Limite diário configurável (padrão 40).
- **Fluxo** (edge `youtube-varrer`, um passo por execução, encadeados): `ler_novos` (do topo até o mais novo já lido) → `videos` (catálogo do canal, 1x por dia) → `conversas` → `triar` (lotes de 40: probabilidade 0–100, categoria, procedimentos da lista, urgência) → `redigir` (lotes de 6) → `estimar` (só enquanto houver comentário triado sem as porcentagens da 0019; lotes de 50, leads primeiro) → `ler_historico` (página seguinte para trás, `historico_token`). Teto de 16 passos por rodada; a seguinte continua. Rodada pelo botão "Varrer agora" ou pelo cron `dashmed-youtube` (minuto 7 de cada hora, só para quem ligou "automático" em Configurações), que chama a edge com o cabeçalho `x-dashmed-cron` (token no Vault `dashmed:cron` e no segredo `DASHMED_CRON_TOKEN` da edge; não é a chave de serviço).
- **Resposta** (`_shared/seller.ts`): na voz do médico, responde em termos gerais, não diagnostica, orienta urgência primeiro, oferece só as opções configuradas (telemedicina, POA, SP, telefone de estimativa) e o código do lead (`YT1234`) para a atribuição quando a pessoa chamar. Regras do CFM 2.336/2023 no prompt. Conferência no código (`problemaNaResposta`): telefone que não está nas configurações, link ou tamanho → vai para a fila como "falhou" com o motivo.
- **Publicar** (edge `youtube-responder`): troca de estado atômica (`publicando`), limite diário, confere no YouTube se o canal já respondeu à mão (se sim, não publica — humano ganha), `comments.insert` (50 unidades). Publicado → lead vai para "respondido" e o histórico registra.
- **CRM de leads** (`leads`, `lead_eventos`): um lead por pessoa (canal do YouTube; índice único), código único, etapas novo → respondido → conversando → agendado → tratamento / perdido; mudança de etapa vai sozinha para o histórico (gatilho); contato (WhatsApp, ligação, consulta) e anotação pela equipe; `paciente_id` liga ao cadastro da Agenda/CRM quando vira paciente. Auditoria (`auditar()`) em leads e eventos.
- **OAuth** (edge `youtube-oauth`): Client ID/Secret do Google do próprio médico (Configurações → YouTube Seller, com passo a passo), escopo `youtube.force-ssl`, refresh token no Vault (`dashmed:<cliente>:youtube`). O app do Google tem de estar **"Em produção"** (em teste o Google derruba o acesso a cada 7 dias); sem verificação, aparece o aviso de app não verificado e o limite é de 100 usuários — basta para o próprio médico.
- **Cota da API do YouTube:** 10.000 unidades/dia por projeto Google; `gastar_cota_youtube` reserva antes de cada chamada, com teto de 9.000 (ler 100 comentários = 1; responder = 50).
- **Vigia:** varredura sem avanço há 15 min → erro; resposta presa em "publicando" há 10 min → "falhou" com aviso para conferir no YouTube (não republica sozinho, para não responder duas vezes).
- **LGPD:** só entra o que a pessoa publicou no canal do médico; nada de cruzar com outras fontes. **Anonimizar a pedido** (0018, 14/11/26): botão na ficha do lead, só administrador, confirma digitando o código. `anonimizar_lead()` sobrescreve de vez (exceção à regra 6, como segredo: o titular pediu a eliminação) nome, foto, canal, telefone, anotações, texto dos comentários/respostas/histórico, exemplos nas pautas e o `antes` da auditoria **só** das linhas do lead e dos eventos dele (quem e quando ficam; auditoria de paciente e de outro lead intacta — combinado com a sessão "DM - Pacientes"). O canal entra em `yt_bloqueados` como sha256 de `cliente:canal` e a varredura pula essa pessoa. Não mexe no YouTube nem no paciente ligado. Lacuna conhecida: se uma pauta dela já virou conteúdo, a pergunta copiada nas orientações do conteúdo continua lá (sem nome).

Acréscimos de 12 a 14/11/26, na ordem em que entraram (todos pedidos do David):
- **Treinamento da IA** (0011 `seller_treinos`): botão na fila, escrito ou ditado por voz (Web Speech API, pt-BR); os ativos entram em toda triagem e resposta; desativar em vez de apagar.
- **Aprender com edições** (0012): `sugestao_ia` guarda o que a IA escreveu; a IA compara com o que o médico publicou e **propõe** regras; só viram treinamento se ele aprovar.
- **Seguir a conversa** (0013): passo `conversas` relê as respostas das conversas em que o canal respondeu (30 dias); mensagem nova da mesma pessoa volta à fila como continuação (`conversa_de`), com a conversa no prompt; sugestão antiga não editada da mesma conversa sai da fila.
- **Código YT na mão da secretária e funil** (0014): busca por código/nome no topo do YouTube Seller; na ficha, botões de um clique (chamou, marcou consulta, fez o procedimento, não vai seguir) que andam a etapa só para a frente; aba **Resultados** com o funil comentário → lead → respondido → contato → consulta → tratamento, por vídeo e por procedimento (`funil_youtube()`, security definer).
- **Revisão mais rápida:** filtros da fila na URL (urgentes, continuação, procedimento, vídeo; o servidor filtra a fila inteira), publicar em lote (até 20, uma confirmação, uma por vez com 4 s de intervalo, para no limite diário e mostra o motivo de cada falha) e "publicar sem pedir confirmação" (escolha guardada só no navegador).
- **Alertas no Início:** cartão com urgentes na fila, quem respondeu à resposta, respostas de 80%+, leads com próximo passo vencido, respostas com problema e varredura com erro; cada linha leva ao filtro que resolve.
- **Pautas de conteúdo** (0015/0016): a IA agrupa as dúvidas dos comentários em 3–8 temas de vídeo (`yt_pautas`); "Criar conteúdo" leva para Conteúdos com as perguntas reais (`criar_conteudo_da_pauta()`, clique duplo devolve o mesmo); descartar por função (o update de `deleted_at` pela sessão bate na política de leitura — a mesma lição da `arquivar_conteudo`).
- **Indicar vídeo do canal** (0017): `yt_videos` (vídeos públicos pela playlist de uploads, 1 unidade por 50); pré-seleção sem IA por palavras raras em comum (`videosParecidos`, `_shared/texto.ts`); a IA cita um pelo título, **sem link** (link o YouTube segura como spam), ou nenhum; a fila mostra o vídeo indicado para conferir. A playlist repete vídeo entre páginas: tirar repetidos antes do upsert.
- **Três porcentagens na triagem** (0019, 15/11/26: "consulta, porcentagem. Depois, cirurgia, porcentagem. E aí depois é uma avaliação socioeconômica ... através da maneira como a pessoa escreve"): `consulta_pct`, `cirurgia_pct` (o que o texto sugere, não indicação médica) e `socio_pct` com `socio_motivo` (os sinais usados; `null` = texto curto demais). A probabilidade de sempre continua decidindo quem vira lead; as novas aparecem ao lado dela na fila, na aba Comentários e na ficha do lead (motivo no texto ao passar o mouse). Critérios iguais na triagem e no passo `estimar` (`criteriosPorcentagens`, `_shared/seller.ts`). A socioeconômica **nunca** vai para o prompt da resposta (a resposta é a mesma para todos; o Código de Ética Médica veda discriminar) e não usa nome, região, sotaque, religião, idade nem gênero. LGPD: `anonimizar_lead()` (recriada na 0019) apaga `socio_pct` e `socio_motivo`; consulta e cirurgia ficam, como a probabilidade.
- **Busca por frase** (0020, 15/11/26: "um campo de busca com uma lupinha ... buscar comentário da semana passada que contenha pedido sobre prótese, sobre dor ... posso usar tempo, posso usar vários critérios"): barra no topo do YouTube Seller e aba **Busca**. A IA (edge `youtube-responder`, ação `buscar`, `_shared/busca.ts`) **só traduz** a frase em critérios: datas, assuntos (grupos de termos com variações e procedimentos da triagem; "todos" ou "qualquer"), palavras a excluir, tipo, vídeo (id do catálogo ou trecho do título: "minha última quarta" = o vídeo mais recente da série com "Quarta" no título), autor, urgente/lead/conversa, situação da resposta, faixas das porcentagens e ordem. As contas de data saem prontas no calendário (`_shared/busca-regras.ts`, semana de segunda a domingo, fuso de Brasília). Os critérios vão na URL (`b=`), e quem acha é o banco: `buscar_comentarios()`, que é security definer, confere `vejo_cliente` uma vez e filtra `cliente_id`/`deleted_at` em tudo. Não usa SQL dinâmico: o termo vira regex de palavra inteira só com `[a-z0-9 ]` (`padrao_busca`), sem acento (`normalizar_busca`), olhando o texto e o resumo da IA. A paginação fica dentro da função (50 por página). Cada critério aparece numa etiqueta com × para o médico tirar (`src/lib/busca-youtube.ts`), e as palavras achadas ficam marcadas. Sem a IA, a tela mostra o motivo e oferece "Buscar só pelas palavras". Buscas recentes ficam só no navegador.
  **Busca direto no YouTube** (15/11/26: "a minha intenção é que ela busque comentários do YouTube"): depois de entender a frase, a barra chama `buscar_youtube`, que pergunta ao YouTube na hora (`commentThreads` com `searchTerms` por palavra, `videoId` por vídeo, e o período parando de paginar quando passa do início). O plano está em `planoNoYoutube`, com teste: com "todos os assuntos", só as palavras do menor grupo. Grava no DashMed o que ainda não estava, pelo mesmo `gravarLidos` da varredura (agora em `_shared/leitura.ts`, com o bloqueio da LGPD). A lista é a busca no banco, que junta tudo. Os que vieram ficam "aguardando triagem" até a próxima varredura. Tetos: 120 unidades de cota e 60 s por busca; 4 páginas por palavra sem período e 10 com período ou num vídeo inteiro. O que passou do teto é avisado na tela. Tipo, porcentagens, urgência e lead não existem no YouTube: só valem para o que já foi triado.
  **Responder na busca** (15/11/26: "responder e responder com IA ... mas não colocar a resposta automática ainda"): embaixo de cada comentário da busca e de "Comentários lidos" (`responder-comentario.tsx`) há Responder, Responder com IA, Ignorar (se está na fila), Treinamento da IA e Ver no YouTube. A IA só escreve quando o médico pede (ação `refazer`); o texto vai para a fila e volta para a tela. Se o comentário já tem texto, a tela mostra esse texto sem chamar a IA. `publicar` e `refazer` valem para qualquer estado ainda sem resposta (`ESTADOS_RESPONDIVEIS`), mesmo sem lead. Anonimizado (LGPD), "o YouTube não deixa" e "você já respondeu no YouTube" aparecem com o motivo. Para o robô não atropelar (regra 4): a triagem só põe "redigir" onde a resposta ainda é "nenhuma"; a redação da varredura só grava onde ainda é "redigir"; e o que foi respondido pela busca antes da triagem entra no histórico do lead.
  **Ordenar** (15/11/26): seletor "Ordenar por" na fila (`?ordem=`, na fila inteira) e na busca (`ordem` dos critérios). As opções são mais recentes, mais antigos, % consulta, % cirurgia e socioeconômica; na busca também chance de virar paciente e curtidas. Sem a porcentagem, o comentário vai para o fim.
  **Quem você responde vira lead** (0021, 15/11/26: "Sim, virar lead"). Sem lead, a resposta saía sem código YT e a secretária não sabia de onde a pessoa veio. `ligar_lead_ao_comentario()` é security definer e só o robô chama. Numa transação, com o comentário travado, ela acha ou cria o lead (`garantir_lead`), liga o comentário e põe no histórico o comentário e, se já publicado, a resposta (o lead vai para "respondido"). Chamar de novo não muda nada. Quem chama é a edge `youtube-responder`, em três momentos:
  - antes de a IA escrever, para o código entrar no texto;
  - na ação `lead`, pelo botão "Pôr o código no texto" do editor da busca;
  - depois de publicar. Se falhar aqui, a publicação continua valendo e a tela avisa.

  **Agradecimento de elogio não vira lead:** o CRM e o funil ficam com quem pode virar consulta. Regra 1: índices únicos parciais em `lead_eventos (comentario_id)`, um para `tipo='comentario'` e outro para `'resposta'`. Quem chega depois (a triagem e o médico ao mesmo tempo) é descartado e contado. Regra 5: a `vigiar()` (recriada na 0021, igual mais esta regra) liga ao lead o comentário publicado há mais de 10 min sem lead, menos o elogio, e registra `youtube_respondido_sem_lead`. A triagem não desliga o lead que o médico ligou: só grava `lead_id` quando acha um, e trata como lead o que já tem `lead_id`. Na aplicação da 0021, 1 comentário já respondido foi ligado ao lead da pessoa.
  **Barra verde e "Enviar para revisar"** (0021, 15/11/26: "um botãozinho ... enviar para respostas para revisar ... já cria uma resposta de [IA] pronta ... barrinha na lateral pintando de verde ... toda a resposta que eu revisar ... selecionar e mandar publicar tudo junto"). `yt_comentarios.revisada_em` marca a resposta pronta; a sessão pode mudar a coluna (grant). O que marca:
  - na busca, "Enviar para revisar": `refazer` com `marcar`, a IA escreve e a resposta vai para a fila já marcada; se já havia resposta na fila, só marca;
  - na fila, salvar o texto ajustado (o botão, ou sair do cartão depois de editar, que salva sozinho);
  - o botão "Marcar como revisada / Revisada", que alterna.

  A IA reescrever tira a marca (`gravarRedacao`), e ignorar também. A resposta com problema ("falhou") não é marcada: corrigir e salvar marca. A fila tem o filtro "Revisadas" (`f=revisada`) e "Selecionar as revisadas" para o lote (máximo 20). Na busca, o comentário mandado mostra a barra e "Abrir na fila" (`#c-<id>`).
  **Elogios** (15/11/26: "os comentários que são varridos e são elogios ... mensagem mais simples de agradecimento e já botar a barrinha verde"). Na triagem, o elogio dos últimos 30 dias (`ELOGIO_RECENTE_MS`; agradecer comentário antigo parece robô) vai para "redigir" se: não é continuação de conversa, não é urgente, ninguém respondeu e o YouTube deixa. A redação agradece em poucas frases, pela regra do prompt, e já marca como revisada. Os elogios lidos antes desta regra (113 dos últimos 30 dias, em 15/11/26) não foram para a fila.
  **Vídeo novo avisa quem perguntou** (0023, 30/12/26: "Pode construir"). Quando sai um vídeo, a IA procura nos comentários antigos quem já tinha feito aquela pergunta. O médico tira quem não faz sentido e manda preparar; o aviso cita o título do vídeo, **sem link**, e entra em "Respostas para revisar". Nada é publicado sem ele. Código em `_shared/avisos.ts`, tela na aba **Vídeos novos** (`avisos.tsx`).
  - *Procurar* (`avisos_procurar`, e o passo `avisos` da varredura, 3 vídeos por vez): vale para vídeos dos últimos 14 dias ainda não conferidos (`yt_videos.avisos_em` vazio); os mais antigos, só pelo botão. `perguntasParecidas` (`_shared/texto.ts`, sem IA) escolhe até 200 perguntas do último ano, e a IA confirma quem perguntou mesmo aquilo. Limite conhecido: a pré-seleção compara palavras, então quem perguntou com outras ("quanto tempo dura" para um vídeo sobre "trocar") pode ficar de fora. Vídeo sem pergunta clara no título (live "Tudo sobre…") volta vazio. O resultado, ou o motivo da falha, fica em `avisos_msg`/`avisos_falhou` e aparece na tela.
  - *Preparar* (`avisos_preparar`, até 18 por chamada; a tela repete): `preparar_avisos()` é security definer e só o robô chama. Pula, com o motivo ao lado do nome, quem já tem outra resposta na fila, foi respondido há menos de 7 dias, teve a resposta revisada ou ignorada pelo médico, ou pediu para apagar os dados.
  - **Quem já tinha resposta ganha uma linha própria** em `yt_comentarios` (`aviso_de` aponta para a original, `thread_id` = `aviso:<vídeo>:<pessoa>`), para a resposta antiga ficar como está. Quem não tinha usa a mesma linha. Toda contagem ou lista de comentários precisa de `aviso_de is null`, senão a pessoa aparece duas vezes. Ao publicar esse aviso, a conferência "já respondeu no YouTube" só olha o que veio depois de `lido_em`.
  - Regra 1: índice único `(cliente_id, video_id, pessoa_hash)` em `yt_avisos`, contando os tirados da lista: quem saiu não volta para o mesmo vídeo. Regra 5: `vigiar()` marca como "falhou" o aviso parado em "redigir" há mais de 15 min (`youtube_aviso_parado`).
  - O texto sem o título do vídeo vai para a fila como problema (`citaTitulo`). A IA recebe a data da pergunta e a de hoje: no primeiro teste ela falou de uma cirurgia de novembro como se ainda fosse acontecer.
- Migrações 0017 a 0021 e a 0023 foram combinadas com a sessão "DM - Pacientes"; a próxima dela (e a de qualquer sessão) é a primeira livre depois da 0023 — confira `supabase/migrations` e o banco antes.
- **Incidente da 0010:** o teste `rls_youtube.sql` pegou um usuário de fora lendo `resumo_youtube()`. `vejo_cliente()` devolvia NULL para conta logada sem linha ativa em `usuarios`, e `if not vejo_cliente(...)` não disparava. Nas políticas de RLS NULL já escondia a linha; nas funções security invoker (`importar_planilha`, a 0006) a RLS barrava a gravação; a brecha de verdade era em security definer: `importar_realizados` (0007) e `resumo_youtube` (0009). Correção na raiz: `coalesce(..., false)`. Toda função nova que confere acesso uma vez deve contar com isso.
- Testes: `deno run --allow-read supabase/tests/youtube.ts` (regras de texto, calendário, critérios, plano da busca no YouTube e avisos) e `supabase/tests/rls_youtube.sql` (143 checagens, transação desfeita; troque `:plataforma` pelo id de um usuário da plataforma).

Se o produto for lidar com **dados de saúde**, a LGPD trata isso como dado sensível. Desenhe isso desde já:
- acesso mínimo pela RLS;
- auditoria de quem viu e alterou;
- nada de dado de paciente em log ou em ferramenta de terceiros;
- backup e retenção combinados.

## 9. Referências rápidas

| | |
|---|---|
| Produção | https://dashmed-app.vercel.app |
| Repositório | https://github.com/davidgusmao1/DashMed |
| Supabase | projeto `yjwhhkzqmsouvnryiwde` (org DashMed) |
| Vercel | time `davids-projects-a75e8135`, projeto `dashmed-app` |
| Primeiro cliente | David Gusmão (`9b765265-4625-43b0-8257-b2fd1de178ef`) |
| Usuários iniciais | jorge@motorleads.co, davidgusmao@gmail.com (plataforma + admin) |
