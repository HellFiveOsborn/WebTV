# Backend WebTV - proxy do catalogo

Tres fontes de catalogo no mesmo backend:

- **v1:** consome a API JSON `https://api.reidoscanais.im/` (mesmo schema do catalogo, com CORS liberado).
- **v2:** consome a API JSON `https://embedprime.lat/` (`/api/canais` + `/api/jogos`) e devolve o mesmo schema em `/v2` (jogos como categoria `Jogos`).
- **v3:** consome a lista IPTV de um painel Xtream (`player_api.php`) em `/v3` (`href` = stream HLS direto).

- **Producao:** Netlify Functions em `netlify/functions/channels.mjs` (v1),
  `netlify/functions/channels-v2.mjs` (v2) e
  `netlify/functions/channels-v3.mjs` (v3)
  -> <https://webtv-api.netlify.app/channels>,
  <https://webtv-api.netlify.app/v2/channels> e
  <https://webtv-api.netlify.app/v3/channels>
- **Dev / container:** `backend/server.mjs` (Node puro, porta 8080)

Os dois runtimes usam a **mesma logica** de rota/cache/CORS em
`backend/reidoscanaisApi.mjs` (v1), `backend/embedprimeApi.mjs` (v2) e
`backend/hypetvApi.mjs` (v3); `backend/catalogApi.mjs` fica com a
infraestrutura compartilhada (cache/CORS/UA) e o parser legado do
embedcanais (ainda usado pelo snapshot do frontend).

## Por que existe

`embedcanais.online` **nao envia headers CORS**. Testado em browser real, um
`fetch` direto do site e bloqueado pela Same-Origin Policy:

```
Access to fetch at 'https://embedcanais.online/' from origin '...'
has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header
```

O frontend v2 e estatico (GitHub Pages, sem Node no runtime), entao nao ha proxy
proprio em producao. Este servico roda em Node **no servidor** (sem restricao
de CORS na saida) e resolve o problema de vez.

## API

| Rota | Descricao |
|---|---|
| `GET /channels` | Catalogo v1 (api.reidoscanais.im) em JSON |
| `GET /channels?fresh=1` | Ignora o cache e re-busca a API |
| `GET /health` | Status do v1 (canais em cache, idade do cache) |
| `GET /v2` | Catalogo v2 completo em JSON (atalho) |
| `GET /v2/channels` | Catalogo v2 (embedprime.lat) em JSON |
| `GET /v2/channels?fresh=1` | Ignora o cache e re-busca a API |
| `GET /v2/health` | Status do v2 |
| `GET /v3` | Catalogo v3 completo em JSON (atalho) |
| `GET /v3/channels` | Catalogo v3 (lista IPTV: `href` = stream HLS) em JSON |
| `GET /v3/channels?fresh=1` | Ignora o cache e re-busca a lista |
| `GET /v3/health` | Status do v3 |
| `OPTIONS *` | Preflight -> 204 + headers CORS |

### Resposta de `/channels`

```json
{
  "generatedAt": "2026-11-03T20:10:00.000Z",
  "source": "https://api.reidoscanais.im/",
  "cached": false,
  "count": 112,
  "categories": ["Canais Abertos", "Variedades", "..."],
  "categoryOrder": ["..."],
  "categoryLabels": {},
  "channels": [
    {
      "id": 1,
      "slug": "adultswim",
      "name": "Adult Swim",
      "category": "Entretenimento",
      "href": "https://rdcanais.cc/adultswim",
      "image": "https://logocanais.pics/imagens/adultswim.png",
      "iframe": "<iframe src=\"...\" ...></iframe>"
    }
  ]
}
```

## Catalogo v2 (`/v2`)

Fonte: API JSON publica do EmbedPrime - <https://embedprime.lat/api/canais>
(canais) e <https://embedprime.lat/api/jogos> (jogos de futebol). Substituiu
a raspagem de HTML do `embedcanais.online`. O schema e **identico** ao dos
outros catalogos, entao o app so troca a base:

```
https://webtv-api.netlify.app       -> catalogo v1 (api.reidoscanais.im)
https://webtv-api.netlify.app/v2    -> catalogo v2 (embedprime.lat)
```

O app acrescenta `/channels` a base (`lib/apiUrl.ts`), logo o endpoint efetivo
do v2 e `/v2/channels`.

Mapeamento de `/api/canais` -> contrato:

| Contrato | Origem |
|---|---|
| `id` | sequencial 1..N (ordem da API; o ranking usa a ordem) |
| `slug` | `slug` (ex.: `bandsports`) |
| `name` | `nome` |
| `category` | `categoria` |
| `href` | `player` (`https://embedprime.lat/e/?canal=...`) |
| `image` | `logo` |
| `iframe` | tag `<iframe>` montada a partir do `href` |

Canais sem `nome`, `slug` ou `player` sao descartados, assim como slugs
repetidos (o primeiro ganha). As categorias seguem a ordem de aparicao na
lista de canais.

**Jogos como categoria.** Cada item de `/api/jogos` entra no catalogo como
um item da categoria `Jogos`, anexada por ultimo:

| Contrato | Origem (jogo) |
|---|---|
| `slug` | `game_slug` |
| `name` | `<time1> x <time2>` |
| `category` | `Jogos` (fixo) |
| `href` | `player` (`https://embedprime.lat/e/?e=<game_slug>`) |
| `image` | `capa1` (escudo do primeiro time) |

A lista de jogos e dinamica (agenda do dia): se `/api/jogos` falhar ou vier
vazia, o catalogo sai so com canais e sem a categoria `Jogos`.

## Catalogo v3 (`/v3`)

Fonte: a lista IPTV do painel (`player_api.php`). E o primeiro catalogo de
**stream direto**: o `href` de cada canal e a URL HLS do stream
(`.../live/<usuario>/<senha>/<stream_id>.m3u8`), nao uma pagina de embed.
Serve para player proprio (Hls.js no WebView, VLC, ExoPlayer) em vez de iframe.

O schema da resposta e **identico** ao do v1/v2 - o app so troca a base da API
(`https://webtv-api.netlify.app/v3`; o `/channels` e acrescentado, ver
`lib/apiUrl.ts`).

```
https://webtv-api.netlify.app/v3/channels
```

Mapeamento da lista -> contrato:

| Contrato | Origem |
|---|---|
| `id` | sequencial 1..N (ordem da lista; o ranking usa a ordem) |
| `slug` | `stream_id` (ex.: `784562`) |
| `name` | `name` |
| `category` | `category_name`, limpo dos enfeites (emoji, `⭐`, espacos) |
| `href` | URL HLS do canal (`.../live/<user>/<pass>/<id>.m3u8`) |
| `image` | `stream_icon` (logo do canal) |
| `iframe` | tag `<iframe>` montada a partir do `href` (compatibilidade) |

Canais sem `stream_id` e IDs repetidos sao descartados. A ordem das categorias
segue `get_live_categories` (mesma regra dos outros catalogos).

Notas do v3:

- **Sem EPG.** `get_short_epg` existe no painel, mas a grade de programacao
  nao entra no contrato: o v3 e catalogo (canais, logos e stream).
- **Categoria adulta fora.** A lista traz "ADULTOS +18"; ela sai por padrao
  (por nome e pelo ID `86` do painel). `HYPETV_EXCLUDE_CATEGORIES` aceita IDs
  extras (separados por virgula); string vazia desliga so a exclusao por ID.
- **Credencial configuravel.** A linha de acesso vem em `HYPETV_API_URL`
  (default: a linha publica do painel). Trocar painel, usuario ou senha nao
  exige mudanca de codigo.
- **Verificacao humana (Turnstile) — `HYPETV_COOKIE`.** O painel passou a
  exigir Cloudflare Turnstile (`api/humano`) nas rotas `/api/x/k/`: sem a
  sessao verificada, o `player_api.php` responde 403
  `{"error":"Confirme que você é uma pessoa para continuar","humano":true}`
  para clientes de servidor (Node/NetlifyFunction), enquanto o navegador
  resolve o widget e grava o cookie pela origem. O backend nao resolve o
  desafio: o operador cola, em `HYPETV_COOKIE`, o header `Cookie:` completo
  da **propria sessao verificada** (DevTools da pagina do painel apos passar
  pela verificacao, aba Network/Application) e o servico o envia ao painel.
  Sem a variavel, `/v3/channels` devolve 502 nomeando a causa; com cache
  stale, devolve o catalogo antigo com `warning`. O cookie pode expirar ou
  ser vinculado ao IP de origem — se o painel rotacionar a verificacao,
  basta renovar a variavel na Netlify (sem rebuild de codigo). O playback ao
  vivo tambem tem um gate separado no painel ("apoio via LivePix") para os
  streams `live/`, fora do alcance do catalogo.
- **Tamanho.** A lista tem ~1900 canais -> resposta de ~680 KB. O cache de
  10 min evita rebuscar a cada abertura do app.

## Comportamento

- **Cache em memoria** de 10 min (`CACHE_TTL_MS`). O catalogo muda pouco; isso
  evita martelar o site de origem.
- **Cache stale como fallback**: se a re-busca falhar mas existe cache, devolve
  o cache com `"stale": true` e um `warning`, em vez de erro.
- **Sem cache e com upstream fora do ar** -> 502 em JSON.

## Variaveis de ambiente

| Variavel | Padrao | Descricao |
|---|---|---|
| `PORT` | `8080` | Porta HTTP |
| `EMBEDPRIME_BASE_URL` | `https://embedprime.lat` | Base da API do catalogo v2 (`/api/canais`, `/api/jogos`) |
| `CACHE_TTL_MS` | `600000` | TTL do cache (10 min) |
| `UPSTREAM_TIMEOUT_MS` | `15000` | Timeout da consulta ao site |
| `HYPETV_API_URL` | linha publica do painel | URL do `player_api.php` (com usuario/senha na query) |
| `HYPETV_EXCLUDE_CATEGORIES` | `86` | IDs de categoria fora do catalogo v3 |
| `HYPETV_COOKIE` | *(vazio)* | Header `Cookie:` da sessao verificada no painel (ver nota Turnstile abaixo) |

O catalogo v1 usa URLs fixas (`https://api.reidoscanais.im/channels` e
`/channels/categories`); nao ha variavel de ambiente para a fonte v1.

## Rodar local

```powershell
# Node puro
Set-Location ./backend; node server.mjs

# Docker
docker build -f backend/Dockerfile -t webtv-backend .
docker run -p 8080:8080 webtv-backend
```

## Testes

```powershell
Set-Location ./backend
node --test tests/server.test.mjs
node --test tests/reidoscanais.test.mjs
node --test tests/embedprime.test.mjs
node --test tests/hypetv.test.mjs
```

O v1 cobre `/health`, `/channels` com CORS, preflight `OPTIONS`, 404 e 502 com
upstream invalido. O v2 cobre o mapeamento de `/api/canais` e `/api/jogos`
(categoria `Jogos`), cache (fresh/force/stale), roteamento de `/v2/*` e uma
integracao real (marcada como skip se a API estiver fora do ar).

## Deploy no Netlify (producao)

> **Status: no ar.** Projeto `webtv-api`, time `hellfiveosborn`.
> URL publica: `https://webtv-api.netlify.app`. Mapeamento atual:
> - v1 (`/channels`, `/health`): fonte `api.reidoscanais.im` (API JSON).
> - v2 (`/v2/channels`, `/v2/health`): fonte `embedprime.lat` (API JSON; jogos como categoria `Jogos`).
> - v3 (`/v3/channels`, `/v3/health`): fonte painel Xtream via `HYPETV_API_URL` (API JSON → stream HLS).

As Functions sao `netlify/functions/channels.mjs` (v1),
`netlify/functions/channels-v2.mjs` (v2) e `netlify/functions/channels-v3.mjs` (v3); o `netlify.toml` na raiz mapeia
`/channels`, `/channels/*`, `/health`, `/v2`, `/v2/*`, `/v3` e `/v3/*`. Toda a logica vem de
`backend/reidoscanaisApi.mjs` (v1), `backend/embedprimeApi.mjs` (v2) e `backend/hypetvApi.mjs` (v3) (os mesmos modulos do
servidor Node), empacotada pelo esbuild do Netlify.

```powershell
# deploy manual (CLI ja autenticada)
netlify deploy --prod --dir "netlify\static" --functions "netlify\functions"

# validar
Invoke-WebRequest https://webtv-api.netlify.app/health
Invoke-WebRequest https://webtv-api.netlify.app/channels
Invoke-WebRequest https://webtv-api.netlify.app/v2/health
Invoke-WebRequest https://webtv-api.netlify.app/v2/channels
```

## Deploy na Suga (legado)

> **Substituido pelo Netlify.** A URL antiga
> `https://eje2jjyhdwfy-production-whwjs283.us-central1.suga.run` responde 404
> porque o ambiente perdeu a allocation publica. O container abaixo continua
> valido como alternativa, mas nao e mais o caminho de producao.

### Por que Deno Function (e nao container)

O plano **hobby** (gratis) tem duas travas para build from source:
- **GitHub App**: precisa ser instalado pelo usuario na UI (o MCP nao pode
  iniciar esse fluxo).
- **Imagem de registry**: exige plano pago.

A Suga aceita **Deno Functions com codigo inline**, o que dispensa as duas.
O codigo e gerado por `scripts/build-suga-function.mjs`, que embute
`shared/parseEmbedcanais.mjs` - assim existe **uma unica implementacao** do
parser (frontend, backend container, function e script de build).

O container em `backend/` (com Dockerfile) continua valido e e a opcao
preferida se voce subir de plano (ou instalar o GitHub App): tem hot-rebuild via
push, enquanto o codigo inline da function precisa ser reenviado a cada
mudanca.

### Pelo dashboard (caminho geral)

1. **Install the Suga GitHub App** (dashboard -> Connect GitHub). Obrigatorio
   para build from source - o agente nao pode iniciar esse fluxo sozinho.
2. **New project -> Connect GitHub** -> repositorio `HellFiveOsborn/WebTV`.
   - Branch: `main`
   - Build method: `Dockerfile`
   - Dockerfile path: `backend/Dockerfile`
   - Root directory: `/` (raiz do repo - o parser compartilhado esta em `shared/`)
3. **Config -> Public Networking -> Generated URL -> Add**, target port `8080`.
4. **Apply** (canto superior direito). O agente **nao pode** aplicar - voce revisa
   o diff e clica.

### Pelo agente (MCP)

Depois de autenticar o MCP do Suga, o prompt equivalente e:

```markdown
Deploy o backend WebTV na Suga usando o MCP do Suga.
Repo: HellFiveOsborn/WebTV  Branch: main
Porta do servidor: 8080

Use a organizacao existente, crie um projeto novo "webtv-backend".
Adicione um container "backend" com Dockerfile em backend/Dockerfile,
contexto de build na raiz do repo, porta 8080, e um endpoint HTTPS publico
na mesma porta.
```

O agente devolve um **deeplink** para o ambiente. Voce abre, revisa o diff e
clica em **Apply**.

> O MCP **nao tem tool de deploy** - por design, o agente nunca aplica. Ele
> prepara o draft e devolve o deeplink.

### Variar o codigo da function

```powershell
# 1. edite shared/parseEmbedcanais.mjs
# 2. regenere o codigo da function
node scripts/build-suga-function.mjs
# 3. valide localmente (stub de Deno, sem precisar do runtime)
node scripts/test-suga-function.mjs
# 4. reenvie ao draft (replace_draft com type: "function")
```

### Limites do plano (hobby) — atendidos

- 0.1 CPU / 128 MiB por servico. Consumo medido: **~0.02 vCPU, ~12 MiB**.
- Ratio de memoria:CPU de 1 GiB a 6.5 GiB por core. Com 0.1 CPU, a memoria
  valida e entre 102 MiB e 665 MiB → 128 MiB esta correto.
- 1 projeto, 1 ambiente, 1 replica.
- Bandwidth de saida: 5 Mbit/s. O catalogo tem ~74 KB - irrelevante.
- Log retention: 1 dia.

## Notas

- O parser vive em `shared/parseEmbedcanais.mjs` (fonte unica de verdade,
  usada pelo frontend, pelo backend e pelo script de build do snapshot).
- A logica de rota vive em `backend/catalogApi.mjs` (fonte unica entre o
  servidor Node e a Netlify Function).
- O backend nao usa `eval()` nem `new Function()` - restricao do validador de
  scripts de injecao do WebTV.
- `Access-Control-Allow-Origin: *` e seguro aqui: o servico so devolve dados
  publicos de canais, sem credencial nem estado de sessao.
