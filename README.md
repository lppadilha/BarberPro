# BarberPro

Aplicação web multi-tenant para barbearias. O servidor usa Node.js e SQLite. A interface usa HTML, CSS e JavaScript, sem etapa de compilação.

## Rodar localmente

Requer Node.js 22.13 ou superior. No PowerShell, use `npm.cmd` se a política de execução bloquear `npm`.

```powershell
npm.cmd start
```

Abra [BarberPro local](http://127.0.0.1:3000). O banco padrão é `data/barberpro.sqlite`. Use `DB_PATH` para escolher outro banco, `PORT` para a porta e `HOST` para o endereço de escuta. Use perfis de navegador ou janelas privativas separadas para testar sessões simultâneas. Em produção, execute atrás de HTTPS com `NODE_ENV=production`.

## Recuperar senha por telefone

No login normal, use **Esqueci minha senha** e informe o usuário, e-mail ou telefone usado para entrar. O código vai para o telefone cadastrado no perfil do colaborador. A tela mostra somente os dois últimos dígitos do número. O código tem seis dígitos, vale por dez minutos e só pode ser utilizado uma vez. Concluir a troca encerra as sessões anteriores da conta. Contas da plataforma usam o fluxo administrativo.

Para enviar SMS, configure `BARBERPRO_SMS_URL` com um endpoint HTTPS do seu serviço de entrega e `BARBERPRO_SMS_TOKEN` com o token dele. O BarberPro envia um POST com `Authorization: Bearer <token>` e JSON `{ "to": "+55...", "message": "..." }`. O endpoint deve aceitar esse formato e encaminhar a mensagem ao telefone. Configure as variáveis antes de iniciar o servidor.

Para testar sem enviar SMS, inicie com `BARBERPRO_SMS_MODE=console` fora de produção. O código é exibido no terminal do servidor somente nesse modo de teste.

## Administração da plataforma

Configure a conta de administrador no mesmo banco em que o servidor será iniciado. O comando abaixo solicita as credenciais no terminal e salva somente o hash da senha no banco. A senha precisa ter pelo menos 12 caracteres.

```powershell
$env:DB_PATH = 'data/barberpro-admin-teste.sqlite'
$credencialBarberPro = Get-Credential -Message 'Informe o e-mail e a senha do administrador da plataforma'
$env:BARBERPRO_ADMIN_EMAIL = $credencialBarberPro.UserName
$env:BARBERPRO_ADMIN_PASSWORD = $credencialBarberPro.GetNetworkCredential().Password
try { node platform-admin.mjs } finally {
  Remove-Item Env:BARBERPRO_ADMIN_EMAIL, Env:BARBERPRO_ADMIN_PASSWORD, variable:credencialBarberPro
}
npm.cmd start
```

Abra [Administração local](http://127.0.0.1:3000/admin) e entre com usuário ou e-mail e senha. Para cadastrar um usuário além do e-mail, defina `BARBERPRO_ADMIN_USERNAME` antes de rodar o script. Use `node platform-admin.mjs --primary` para criar a conta máxima protegida contra alterações e exclusão. Essa conta pode usar apenas um nome de usuário. Em bancos de teste, `--primary --local-only` permite uma senha curta e restringe a conta ao ambiente local de desenvolvimento.

Para testar, cadastre duas lojas fictícias com donos e telefones distintos ou execute a suíte abaixo, que prepara esse cenário num banco separado em memória. O cadastro cria loja e dono principal na mesma transação. A senha inicial gerada aparece após a criação. O dono usa o telefone e a senha na página normal de login. Guarde as credenciais em local privado.

O login normal também aceita as credenciais da plataforma e abre a lista de barbearias. Em **Entrar como dono**, o administrador opera na loja escolhida com permissões de dono. O cabeçalho mostra a loja e oferece **Voltar à administração**. As ações ficam vinculadas ao administrador e à loja. A conta da plataforma não aparece em **Gestão → Cadastro → Colaboradores**. Nessa lista, o dono principal fica identificado e protegido contra edição e exclusão. Em lojas anteriores à atualização, o dono ativo mais antigo é marcado como principal.

## Permissões e atendimento

- **Dono** tem acesso a Atendimento, Gestão e Caixa, incluindo venda direta. Pode lançar atendimentos para si ou para outro profissional e cadastrar colaboradores.
- **Barbeiro** tem acesso aos próprios atendimentos, ao faturamento dos seus serviços e ao seu histórico.
- **Caixa** tem acesso à fila, ao histórico, ao registro de pagamentos e à venda direta. A função pode ser combinada com Barbeiro. O servidor permite venda direta para Dono e para colaboradores com a função Caixa.

Em **Novo atendimento**, escolha o cliente e os itens. **Salvar em aberto** registra consumos enquanto o cliente espera. **Enviar ao caixa** coloca o atendimento na fila e inicia o tempo de espera. Se já houver um atendimento em aberto ou na fila para o mesmo telefone, profissional e barbearia, a tela identifica o destino e acrescenta os itens ao registro existente. Itens repetidos mantêm o preço registrado. Se o destino tiver sido pago ou cancelado, a tela atualiza o aviso e pede confirmação antes de criar outro atendimento.

Uma alteração na cobrança pendente aparece no caixa. O operador precisa conferir a versão atual antes de registrar o pagamento. O recebimento é externo e pode ser dividido entre Cartão, Pix e Dinheiro. Ao editar uma parcela, o saldo é distribuído entre os demais meios selecionados.

Em **Caixa → Venda direta**, selecione produtos ativos e quantidades e confirme o recebimento, inclusive com pagamento dividido. A venda sai como paga sem exigir cliente ou profissional. O histórico exibe **Venda direta**, itens, total, pagamentos, data e operador. O valor entra no faturamento geral. O faturamento individual e o ranking usam serviços.

Os relatórios usam o fuso da loja e começam no dia atual. Escolha **Dia**, **Semana**, **Mês** ou um intervalo inclusivo de datas. A semana começa na segunda-feira. O resultado atualiza ao mudar o período.

## Estoque e cancelamento

Em **Gestão → Cadastro → Produtos**, ative **Controla estoque** e informe preço de custo, saldo inicial, máximo e mínimo. Depois da primeira ativação, o cadastro mostra o saldo para consulta. **Estoque negativo** permite continuar vendendo mesmo sem saldo.

Em **Gestão → Estoque → Reposição**, veja a barra de estoque, o saldo em relação ao máximo, a quantidade a comprar e o custo estimado por produto. Em **Entrada**, pesquise um produto, selecione-o com Enter ou clique e informe a quantidade comprada. Se preencher o preço de custo unitário, ele passa a ser o preço de custo do produto.

Para corrigir uma contagem, perda ou quebra, use **Ajustar saldo** em **Gestão → Cadastro → Produtos → Editar**. Informe o novo saldo e o motivo. As entradas e os ajustes continuam registrados no histórico interno do estoque.

Os produtos controlados são descontados ao criar um atendimento em aberto, enviar um atendimento novo para a fila ou confirmar uma venda direta. Editar um atendimento movimenta a diferença. Em atendimentos já existentes, mudar o status ou confirmar o pagamento preserva o saldo. Em uma venda direta, o pagamento e a baixa do estoque são registrados na mesma transação. Reenvie a mesma chave de operação e o mesmo conteúdo em caso de timeout para recuperar o registro original.

Para cancelar, use a lixeira e informe o motivo. O barbeiro pode cancelar seus atendimentos em aberto. Só o dono pode cancelar os que aguardam pagamento. As unidades efetivamente baixadas retornam ao estoque. O histórico do caixa identifica o status anterior e o motivo. O barbeiro também vê no seu histórico os cancelamentos que fez.

## Backups e validação

Os padrões de interface e as instruções de backup estão no [AGENTS.md](AGENTS.md). Antes de alterar o projeto ou os dados locais, execute `node backup.mjs`. O script copia o código, o manifesto e uma cópia consistente do banco, quando existente, para `backups/<versão>/`.

```powershell
node --test flow.test.js
```

A suíte abre um servidor HTTP temporário e usa SQLite em memória. A verificação inclui perfis, isolamento de lojas, faturamento, confirmação de versão, cancelamentos, estoque, reenvios, venda direta e administração da plataforma.
