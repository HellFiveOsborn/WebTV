# API do Calendário de Esportes — Sky.com.br

> Extração de API a partir da página pública:
> `https://www.sky.com.br/calendario-de-esportes`
>
> A página é um app **Next.js** que carrega toda a programação via um único endpoint REST.
> Documento gerado por análise de rede + inspeção do bundle JS.

---

## 1. Endpoint

```
GET https://api.skybr.digital/Mosaic/v1/events
```

Existem também endpoints relacionados (definidos no config `U.EP` do bundle):

| Constante | URL |
|---|---|
| `EPMosaicoSports` | `https://api.skybr.digital/Mosaic/v1/events` |
| `EPMosaicoSearch` | `https://api.skybr.digital/Mosaic/v1/search` |

---

## 2. Query parameters

| Parâmetro | Tipo | Exemplo | Obrigatório | Função |
|---|---|---|---|---|
| `start` | ISO date | `2026-11-22` | sim | Início da janela de datas (faixa do calendário) |
| `end` | ISO date | `2026-12-09` | sim | Fim da janela de datas |
| `date` | ISO date | `2026-11-29` | sim | Data ativa — filtra os **eventos** retornados para esse dia |
| `type` | string | — | não | Filtro de tipo (adicionado opcionalmente) |
| `name` | string | — | não | Filtro por nome (adicionado opcionalmente) |

**Comportamento observado:**
- `start`/`end` definem a faixa de datas exibida no array `dates[]` (a "faixa" do calendário).
- `date` filtra **quais eventos** aparecem no payload de `competitions`.
  - Ex.: com `date=2026-11-29` → 6 eventos no Brasileirão; com `date=2026-11-28` → 1 evento (Botafogo x Bahia, 21h).

---

## 3. Headers de autenticação

A chave é **client-side** (exposta no navegador). O endpoint é **CORS-open** (`access-control-allow-origin: *`).

| Header | Valor | Observação |
|---|---|---|
| `x-api-key` | `B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX` | Chave específica da API Mosaico Sports |
| `x-consumer-system` | `SiteSKY` | |
| `x-user-id` | `SiteSKY` | |
| `origin` | `https://www.sky.com.br` | |
| `referer` | `https://www.sky.com.br/` | |
| `accept` | `application/json, text/plain, */*` | |

> ⚠️ **Uso responsável:** a chave é pública (servida em JS para qualquer visitante). Pode ser reutilizada para testes/prototipagem pessoais. Não use para escala/comercial sem autorização da Sky.

---

## 4. Request de exemplo

```bash
curl -s "https://api.skybr.digital/Mosaic/v1/events?start=2026-11-22&end=2026-12-09&date=2026-11-29" \
  -H "x-api-key: B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX" \
  -H "x-consumer-system: SiteSKY" \
  -H "x-user-id: SiteSKY" \
  -H "origin: https://www.sky.com.br" \
  -H "referer: https://www.sky.com.br/"
```

---

## 5. Resposta — schema

```json
{
  "dates": ["2026-11-22", "2026-11-23", ... "2026-12-07"],
  "eventTypes": {
    "national": ["Brasileirão - Série A", "Brasileirão - Série B", "Paulistão Feminino"],
    "international": ["Inglês", "Italiano", "Champions League", "Copa Libertadores", "Saudita", "Alemão", "Amistosos Inter. Feminino"],
    "sports": ["Fórmula 1", "Futebol Americano", "Tênis", "Basquete"]
  },
  "competitions": {
    "national": [ { "id": 21, "eventType": "Brasileirão - Série A", "description": "...", "events": [ ... ] }, ... ],
    "international": [ ... ],
    "sports": [ { "id": 341, "eventType": "Fórmula 1", "image": "...", "events": [ ... ] }, ... ]
  }
}
```

### Competição

| Campo | Tipo | Descrição |
|---|---|---|
| `id` | number | ID da competição |
| `eventType` | string | Nome do torneio (ex.: "Brasileirão - Série A") |
| `description` | string | Descrição (geralmente "No description") |
| `image` | string (opcional) | Imagem — presente só em `sports` |
| `events` | array | Lista de eventos |

### Evento

```json
{
  "id": 16480,
  "teams": {
    "away": { "id": 74, "name": "Flamengo", "image": "https://skycms.s3.amazonaws.com/images/0/Flamengo.png", "description": "..." },
    "home": { "id": 42, "name": "Coritiba", "image": "https://skycms.s3.amazonaws.com/images/5495100/Coritiba_logo.png", "description": "..." }
  },
  "channels": [
    { "id": 9, "name": "Premiere", "hd": { "number": 633 }, "sd": { "number": 233 }, "image": "...", "description": "Canal 633" },
    { "id": 381, "name": "Globo", "hd": { "number": 400 }, "sd": { "number": 400 }, "image": "...", "description": "Consulte o Guia de Programação" }
  ],
  "datetime": "2026-11-29T16:00:00"
}
```

| Campo | Tipo | Descrição |
|---|---|---|
| `id` | number | ID do evento |
| `teams.home` / `teams.away` | object | `{ id, name, image, description }` |
| `channels` | array | `{ id, name, hd:{number}, sd:{number}, image, description }` |
| `datetime` | ISO datetime | Data/hora do jogo (formato `YYYY-MM-DDTHH:MM:SS`, sem timezone) |

---

## 6. Como a API key é gerada

**A chave NÃO é gerada em runtime.** Ela é um **literal fixo (constante) embutido no bundle JS compilado** pelo Next.js.

### 6.1 O código que monta o header

No chunk `183-ee21f2df4447ec78.js`:

```js
var tm = function () {
  return {
    "x-api-key": "B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX",
    "x-consumer-system": "SiteSKY",
    "x-user-id": "SiteSKY"
  };
};
```

### 6.2 O ponto de uso

```js
function tg() {
  var a = new URLSearchParams({ start: t, end: n, date: r });
  if (o) a.append("type", o);
  if (i) a.append("name", i);
  return Z.Z("GET",
    "https://api.skybr.digital/Mosaic/v1/events?" + a.toString(),
    null,
    tm());
}
```

### 6.3 Origem do valor (build-time)

As chaves provem de **variáveis de ambiente injetadas no build** (Next.js / react-app-env), inlined como string no JS público. Evidências no bundle:

- Outro trecho usa `oO.env.REACT_APP_CONSUMER_KEY || "Site"` (variável de ambiente explícita).
- As chaves aparecem como strings puras no JS (típico de `NEXT_PUBLIC_*` / `REACT_APP_*` inlined at build).

Ou seja: o valor é definido **fora do código** (variável de ambiente no build) e **congelado** no bundle. Não há lógica de geração no cliente.

### 6.4 Duas chaves distintas

| Chave | Origem no código | Escopo |
|---|---|---|
| `B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX` | factory `tm()` | **Somente** endpoints Mosaico Sports (`/Mosaic/v1/events`, `/Mosaic/v1/search`) |
| `jVXvhTOQdcPV6xPZSzdFg8z61t1LTqfc` | factory `Q()` + inline (19 ocorrências) | Produtos, blog, pagamento, auth etc. — é a `EPReactApiKey` geral |

> A chave investigada (`B6Gqsp...`) é **exclusiva** da API de eventos esportais.

---

## 7. Implicação de segurança

- **Chave pública:** servida em JS para qualquer visitante.
- **CORS-open:** `access-control-allow-origin: *`.
- **Consequência:** qualquer pessoa pode chamar a API diretamente com a chave. Para conteúdo público/leitura, a chave atua mais como "identificador" do que segredo. Se o objetivo for proteger dados sensíveis, o modelo está vulnerável por design.

---

## 8. Artefatos

| Arquivo | Conteúdo |
|---|---|
| `E:\Dev Workspace\sky_events_response.network-response` | Corpo JSON bruto da resposta (15 datas, 6 eventos no Brasileirão de 29/11/2026) |
| `E:\Dev Workspace\WebTV\sky-calendario-de-esportes-api.md` | Este documento |

---

## 9. Resumo rápido

```
GET https://api.skybr.digital/Mosaic/v1/events
    ?start=<ISO date>     # início da janela
    &end=<ISO date>       # fim da janela
    &date=<ISO date>      # data ativa (filtra os eventos)
Headers:
    x-api-key: B6Gqsp9CuvIvVovDfi6OBXq64wKh9RdX
    x-consumer-system: SiteSKY
    x-user-id: SiteSKY
```
