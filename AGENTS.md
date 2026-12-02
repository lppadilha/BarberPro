# BarberPro


## Backup antes de alterações

- Para cada pedido que vá alterar o projeto ou os dados locais, execute `node backup.mjs` na raiz antes da primeira alteração. A saída informa a versão e a pasta criada em `backups/`.
- Informe ao usuário no chat a versão anterior ao pedido, com link para a pasta. Se o backup falhar, resolva a falha antes de editar.
- Guarde um backup por rodada de trabalho. Use a cópia do SQLite gerada pelo script para preservar o estado do banco em execução.

## Padrões de interface

- Em cadastros, use uma lista com a ação **Editar**. Coloque a lixeira dentro do formulário de edição e confirme a exclusão antes de aplicar. Reuse `editorDelete` para manter o comportamento consistente.
- Excluir um item ou colaborador deve retirá-lo da operação, preservando os registros históricos associados. A exclusão de um colaborador encerra suas sessões e bloqueia futuros logins.
- Para campos monetários editáveis, reuse `moneyField`. Cada clique nas setas ou uso das teclas para cima e para baixo ajusta **R$ 1,00**. Mantenha a entrada manual de centavos e os limites do campo. Quantidades continuam em unidades.
- Para disponibilidade, use uma caixa de seleção com o rótulo **Ativo**.
- Para formulários de cadastro e atendimento, reuse `draftForm`. Mostre **Sair sem salvar?** ao sair com mudanças pendentes. Se os valores forem iguais aos iniciais ou o salvamento tiver sido concluído, permita sair direto.
- Em **Gestão → Cadastro**, mantenha **Serviços**, **Produtos** e **Colaboradores** em subabas. Preserve a subaba ao abrir ou fechar a edição de um registro. Mantenha **Estoque** como aba principal da Gestão do dono.

- Para filtros de período, reuse `periodFields`: **Dia**, **Semana** e **Mês** ao lado de um controle de intervalo. Comece no dia atual da barbearia e atualize ao mudar uma opção ou uma data, sem botão para aplicar o período.


