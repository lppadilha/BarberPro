import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { customerPhoneKey } from './public/customer-name.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const stockSchema = `
    CREATE TABLE IF NOT EXISTS product_stock (
      shop_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      tracked INTEGER NOT NULL CHECK(tracked IN (0,1)),
      cost INTEGER CHECK(cost >= 0), quantity INTEGER NOT NULL,
      maximum INTEGER CHECK(maximum > 0), minimum INTEGER CHECK(minimum >= 0 AND minimum <= maximum),
      version INTEGER NOT NULL, allow_negative INTEGER NOT NULL DEFAULT 0 CHECK(allow_negative IN (0,1)),
      PRIMARY KEY(shop_id,product_id),
      FOREIGN KEY(shop_id,product_id) REFERENCES catalog(shop_id,id),
      CHECK(tracked = 0 OR (cost IS NOT NULL AND maximum IS NOT NULL AND minimum IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      delta INTEGER NOT NULL CHECK(delta <> 0), occurred_at INTEGER NOT NULL, user_id INTEGER NOT NULL,
      appointment_id INTEGER, revision INTEGER NOT NULL,
      FOREIGN KEY(shop_id,product_id) REFERENCES product_stock(shop_id,product_id),
      FOREIGN KEY(shop_id,user_id) REFERENCES users(shop_id,id),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id),
      UNIQUE(shop_id,appointment_id,product_id,revision)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS stock_catalog_movement ON stock_movements(shop_id,product_id,revision)
      WHERE appointment_id IS NULL;
`;

export function openDatabase(path = process.env.DB_PATH || 'data/barberpro.sqlite') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA recursive_triggers = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS shops (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES shops(id),
      name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner','barber','cashier')), UNIQUE(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS platform_admins (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_sessions (
      token TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES platform_admins(id),
      expires INTEGER NOT NULL, shop_id INTEGER REFERENCES shops(id)
    );
    CREATE TABLE IF NOT EXISTS platform_shop_actors (
      admin_id INTEGER NOT NULL REFERENCES platform_admins(id), shop_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL UNIQUE, PRIMARY KEY(admin_id,shop_id),
      FOREIGN KEY(shop_id,user_id) REFERENCES users(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS shop_principals (
      shop_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE,
      FOREIGN KEY(shop_id,user_id) REFERENCES users(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS platform_activity (
      id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES platform_admins(id),
      shop_id INTEGER NOT NULL REFERENCES shops(id), method TEXT NOT NULL, path TEXT NOT NULL,
      occurred_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id),
      phone_key TEXT NOT NULL, ip_key TEXT NOT NULL, code_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS password_reset_phone ON password_resets(phone_key,created_at);
    CREATE INDEX IF NOT EXISTS password_reset_ip ON password_resets(ip_key,created_at);
    CREATE INDEX IF NOT EXISTS password_reset_time ON password_resets(created_at);
    CREATE TABLE IF NOT EXISTS catalog (
      id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES shops(id),
      kind TEXT NOT NULL CHECK(kind IN ('service','product')), name TEXT NOT NULL,
      price INTEGER NOT NULL CHECK(price >= 0), active INTEGER NOT NULL DEFAULT 1, UNIQUE(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES shops(id),
      name TEXT NOT NULL, name_key TEXT NOT NULL, phone TEXT NOT NULL, phone_digits TEXT NOT NULL,
      UNIQUE(shop_id,name_key,phone_digits)
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, barber_id INTEGER NOT NULL,
      customer TEXT NOT NULL, phone TEXT NOT NULL, created_at INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, paid_at INTEGER, paid_by INTEGER,
      method TEXT CHECK(method IN ('card','pix','cash')),
      UNIQUE(shop_id,id),
      FOREIGN KEY(shop_id,barber_id) REFERENCES users(shop_id,id),
      FOREIGN KEY(shop_id,paid_by) REFERENCES users(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS items (
      shop_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL, catalog_id INTEGER NOT NULL,
      kind TEXT NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL, quantity INTEGER NOT NULL,
      PRIMARY KEY(appointment_id,catalog_id),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id),
      FOREIGN KEY(shop_id,catalog_id) REFERENCES catalog(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS appointment_payments (
      shop_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL,
      method TEXT NOT NULL CHECK(method IN ('card','pix','cash')),
      amount INTEGER NOT NULL CHECK(amount >= 0),
      PRIMARY KEY(appointment_id,method),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS appointment_edits (
      shop_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL, version INTEGER NOT NULL,
      changes TEXT NOT NULL,
      PRIMARY KEY(appointment_id,version),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id)
    );
    ${stockSchema}
    CREATE TABLE IF NOT EXISTS appointment_cancellations (
      shop_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      cancelled_at INTEGER NOT NULL, reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
      PRIMARY KEY(shop_id,appointment_id),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id),
      FOREIGN KEY(shop_id,user_id) REFERENCES users(shop_id,id)
    );
    CREATE TABLE IF NOT EXISTS appointment_requests (
      shop_id INTEGER NOT NULL, user_id INTEGER NOT NULL, request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, appointment_id INTEGER NOT NULL,
      PRIMARY KEY(shop_id,user_id,request_key),
      FOREIGN KEY(shop_id,user_id) REFERENCES users(shop_id,id),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id)
    );
    CREATE INDEX IF NOT EXISTS appointment_shop_paid ON appointments(shop_id, paid_at);
    CREATE TABLE IF NOT EXISTS session_receipts (
      session_token TEXT NOT NULL, shop_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY(session_token,shop_id),
      FOREIGN KEY(shop_id,appointment_id) REFERENCES appointments(shop_id,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS session_receipts_age ON session_receipts(recorded_at);
    CREATE INDEX IF NOT EXISTS appointment_shop_barber ON appointments(shop_id, barber_id);
    CREATE INDEX IF NOT EXISTS appointment_shop_receiver ON appointments(shop_id, paid_by, paid_at);
  `);
  migrateDatabase(db);
  return db;
}

function migrateDatabase(db) {
  transaction(db,() => {
    if (!db.prepare('PRAGMA table_info(platform_admins)').all().some(column => column.name === 'username')) {
      db.exec(`
        ALTER TABLE platform_admins ADD COLUMN username TEXT COLLATE NOCASE;
        ALTER TABLE platform_admins ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1));
        ALTER TABLE platform_admins ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0 CHECK(local_only IN (0,1));
        CREATE UNIQUE INDEX platform_admin_username ON platform_admins(username);
        CREATE UNIQUE INDEX platform_admin_primary ON platform_admins(is_primary) WHERE is_primary = 1;
        CREATE TRIGGER platform_admin_primary_update BEFORE UPDATE ON platform_admins
          WHEN OLD.is_primary = 1 BEGIN SELECT RAISE(ABORT,'Administrador máximo protegido'); END;
        CREATE TRIGGER platform_admin_primary_delete BEFORE DELETE ON platform_admins
          WHEN OLD.is_primary = 1 BEGIN SELECT RAISE(ABORT,'Administrador máximo protegido'); END;
      `);
    }
    if (!db.prepare('PRAGMA table_info(product_stock)').all().some(column => column.name === 'allow_negative')) {
      db.exec(`
        CREATE TEMP TABLE stock_movements_migration AS SELECT * FROM stock_movements;
        DROP TABLE stock_movements;
        ALTER TABLE product_stock RENAME TO product_stock_legacy;
        ${stockSchema}
        INSERT INTO product_stock(shop_id,product_id,tracked,cost,quantity,maximum,minimum,version)
          SELECT shop_id,product_id,tracked,cost,quantity,maximum,minimum,version FROM product_stock_legacy;
        INSERT INTO stock_movements SELECT * FROM stock_movements_migration;
        DROP TABLE stock_movements_migration;
        DROP TABLE product_stock_legacy;
      `);
    }
    if (!db.prepare('PRAGMA table_info(stock_movements)').all().some(column => column.name === 'operation')) {
      db.exec(`
        ALTER TABLE stock_movements ADD COLUMN operation TEXT CHECK(operation IN ('initial','entry','adjustment'));
        ALTER TABLE stock_movements ADD COLUMN reason TEXT;
        CREATE INDEX stock_movement_history ON stock_movements(shop_id,product_id,id);
      `);
    }
    const appointmentColumns = db.prepare('PRAGMA table_info(appointments)').all();
    if (!appointmentColumns.some(column => column.name === 'is_open')) {
      db.exec(`
        ALTER TABLE appointments ADD COLUMN is_open INTEGER NOT NULL DEFAULT 0 CHECK(is_open IN (0,1));
        ALTER TABLE appointments ADD COLUMN queued_at INTEGER;
      `);
    }
    if (!appointmentColumns.some(column => column.name === 'is_direct')) {
      db.exec('ALTER TABLE appointments ADD COLUMN is_direct INTEGER NOT NULL DEFAULT 0 CHECK(is_direct IN (0,1))');
    }
    const userColumns = db.prepare('PRAGMA table_info(users)').all();
    if (!userColumns.some(column => column.name === 'deleted_at')) {
      db.exec('ALTER TABLE users ADD COLUMN deleted_at INTEGER');
    }
    if (!userColumns.some(column => column.name === 'phone')) {
      db.exec('ALTER TABLE users ADD COLUMN phone TEXT; CREATE UNIQUE INDEX users_phone ON users(phone)');
    }
    if (!userColumns.some(column => column.name === 'can_cashier')) {
      db.exec("ALTER TABLE users ADD COLUMN can_cashier INTEGER NOT NULL DEFAULT 0 CHECK(can_cashier IN (0,1) AND (can_cashier = 0 OR role = 'barber'))");
    }
    if (!db.prepare('PRAGMA table_info(catalog)').all().some(column => column.name === 'deleted_at')) {
      db.exec('ALTER TABLE catalog ADD COLUMN deleted_at INTEGER');
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'customers_shop_phone'").get()) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS customer_merged_records (
          original_id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
          name TEXT NOT NULL, name_key TEXT NOT NULL, phone TEXT NOT NULL, phone_digits TEXT NOT NULL
        );
      `);
      const identities = new Map();
      const archive = db.prepare('INSERT INTO customer_merged_records VALUES(?,?,?,?,?,?)');
      const remove = db.prepare('DELETE FROM customers WHERE id = ?');
      for (const customer of db.prepare('SELECT * FROM customers ORDER BY id').all()) {
        const phone = customerPhoneKey(customer.phone);
        const key = customer.shop_id + ':' + phone;
        const existing = identities.get(key);
        if (existing) {
          archive.run(customer.id,existing.id,customer.name,customer.name_key,customer.phone,customer.phone_digits);
          remove.run(customer.id);
          existing.latest = customer;
        } else {
          identities.set(key,{id:customer.id,phone,latest:customer});
        }
      }
      const update = db.prepare('UPDATE customers SET phone_digits = ?, name = ?, name_key = ? WHERE id = ?');
      for (const {id,phone,latest} of identities.values()) update.run(phone,latest.name,latest.name_key,id);
      db.exec('CREATE UNIQUE INDEX customers_shop_phone ON customers(shop_id,phone_digits)');
    }
    if (!db.prepare('PRAGMA table_info(appointments)').all().some(column => column.name === 'customer_id')) {
      db.exec('ALTER TABLE appointments ADD COLUMN customer_id INTEGER REFERENCES customers(id)');
      const link = db.prepare(`
        UPDATE appointments SET customer_id = (SELECT id FROM customers WHERE shop_id = ? AND phone_digits = ?)
        WHERE id = ? AND shop_id = ?
      `);
      for (const row of db.prepare('SELECT id,shop_id,phone FROM appointments').iterate()) {
        link.run(row.shop_id,customerPhoneKey(row.phone),row.id,row.shop_id);
      }
    }
    db.exec(`
      INSERT OR IGNORE INTO shop_principals(shop_id,user_id)
      SELECT shop_id,min(id) FROM users WHERE role = 'owner' AND deleted_at IS NULL
        AND id NOT IN (SELECT user_id FROM platform_shop_actors) GROUP BY shop_id
    `);
    db.exec('CREATE INDEX IF NOT EXISTS appointment_open_customer ON appointments(shop_id,barber_id,customer_id) WHERE paid_at IS NULL');
  });
}

export function transaction(db, work) {
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password, stored) {
  if (!stored) return false;
  return timingSafeEqual(Buffer.from(stored), Buffer.from(hashPassword(password, stored.split(':')[0])));
}
