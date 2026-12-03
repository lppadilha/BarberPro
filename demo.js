import { openDatabase, hashPassword, transaction } from './database.js';
if (process.env.NODE_ENV === 'production') throw new Error('Dados de demonstração são exclusivos do ambiente local.');
const db = openDatabase();
transaction(db, () => {
  for (const [slug, shop] of [['centro','BarberPro Centro'], ['norte','BarberPro Norte']]) {
    if (db.prepare('SELECT id FROM users WHERE email = ?').get('dono@' + slug + '.test')) continue;
    const { lastInsertRowid: id } = db.prepare('INSERT INTO shops(name,timezone) VALUES(?,?)').run(shop, 'America/Cuiaba');
    for (const [role, name, email] of [['owner','Rafael Costa','dono'],['barber','Lucas Silva','barbeiro'],['cashier','Marina Rocha','caixa']]) {
      const user = db.prepare('INSERT INTO users(shop_id,name,email,password,role) VALUES(?,?,?,?,?)')
        .run(id,name,email + '@' + slug + '.test',hashPassword('BarberPro123!'),role).lastInsertRowid;
      if (role === 'owner') db.prepare('INSERT INTO shop_principals(shop_id,user_id) VALUES(?,?)').run(id,user);
    }
    for (const [kind,name,price] of [['service','Corte clássico',4500],['service','Barba completa',3000],['product','Pomada modeladora',3500]]) {
      db.prepare('INSERT INTO catalog(shop_id,kind,name,price) VALUES(?,?,?,?)').run(id,kind,name,price);
    }
  }
  const center = db.prepare('SELECT shop_id FROM users WHERE email = ?').get('dono@centro.test');
  for (const [username,name,role] of [
    ['admin','Administrador','owner'],
    ['barbeiro','Barbeiro de teste','barber'],
    ['caixa','Caixa de teste','cashier'],
  ]) {
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(username)) continue;
    db.prepare('INSERT INTO users(shop_id,name,email,password,role) VALUES(?,?,?,?,?)')
      .run(center.shop_id,name,username,hashPassword(username),role);
  }
});
db.close();
console.log('Demonstração pronta. Consulte o README para os acessos.');


