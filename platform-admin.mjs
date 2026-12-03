import { hashPassword, openDatabase } from './database.js';

const primary = process.argv.includes('--primary');
const localOnly = process.argv.includes('--local-only');
const email = process.env.BARBERPRO_ADMIN_EMAIL?.trim().toLowerCase() || '';
const username = process.env.BARBERPRO_ADMIN_USERNAME?.trim().toLowerCase() || null;
const password = process.env.BARBERPRO_ADMIN_PASSWORD;
if ((!email && !(primary && username)) ||
    (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
    (username && !/^[a-z0-9._-]{3,64}$/.test(username)) ||
    (localOnly && (!primary || process.env.NODE_ENV === 'production')) ||
    !password || password.length < (localOnly ? 4 : 12) || password.length > 256) {
  console.error('Informe e-mail ou usuário (para --primary) e senha de 12 a 256 caracteres. --primary --local-only aceita senha de teste em ambiente local.');
  process.exitCode = 1;
} else {
  const db = openDatabase();
  try {
    const created = db.prepare(`
      INSERT INTO platform_admins(email,username,password,is_primary,local_only)
      VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING
    `).run(email,username,hashPassword(password),Number(primary),Number(localOnly));
    if (created.changes) console.log('Administrador da plataforma cadastrado.');
    else {
      console.error('Já existe uma conta com esses dados ou já há um administrador máximo.');
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}
