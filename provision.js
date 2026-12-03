import { randomBytes } from 'node:crypto';
import { openDatabase, transaction, hashPassword } from './database.js';

const [command,...args] = process.argv.slice(2);
const valid = (value,max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
if (!['shop','user'].includes(command)) {
  console.error('node provision.js shop "Nome da barbearia" America/Cuiaba\n'
    + 'node provision.js user ID dono|barbeiro|caixa "Nome" email@exemplo.com');
  process.exit(1);
}
const db = openDatabase();
try {
  if (command === 'shop') {
    const [name,timezone] = args;
    if (args.length !== 2 || !valid(name,120) || !valid(timezone,100)) throw new Error('Informe o nome e o fuso IANA.');
    new Intl.DateTimeFormat('pt-BR',{timeZone:timezone});
    const { lastInsertRowid } = db.prepare('INSERT INTO shops(name,timezone) VALUES(?,?)').run(name.trim(),timezone);
    console.log('ID da barbearia:',lastInsertRowid);
  } else {
    const [id,profile,name,email] = args;
    const roles = new Map([['dono','owner'],['barbeiro','barber'],['caixa','cashier']]);
    if (args.length !== 4 || !Number.isSafeInteger(Number(id)) || !roles.has(profile)
      || !valid(name,120) || !valid(email,254) || !/^\S+@\S+\.\S+$/.test(email)) {
      throw new Error('Informe ID da barbearia, perfil, nome e e-mail válido.');
    }
    const password = randomBytes(24).toString('base64url');
    transaction(db,() => {
      if (!db.prepare('SELECT id FROM shops WHERE id = ?').get(Number(id))) throw new Error('Barbearia não encontrada.');
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase())) throw new Error('E-mail já cadastrado.');
      const user = db.prepare('INSERT INTO users(shop_id,name,email,password,role) VALUES(?,?,?,?,?)')
        .run(Number(id),name.trim(),email.toLowerCase(),hashPassword(password),roles.get(profile)).lastInsertRowid;
      if (profile === 'dono') db.prepare('INSERT OR IGNORE INTO shop_principals(shop_id,user_id) VALUES(?,?)').run(Number(id),user);
    });
    console.log('Credencial criada para',email.toLowerCase());
    console.log('Senha gerada:',password);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
