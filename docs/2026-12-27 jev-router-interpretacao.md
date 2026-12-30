## O que o mapa mostra

O jev-router é um proxy local que escolhe, a cada turno novo, o modelo Claude (haiku, sonnet ou opus) que o Claude Code ou o Codex vai usar. A escolha passa por uma consulta ao Jev, serviço da TypeSafe. O mapa diz que a decisão de roteamento (`Decisão por turno`) e a máscara de dado pessoal estão no meio da cadeia, ainda pouco maduras, e que o desenvolvedor depende de dois itens de mercado: o Claude Code e o Codex (quase commodity) e o Jev (produto de terceiro).

Resposta curta à pergunta de estratégia: o projeto vale como ferramenta própria de economia de custo, mas a parte que dá valor (a política e a medição) ainda é gênese. O maior risco não é técnico de desenho; é depender de um serviço externo que recebe o texto do prompt.

Âncora: o Desenvolvedor (quem usa o Claude Code ou o Codex e precisa de custo menor sem perder qualidade).

Faixas do mapa:
- Consumir (commodity): Node.js, Modelos Claude por camada, Login do CLI assinatura.
- Comprar ou usar produto: Claude Code e Codex, SDK TypeSafe, Jev da TypeSafe, Versão fixa do Jev.
- Construir (gênese e custom): Proxy de roteamento, Decisão por turno, Máscara de dado pessoal, Log de avaliação e replay, Registro de chamadas ao Jev, Linha de status e jev-explain, Testes automatizados.

| Estágio | Componentes |
|---|---|
| Gênese | Log de avaliação e replay (0.30) |
| Custom | Decisão por turno (0.35), Proxy de roteamento (0.45), Máscara de dado pessoal (0.40), Registro de chamadas ao Jev (0.55), Testes automatizados (0.65) |
| Produto | Jev da TypeSafe (0.60), SDK TypeSafe (0.60), Versão fixa do Jev (0.62), Linha de status e jev-explain (0.55) |
| Commodity | Claude Code e Codex (0.80), Login do CLI assinatura (0.85), Modelos Claude por camada (0.90), Node.js (0.92) |

Fonte das posições: são julgamento, com base nos arquivos citados na seção "Evidência e julgamento".

## Riscos e pontos de atenção

1. Privacidade do prompt. O texto do prompt vai ao serviço da TypeSafe em cada turno novo. O README (linha 284) diz: "The user's prompt text is sent to TypeSafe for the routing decision." A SRS (2.5, linha 384) trata isso como tratamento de dado pessoal pela LGPD se houver dado pessoal no texto. O componente `Máscara de dado pessoal` reduz o risco, mas o código que chama a máscara está em `src/router.mjs` linha 43, e as regras dela (`src/mask.mjs`) não foram lidas nesta análise. Consequência: vazamento de dado pessoal de terceiros a um fornecedor. Evidência: README linha 284; SRS linha 384; `src/router.mjs` linha 43.

2. Dependência do Jev. O roteamento falha para o modelo atual se o Jev falhar (`src/router.mjs` linhas 65 a 68; README linha 202, "Routing is fail-open"). O risco é de economia, não de bloqueio: sem Jev, o custo volta ao padrão. Mas a versão do Jev está fixa em `jev-1.16.0` (`src/config.mjs` linha 56). Se a TypeSafe retirar essa versão, a consulta falha e o projeto deixa de economizar sem aviso. O mapa coloca o Jev em Produto (0.60): fornecedor de terceiro, sem controle nosso.

3. Limiares sem medida recente. Os limiares de confiança (0.3, `src/config.mjs` linha 60) e de contexto (20.000 e 98.000 tokens, linhas 68 e 70) são calibrados com medidas antigas, citadas em `src/config.mjs` e na SRS 2.6 (linhas 403 a 406). Não houve medida nova nesta análise. Consequência: a política pode trocar de modelo no momento errado.

4. Preço do replay desatualizado. Os preços padrão do replay foram lidos em 2026-12-09 (SRS linha 407). Qualquer estimativa de custo do `jev-router replay` usa esses números até serem conferidos de novo.

5. Dado no disco. O `/jev-explain` guarda até 20 trocas com o texto do prompt em arquivo temporário, por 7 dias (README linhas 115 a 134). O teste de permissão de arquivo (RNF-10, SRS linha 708) é pulado no Windows, que é a plataforma de uso deste projeto. Consequência: o arquivo temporário pode ficar legível a outros usuários da máquina.

6. Teste só em Windows com versões específicas. O README (linha 288) diz que o projeto foi testado no Windows com Claude Code v2.1.101 e Codex v0.154.0. Formatos de pedido do Claude Code e do Codex não são contrato público (README linha 286). Uma atualização do cliente pode quebrar o proxy sem aviso.

7. Versão do SRS inconsistente. A SRS tem cabeçalho versão 1.3.0 (linha 3), mas a tabela de identificação diz "Versão do documento 1.1.0" (linha 30). O histórico (linhas 49 a 52) é o único lugar com 1.2.0 e 1.3.0. Corrigir antes de qualquer entrega formal.

8. Mudanças não commitadas. A análise parte do pedido de que a versão fixa do Jev (`jev-1.16.0`), o cancelamento de cliente (commit 88e922c) e o isolamento do log no teste (commit 70aa833) estão na árvore de trabalho. Não verificado: o histórico do git não foi lido, por estar fora da lista de arquivos desta tarefa.

## Movimentos esperados

1. Decisão por turno: de 0.35 para 0.55 (previsão, julgamento). Movimento de gênese para custom: a política já tem regras de camada, teste e replay; a tendência é ficar mais padronizada. Previsão só com a medida do replay sobre o log.

2. Máscara de dado pessoal: de 0.40 para 0.60 (previsão, julgamento). Movimento de risco: a LGPD e a exigência de proteção do prompt tendem a exigir regras mais completas e testadas. Por isso a máscara sobe em visibilidade e maturidade.

3. Log de avaliação e replay: de 0.30 para 0.55 (previsão, julgamento). Só sobe se o usuário ligar `JEV_EVAL_LOG=1` por alguns dias e usar o replay. Hoje a função é opt-in e desligada por padrão (README linha 217).

4. O que não dá para prever: se a TypeSafe mantém a versão `jev-1.16.0`, se o preço do Jev muda e se o Claude Code muda o formato do pedido. Esses três pontos dependem de terceiros e não têm dado de tendência neste material.

## O que fazer

1. Decide quem: o próprio usuário, como dono do projeto. Ação: antes de usar o roteamento com código de cliente ou dado pessoal, decidir se o texto do prompt pode ir à TypeSafe. Alternativa: manter `JEV_API_KEY` fora de sessões com dado pessoal e tratar o roteamento como opt-in.

2. Ação: rodar `npm test` e anotar a saída antes de commit, para confirmar a contagem de testes que a SRS 1.3.0 afirma (157). Responsável: o usuário. Não executado nesta análise.

3. Ação: revisar `src/mask.mjs` e os testes de máscara, e registrar o que a máscara cobre e o que não cobre (inclusive nomes de pessoas). Responsável: o usuário. Dependência: leitura do código fora desta análise.

4. Ação: corrigir a versão na tabela de identificação da SRS (linha 30) para 1.3.0 antes de marcar qualquer requisito como aprovado. Responsável: o usuário.

5. Ação: conferir preços do replay com a fonte oficial antes de usar o custo estimado para decidir política. Responsável: o usuário. Fonte primária: a página de preços da Anthropic citada na SRS, não lida aqui.

6. Ação: manter `JEV_MODEL` fixo e acompanhar aviso de descontinuação da TypeSafe, sem trocar a versão sem medir de novo os limiares. Responsável: o usuário.

7. Alternativa "sair" ou "esperar": se a privacidade do prompt não puder ser garantida, a alternativa é desligar o roteamento e usar o modelo escolhido pelo usuário (fail-open já existe, mas ele não impede o envio). Decisão do usuário.

## Evidência e julgamento

| Afirmação | Tipo | Onde conferir |
|---|---|---|
| O prompt vai à TypeSafe a cada turno novo | Evidência | README linha 284; `src/router.mjs` linha 43 (maskPersonal antes do envio) |
| Falha do Jev mantém o modelo atual | Evidência | `src/router.mjs` linhas 65 a 68; README linha 202 |
| Versão fixa do Jev é `jev-1.16.0` | Evidência | `src/config.mjs` linha 56; `src/router.mjs` linha 22 |
| Limiares de confiança e de contexto | Evidência | `src/config.mjs` linhas 60, 68, 70 |
| Timeout de 1.500 ms e prazo de 3.000 ms | Evidência | `src/config.mjs` linhas 78 a 79 |
| Log de avaliação e escalada são opt-in | Evidência | README linhas 217 e 221; SRS linha 2.5, "Funções novas" |
| Arquivos de status com prompt, 7 dias de retenção | Evidência | README linhas 115 a 134 |
| Teste de permissão pulado no Windows | Evidência | SRS linha 708 |
| Preços do replay lidos em 2026-12-09 | Evidência | SRS linha 407 |
| Versão 1.1.0 na tabela de identificação da SRS | Evidência | SRS linha 30 e linha 3 |
| Testado só em Windows, Claude Code v2.1.101 | Evidência | README linha 288 |
| Cancelamento do cliente no proxy evita derrubar o proxy | Evidência | `src/proxy.mjs` linhas 510 a 515 |
| Id do modelo sem prefixo `claude/` na Anthropic | Evidência | `src/proxy.mjs` linhas 253 a 256 |
| Posição de cada componente no eixo (visibilidade e maturidade) | Julgamento | arquivo `.owm`, seção de componentes |
| Movimentos previstos (0.35 para 0.55 etc.) | Julgamento | sem medida; depende de uso do log |
| Peso do Jev como produto de terceiro | Julgamento | README e SRS; sem contrato lido |
| Contagem de 157 testes e commits 88e922c e 70aa833 | Não verificado | git e `npm test` não rodados nesta análise (fora da lista de leitura) |

## Limites deste mapa

- Não verificado: o código de `src/mask.mjs`, `src/policy.mjs`, `src/evallog.mjs`, `src/replay.mjs` e o histórico do git ficaram fora da lista de leitura. Por isso, o que essas partes fazem não entrou no mapa como fato.
- Não verificado: a versão atual do Jev, os preços e os limites da TypeSafe. Os valores são os do código e da SRS, não os do fornecedor.
- Não houve desafio externo: nenhuma pessoa de negócio testou o mapa.
- Resumido: as jogadas de liderança e a doutrina não foram analisadas (modo leve de mapa).
- Avisos de desenho: nenhum aviso do validador (0 erro, 0 aviso). Rótulos foram encurtados para não sobrepor.
- Ressalvas fixas: todo mapa é imperfeito; a posição é julgamento; o mapa guia e não decide.

## Perguntas para desafiar o mapa

1. O prompt do desenvolvedor contém dado pessoal de terceiros com frequência? Se sim, a máscara cobre esses casos?
2. Quanto do custo mensal de Claude Code cai com o roteamento? Há medida com o log ligado, ou só estimativa?
3. Se a TypeSafe retirar `jev-1.16.0`, quanto tempo o projeto fica sem roteamento antes de alguém notar?
4. O Claude Code mudou o formato de pedido nas últimas versões? Quem confere isso a cada atualização?
5. Por que o log de avaliação continua desligado por padrão, se é a única forma de medir a economia?
6. A posição do proxy (0.45) está certa? Ele é mesmo gênese, ou já é um produto estável para uso diário?
