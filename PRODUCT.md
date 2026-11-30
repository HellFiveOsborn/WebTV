# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Pessoas que assistem a canais ao vivo pelo WebTV, principalmente em Android TV com navegação por controle remoto/D-pad. A interface web também funciona em desktop.

## Product Purpose

Reunir um catálogo de canais ao vivo em uma interface de streaming navegável por D-pad, com busca, ranking de uso e abertura dos players pelo app Android. O mosaico esportivo permite consultar rapidamente as partidas de futebol masculino do dia e suas transmissões.

## Operating Context

O frontend React roda no navegador e em uma WebView Android/Kotlin. A comunicação com o app nativo usa a Events API. Busca, configurações e mosaico funcionam como camadas que isolam o foco e a rolagem do catálogo ao fundo.

## Capabilities and Constraints

- Catálogo de canais, busca, categorias, ranking e prévia silenciosa ao focar cards.
- Navegação completa por D-pad e compatibilidade com mouse/teclado.
- Mosaico somente de consulta: não abre canais nem outra tela ao acionar uma partida.
- O mosaico começa na data local atual e permite consultar os próximos sete dias, inclui jogos encerrados e futuros de cada dia, exclui futebol feminino e nunca apresenta datas anteriores.
- Escudos, horários, competições e transmissões do mosaico vêm da API pública do Calendário de Esportes Sky.

## Brand Commitments

Nome WebTV e verde do logotipo (`#00A57C`) como cor principal. O vermelho fica reservado a erros.

## Evidence on Hand

- `kotlin-app/logotipo-1024x1024.png`: logotipo e referência da cor da marca.
- `sky-calendario-de-esportes-api.md`: endpoint, headers e schema da API de eventos esportivos.
- `frontend-v2/src/styles.css`: tokens e temas claro/escuro existentes.

## Product Principles

- O controle remoto deve alcançar toda função sem vazar foco para o fundo.
- Informação ao vivo deve ser legível à distância e honesta sobre carregamento, falhas e ausência de conteúdo.
- Novas funções devem preservar o catálogo e a identidade visual existentes.

## Accessibility & Inclusion

Navegação por D-pad, foco visível, contraste adequado, suporte a redução de movimento e estados semânticos para dialogs, carregamento e erros.
