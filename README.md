# BarberPro

MVP web multi-tenant para barbearias. O servidor HTTP usa Node.js e SQLite relacional. A interface usa HTML, CSS e JavaScript, sem etapa de build ou dependências externas.

## Rodar localmente

Requer Node.js 22.13 ou superior. No PowerShell, use `npm.cmd` se a política de execução bloquear `npm`.

```sh
npm run demo
npm start
```

Abra [BarberPro local](http://127.0.0.1:3000). O primeiro comando cria duas barbearias com perfis e catálogo de demonstração. Para entrar como dono da BarberPro Centro, use o usuário **admin** e a senha **admin**. Use também **barbeiro** / **barbeiro** e **caixa** / **caixa** para os outros perfis da BarberPro Centro. Esses três acessos são para demonstração local. A senha das contas por e-mail abaixo é `BarberPro123!`.

| Perfil | Centro | Norte |
| --- | --- | --- |
| Dono | dono@centro.test | dono@norte.test |
| Barbeiro | barbeiro@centro.test | barbeiro@norte.test |
| Caixa | caixa@centro.test | caixa@norte.test |

Use perfis de navegador ou janelas privativas separadas para manter sessões simultâneas. O banco padrão é `data/barberpro.sqlite`. Configure `DB_PATH`, `HOST` ou `PORT` no ambiente para alterar os padrões. Use um banco separado para dados reais. Em produção, execute atrás de HTTPS com `NODE_ENV=production` para ativar cookies Secure.

## Criar uma barbearia e usuários

O operador cria a barbearia e o primeiro dono no terminal. Depois, o dono pode usar **Gestão → Cadastro → Colaboradores** para cadastrar outros donos, barbeiros e caixas pelo telefone. Barbeiro e Caixa podem ser marcados juntos. O telefone é único entre contas porque é usado no login. A senha gerada aparece na tela após a criação. Use o ID retornado no primeiro comando para cadastrar os usuários. Cada comando de usuário gera e mostra uma senha individual uma vez.

```sh
node provision.js shop "Barbearia Avenida" America/Cuiaba
node provision.js user 1 dono "Ana" ana@example.com
node provision.js user 1 barbeiro "João" joao@example.com
node provision.js user 1 caixa "Lia" lia@example.com
```

O e-mail identifica uma conta em uma única barbearia. Os perfis e o tenant vêm da sessão validada pelo servidor. O fuso definido na criação da barbearia determina a data da baixa no histórico e nos relatórios. A semana começa na segunda-feira. Escolha **Dia**, **Semana** ou **Mês**, ou abra **Intervalo de datas** para definir **De** e **Até**. O resultado atualiza ao selecionar e inclui as duas datas.

## Estoque de produtos

Em **Gestão → Cadastro → Produtos**, ao cadastrar ou editar, ative **Controla estoque** e informe custo, saldo atual, máximo e mínimo. Para registrar mercadoria recebida, atualize o saldo no mesmo formulário. O máximo é a meta de reposição. **Gestão → Estoque** mostra a situação dos produtos e a compra sugerida quando o saldo chega ao mínimo. Em produtos com **Estoque negativo** marcado, uma venda pode deixar o saldo abaixo de zero. Ao desmarcar a opção com saldo negativo, novas baixas ficam bloqueadas até haver unidades disponíveis.

As unidades são descontadas ao salvar o atendimento em aberto ou enviá-lo direto ao caixa. Alterar quantidades move apenas a diferença. As devoluções usam o saldo de baixas registradas naquele atendimento, inclusive se o controle do produto tiver sido desativado. O pagamento não muda o estoque. Use a lixeira para cancelar um atendimento em aberto. Só o dono pode cancelar um atendimento que aguarda pagamento. O motivo é obrigatório, e unidades já baixadas voltam ao estoque. O histórico do caixa distingue o status anterior do cancelamento. O barbeiro consulta os cancelamentos que realizou no seu próprio histórico.

A interface identifica cada criação de atendimento com uma chave única. Clientes da API podem enviar `request_key` no POST e repetir a mesma chave e o mesmo conteúdo em caso de timeout, preservando o atendimento original.

## Backups locais

Execute `node backup.mjs` na raiz para copiar o estado atual para `backups/<versão>/`. Cada versão reúne o código em `projeto/`, a cópia consistente do banco local e o manifesto `versao.json`. Se o banco ainda não existir, o script salva apenas o código. O caminho do banco segue `DB_PATH` ou o padrão do aplicativo.

## Validação

```sh
npm test
```

A suíte usa SQLite em memória e uma porta HTTP local temporária. Ela verifica as rotas e APIs dos três perfis, isolamento entre barbearias e entre barbeiros, preservação de snapshots, rejeição de uma baixa com versão desatualizada, concorrência entre baixas duplicadas, bloqueio de edição após pagamento e faturamento pela data da baixa. O filtro geral soma serviços e produtos. O filtro por profissional e Meu faturamento somam apenas serviços.

Para conferir no navegador, cadastre ou edite um item como dono, abra um atendimento como barbeiro e inclua um serviço e um produto. Abra o detalhe pendente como caixa. Altere o atendimento na sessão do barbeiro e tente confirmar na sessão do caixa. Confira a versão recarregada, selecione a forma de pagamento novamente e confirme. Em Histórico, confira os dados da baixa. Em Gestão, compare o total geral com o total filtrado pelo barbeiro e mude entre dia, semana e mês.

Em Novo atendimento, use **Salvar em aberto** para registrar consumos enquanto o cliente espera. O atendimento fica na seção **Em aberto** e entra na fila somente ao clicar em **Enviar ao caixa**. A espera da fila começa no envio. Se o mesmo cliente, identificado pelo telefone, já tem um atendimento em aberto ou na fila com o mesmo profissional, um novo lançamento acrescenta itens ao registro existente. Os itens repetidos mantêm o preço já registrado. Os pagamentos são recebidos externamente. No caixa, selecione uma ou mais formas. Ao editar uma parcela, o saldo é dividido entre as demais formas selecionadas. O histórico do caixa abre no dia atual, no fuso da loja, e aceita os mesmos filtros de período do faturamento. PWA, integração com pagamentos, cancelamento, estorno, comissão e repasse estão fora desta versão.















