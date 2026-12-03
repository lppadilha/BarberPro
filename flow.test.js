import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { openDatabase, hashPassword } from './database.js';
import { createApp } from './server.js';

test('recuperação por telefone valida código, troca a senha e encerra sessões anteriores',async t => {
  const db = openDatabase(':memory:');
  let now = Date.now();
  const messages = [];
  const server = createApp(db,() => now,(to,code) => messages.push({to,code})).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  db.prepare('INSERT INTO shops(name,timezone) VALUES(?,?)').run('Barbearia teste','America/Cuiaba');
  const phone = '65988880000';
  const oldPassword = randomBytes(16).toString('hex');
  const password = randomBytes(16).toString('hex');
  db.prepare("INSERT INTO users(shop_id,name,email,password,role,phone) VALUES(1,'Dono','dono@example.test',?,'owner',?)")
    .run(hashPassword(oldPassword),phone);
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = async (route,status,body,cookie) => {
    const response = await fetch(origin + route,{method:body ? 'POST' : 'GET',
      headers:{...(body && {'Content-Type':'application/json'}),...(cookie && {Cookie:cookie})},
      body:body && JSON.stringify(body)});
    assert.equal(response.status,status);
    return {...await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const session = await request('login',200,{email:phone,password:oldPassword});
  const unknown = await request('password-reset/request',200,{identifier:'usuario-inexistente'});
  assert.match(unknown.ticket,/^[a-f0-9]{64}$/);
  assert.equal(unknown.maskedPhone,null);
  assert.equal(messages.length,0);
  const expired = await request('password-reset/request',200,{identifier:'DONO@example.test'});
  assert.equal(expired.maskedPhone,'*********00');
  const expiredCode = messages.at(-1).code;
  now += 10 * 60 * 1000;
  await request('password-reset/confirm',400,{ticket:expired.ticket,code:expiredCode,password});
  const active = await request('password-reset/request',200,{identifier:'+55 (65) 98888-0000'});
  assert.equal(active.maskedPhone,'*********00');
  const message = messages.at(-1);
  assert.equal(message.to,'+55' + phone);
  assert.match(message.code,/^\d{6}$/);
  const invalid = message.code === '000000' ? '111111' : '000000';
  await request('password-reset/confirm',400,{ticket:active.ticket,code:invalid,password});
  await request('password-reset/confirm',400,{ticket:active.ticket,code:message.code,password:'curta'});
  await request('password-reset/confirm',200,{ticket:active.ticket,code:message.code,password});
  await request('password-reset/confirm',400,{ticket:active.ticket,code:message.code,password});
  await request('me',401,null,session.cookie);
  await request('login',401,{email:phone,password:oldPassword});
  await request('login',200,{email:phone,password});
  await request('password-reset/request',200,{phone});
  await request('password-reset/request',429,{phone});
});

test('administração em duas barbearias, venda direta e confirmação de destino', async t => {
  const db = openDatabase(':memory:');
  const server = createApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    db.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = async (path,status,{session = {},method = 'GET',body} = {}) => {
    const response = await fetch(origin + path,{method,redirect:'manual',signal:AbortSignal.timeout(5000),headers:{
      ...(session.cookie && {Cookie:session.cookie}),...(session.scope && {'X-BarberPro-Scope':session.scope}),
      ...(body && {'Content-Type':'application/json'}),
    },body:body && JSON.stringify(body)});
    const payload = await response.text();
    const data = response.headers.get('content-type')?.includes('json') ? JSON.parse(payload) : null;
    assert.equal(response.status,status,method + ' ' + path + ' ' + JSON.stringify(data?.error));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const api = async (path,status,session,body,method = body ? 'POST' : 'GET') =>
    (await send('/api/' + path,status,{session,method,body})).data;
  const login = async owner => {
    const {cookie} = await send('/api/login',200,{method:'POST',body:{email:owner.phone,password:owner.password}});
    return {cookie};
  };
  const adminPassword = randomBytes(24).toString('hex');
  const email = 'plataforma@example.test';
  const username = 'admin-de-teste';
  const adminId = db.prepare('INSERT INTO platform_admins(email,username,password,is_primary) VALUES(?,?,?,1)')
    .run(email,username,hashPassword(adminPassword)).lastInsertRowid;
  assert.throws(() => db.prepare('UPDATE platform_admins SET username = ? WHERE id = ?').run('outro',adminId),/protegido/);
  assert.throws(() => db.prepare('DELETE FROM platform_admins WHERE id = ?').run(adminId),/protegido/);
  await send('/admin',302);
  await send('/api/admin/shops',401);
  await send('/api/admin/login',200,{method:'POST',body:{email,password:adminPassword}});
  const {cookie,data} = await send('/api/login',200,{method:'POST',body:{email:username,password:adminPassword}});
  assert.equal(data.platform,true);
  await send('/api/login',401,{method:'POST',body:{email:username,password:adminPassword + 'inválida'}});
  const byUsername = await send('/api/admin/login',200,{method:'POST',body:{identifier:username.toUpperCase(),password:adminPassword}});
  await send('/admin',200,{session:{cookie:byUsername.cookie}});
  const admin = {cookie};
  await send('/admin',200,{session:admin});
  const center = await api('admin/shops',201,admin,{name:'Barbearia Horizonte',owner:{name:'Ana Costa',phone:'65900000001'}});
  const north = await api('admin/shops',201,admin,{name:'Barbearia Aurora',owner:{name:'Bia Lima',phone:'65900000002'}});
  await api('admin/shops',409,admin,{name:'Cadastro rejeitado',owner:{name:'Ana Costa',phone:center.owner.phone}});
  const shops = await api('admin/shops',200,admin);
  assert.deepEqual(shops.map(row => row.name),['Barbearia Aurora','Barbearia Horizonte']);
  const [owner,northOwner] = await Promise.all([login(center.owner),login(north.owner)]);
  await send('/admin',302,{session:owner});
  await api('admin/shops',401,owner);
  await api('admin/scope',200,admin,{shop_id:center.id});
  const identity = await api('me',200,admin);
  assert.equal(identity.shop,shops[1].name);
  assert.equal(identity.principal_id,center.owner.id);
  assert.notEqual(identity.id,center.owner.id);
  const scoped = {...admin,scope:identity.shop_id + ':' + identity.id};
  const people = await api('users',200,scoped);
  assert.deepEqual(people.map(row => [row.id,row.principal]),[[center.owner.id,1]]);
  await api('users/' + center.owner.id,403,scoped,{name:'Outro',phone:center.owner.phone,roles:['cashier']},'PATCH');
  await api('users/' + center.owner.id,403,owner,{},'DELETE');
  await api('catalog',200,scoped,{name:'Pomada',kind:'product',price:1000,
    stock:{tracked:true,cost:500,quantity:1,maximum:10,minimum:1,version:0}});
  const movement = db.prepare('SELECT user_id FROM stock_movements WHERE shop_id = ?').get(center.id);
  assert.equal(movement.user_id,identity.id);
  assert.equal(db.prepare("SELECT admin_id FROM platform_activity WHERE path = '/api/catalog'").get().admin_id,adminId);
  assert.equal((await api('direct-sales/catalog',200,scoped)).length,1);
  await api('admin/scope',200,admin,{shop_id:north.id});
  assert.equal((await api('me',200,admin)).principal_id,north.owner.id);
  assert.deepEqual((await api('users',200,admin)).map(row => row.id),[north.owner.id]);
  await api('catalog',409,scoped,{name:'Loja errada',kind:'product',price:100});
  assert.deepEqual(await api('catalog',200,admin),[]);
  assert.deepEqual(await api('catalog',200,northOwner),[]);
  const northIdentity = await api('me',200,admin);
  await api('admin/leave',200,{...admin,scope:north.id + ':' + northIdentity.id},{});
  await api('me',401,admin);

  await t.test('caixas vendem produtos e o servidor protege estoque, histórico e faturamento', async t => {
    const cashier = await login(await api('users',201,owner,{name:'Cássia',phone:'65900000003',roles:['cashier']}));
    const combined = await login(await api('users',201,owner,{name:'Davi',phone:'65900000004',roles:['barber','cashier']}));
    const barber = await login(await api('users',201,owner,{name:'Eva',phone:'65900000005',roles:['barber']}));
    const otherCashier = await login(await api('users',201,northOwner,{name:'Flávia',phone:'65900000006',roles:['cashier']}));
    await api('catalog',200,owner,{name:'Corte',kind:'service',price:3000});
    await api('catalog',200,owner,{name:'Produto inativo',kind:'product',price:1000,active:false});
    const catalog = await api('catalog?all=1',200,owner);
    const [service,product,inactive] = ['Corte','Pomada','Produto inativo'].map(name => catalog.find(item => item.name === name));
    assert.deepEqual((await api('direct-sales/catalog',200,combined)).map(item => item.id),[product.id]);
    const operation = (catalog_id,key,quantity = 1) => ({request_key:key,items:[{catalog_id,quantity}],
      payments:[{method:'pix',amount:400 * quantity},{method:'card',amount:600 * quantity}]});
    assert.deepEqual((await api('direct-sales/catalog',200,owner)).map(item => item.id),[product.id]);
    await api('direct-sales/catalog',403,barber);
    await api('direct-sales',403,barber,operation(product.id,'barber'));
    await api('direct-sales',400,cashier,operation(service.id,'service'));
    await api('direct-sales',400,cashier,operation(inactive.id,'inactive'));
    await api('direct-sales',400,otherCashier,operation(product.id,'foreign'));
    const first = operation(product.id,'first');
    const duplicate = await Promise.all([api('direct-sales',201,cashier,first),api('direct-sales',201,cashier,first)]);
    assert.equal(duplicate[0].id,duplicate[1].id);
    const receipt = duplicate[0];
    assert.deepEqual([receipt.customer,receipt.barber_id,receipt.receiver,receipt.total],['Venda direta',null,'Cássia',1000]);
    assert.equal(receipt.payments.length,2);
    assert.equal((await api('last-receipt',200,cashier)).customer,'Venda direta');
    assert.match((await api('direct-sales',422,combined,operation(product.id,'combined'))).error,/Pomada.*0 unidades/);
    assert.equal(db.prepare('SELECT count(*) AS count FROM stock_movements WHERE appointment_id = ?').get(receipt.id).count,1);
    assert.equal((await api('appointments?view=history',200,cashier)).length,1);
    assert.deepEqual(await api('appointments?view=history',200,otherCashier),[]);
    const stock = (await api('catalog?all=1',200,owner)).find(item => item.id === product.id);
    assert.equal(stock.quantity,0);
    await api('catalog/' + product.id,200,owner,{name:product.name,price:product.price,active:true,
      stock:{tracked:true,cost:500,quantity:0,maximum:10,minimum:1,version:stock.stock_version,allow_negative:true}},'PATCH');
    await api('direct-sales',201,combined,operation(product.id,'combined'));
    assert.equal((await api('stock',200,owner))[0].quantity,-1);
    const company = await api('revenue',200,owner);
    assert.equal(company.total,2000);
    assert.equal(company.receipts,2);
    assert.equal(company.averageTicket,1000);
    assert.deepEqual(company.byPayment,{card:1200,pix:800,cash:0});
    assert.equal((await api('revenue',200,combined)).total,0);
    assert.deepEqual(await api('my-history',200,combined),[]);
    assert.deepEqual(await api('appointments?view=queue',200,cashier),[]);
    const ownerSale = await api('direct-sales',201,owner,operation(product.id,'owner'));
    assert.equal(ownerSale.paid_by,center.owner.id);
    await api('admin/scope',200,admin,{shop_id:center.id});
    const adminSale = await api('direct-sales',201,scoped,operation(product.id,'platform-owner'));
    assert.equal(adminSale.paid_by,identity.id);
    await api('admin/leave',200,scoped,{});

    await t.test('destinos em aberto e na fila só recebem lançamentos conferidos', async () => {
      const item = {catalog_id:service.id,quantity:1};
      const input = {customer:'João Silva',phone:'65988887777',items:[item]};
      const match = 'appointments/match?phone=' + input.phone;
      const open = await api('appointments',201,barber,{...input,state:'open',match_id:null});
      const preview = await api(match,200,barber);
      assert.deepEqual([preview.id,preview.customer,preview.barber,preview.is_open],[open.id,'João Silva','Eva',1]);
      assert.equal((await api('appointments',201,barber,{...input,state:'open',match_id:preview.id,match_open:true})).id,open.id);
      const current = await api('appointments/' + open.id,200,barber);
      const pending = await api('appointments/' + open.id,200,barber,{...input,state:'pending',version:current.version,items:current.items},'PATCH');
      assert.equal((await api(match,200,barber)).is_open,0);
      assert.equal((await api('appointments',409,barber,{...input,match_id:open.id,match_open:true})).code,'destination_changed');
      const appended = await api('appointments',201,barber,{...input,match_id:open.id,match_open:false});
      await api('appointments/' + open.id + '/pay',409,cashier,{version:pending.version,method:'pix'});
      await api('appointments/' + open.id + '/pay',200,cashier,{version:appended.version,method:'pix'});
      assert.equal((await api('appointments',409,barber,{...input,match_id:open.id,match_open:false})).code,'destination_changed');
      assert.equal(await api(match,200,barber),null);
      const another = await api('appointments',201,barber,{...input,state:'open',match_id:null});
      assert.notEqual(another.id,open.id);
      await api('appointments/' + another.id + '/cancel',200,barber,{version:another.version,reason:'Cliente desistiu'});
      assert.equal((await api('appointments',409,barber,{...input,match_id:another.id,match_open:true})).code,'destination_changed');
      assert.equal(await api(match,200,barber),null);
    });
  });
});

test('fluxo multi-tenant do catálogo ao faturamento', async t => {
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-11-30T01:00:00Z');
  const server = createApp(db,() => now).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  for (const id of [1,2]) db.prepare('INSERT INTO shops VALUES(?,?,?)').run(id,'Loja ' + id,'America/Cuiaba');
  const password = hashPassword('senha-teste');
  for (const [id,shop,role] of [[1,1,'owner'],[2,1,'barber'],[3,1,'cashier'],[4,1,'barber'],[5,2,'owner'],[6,2,'barber'],[7,2,'cashier']]) {
    db.prepare('INSERT INTO users(id,shop_id,name,email,password,role) VALUES(?,?,?,?,?,?)').run(id,shop,'Usuário ' + id,id + '@test.com',password,role);
  }

  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, cookie, status, method = 'GET', body) {
    const response = await fetch(origin + path,{
      method,redirect:'manual',headers:{...(cookie && {cookie}),...(body && {'Content-Type':'application/json'})},
      body:body && JSON.stringify(body),
    });
    assert.ok([status].flat().includes(response.status),method + ' ' + path + ' recebeu ' + response.status);
    return { status:response.status,cookie:response.headers.get('set-cookie')?.split(';')[0],
      data:response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text() };
  }
  const login = async id => (await request('/api/login',null,200,'POST',{email:id + '@test.com',password:'senha-teste'})).cookie;
  const [owner,barber,cashier,otherBarber,northOwner,northBarber,northCashier] = await Promise.all([1,2,3,4,5,6,7].map(login));
  const api = async (path,...args) => (await request('/api/' + path,...args)).data;

  await t.test('sessões, páginas e permissões de catálogo', async () => {
    await request('/atendimento',null,302);
    await request('/login',null,200);
    await request('/atendimento',owner,200);
    await request('/caixa',owner,200);
    await request('/gestao',barber,200);
    await request('/caixa',barber,403);
    await request('/atendimento',cashier,403);
    await request('/gestao',cashier,403);
    await api('appointments?view=queue',barber,403);
    await api('appointments?view=history',barber,403);
    await api('appointments',cashier,403);
    await api('catalog',cashier,403);
    await api('catalog?all=1',barber,403);
    await api('revenue',cashier,403);
    await api('catalog',barber,403,'POST',{kind:'service',name:'Teste',price:1});
    await api('login',null,401,'POST',{email:'1@test.com',password:'incorreta'});
  });

  const add = (cookie,kind,name,price) => api('catalog',cookie,200,'POST',{kind,name,price});
  await add(owner,'service','Corte',4500);
  await add(owner,'product','Pomada',3500);
  await add(owner,'service','Barba',3000);
  await add(northOwner,'service','Corte Norte',6000);
  const catalog = await api('catalog',barber,200);
  const id = name => catalog.find(item => item.name === name).id;
  const line = (name,quantity = 1) => ({catalog_id:id(name),quantity});
  let testPhone = 65990000000;
  const payload = (items,extra = {}) => ({customer:'Cliente Teste',phone:String(++testPhone),items,...extra});

  await t.test('isolamento de catálogo, profissional, fila e faturamento', async () => {
    assert.equal(catalog.length,3);
    const northCatalog = await api('catalog',northBarber,200);
    assert.deepEqual(northCatalog.map(item => item.name),['Corte Norte']);
    await api('catalog/' + id('Corte'),northOwner,404,'PATCH',{name:'Outro',price:1,active:true});
    await api('appointments',northBarber,400,'POST',payload([line('Corte')]));
    await api('appointments',owner,404,'POST',payload([line('Corte')],{barber_id:6}));
    await api('appointments',barber,403,'POST',payload([line('Corte')],{barber_id:4}));
    await api('revenue?barber=6',owner,404);
    await api('revenue?barber=4',barber,403);
  });

  const initial = await api('appointments',barber,201,'POST',payload([line('Corte'),line('Pomada')]));
  const key = 'appointments/' + initial.id;
  const opened = await api(key,cashier,200);
  assert.equal(opened.total,8000);
  assert.equal(opened.barber_id,2);
  assert.equal(opened.paid_at,null);

  await t.test('edição preserva snapshots e invalida a conferência aberta no caixa', async () => {
    assert.deepEqual((await api('appointments',otherBarber,200)),[]);
    assert.deepEqual((await api('appointments?view=queue',northCashier,200)),[]);
    await api(key,otherBarber,404);
    await api(key,northCashier,404);
    await api(key + '/pay',northCashier,404,'POST',{method:'pix',version:1});
    await api(key + '/pay',barber,403,'POST',{method:'pix',version:1});
    await api('catalog/' + id('Corte'),owner,200,'PATCH',{name:'Corte atualizado',price:5000,active:false});
    await api('catalog/' + id('Barba'),owner,200,'PATCH',{name:'Barba premium',price:3200,active:true});
    assert.equal((await api('catalog',barber,200)).some(item => item.id === id('Corte')),false);
    const edited = await api(key,barber,200,'PATCH',payload([line('Corte',2),line('Barba'),line('Pomada')],{
      version:initial.version, customer:'Cliente corrigido',
    }));
    assert.equal(edited.id,initial.id);
    assert.equal(edited.total,15700);
    assert.deepEqual(edited.items.map(item => [item.name,item.price]),[['Corte',4500],['Barba premium',3200],['Pomada',3500]]);
    await api(key + '/pay',cashier,409,'POST',{method:'pix',version:opened.version});
    const [stillPending] = await api('appointments?view=queue',cashier,200);
    assert.equal(stillPending.customer,'Cliente Corrigido');
    assert.equal(stillPending.version,edited.version);
    assert.equal(stillPending.has_edits,1);
    const reviewed = await api(key + '?since=' + opened.version,cashier,200);
    assert.deepEqual(reviewed.edits[0].items.map(change => change.name),['Corte','Barba premium']);
    assert.equal(reviewed.edits[0].beforeTotal,8000);
    assert.equal(reviewed.edits[0].afterTotal,15700);
    assert.equal(reviewed.edits[0].fields[0].after,'Cliente Corrigido');
    await api(key + '/pay',cashier,400,'POST',{version:edited.version});
    assert.equal((await api('revenue?period=month',owner,200)).total,0);
  });

  await t.test('baixa única, histórico e bloqueio de edição posterior', async () => {
    const current = await api(key,cashier,200);
    now = Date.parse('2026-11-30T04:30:00Z');
    const payments = [{method:'card',amount:2000},{method:'pix',amount:13700}];
    await api(key + '/pay',cashier,400,'POST',{version:current.version,payments:[{method:'pix',amount:1}]});
    await api(key + '/pay',cashier,400,'POST',{version:current.version,payments:[{method:'pix',amount:2000},{method:'pix',amount:13700}]});
    const attempts = await Promise.all([1,2].map(() => request('/api/' + key + '/pay',cashier,[200,409],
      'POST',{version:current.version,payments})));
    assert.deepEqual(attempts.map(attempt => attempt.status).sort(),[200,409]);
    await api(key,barber,409,'PATCH',payload([line('Pomada')],{version:current.version}));
    await api(key,owner,409,'PATCH',payload([line('Pomada')],{version:current.version + 1}));
    const [paid] = await api('appointments?view=history',cashier,200);
    assert.equal(paid.paid_at,now);
    assert.equal(paid.paid_by,3);
    assert.deepEqual(paid.payments,payments);
    assert.deepEqual(await api('appointments?view=queue',cashier,200),[]);
    assert.deepEqual(await api('appointments?view=history',northCashier,200),[]);
  });

  await t.test('faturamento por data da baixa e exclusão de produtos por barbeiro', async () => {
    const general = await api('revenue?date=2026-11-30',owner,200);
    assert.equal(general.total,15700);
    assert.equal(general.receipts,1);
    assert.equal(general.averageTicket,15700);
    assert.deepEqual(general.byPayment,{card:2000,pix:13700,cash:0});
    const emptyCompany = await api('revenue?date=2026-11-29',owner,200);
    assert.equal(emptyCompany.receipts,0);
    assert.equal(emptyCompany.averageTicket,0);
    assert.deepEqual(emptyCompany.byPayment,{card:0,pix:0,cash:0});
    assert.equal(general.points.find(point => point.key === '00').total,15700);
    assert.equal((await api('revenue?date=2026-12-01',owner,200)).total,0);
    assert.equal((await api('revenue?date=2026-11-29',owner,200)).total,0);
    assert.equal((await api('revenue?date=2026-11-30&barber=2',owner,200)).total,12200);
    assert.equal((await api('revenue?date=2026-11-30',northOwner,200)).total,0);
    const weekly = await api('revenue?period=week&date=2026-12-02',barber,200);
    assert.equal(weekly.points.length,7);
    assert.deepEqual(weekly.points[0],{key:'2026-11-30',total:12200});
    const monthly = await api('revenue?period=month&date=2026-11-30',barber,200);
    assert.equal(monthly.points.length,30);
    assert.equal(monthly.total,12200);
    assert.equal((await api('revenue?date=2026-11-30',otherBarber,200)).total,0);
    const ownerCreated = await api('appointments',owner,201,'POST',payload([line('Pomada')],{barber_id:4}));
    assert.equal(ownerCreated.barber_id,4);
    assert.equal((await api('appointments',otherBarber,200))[0].id,ownerCreated.id);
    assert.deepEqual(await api('appointments',barber,200),[]);
  });

  await t.test('dono pode assumir o atendimento e consultar seus serviços', async () => {
    const own = await api('appointments',owner,201,'POST',payload([line('Barba'),line('Pomada')]));
    assert.equal(own.barber_id,1);
    assert.equal((await api('barbers',owner,200)).find(person => person.id === 1).role,'owner');
    await api('appointments',owner,404,'POST',payload([line('Barba')],{barber_id:3}));
    const edited = await api('appointments/' + own.id,owner,200,'PATCH',payload([line('Barba')],{version:own.version}));
    await api('appointments/' + own.id + '/pay',cashier,200,'POST',{version:edited.version,method:'cash'});
    assert.equal((await api('revenue?barber=1',owner,200)).total,3200);
  });

  await t.test('cadastro de clientes e histórico do próprio barbeiro', async () => {
    const first = await api('appointments',barber,201,'POST',payload([line('Barba')],{
      customer:'  LUÍS   paulo  ',phone:'(65) 98765-4321',
    }));
    assert.equal(first.customer,'Luís Paulo');
    const another = await api('appointments',barber,201,'POST',payload([line('Barba')],{
      customer:'luís paulo',phone:'65987654321',
    }));
    assert.equal(another.customer,first.customer);
    assert.equal(another.id,first.id);
    assert.equal(another.items[0].quantity,2);
    assert.deepEqual(await api('customers?q=lui',barber,200),[{name:'Luís Paulo',phone:'(65) 98765-4321'}]);
    assert.deepEqual(await api('customers?q=pau',owner,200),[{name:'Luís Paulo',phone:'(65) 98765-4321'}]);
    assert.deepEqual(await api('customers?q=lui',northBarber,200),[]);
    await api('customers?q=lui',cashier,403);
    await api('my-history',owner,403);
    await api('my-history',cashier,403);
    await api('appointments/' + first.id + '/pay',cashier,200,'POST',{version:another.version,method:'pix'});
    const search = 'my-history?period=month&date=2026-11-30&name=luis&phone=8765';
    assert.deepEqual((await api(search,barber,200)).map(row => row.id),[first.id]);
    assert.deepEqual(await api(search,otherBarber,200),[]);
    assert.deepEqual(await api(search,northBarber,200),[]);
    assert.deepEqual(await api(search.replace('8765','0000'),barber,200),[]);
    await api('appointments/' + first.id,otherBarber,404);
  });

  await t.test('telefone mantém a identidade ao atualizar o nome', async () => {
    const own = await api('appointments',barber,201,'POST',payload([line('Barba')],{
      customer:'Kaic Aquino',phone:'(65) 98888-7766',
    }));
    const renamed = await api('appointments',otherBarber,201,'POST',payload([line('Barba')],{
      customer:'Kaic Aquino Santos',phone:'+55 (65) 98888-7766',
    }));
    assert.equal(renamed.customer_id,own.customer_id);
    await api('appointments/' + own.id,barber,200,'PATCH',payload([line('Barba',2)],{
      customer:own.customer,phone:own.phone,version:own.version,
    }));
    assert.equal((await api('appointments/' + own.id,barber,200)).customer,'Kaic Aquino');
    assert.deepEqual(await api('customers?q=kaic',barber,200),[{name:'Kaic Aquino Santos',phone:'(65) 98888-7766'}]);
    const northCatalog = await api('catalog',northBarber,200);
    const unrelated = await api('appointments',northBarber,201,'POST',payload([{
      catalog_id:northCatalog[0].id,quantity:1,
    }],{customer:'Outra Pessoa',phone:'65988887766'}));
    assert.notEqual(unrelated.customer_id,own.customer_id);
  });

  await t.test('exclusão retira o produto do catálogo e preserva o atendimento', async () => {
    const product = id('Pomada');
    const pending = await api('appointments',barber,201,'POST',payload([line('Pomada')]));
    await api('catalog/' + product,barber,403,'DELETE',{});
    await api('catalog/' + product,northOwner,404,'DELETE',{});
    await api('catalog/' + product,owner,200,'PATCH',{name:'Pomada Nova',price:9000,active:true});
    const originalProduct = async () => (await api(key,cashier,200)).items.find(item => item.catalog_id === product);
    assert.deepEqual(await originalProduct(),{catalog_id:product,name:'Pomada',kind:'product',price:3500,quantity:1});
    await api('catalog/' + product,owner,200,'DELETE',{});
    assert.deepEqual(await originalProduct(),{catalog_id:product,name:'Pomada',kind:'product',price:3500,quantity:1});
    assert.equal((await api('catalog?all=1',owner,200)).some(row => row.id === product),false);
    await api('catalog/' + product,owner,404,'PATCH',{name:'Pomada',price:3500,active:true});
    await api('appointments',barber,400,'POST',payload([line('Pomada')]));
    const edited = await api('appointments/' + pending.id,barber,200,'PATCH',payload([line('Pomada',2)],{version:pending.version}));
    assert.equal(edited.total,7000);
    assert.equal(edited.items[0].price,3500);
  });

  await api('logout',owner,200,'POST',{});
  await api('me',owner,401);

  await t.test('histórico começa no dia local e aceita outros períodos para caixa e dono', async () => {
    now = Date.parse('2026-12-01T04:30:00Z');
    const [currentOwner,currentCashier] = await Promise.all([login(1),login(3)]);
    assert.deepEqual(await api('appointments?view=history',currentCashier,200),[]);
    assert.equal((await api('appointments?view=history&period=week&date=2026-11-30',currentCashier,200)).length,3);
    assert.equal((await api('appointments?view=history&from=2026-11-29&to=2026-11-30',currentCashier,200)).length,3);
    assert.equal((await api(key,currentCashier,200)).payments.length,2);
    assert.equal((await api(key,currentOwner,200)).payments.length,2);
    assert.equal((await api('appointments?view=history',currentOwner,200)).length,0);
    assert.equal((await api('appointments?view=history&period=week',currentOwner,200)).length,3);
    assert.equal((await api('appointments?view=history&period=month&date=2026-11-15',currentOwner,200)).length,3);
    assert.equal((await api('appointments?view=history&period=day&date=2026-11-30',currentOwner,200)).length,3);
  });
  await t.test('dono cadastra usuário e os acessos de barbeiro e caixa se combinam', async () => {
    const [currentOwner,currentBarber,currentCashier,currentNorthOwner] = await Promise.all([1,2,3,5].map(login));
    const registration = {name:'Profissional Teste',phone:'(65) 98765-0099',roles:['barber','cashier']};
    await api('users',currentBarber,403,'POST',registration);
    await api('users',currentCashier,403,'POST',registration);
    await api('users',currentOwner,400,'POST',{...registration,roles:['owner','barber']});
    const created = await api('users',currentOwner,201,'POST',registration);
    assert.equal(created.phone,'65987650099');
    assert.equal(created.name,registration.name);
    await api('users',currentNorthOwner,409,'POST',{...registration,roles:['cashier']});
    const combined = (await request('/api/login',null,200,'POST',{
      email:'+55 (65) 98765-0099',password:created.password,
    })).cookie;
    const me = await api('me',combined,200);
    assert.equal(me.shop_id,1);
    assert.equal(me.role,'barber');
    assert.equal(me.can_cashier,1);
    await request('/atendimento',combined,200);
    await request('/caixa',combined,200);
    await request('/gestao',combined,200);
    await api('users',combined,403,'POST',registration);
    const other = await api('appointments',currentBarber,201,'POST',payload([line('Barba')]));
    const own = await api('appointments',combined,201,'POST',payload([line('Barba')]));
    assert.equal(own.barber_id,me.id);
    assert.ok((await api('appointments?view=queue',combined,200)).some(row => row.id === other.id));
    await api('appointments/' + other.id,combined,404);
    await api('appointments/' + other.id + '?view=cash',currentBarber,403);
    await api('appointments/' + other.id + '?view=cash',combined,200);
    await api('appointments/' + other.id,combined,404,'PATCH',payload([line('Barba')],{version:other.version}));
    await api('appointments/' + other.id + '/pay',combined,200,'POST',{version:other.version,method:'pix'});
    assert.deepEqual((await api('appointments?view=history&period=month',combined,200)).map(row=>row.id),[other.id]);
    assert.deepEqual(await api('my-history',combined,200),[]);
    assert.equal((await api('revenue',combined,200)).total,0);
  });
  await t.test('colaboradores são editáveis e a exclusão revoga o login e as sessões', async () => {
    const [currentOwner,currentBarber,currentCashier,currentNorthOwner] = await Promise.all([1,2,3,5].map(login));
    const list = await api('users',currentOwner,200);
    assert.deepEqual(list.filter(row=>row.id < 5).map(row=>row.id).sort(),[1,2,3,4]);
    assert.ok(list.every(row => !Object.hasOwn(row,'password')));
    await api('users',currentBarber,403);
    await api('users/2',currentNorthOwner,404,'DELETE',{});
    await api('users/1',currentOwner,409,'DELETE',{});
    await api('users/1',currentOwner,409,'PATCH',{name:'Último dono',phone:'',roles:['barber']});
    await api('users/2',currentOwner,200,'PATCH',{name:'Barbeiro Editado',phone:'(65) 98888-7700',roles:['barber','cashier']});
    assert.equal((await api('me',currentBarber,200)).can_cashier,1);
    const byPhone = (await request('/api/login',null,200,'POST',{email:'65988887700',password:'senha-teste'})).cookie;
    assert.equal((await api('me',byPhone,200)).id,2);
    const sale = await api('appointments',currentBarber,201,'POST',payload([line('Barba')]));
    await api('appointments/' + sale.id + '/pay',currentCashier,200,'POST',{version:sale.version,method:'pix'});
    const beforeDeletion = (await api('revenue?barber=2',currentOwner,200)).total;
    await api('users/2',currentOwner,200,'DELETE',{});
    assert.ok(!(await api('users',currentOwner,200)).some(row => row.id === 2));
    await api('me',currentBarber,401);
    await api('me',byPhone,401);
    await api('login',null,401,'POST',{email:'2@test.com',password:'senha-teste'});
    await api('login',null,401,'POST',{email:'65988887700',password:'senha-teste'});
    await api('appointments',currentOwner,404,'POST',payload([line('Barba')],{barber_id:2}));
    assert.equal((await api('appointments/' + sale.id,currentOwner,200)).barber_id,2);
    assert.equal((await api('revenue?barber=2',currentOwner,200)).total,beforeDeletion);
  });
  await t.test('serviços frequentes são individuais e a fila prioriza a espera', async () => {
    const [currentOwner,professional,currentCashier,currentNorthOwner] = await Promise.all([1,4,3,5].map(login));
    await add(currentOwner,'service','A Especial',6500);
    await add(currentOwner,'service','Z Navalha',6500);
    const available = await api('catalog',professional,200);
    const special = available.find(item=>item.name === 'A Especial').id;
    const razor = available.find(item=>item.name === 'Z Navalha').id;
    const own = await api('appointments',professional,201,'POST',payload([{catalog_id:razor,quantity:1}],{customer:'João'}));
    const second = await api('appointments',professional,201,'POST',payload([{catalog_id:razor,quantity:1}]));
    db.prepare('UPDATE appointments SET queued_at = ? WHERE id = ?').run(now - 12 * 60000,second.id);
    const order = rows => rows.filter(item=>[special,razor].includes(item.id)).map(item=>item.id);
    assert.deepEqual(order(await api('catalog?order=frequent',professional,200)),[razor,special]);
    assert.deepEqual(order(await api('catalog?order=frequent',currentOwner,200)),[special,razor]);
    assert.deepEqual(order(await api('catalog?order=frequent',currentNorthOwner,200)),[]);
    const queue = await api('appointments?view=queue',currentCashier,200);
    assert.deepEqual(queue.filter(row=>[own.id,second.id].includes(row.id)).map(row=>row.id),[second.id,own.id]);

    await api('last-receipt',professional,403);
    await api('appointments/' + own.id + '/pay',currentCashier,200,'POST',{version:own.version,method:'pix'});
    assert.deepEqual(await api('last-receipt',currentCashier,200),{customer:'João',total:6500,payments:[{method:'pix',amount:6500}]});
    assert.equal(await api('last-receipt',currentOwner,200),null);
    assert.equal(await api('last-receipt',currentNorthOwner,200),null);
    await api('logout',currentCashier,200,'POST',{});
    await api('last-receipt',currentCashier,401);
    const newCashierSession = await login(3);
    assert.equal(await api('last-receipt',newCashierSession,200),null);
  });
  await t.test('atendimento em aberto fica fora do caixa até envio explícito', async () => {
    const [currentOwner,professional,currentCashier,northCashier] = await Promise.all([1,4,3,7].map(login));
    await add(currentOwner,'product','Refrigerante',700);
    const drink = (await api('catalog',professional,200)).find(item=>item.name === 'Refrigerante');
    const order = quantity => [{catalog_id:drink.id,quantity}];
    const open = await api('appointments',professional,201,'POST',payload(order(1),{state:'open'}));
    const path = 'appointments/' + open.id;
    assert.equal(open.is_open,1);
    assert.equal(open.queued_at,null);
    assert.ok((await api('appointments',professional,200)).some(row=>row.id === open.id && row.is_open));
    assert.ok(!(await api('appointments?view=queue',currentCashier,200)).some(row=>row.id === open.id));
    await api(path,currentCashier,404);
    await api(path + '?view=cash',currentOwner,404);
    await api(path,northCashier,404);
    await api(path + '/pay',currentCashier,404,'POST',{version:open.version,method:'pix'});
    const saved = await api(path,professional,200,'PATCH',payload(order(2),{version:open.version}));
    assert.equal(saved.is_open,1);
    assert.equal(saved.total,1400);
    now += 12 * 60 * 1000;
    const sent = await api(path,professional,200,'PATCH',payload(order(2),{state:'pending',version:saved.version}));
    assert.equal(sent.id,open.id);
    assert.equal(sent.is_open,0);
    assert.equal(sent.created_at,open.created_at);
    assert.equal(sent.queued_at,now);
    const queue = await api('appointments?view=queue',currentCashier,200);
    assert.equal(queue.at(-1).id,sent.id);
    await api(path,professional,409,'PATCH',payload(order(2),{state:'open',version:sent.version}));
    await api(path + '/pay',currentCashier,409,'POST',{version:saved.version,method:'pix'});
    const paid = await api(path + '/pay',currentCashier,200,'POST',{version:sent.version,method:'pix'});
    assert.equal(paid.paid_at,now);
  });
  await t.test('estoque configurável, movimentações e concorrência', async () => {
    db.prepare('INSERT INTO users(id,shop_id,name,email,password,role) VALUES(?,?,?,?,?,?)')
      .run(99,1,'Segundo Barbeiro','99@test.com',password,'barber');
    const [currentOwner,professional,secondBarber,currentCashier,currentNorthOwner] =
      await Promise.all([1,4,99,3,5].map(login));
    await add(currentOwner,'product','Coca-Cola',700);
    await add(currentOwner,'product','Gel',900);
    const catalog = await api('catalog?all=1',currentOwner,200);
    const drink = catalog.find(item=>item.name === 'Coca-Cola');
    const gel = catalog.find(item=>item.name === 'Gel');
    assert.equal(drink.tracked,0);
    assert.equal(drink.stock_version,0);
    await api('stock',professional,403);
    await api('stock',currentCashier,403);
    const patch = (product,stock,cookie=currentOwner,status=200) => api('catalog/' + product.id,cookie,status,'PATCH',
      {name:product.name,price:product.price,active:true,stock});
    const config = {tracked:true,cost:1000,quantity:3,maximum:10,minimum:3,version:0};
    await patch(drink,{...config,cost:null},currentOwner,400);
    await patch(drink,{...config,maximum:0},currentOwner,400);
    await patch(drink,{...config,minimum:11},currentOwner,400);
    await patch(drink,{...config,quantity:-1},currentOwner,400);
    await patch(drink,{...config,quantity:1.5},currentOwner,400);
    await patch(drink,config,currentNorthOwner,404);
    await patch(drink,config,professional,403);

    const line = (product,quantity) => ({catalog_id:product.id,quantity});
    const legacy = await api('appointments',professional,201,'POST',payload([line(drink,2)],{state:'open'}));
    await patch(drink,{tracked:false,cost:null,version:0});
    await patch(drink,{...config,version:1});
    await patch(gel,{...config,cost:500,quantity:0,maximum:12,minimum:2});
    const saldo = product => db.prepare('SELECT quantity,version FROM product_stock WHERE shop_id=1 AND product_id=?').get(product.id);
    const move = (product,operation,quantity,reason,cookie=currentOwner,status=200,version=saldo(product).version) =>
      api('stock/' + product.id + '/movements',cookie,status,'POST',{operation,quantity,reason,version});
    const movements = product => db.prepare('SELECT delta,user_id,appointment_id,occurred_at FROM stock_movements WHERE shop_id=1 AND product_id=? ORDER BY id').all(product.id);
    const stock = await api('stock',currentOwner,200);
    assert.equal(stock.reduce((sum,row)=>sum+(row.quantity <= row.minimum ? (row.maximum-row.quantity)*row.cost : 0),0),13000);
    assert.deepEqual(await api('stock',currentNorthOwner,200),[]);
    assert.deepEqual(movements(drink).map(row=>row.delta),[3]);
    assert.equal(movements(drink)[0].user_id,1);
    assert.equal(movements(drink)[0].occurred_at,now);

    const update = (row,items,state,status=200) => api('appointments/' + row.id,professional,status,'PATCH',
      payload(items,{version:row.version,state}));
    const reducedLegacy = await update(legacy,[line(drink,1)],'open');
    assert.equal(saldo(drink).quantity,3);
    const unchangedLegacy = await update(reducedLegacy,[line(drink,1)],'pending');
    assert.equal(saldo(drink).quantity,3);
    assert.equal(unchangedLegacy.is_open,0);

    const openBody = payload([line(drink,1)],{state:'open',request_key:'estoque-reenvio-em-aberto'});
    const open = await api('appointments',professional,201,'POST',openBody);
    const retry = await api('appointments',professional,201,'POST',openBody);
    assert.equal(open.id,retry.id);
    assert.equal(saldo(drink).quantity,2);
    await api('appointments',professional,409,'POST',{...openBody,customer:'Outro Nome'});
    await patch(drink,{...config,version:2},currentOwner,409);
    const savedMore = await update(open,[line(drink,2)],'open');
    assert.equal(saldo(drink).quantity,1);
    const notEnough = await update(savedMore,[line(drink,1),line(gel,1)],'open',422);
    assert.match(notEnough.error,/Estoque insuficiente para Gel/);
    assert.equal(saldo(drink).quantity,1);
    assert.equal((await api('appointments/' + open.id,professional,200)).version,savedMore.version);
    const reduced = await update(savedMore,[line(drink,1)],'open');
    assert.equal(saldo(drink).quantity,2);
    const noChange = await update(reduced,[line(drink,1)],'pending');
    assert.equal(saldo(drink).quantity,2);
    await api('appointments/' + noChange.id + '/pay',currentCashier,200,'POST',{version:noChange.version,method:'pix'});
    assert.equal(saldo(drink).quantity,2);
    await update(noChange,[line(drink,1)],'pending',409);

    const direct = await api('appointments',professional,201,'POST',payload([line(drink,2)]));
    assert.equal(saldo(drink).quantity,0);
    const directReduction = await update(direct,[line(drink,1)],'pending');
    assert.equal(saldo(drink).quantity,1);
    const error = await update(directReduction,[line(drink,3)],'pending',422);
    assert.equal(error.error,'Estoque insuficiente para Coca-Cola. Disponível: 1 unidade.');
    await patch(drink,{tracked:false,cost:null,version:saldo(drink).version});
    assert.ok(!(await api('stock',currentOwner,200)).some(row=>row.id === drink.id));
    await update(directReduction,[line({id:id('Barba')},1)],'pending');
    assert.equal(saldo(drink).quantity,2);
    await patch(drink,{...config,version:saldo(drink).version},currentOwner,400);
    await patch(drink,{...config,quantity:undefined,version:saldo(drink).version});
    const beforeEntry = saldo(drink).version;
    await move(drink,'entry',10,undefined,currentNorthOwner,404);
    await move(drink,'entry',10,undefined,professional,403);
    await move(drink,'entry',10);
    await move(drink,'entry',10,undefined,currentOwner,409,beforeEntry);
    assert.equal(saldo(drink).quantity,12);
    assert.equal(movements(drink).at(-1).delta,10);
    assert.equal(movements(drink).at(-1).appointment_id,null);
    await move(drink,'adjustment',1,'   ',currentOwner,400);
    await move(drink,'adjustment',1,'Contagem física');
    assert.equal(movements(drink).at(-1).delta,-11);
    const report = await api('stock/movements?type=adjustment&product=' + drink.id,currentOwner,200);
    assert.deepEqual(report.map(row => [row.delta,row.before,row.after,row.reason]),[['-11','12','1','Contagem física']]);
    assert.deepEqual(await api('stock/movements?product=' + drink.id,currentNorthOwner,200),[]);
    assert.deepEqual(await api('stock/sales?product=' + drink.id,currentOwner,200),[{name:drink.name,quantity:'1'}]);

    const results = await Promise.all([professional,secondBarber].map((cookie,index) =>
      request('/api/appointments',cookie,[201,422],'POST',
        payload([line(drink,1)],{request_key:'disputa-ultima-unidade-' + index}))));
    assert.deepEqual(results.map(row=>row.status).sort(),[201,422]);
    assert.equal(saldo(drink).quantity,0);
    const winner = results.find(row=>row.status === 201).data;
    assert.equal(movements(drink).at(-1).appointment_id,winner.id);
    assert.equal(movements(drink).at(-1).user_id,winner.barber_id);
    assert.equal(movements(drink).at(-1).delta,-1);

    const received = [drink,gel].map(product => ({product_id:product.id,quantity:3,version:saldo(product).version}));
    const stale = [received[0],{...received[1],version:received[1].version - 1}];
    await api('stock/entries',currentOwner,409,'POST',{items:stale});
    assert.equal(saldo(drink).quantity,0);
    assert.equal(saldo(gel).quantity,0);
    await api('stock/entries',professional,403,'POST',{items:received});
    await api('stock/entries',currentOwner,200,'POST',{items:received});
    assert.equal(saldo(drink).quantity,3);
    assert.equal(saldo(gel).quantity,3);
    const entry = {operation:'entry',version:saldo(gel).version,quantity:1};
    await api('stock/' + gel.id + '/movements',currentOwner,400,'POST',{...entry,cost:-1});
    await api('stock/' + gel.id + '/movements',currentOwner,200,'POST',{...entry,cost:1234});
    assert.equal((await api('stock',currentOwner,200)).find(row => row.id === gel.id).cost,1234);
    await move(gel,'adjustment',3,'Restaurar saldo para o cenário de remoção');
    assert.equal((await api('stock',currentOwner,200)).find(row => row.id === gel.id).cost,1234);
    const removable = await api('appointments',professional,201,'POST',payload([line(drink,2),line(gel,1)],{state:'open'}));
    await update(removable,[line(gel,1)],'open');
    assert.equal(saldo(drink).quantity,3);
    assert.equal(saldo(gel).quantity,2);
    const create = (name,active,stock,status) =>
      api('catalog',currentOwner,status,'POST',{kind:'product',name,price:1500,active,stock});
    await create('Produto inválido',true,{...config,cost:null},400);
    assert.ok(!(await api('catalog?all=1',currentOwner,200)).some(row=>row.name === 'Produto inválido'));
    await create('Produto com estoque',false,{...config,quantity:5},200);
    const created = (await api('catalog?all=1',currentOwner,200)).find(row=>row.name === 'Produto com estoque');
    assert.equal(created.active,0);
    assert.equal(created.cost,1000);
    assert.equal(created.quantity,5);
    assert.deepEqual(movements(created).map(row=>row.delta),[5]);
    assert.ok(!(await api('catalog',professional,200)).some(row=>row.id === created.id));
    await create('Produto sem custo',true,{tracked:false,cost:null,version:0},200);
    await create('Produto com estoque negativo',true,{...config,quantity:0,allow_negative:true},200);
    const negative = (await api('catalog?order=frequent',professional,200))
      .find(row=>row.name === 'Produto com estoque negativo');
    assert.equal(negative.tracked,1);
    assert.equal(negative.allow_negative,1);
    assert.equal(negative.stock_quantity,0);
    assert.equal(negative.cost,undefined);
    const oversold = await api('appointments',professional,201,'POST',payload([line(negative,1001)],{state:'open'}));
    assert.equal(saldo(negative).quantity,-1001);
    const dropped = await update(oversold,[line(negative,1000)],'open');
    assert.equal(saldo(negative).quantity,-1000);
    await patch(negative,{...config,quantity:-1000,allow_negative:false,version:saldo(negative).version});
    const blocked = await update(dropped,[line(negative,1001)],'open',422);
    assert.match(blocked.error,/Disponível: 0 unidades/);
    assert.equal(saldo(negative).quantity,-1000);
    await update(dropped,[line(gel,1)],'pending');
    assert.equal(saldo(negative).quantity,0);
    assert.deepEqual(movements(negative).map(row=>row.delta),[-1001,1,1000]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
  await t.test('novos lançamentos somam no mesmo atendimento e os relatórios aceitam intervalo inclusivo', async () => {
    const [currentOwner,professional,currentCashier,otherProfessional,northOwner] = await Promise.all([1,4,3,99,5].map(login));
    await add(currentOwner,'product','Produto para acrescentar',1000);
    const drink = (await api('catalog',professional,200)).find(item=>item.name === 'Produto para acrescentar');
    await api('catalog/' + drink.id,currentOwner,200,'PATCH',{
      name:drink.name,price:1000,active:true,stock:{tracked:true,cost:500,quantity:4,maximum:10,minimum:1,version:0},
    });
    const line = (key,quantity,price) => ({catalog_id:key,quantity,expected_price:price});
    const phone = '(65) 98654-3210';
    const launch = (items,options = {}) => payload(items,{customer:'Cliente de Intervalo',phone,...options});
    const open = await api('appointments',professional,201,'POST',launch([line(drink.id,1,1000)],{state:'open'}));
    const other = await api('appointments',otherProfessional,201,'POST',launch([line(id('Barba'),1,3200)],{state:'open'}));
    assert.notEqual(other.id,open.id);
    assert.equal((await api('appointments/match?phone=65986543210',professional,200)).is_open,1);
    await api('catalog/' + drink.id,currentOwner,200,'PATCH',{name:drink.name,price:1500,active:true});
    await api('appointments',professional,409,'POST',launch([line(drink.id,1,1500)],{state:'open'}));
    const appendData = launch([line(drink.id,1,1000)],{state:'open',request_key:'merge-reenvio-produto'});
    const append = await api('appointments',professional,201,'POST',appendData);
    assert.equal(append.id,open.id);
    assert.equal(append.total,2000);
    assert.equal(append.is_open,1);
    await api('appointments',professional,201,'POST',appendData);
    const sent = await api('appointments',professional,201,'POST',launch([line(id('Barba'),1,3200)]));
    assert.equal(sent.id,open.id);
    assert.equal(sent.is_open,0);
    const latest = await api('appointments',professional,201,'POST',launch([line(drink.id,1,1000)]));
    assert.equal(latest.id,open.id);
    assert.equal(latest.queued_at,sent.queued_at);
    assert.equal(latest.total,6200);
    assert.equal(db.prepare('SELECT quantity FROM product_stock WHERE shop_id=1 AND product_id=?').get(drink.id).quantity,1);
    await api('appointments/' + sent.id + '/pay',currentCashier,409,'POST',{version:sent.version,method:'pix'});
    const before = (await api('revenue?from=2026-12-01&to=2026-12-01',professional,200)).total;
    await api('appointments/' + latest.id + '/pay',currentCashier,200,'POST',{version:latest.version,method:'pix'});
    const newVisit = await api('appointments',professional,201,'POST',launch([line(id('Barba'),1,3200)]));
    assert.notEqual(newVisit.id,latest.id);

    const day = '2026-12-01';
    const range = 'from=2026-11-30&to=' + day;
    const report = await api('revenue?' + range,professional,200);
    assert.equal(report.granularity,'day');
    assert.equal(report.points.find(point=>point.key === day).total,before + 3200);
    assert.deepEqual((await api('my-history?' + range + '&name=intervalo',professional,200)).map(row=>row.id),[latest.id]);
    assert.ok((await api('appointments?view=history&' + range,currentOwner,200)).some(row=>row.id === latest.id));
    assert.deepEqual(await api('appointments?view=history&' + range,northOwner,200),[]);
    assert.ok(!(await api('appointments?view=history&from=2026-11-30&to=2026-11-30',currentOwner,200))
      .some(row=>row.id === latest.id));
    await api('revenue?from=2026-12-01&to=2026-11-30',professional,400);
    await api('my-history?from=2026-02-30&to=2026-12-01',professional,400);
    assert.equal((await api('revenue?from=2026-01-01&to=2026-12-31',professional,200)).granularity,'month');
  });
  await t.test('cancelamento em aberto mantém auditoria e devolve apenas as baixas registradas', async () => {
    const [currentOwner,barber,cashier,otherBarber,northOwner] = await Promise.all([1,4,3,99,5].map(login));
    await add(currentOwner,'product','Produto para cancelar',900);
    const product = (await api('catalog',barber,200)).find(item=>item.name === 'Produto para cancelar');
    const line = {catalog_id:product.id,quantity:2};
    const service = {catalog_id:id('Barba'),quantity:1};
    const patchStock = stock => api('catalog/' + product.id,currentOwner,200,'PATCH',{
      name:product.name,price:900,active:true,stock,
    });
    const stock = {tracked:true,cost:500,quantity:5,maximum:10,minimum:2,version:0};
    await patchStock(stock);
    const phone = '65987650678';
    const open = await api('appointments',barber,201,'POST',payload([line,service],{phone,state:'open'}));
    assert.deepEqual(open.stock_returns,[{name:product.name,quantity:2}]);
    const path = 'appointments/' + open.id;
    const cancel = (row,cookie,status,reason = 'Cliente desistiu') =>
      api('appointments/' + row.id + '/cancel',cookie,status,'POST',{reason,version:row.version});
    await cancel(open,barber,400,'   ');
    await cancel(open,cashier,403);
    await cancel(open,otherBarber,404);
    await cancel(open,northOwner,404);
    await patchStock({tracked:false,cost:null,version:2});
    const repeated = await Promise.all([1,2].map(() => request('/api/' + path + '/cancel',barber,[200,409],
      'POST',{reason:'Cliente desistiu',version:open.version})));
    assert.deepEqual(repeated.map(result=>result.status).sort(),[200,409]);
    const moves = db.prepare('SELECT delta,user_id FROM stock_movements WHERE shop_id=1 AND appointment_id=? ORDER BY id').all(open.id);
    assert.deepEqual(moves.map(record=>[record.delta,record.user_id]),[[-2,4],[2,4]]);
    assert.equal(db.prepare('SELECT quantity FROM product_stock WHERE shop_id=1 AND product_id=?').get(product.id).quantity,5);
    const old = await api(path,barber,200);
    assert.equal(old.cancelled_at,now);
    assert.equal(old.cancelled_by,4);
    assert.equal(old.cancellation_reason,'Cliente desistiu');
    assert.deepEqual(old.stock_returns,[]);
    assert.ok(!(await api('appointments',barber,200)).some(row=>row.id === open.id));
    assert.equal(await api('appointments/match?phone=' + phone,barber,200),null);
    await api(path,barber,409,'PATCH',payload([line],{version:old.version,state:'pending'}));

    const serviceOnly = await api('appointments',barber,201,'POST',payload([service],{phone,state:'open'}));
    assert.notEqual(serviceOnly.id,open.id);
    assert.deepEqual(serviceOnly.stock_returns,[]);
    await cancel(serviceOnly,barber,200);
    assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements WHERE appointment_id=?').get(serviceOnly.id).n,0);

    const pending = await api('appointments',barber,201,'POST',payload([service]));
    await cancel(pending,barber,403);
    const paid = await api('appointments/' + pending.id + '/pay',cashier,200,'POST',{version:pending.version,method:'pix'});
    await cancel(paid,barber,409);
    const config = {tracked:true,cost:500,quantity:5,maximum:10,minimum:2,version:4};
    await patchStock(config);
    const queued = await api('appointments',barber,201,'POST',payload([line],{customer:'Cancelamento Na Fila'}));
    const details = await api('appointments/' + queued.id + '?view=cash',currentOwner,200);
    assert.deepEqual(details.stock_returns,[{name:product.name,quantity:2}]);
    await cancel(queued,cashier,403);
    await cancel(queued,barber,403);
    const responses = await Promise.all([
      request('/api/appointments/' + queued.id + '/cancel',currentOwner,[200,409],
        'POST',{reason:'Erro no lançamento',version:queued.version}),
      request('/api/appointments/' + queued.id + '/pay',cashier,[200,409],
        'POST',{method:'pix',version:queued.version}),
    ]);
    assert.deepEqual(responses.map(result=>result.status).sort(),[200,409]);
    let forHistory = queued;
    if (responses[0].status !== 200) {
      forHistory = await api('appointments',barber,201,'POST',payload([line],{customer:'Outro Cancelamento'}));
      await cancel(forHistory,currentOwner,200,'Erro no lançamento');
    }
    const history = await api('appointments?view=history',cashier,200);
    const historicalOpen = history.find(row=>row.id === open.id);
    const historicalPending = history.find(row=>row.id === forHistory.id);
    assert.equal(historicalOpen.is_open,1);
    assert.equal(historicalOpen.cancellation_reason,'Cliente desistiu');
    assert.equal(historicalPending.is_open,0);
    assert.equal(historicalPending.cancellation_reason,'Erro no lançamento');
    assert.equal(historicalPending.cancelled_by,1);
    assert.equal((await api(path + '?view=cash',cashier,200)).cancellation_reason,'Cliente desistiu');
    assert.ok(!(await api('appointments?view=queue',cashier,200)).some(row=>row.id === forHistory.id));
    const ownHistory = await api('my-history',barber,200);
    assert.ok(ownHistory.some(row=>row.id === open.id));
    assert.ok(!ownHistory.some(row=>row.id === forHistory.id));
    const ownerHistory = await api('appointments?view=history&from=2026-12-01&to=2026-12-01',currentOwner,200);
    assert.ok(ownerHistory.some(row=>row.id === forHistory.id));
    assert.ok(!(await api('appointments?view=history',northOwner,200)).some(row=>row.id === forHistory.id));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
  await t.test('líder diário usa serviços pagos e desempata pelo nome', async () => {
    db.prepare('INSERT INTO shops(id,name,timezone) VALUES(?,?,?)').run(3,'Barbearia Ranking','America/Cuiaba');
    const addUser = db.prepare('INSERT INTO users(id,shop_id,name,email,password,role) VALUES(?,3,?,?,?,?)');
    for (const [id,name,role] of [[101,'Dono','owner'],[102,'Bruno','barber'],[103,'Álvaro','barber'],[104,'Caixa','cashier']]) {
      addUser.run(id,name,id + '@test.com',password,role);
    }
    const [owner,bruno,alvaro,cashier] = await Promise.all([101,102,103,104].map(login));
    const rank = () => api('barbers?rank=today',owner,200);
    assert.equal((await rank()).leader,103);
    await api('barbers?rank=today',cashier,403);
    await add(owner,'service','Corte Ranking',3000);
    await add(owner,'product','Produto Ranking',9000);
    const catalog = await api('catalog',bruno,200);
    const service = catalog.find(row=>row.kind === 'service').id;
    const product = catalog.find(row=>row.kind === 'product').id;
    const sell = async (cookie,items) => {
      const saved = await api('appointments',cookie,201,'POST',payload(items));
      return api('appointments/' + saved.id + '/pay',cashier,200,'POST',{method:'pix',version:saved.version});
    };
    const brunoSale = await sell(bruno,[{catalog_id:service,quantity:1},{catalog_id:product,quantity:1}]);
    const ranking = await rank();
    assert.equal(ranking.leader,102);
    assert.deepEqual(ranking.barbers.map(row=>row.name),['Álvaro','Bruno','Dono']);
    await sell(alvaro,[{catalog_id:service,quantity:1}]);
    const range = 'from=2026-12-01&to=2026-12-01';
    const report = await api('revenue?' + range,owner,200);
    assert.equal(report.total,15000);
    assert.deepEqual((await api('barber-history?barber=102&' + range,owner,200)).map(row=>row.id),[brunoSale.id]);
    assert.deepEqual(await api('barber-history?barber=102&from=2026-11-30&to=2026-11-30',owner,200),[]);
    await api('barber-history?barber=102&' + range,bruno,403);
    await api('barber-history?barber=4&' + range,owner,404);
    assert.equal((await rank()).leader,103);
    await api('appointments',bruno,201,'POST',payload([{catalog_id:service,quantity:2}]));
    assert.equal((await rank()).leader,103);
    const future = await sell(bruno,[{catalog_id:service,quantity:2}]);
    db.prepare('UPDATE appointments SET paid_at = ? WHERE id = ?').run(now + 60000,future.id);
    assert.equal((await rank()).leader,103);
  });
});
























