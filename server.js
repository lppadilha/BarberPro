import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { titleCustomerName, customerNameKey, customerPhoneKey } from './public/customer-name.js';
import { openDatabase, transaction, hashPassword, verifyPassword } from './database.js';

const pages = {
  '/': ['owner','barber','cashier'],
  '/atendimento': ['owner','barber'],
  '/gestao': ['owner','barber'],
  '/caixa': ['owner','cashier'],
};
const demoLogins = ['admin','barbeiro','caixa'];
const sessionLifetime = 12 * 60 * 60 * 1000;
const dummyPassword = hashPassword(randomBytes(32).toString('hex'));
const digest = token => createHash('sha256').update(token).digest('hex');
const assets = {
  '/app.js': ['app.js','text/javascript'],
  '/customer-name.js': ['customer-name.js','text/javascript'],
  '/revenue-chart.js': ['revenue-chart.js','text/javascript'],
  '/style.css': ['style.css','text/css'],
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function hasRole(user,roles) {
  return roles.includes(user.role) || (user.can_cashier && roles.includes('cashier'));
}

function requireRole(user, ...roles) {
  if (!hasRole(user,roles)) fail(403, 'Você não tem acesso a esta operação.');
}

function label(value, field, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(400, 'Informe ' + field + '.');
  }
  return value.trim();
}

function integer(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, 'Valor numérico inválido.');
  return value;
}

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'Envie dados em JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) fail(413, 'Dados excedem o limite.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    fail(400, 'Dados inválidos.');
  }
}

function dayKey(timestamp, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(timestamp);
  const fields = Object.fromEntries(parts.map(part => [part.type,part.value]));
  return [fields.year + '-' + fields.month + '-' + fields.day, fields.hour];
}

const dayMs = 86400000;
const compareName = new Intl.Collator('pt-BR',{sensitivity:'base'}).compare;
const isoDay = value => new Date(value).toISOString().slice(0,10);

function parseReportDay(date) {
  const value = Date.parse(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value) || isoDay(value) !== date) {
    fail(400,'Informe datas válidas para o período.');
  }
  return value;
}

function reportPeriod(user,query,now) {
  if (query.has('from') || query.has('to')) {
    const start = parseReportDay(query.get('from'));
    const last = parseReportDay(query.get('to'));
    if (last < start) fail(400,'A data final deve ser igual ou posterior à inicial.');
    return {date:isoDay(start),period:last === start ? 'day' : 'range',start,end:last + dayMs};
  }
  const period = query.get('period') || 'day';
  if (!['day','week','month'].includes(period)) fail(400,'Período inválido.');
  const date = query.get('date') || dayKey(now,user.timezone)[0];
  const anchor = parseReportDay(date);
  const weekday = new Date(anchor).getUTCDay();
  const start = period === 'week' ? anchor - ((weekday + 6) % 7) * dayMs
    : period === 'month' ? Date.parse(date.slice(0,7) + '-01') : anchor;
  const nextMonth = new Date(start);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const end = period === 'month' ? +nextMonth : start + dayMs * (period === 'week' ? 7 : 1);
  return { date,period,start,end };
}

function revenue(db,user,query,now) {
  requireRole(user,'owner','barber');
  const {date,period,start,end} = reportPeriod(user,query,now);
  let barber = user.role === 'barber' ? user.id : null;
  if (query.has('barber')) {
    requireRole(user,'owner');
    barber = integer(Number(query.get('barber')));
    findBarber(db,user,barber);
  }
  const span = (end - start) / dayMs;
  const granularity = span === 1 ? 'hour' : span <= 92 ? 'day' : span <= 1096 ? 'month' : 'year';
  const buckets = new Map();
  if (granularity === 'hour') {
    for (let hour = 0; hour < 24; hour++) buckets.set(String(hour).padStart(2,'0'),0);
  } else if (granularity === 'day') {
    for (let day = start; day < end; day += dayMs) buckets.set(isoDay(day),0);
  } else {
    const cursor = new Date(start);
    cursor.setUTCDate(1);
    if (granularity === 'year') cursor.setUTCMonth(0);
    while (+cursor < end) {
      buckets.set(isoDay(+cursor).slice(0,granularity === 'month' ? 7 : 4),0);
      cursor.setUTCMonth(cursor.getUTCMonth() + (granularity === 'month' ? 1 : 12));
    }
  }
  const rows = db.prepare(`
    SELECT a.paid_at,SUM(i.price * i.quantity) AS total FROM appointments a
    JOIN items i ON i.shop_id = a.shop_id AND i.appointment_id = a.id
    WHERE a.shop_id = ? AND a.paid_at >= ? AND a.paid_at < ?
      AND (? IS NULL OR (a.barber_id = ? AND i.kind = 'service'))
    GROUP BY a.paid_at
  `).all(user.shop_id,start - dayMs,end + dayMs,barber,barber);
  for (const row of rows) {
    const [day,hour] = dayKey(row.paid_at,user.timezone);
    if (Date.parse(day) < start || Date.parse(day) >= end) continue;
    const key = granularity === 'hour' ? hour : day.slice(0,granularity === 'year' ? 4 : granularity === 'month' ? 7 : 10);
    buckets.set(key,buckets.get(key) + row.total);
  }
  const points = [...buckets].map(([key,total]) => ({ key,total }));
  return {date,period,granularity,points,total:points.reduce((sum,point) => sum + point.total,0)};
}

function findBarber(db,user,id,assigning = false) {
  const professional = db.prepare(`
    SELECT role FROM users u WHERE shop_id = ? AND id = ? AND
      ((role IN ('barber','owner') AND (? = 0 OR deleted_at IS NULL))
      OR (? = 0 AND EXISTS(SELECT 1 FROM appointments a WHERE a.shop_id = u.shop_id AND a.barber_id = u.id)))
  `).get(user.shop_id,id,Number(assigning),Number(assigning));
  if (!professional) {
    fail(404, 'Barbeiro não encontrado.');
  }
  return professional;
}

const appointmentQuery = `
  SELECT a.*, b.name AS barber, u.name AS receiver, cancellation.cancelled_at,
    cancellation.user_id AS cancelled_by,cancellation.reason AS cancellation_reason, canceller.name AS canceller,
    EXISTS(SELECT 1 FROM appointment_edits WHERE shop_id = a.shop_id AND appointment_id = a.id) AS has_edits,
    (SELECT json_group_array(json_object('method',method,'amount',amount))
      FROM appointment_payments WHERE shop_id = a.shop_id AND appointment_id = a.id) AS payment_data,
    (SELECT SUM(price * quantity) FROM items WHERE shop_id = a.shop_id AND appointment_id = a.id) AS total
  FROM appointments a JOIN users b ON b.shop_id = a.shop_id AND b.id = a.barber_id
  LEFT JOIN users u ON u.shop_id = a.shop_id AND u.id = a.paid_by
  LEFT JOIN appointment_cancellations cancellation ON cancellation.shop_id = a.shop_id AND cancellation.appointment_id = a.id
  LEFT JOIN users canceller ON canceller.shop_id = cancellation.shop_id AND canceller.id = cancellation.user_id
  WHERE a.shop_id = ?
`;

function withPayments(row) {
  const {payment_data,...details} = row;
  const payments = JSON.parse(payment_data);
  if (!payments.length && row.method) payments.push({method:row.method,amount:row.total});
  return {...details,payments};
}

function appointment(db,user,id,since,fromCash = false) {
  const row = db.prepare(appointmentQuery + ' AND a.id = ?').get(user.shop_id,id);
  if (!row || (fromCash && row.is_open && row.cancelled_at === null) || (!fromCash && user.role === 'barber' && row.barber_id !== user.id)) {
    fail(404, 'Atendimento não encontrado.');
  }
  row.items = db.prepare('SELECT catalog_id, name, kind, price, quantity FROM items WHERE shop_id = ? AND appointment_id = ? ORDER BY rowid')
    .all(user.shop_id,id);
  const edits = since === undefined
    ? db.prepare('SELECT changes FROM appointment_edits WHERE shop_id = ? AND appointment_id = ? ORDER BY version DESC LIMIT 1').all(user.shop_id,id)
    : db.prepare('SELECT changes FROM appointment_edits WHERE shop_id = ? AND appointment_id = ? AND version > ? ORDER BY version').all(user.shop_id,id,since);
  const stockReturns = row.paid_at === null && row.cancelled_at === null && (row.is_open || user.role === 'owner') ? db.prepare(`
    SELECT i.name,-sum(m.delta) AS quantity
    FROM stock_movements m JOIN items i ON i.shop_id = m.shop_id AND i.appointment_id = m.appointment_id
      AND i.catalog_id = m.product_id
    WHERE m.shop_id = ? AND m.appointment_id = ?
    GROUP BY m.product_id,i.name HAVING sum(m.delta) < 0
    ORDER BY i.name
  `).all(user.shop_id,id) : [];
  return {...withPayments(row),edits:edits.map(edit => JSON.parse(edit.changes)),stock_returns:stockReturns};
}

function editChanges(current,customer,phone,lines,previous) {
  const fields = [];
  if (current.customer !== customer) fields.push({field:'Cliente',before:current.customer,after:customer});
  if (current.phone !== phone) fields.push({field:'Telefone',before:current.phone,after:phone});
  const items = [];
  const next = new Map(lines.map(item => [item.catalogId,item]));
  for (const key of new Set([...previous.keys(),...next.keys()])) {
    const before = previous.get(key);
    const after = next.get(key);
    if (before?.quantity === after?.quantity && before?.price === after?.price) continue;
    const snapshot = item => item ? {quantity:item.quantity,price:item.price} : null;
    items.push({name:(after || before).name,before:snapshot(before),after:snapshot(after)});
  }
  const total = lines.reduce((sum,item) => sum + item.price * item.quantity,0);
  return {fields,items,beforeTotal:current.total,afterTotal:total};
}

function paymentParts(body,total) {
  const methods = ['card','pix','cash'];
  const parts = body.payments === undefined ? [{method:body.method,amount:total}] : body.payments;
  if (!Array.isArray(parts) || !parts.length || parts.length > methods.length ||
      parts.some(part => !part || !methods.includes(part.method))) fail(400,'Selecione as formas de pagamento.');
  const seen = new Set();
  let sum = 0;
  for (const part of parts) {
    if (seen.has(part.method)) fail(400,'Selecione cada forma de pagamento uma vez.');
    seen.add(part.method);
    sum += integer(part.amount,total === 0 ? 0 : 1,total);
  }
  if (sum !== total) fail(400,'A soma dos pagamentos deve ser igual ao total do atendimento.');
  return parts;
}

function versionCheck(current, version) {
  if (current.cancelled_at !== null) fail(409,'Este atendimento já foi cancelado.');
  if (current.paid_at !== null) fail(409, 'Este atendimento já foi pago.');
  if (current.version !== integer(version)) fail(409, 'O atendimento foi atualizado. Confira a versão atual antes de continuar.');
}

function stockMovement(db,user,product,delta,now,revision,appointmentId = null) {
  db.prepare(`
    INSERT INTO stock_movements(shop_id,product_id,delta,occurred_at,user_id,appointment_id,revision)
    VALUES(?,?,?,?,?,?,?)
  `).run(user.shop_id,product,delta,now,user.id,appointmentId,revision);
}

function saveStock(db,user,product,input,now) {
  if (!input || typeof input.tracked !== 'boolean') fail(400,'Informe se o produto controla estoque.');
  const current = db.prepare('SELECT * FROM product_stock WHERE shop_id = ? AND product_id = ?').get(user.shop_id,product);
  const version = current?.version ?? 0;
  if (integer(input.version,0) !== version) fail(409,'O estoque mudou. Reabra o produto para conferir o saldo atual.');
  const cost = input.cost == null && !input.tracked ? null : integer(input.cost,0,100000000);
  const previous = current?.quantity ?? 0;
  if (input.allow_negative !== undefined && typeof input.allow_negative !== 'boolean') {
    fail(400,'Informe se o produto permite estoque negativo.');
  }
  const allowNegative = input.allow_negative ?? Boolean(current?.allow_negative);
  // A balance already below zero can be carried or corrected when disabling overdrafts.
  const lowest = allowNegative ? Number.MIN_SAFE_INTEGER : Math.min(0,previous);
  const quantity = input.tracked ? integer(input.quantity,lowest) : previous;
  const maximum = input.tracked ? integer(input.maximum) : current?.maximum ?? null;
  const minimum = input.tracked ? integer(input.minimum,0,maximum) : current?.minimum ?? null;
  db.prepare(`
    INSERT INTO product_stock(shop_id,product_id,tracked,cost,quantity,maximum,minimum,version,allow_negative)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(shop_id,product_id) DO UPDATE SET tracked=excluded.tracked,cost=excluded.cost,
      quantity=excluded.quantity,maximum=excluded.maximum,minimum=excluded.minimum,version=excluded.version,allow_negative=excluded.allow_negative
  `).run(user.shop_id,product,Number(input.tracked),cost,quantity,maximum,minimum,version + 1,Number(allowNegative));
  if (quantity !== previous) stockMovement(db,user,product,BigInt(quantity) - BigInt(previous),now,version + 1);
}

function adjustAppointmentStock(db,user,id,revision,now,previous,lines) {
  const next = new Map(lines.map(item => [item.catalogId,item]));
  const stock = db.prepare('SELECT tracked,quantity,allow_negative FROM product_stock WHERE shop_id = ? AND product_id = ?');
  const net = db.prepare(`
    SELECT -coalesce(sum(delta),0) AS used FROM stock_movements
    WHERE shop_id = ? AND appointment_id = ? AND product_id = ?
  `);
  const update = db.prepare(`
    UPDATE product_stock SET quantity = ?, version = version + 1 WHERE shop_id = ? AND product_id = ?
  `);
  for (const product of new Set([...previous.keys(),...next.keys()])) {
    const old = previous.get(product);
    const item = next.get(product);
    if ((item || old).kind !== 'product') continue;
    const difference = (item?.quantity ?? 0) - (old?.quantity ?? 0);
    if (!difference) continue;
    const balance = stock.get(user.shop_id,product);
    if (!balance) continue;
    // Legacy or untracked units have no registered debit to reverse.
    const delta = difference > 0 ? (balance.tracked ? -difference : 0)
      : Math.min(-difference,net.get(user.shop_id,id,product).used);
    if (!delta) continue;
    if (delta < 0 && !balance.allow_negative && -delta > balance.quantity) {
      const available = Math.max(0,balance.quantity);
      const unit = available === 1 ? ' unidade.' : ' unidades.';
      fail(422,'Estoque insuficiente para ' + item.name + '. Disponível: ' + available + unit);
    }
    const quantity = integer(balance.quantity + delta,Number.MIN_SAFE_INTEGER);
    update.run(quantity,user.shop_id,product);
    stockMovement(db,user,product,delta,now,revision,id);
  }
}

function matchingAppointment(db,user,barber,phone) {
  const candidates = db.prepare(`
    SELECT a.id,a.phone,a.customer_id,c.phone_digits FROM appointments a
    LEFT JOIN customers c ON c.shop_id = a.shop_id AND c.id = a.customer_id
    WHERE a.shop_id = ? AND a.barber_id = ? AND a.paid_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM appointment_cancellations cxl WHERE cxl.shop_id = a.shop_id AND cxl.appointment_id = a.id)
      AND (c.phone_digits = ? OR a.customer_id IS NULL)
    ORDER BY a.is_open,a.id DESC
  `).all(user.shop_id,barber,phone);
  const match = candidates.find(row => (row.phone_digits ?? customerPhoneKey(row.phone)) === phone);
  return match ? appointment(db,user,match.id) : null;
}

function saveAppointment(db,user,body,id,now) {
  requireRole(user,'owner','barber');
  return transaction(db, () => {
    const requestKey = id === null ? body.request_key : undefined;
    const fingerprint = requestKey === undefined ? null : digest(JSON.stringify(body));
    if (requestKey !== undefined) {
      if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey)) fail(400,'Identificador de operação inválido.');
      const existing = db.prepare('SELECT fingerprint,appointment_id FROM appointment_requests WHERE shop_id = ? AND user_id = ? AND request_key = ?')
        .get(user.shop_id,user.id,requestKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) fail(409,'Este envio já foi registrado. Confira a lista de atendimentos.');
        return appointment(db,user,existing.appointment_id);
      }
    }
    const editing = id !== null;
    let current = editing ? appointment(db,user,id) : null;
    if (editing) versionCheck(current,body.version);
    const barber = current?.barber_id ?? (user.role === 'owner' ? integer(body.barber_id ?? user.id) : user.id);
    if (user.role === 'barber' && body.barber_id != null && body.barber_id !== user.id) {
      fail(403,'Você só pode lançar atendimentos em seu nome.');
    }
    const professional = findBarber(db,user,barber,!editing);
    if (!editing && professional.role === 'owner' && barber !== user.id) fail(404,'Barbeiro não encontrado.');
    const customer = titleCustomerName(label(body.customer,'o nome do cliente').replace(/\s+/g,' '));
    const phone = label(body.phone,'o telefone do cliente',30);
    if (!/^[\d\s()+.-]+$/.test(phone) || phone.replace(/\D/g,'').length < 8) fail(400,'Informe um telefone válido.');
    if (!editing) current = matchingAppointment(db,user,barber,customerPhoneKey(phone));
    const appending = !editing && current !== null;
    if (appending) id = current.id;
    const state = body.state === undefined ? (editing && current.is_open ? 'open' : 'pending') : body.state;
    if (state !== 'open' && state !== 'pending') fail(400,'Status de atendimento inválido.');
    if (state === 'open' && editing && !current.is_open) fail(409,'Este atendimento já foi enviado ao caixa.');
    const isOpen = state === 'open' && (!current || Boolean(current.is_open));
    const queuedAt = isOpen ? null : current && !current.is_open
      ? (current.queued_at ?? current.created_at) : now;
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) fail(400,'Selecione de 1 a 100 itens.');
    const previous = new Map(current?.items.map(item => [item.catalog_id,item]));
    const seen = new Set();
    const lines = body.items.map(line => {
      if (!line || typeof line !== 'object') fail(400,'Item inválido.');
      const catalogId = integer(line.catalog_id);
      const amount = integer(line.quantity);
      if (seen.has(catalogId)) fail(400,'Cada item deve aparecer apenas uma vez.');
      seen.add(catalogId);
      const saved = previous.get(catalogId);
      const active = db.prepare('SELECT name,kind,price FROM catalog WHERE shop_id = ? AND id = ? AND active = 1 AND deleted_at IS NULL')
        .get(user.shop_id,catalogId);
      if ((!saved || appending) && !active) fail(400,'Um dos itens não está disponível no catálogo.');
      const quantity = integer(amount + (appending ? saved?.quantity ?? 0 : 0));
      const item = saved || active;
      const tracked = item.kind === 'product' && db.prepare(
        'SELECT tracked FROM product_stock WHERE shop_id = ? AND product_id = ?',
      ).get(user.shop_id,catalogId)?.tracked;
      if (!tracked && quantity > Math.max(999,saved?.quantity ?? 0)) fail(400,'Limite de 999 unidades por item.');
      if ((!saved || appending) && line.expected_price !== undefined && line.expected_price !== item.price) {
        fail(409,'O preço do catálogo mudou. Atualize os itens antes de enviar.');
      }
      return { ...item, catalogId, quantity };
    });
    if (appending) {
      for (const [catalogId,item] of previous) {
        if (!seen.has(catalogId)) lines.push({...item,catalogId});
      }
      if (lines.length > 100) fail(400,'Selecione de 1 a 100 itens.');
    }
    const orderTotal = lines.reduce((sum,item) => sum + BigInt(item.price) * BigInt(item.quantity),0n);
    if (orderTotal > BigInt(Number.MAX_SAFE_INTEGER)) fail(400,'O total do atendimento excede o limite.');
    const sameCustomer = current?.customer_id && current.customer === customer &&
      customerPhoneKey(current.phone) === customerPhoneKey(phone);
    const customerId = sameCustomer ? current.customer_id : db.prepare(`
      INSERT INTO customers(shop_id,name,name_key,phone,phone_digits) VALUES(?,?,?,?,?)
      ON CONFLICT(shop_id,phone_digits) DO UPDATE SET name = excluded.name, name_key = excluded.name_key
      RETURNING id
    `).get(user.shop_id,customer,customerNameKey(customer),phone,customerPhoneKey(phone)).id;
    if (current) {
      const changes = editChanges(current,customer,phone,lines,previous);
      const changed = changes.fields.length || changes.items.length;
      if (editing && Boolean(current.is_open) === isOpen && !changed) {
        return {...current,appended:false};
      }
      if (!current.is_open && changed) {
        db.prepare('INSERT INTO appointment_edits(shop_id,appointment_id,version,changes) VALUES(?,?,?,?)')
          .run(user.shop_id,id,current.version + 1,JSON.stringify(changes));
      }
      db.prepare('UPDATE appointments SET customer = ?, phone = ?, customer_id = ?, is_open = ?, queued_at = ?, version = version + 1 WHERE shop_id = ? AND id = ?')
        .run(customer,phone,customerId,Number(isOpen),queuedAt,user.shop_id,id);
      db.prepare('DELETE FROM items WHERE shop_id = ? AND appointment_id = ?').run(user.shop_id,id);
    } else {
      id = Number(db.prepare('INSERT INTO appointments(shop_id,barber_id,customer,phone,created_at,customer_id,is_open,queued_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(user.shop_id,barber,customer,phone,now,customerId,Number(isOpen),queuedAt).lastInsertRowid);
    }
    const insert = db.prepare('INSERT INTO items(shop_id,appointment_id,catalog_id,kind,name,price,quantity) VALUES(?,?,?,?,?,?,?)');
    for (const item of lines) insert.run(user.shop_id,id,item.catalogId,item.kind,item.name,item.price,item.quantity);
    adjustAppointmentStock(db,user,id,(current?.version ?? 0) + 1,now,previous,lines);
    if (requestKey !== undefined) {
      db.prepare('INSERT INTO appointment_requests(shop_id,user_id,request_key,fingerprint,appointment_id) VALUES(?,?,?,?,?)')
        .run(user.shop_id,user.id,requestKey,fingerprint,id);
    }
    return {...appointment(db,user,id),appended:appending};
  });
}

function cancelAppointment(db,user,id,body,now) {
  requireRole(user,'owner','barber');
  const reason = label(body.reason,'o motivo do cancelamento',500);
  return transaction(db,() => {
    const current = appointment(db,user,id);
    versionCheck(current,body.version);
    if (!current.is_open) requireRole(user,'owner');
    const previous = new Map(current.items.map(item => [item.catalog_id,item]));
    const revision = current.version + 1;
    adjustAppointmentStock(db,user,id,revision,now,previous,[]);
    db.prepare('INSERT INTO appointment_cancellations(shop_id,appointment_id,user_id,cancelled_at,reason) VALUES(?,?,?,?,?)')
      .run(user.shop_id,id,user.id,now,reason);
    db.prepare('UPDATE appointments SET version = ? WHERE shop_id = ? AND id = ?').run(revision,user.shop_id,id);
    return {ok:true};
  });
}

function appointmentHistory(db,user,query,now,{own = false,professional = null} = {}) {
  const {start,end} = reportPeriod(user,query,now);
  const barber = own ? user.id : professional;
  const name = barber ? customerNameKey((query.get('name') || '').slice(0,120)) : '';
  const phone = barber ? (query.get('phone') || '').slice(0,30).replace(/\D/g,'') : '';
  return db.prepare(appointmentQuery + `
    AND coalesce(a.paid_at,cancellation.cancelled_at) >= ?
    AND coalesce(a.paid_at,cancellation.cancelled_at) < ?
    AND (? IS NULL OR (a.barber_id = ? AND (? = 0 OR a.paid_at IS NOT NULL OR cancellation.user_id = ?)))
    ORDER BY coalesce(a.paid_at,cancellation.cancelled_at) DESC, a.id DESC
  `).all(user.shop_id,start - dayMs,end + dayMs,barber,barber,Number(own),barber).filter(row => {
    const day = Date.parse(dayKey(row.paid_at ?? row.cancelled_at,user.timezone)[0]);
    return day >= start && day < end && (!name || customerNameKey(row.customer).includes(name))
      && (!phone || row.phone.replace(/\D/g,'').includes(phone));
  }).map(withPayments);
}

function getApi(db,user,path,query,now) {
  if (path === '/api/customers') {
    requireRole(user,'owner','barber');
    const search = customerNameKey((query.get('q') || '').slice(0,120));
    if (!search) return [];
    return db.prepare(`
      SELECT name,phone FROM customers WHERE shop_id = ?
        AND instr(' ' || name_key,' ' || ?) > 0
      ORDER BY name_key,phone_digits LIMIT 12
    `).all(user.shop_id,search);
  }
  if (path === '/api/my-history') {
    requireRole(user,'barber');
    return appointmentHistory(db,user,query,now,{own:true});
  }
  if (path === '/api/barber-history') {
    requireRole(user,'owner');
    const professional = integer(Number(query.get('barber')));
    findBarber(db,user,professional);
    return appointmentHistory(db,user,query,now,{professional});
  }
  if (path === '/api/me') return user;
  if (path === '/api/users') {
    requireRole(user,'owner');
    return db.prepare(`
      SELECT id,name,phone,role,can_cashier,CASE WHEN email NOT LIKE 'phone:%' THEN email END AS login
      FROM users WHERE shop_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE,id
    `).all(user.shop_id);
  }
  if (path === '/api/barbers') {
    requireRole(user,'owner');
    const barbers = db.prepare(`
      SELECT id,name,role,deleted_at IS NULL AS active FROM users u WHERE shop_id = ?
        AND ((deleted_at IS NULL AND role IN ('barber','owner'))
           OR EXISTS(SELECT 1 FROM appointments a WHERE a.shop_id = u.shop_id AND a.barber_id = u.id))
      ORDER BY name,id
    `).all(user.shop_id);
    if (query.get('rank') !== 'today') return barbers;
    const today = dayKey(now,user.timezone)[0];
    const start = Date.parse(today);
    const totals = new Map();
    const paid = db.prepare(`
      SELECT a.barber_id,a.paid_at,SUM(i.price * i.quantity) AS total
      FROM appointments a JOIN items i ON i.shop_id = a.shop_id AND i.appointment_id = a.id
      WHERE a.shop_id = ? AND i.kind = 'service' AND a.paid_at >= ? AND a.paid_at <= ?
      GROUP BY a.barber_id,a.paid_at
    `).all(user.shop_id,start - dayMs,now);
    for (const {barber_id,paid_at,total} of paid) {
      if (dayKey(paid_at,user.timezone)[0] === today) totals.set(barber_id,(totals.get(barber_id) ?? 0) + total);
    }
    const ranked = barbers.sort((left,right) => (totals.get(right.id) ?? 0) - (totals.get(left.id) ?? 0)
      || compareName(left.name,right.name) || left.id - right.id);
    const leader = ranked.find(row => totals.get(row.id) > 0)
      ?? ranked.find(row => row.active && row.role === 'barber') ?? ranked.find(row => row.active);
    return {barbers:ranked.sort((left,right) => compareName(left.name,right.name) || left.id - right.id),leader:leader?.id ?? null};
  }
  if (path === '/api/stock') {
    requireRole(user,'owner');
    return db.prepare(`
      SELECT c.id,c.name,s.cost,s.quantity,s.maximum,s.minimum
      FROM product_stock s JOIN catalog c ON c.shop_id = s.shop_id AND c.id = s.product_id
      WHERE s.shop_id = ? AND s.tracked = 1 AND c.kind = 'product' AND c.deleted_at IS NULL
      ORDER BY c.name COLLATE NOCASE,c.id
    `).all(user.shop_id);
  }
  if (path === '/api/catalog') {
    requireRole(user,'owner','barber');
    const all = query.get('all') === '1';
    if (all) {
      requireRole(user,'owner');
      return db.prepare(`
        SELECT c.id,c.kind,c.name,c.price,c.active,coalesce(s.tracked,0) AS tracked,s.cost,
          coalesce(s.quantity,0) AS quantity,coalesce(s.allow_negative,0) AS allow_negative,s.maximum,s.minimum,coalesce(s.version,0) AS stock_version
        FROM catalog c LEFT JOIN product_stock s ON s.shop_id = c.shop_id AND s.product_id = c.id
        WHERE c.shop_id = ? AND c.deleted_at IS NULL ORDER BY c.name
      `).all(user.shop_id);
    }
    const availableCatalog = `
      SELECT c.id,c.kind,c.name,c.price,c.active,coalesce(s.tracked,0) AS tracked,
        CASE WHEN s.tracked = 1 THEN s.quantity END AS stock_quantity,
        CASE WHEN s.tracked = 1 THEN s.allow_negative ELSE 0 END AS allow_negative
      FROM catalog c LEFT JOIN product_stock s ON s.shop_id = c.shop_id AND s.product_id = c.id
    `;
    if (query.get('order') === 'frequent') {
      return db.prepare(`
        WITH service_usage AS (
          SELECT i.catalog_id,count(*) AS uses
          FROM appointments a JOIN items i ON i.shop_id = a.shop_id AND i.appointment_id = a.id
          WHERE a.shop_id = ? AND a.barber_id = ? AND i.kind = 'service'
          GROUP BY i.catalog_id
        )
        ${availableCatalog}
        LEFT JOIN service_usage usage ON usage.catalog_id = c.id
        WHERE c.shop_id = ? AND c.active = 1 AND c.deleted_at IS NULL
        ORDER BY coalesce(usage.uses,0) DESC,c.name COLLATE NOCASE,c.id
      `).all(user.shop_id,user.id,user.shop_id);
    }
    return db.prepare(availableCatalog + ' WHERE c.shop_id = ? AND c.deleted_at IS NULL AND c.active = 1 ORDER BY c.name')
      .all(user.shop_id);
  }
  if (path === '/api/revenue') return revenue(db,user,query,now);
  if (path === '/api/last-receipt') {
    requireRole(user,'owner','cashier');
    const row = db.prepare(appointmentQuery + ' AND a.paid_by = ? AND a.paid_at IS NOT NULL ORDER BY a.paid_at DESC,a.id DESC LIMIT 1')
      .get(user.shop_id,user.id);
    if (!row) return null;
    const {customer,total,payments} = withPayments(row);
    return {customer,total,payments};
  }
  if (path === '/api/appointments/match') {
    requireRole(user,'owner','barber');
    const phone = customerPhoneKey((query.get('phone') || '').slice(0,30));
    if (phone.length < 8) return null;
    const barber = user.role === 'owner' ? integer(Number(query.get('barber'))) : user.id;
    const professional = findBarber(db,user,barber,true);
    if (professional.role === 'owner' && barber !== user.id) fail(404,'Barbeiro não encontrado.');
    const matched = matchingAppointment(db,user,barber,phone);
    return matched ? {is_open:matched.is_open,items:matched.items} : null;
  }
  if (path === '/api/appointments') {
    const view = query.get('view') || 'own';
    if (view === 'own') {
      requireRole(user,'owner','barber');
      return db.prepare(appointmentQuery + ' AND a.paid_at IS NULL AND cancellation.appointment_id IS NULL AND (? = 1 OR a.barber_id = ?) ORDER BY a.id DESC')
        .all(user.shop_id,Number(user.role === 'owner'),user.id);
    }
    requireRole(user,'owner','cashier');
    if (view === 'queue') return db.prepare(appointmentQuery + ' AND a.paid_at IS NULL AND cancellation.appointment_id IS NULL AND a.is_open = 0 ORDER BY coalesce(a.queued_at,a.created_at),a.id').all(user.shop_id);
    if (view === 'history') return appointmentHistory(db,user,query,now);
  }
  const detail = path.match(/^\/api\/appointments\/(\d+)$/);
  if (detail) {
    const since = query.has('since') ? integer(Number(query.get('since'))) : undefined;
    const fromCash = user.role === 'cashier' || query.get('view') === 'cash';
    if (fromCash) requireRole(user,'owner','cashier');
    const row = appointment(db,user,integer(Number(detail[1])),since,fromCash);
    return row;
  }
  fail(404,'Página não encontrada.');
}

function collaboratorFields(body,phoneRequired) {
  const name = label(body.name,'o nome',120);
  const optionalPhone = body.phone == null || (typeof body.phone === 'string' && !body.phone.trim());
  const rawPhone = phoneRequired || !optionalPhone ? label(body.phone,'o telefone',30) : '';
  const phone = rawPhone ? customerPhoneKey(rawPhone) : null;
  if (rawPhone && (!/^[\d\s()+.-]+$/.test(rawPhone) || !/^\d{10,11}$/.test(phone))) {
    fail(400,'Informe um telefone com DDD.');
  }
  const profiles = body.roles;
  if (!Array.isArray(profiles) || !profiles.length || profiles.length > 2 ||
      new Set(profiles).size !== profiles.length ||
      profiles.some(role => !['owner','barber','cashier'].includes(role)) ||
      (profiles.includes('owner') && profiles.length > 1)) {
    fail(400,'Selecione Dono, Barbeiro, Caixa ou Barbeiro e Caixa.');
  }
  const role = profiles.includes('barber') ? 'barber' : profiles[0];
  return {name,phone,role,canCashier:Number(role === 'barber' && profiles.includes('cashier'))};
}

function checkCollaboratorPhone(db,phone,id = 0) {
  if (phone && db.prepare('SELECT id FROM users WHERE phone = ? AND id <> ?').get(phone,id)) {
    fail(409,'Este telefone já é usado para acesso.');
  }
}

function createUser(db,user,body) {
  requireRole(user,'owner');
  const {name,phone,role,canCashier} = collaboratorFields(body,true);
  return transaction(db,() => {
    checkCollaboratorPhone(db,phone);
    const password = randomBytes(12).toString('base64url');
    db.prepare('INSERT INTO users(shop_id,name,email,password,role,phone,can_cashier) VALUES(?,?,?,?,?,?,?)')
      .run(user.shop_id,name,'phone:' + randomBytes(16).toString('hex'),hashPassword(password),role,phone,canCashier);
    return {name,phone,password};
  });
}

function changeUser(db,user,id,body,remove,now) {
  requireRole(user,'owner');
  return transaction(db,() => {
    const target = db.prepare('SELECT id,email,role FROM users WHERE shop_id = ? AND id = ? AND deleted_at IS NULL').get(user.shop_id,id);
    if (!target) fail(404,'Colaborador não encontrado.');
    const fields = remove ? null : collaboratorFields(body,target.email.startsWith('phone:'));
    if (!remove) checkCollaboratorPhone(db,fields.phone,id);
    if (target.role === 'owner' && (remove || fields.role !== 'owner') &&
        !db.prepare("SELECT 1 FROM users WHERE shop_id = ? AND role = 'owner' AND deleted_at IS NULL AND id <> ?").get(user.shop_id,id)) {
      fail(409,'A barbearia precisa ter pelo menos um dono ativo.');
    }
    if (remove) {
      db.prepare('UPDATE users SET deleted_at = ? WHERE shop_id = ? AND id = ?').run(now,user.shop_id,id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    } else {
      db.prepare('UPDATE users SET name = ?, phone = ?, role = ?, can_cashier = ? WHERE shop_id = ? AND id = ?')
        .run(fields.name,fields.phone,fields.role,fields.canCashier,user.shop_id,id);
    }
    return {ok:true};
  });
}

function writeApi(db,user,method,path,body,now) {
  if (method === 'POST' && path === '/api/users') return createUser(db,user,body);
  const collaborator = path.match(/^\/api\/users\/(\d+)$/);
  if (collaborator && (method === 'PATCH' || method === 'DELETE')) {
    return changeUser(db,user,integer(Number(collaborator[1])),body,method === 'DELETE',now);
  }
  const catalog = path.match(/^\/api\/catalog(?:\/(\d+))?$/);
  if (catalog?.[1] && method === 'DELETE') {
    requireRole(user,'owner');
    const removed = db.prepare('UPDATE catalog SET deleted_at = ?, active = 0 WHERE shop_id = ? AND id = ? AND deleted_at IS NULL')
      .run(now,user.shop_id,integer(Number(catalog[1])));
    if (!removed.changes) fail(404,'Item não encontrado.');
    return {ok:true};
  }
  if (catalog && (catalog[1] ? method === 'PATCH' : method === 'POST')) {
    requireRole(user,'owner');
    const name = label(body.name,'o nome do item');
    const price = integer(body.price,0,100000000);
    const active = body.active === undefined && !catalog[1] ? true : body.active;
    if (typeof active !== 'boolean') fail(400,'Informe a disponibilidade.');
    transaction(db,() => {
      let product;
      let kind;
      if (catalog[1]) {
        product = integer(Number(catalog[1]));
        const current = db.prepare('SELECT kind FROM catalog WHERE shop_id = ? AND id = ? AND deleted_at IS NULL').get(user.shop_id,product);
        if (!current) fail(404,'Item não encontrado.');
        kind = current.kind;
        db.prepare('UPDATE catalog SET name = ?, price = ?, active = ? WHERE shop_id = ? AND id = ?')
          .run(name,price,Number(active),user.shop_id,product);
      } else {
        kind = body.kind;
        if (!['service','product'].includes(kind)) fail(400,'Tipo de item inválido.');
        product = db.prepare('INSERT INTO catalog(shop_id,kind,name,price,active) VALUES(?,?,?,?,?)')
          .run(user.shop_id,kind,name,price,Number(active)).lastInsertRowid;
      }
      if (body.stock !== undefined) {
        if (kind !== 'product') fail(400,'Somente produtos podem ter controle de estoque.');
        saveStock(db,user,product,body.stock,now);
      }
    });
    return { ok: true };
  }
  if (method === 'POST' && path === '/api/appointments') return saveAppointment(db,user,body,null,now);
  const match = path.match(/^\/api\/appointments\/(\d+)(?:\/(pay|cancel))?$/);
  if (match) {
    const id = integer(Number(match[1]));
    if (!match[2] && method === 'PATCH') return saveAppointment(db,user,body,id,now);
    if (match[2] === 'cancel' && method === 'POST') return cancelAppointment(db,user,id,body,now);
    if (match[2] === 'pay' && method === 'POST') {
      requireRole(user,'owner','cashier');
      return transaction(db, () => {
        const current = appointment(db,user,id,undefined,true);
        versionCheck(current,body.version);
        const payments = paymentParts(body,current.total);
        const insert = db.prepare('INSERT INTO appointment_payments(shop_id,appointment_id,method,amount) VALUES(?,?,?,?)');
        for (const part of payments) insert.run(user.shop_id,id,part.method,part.amount);
        db.prepare('UPDATE appointments SET paid_at = ?, paid_by = ?, method = ?, version = version + 1 WHERE shop_id = ? AND id = ?')
          .run(now,user.id,payments[0].method,user.shop_id,id);
        return appointment(db,user,id,undefined,true);
      });
    }
  }
  fail(404,'Operação não encontrada.');
}

export function createApp(db = openDatabase(), clock = Date.now) {
  return createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Cache-Control','no-store');
    const json = (status,data) => {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    const serve = ([file,type]) => {
      res.writeHead(200,{'Content-Type':type + '; charset=utf-8'});
      res.end(readFileSync(new URL('./public/' + file,import.meta.url)));
    };
    const cookie = (value,age) => res.setHeader('Set-Cookie',
      'barberpro=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age
      + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
    try {
      const { pathname: path,searchParams } = new URL(req.url,'http://localhost');
      const method = req.method;
      const now = clock();
      if (method === 'GET' && Object.hasOwn(assets,path)) return serve(assets[path]);
      const token = req.headers.cookie?.match(/(?:^|;\s*)barberpro=([a-f0-9]{64})(?:;|$)/)?.[1];
      const sessionUser = () => token && db.prepare(`
        SELECT u.id,u.name,u.role,u.can_cashier,u.shop_id,s.name AS shop,s.timezone FROM sessions t
        JOIN users u ON u.id = t.user_id JOIN shops s ON s.id = u.shop_id
        WHERE t.token = ? AND t.expires > ? AND u.deleted_at IS NULL AND (? = 0 OR u.email NOT IN (?,?,?))
      `).get(digest(token),now,Number(process.env.NODE_ENV === 'production'),...demoLogins);
      const user = sessionUser();
      if (method === 'GET' && path === '/login') return serve(['index.html','text/html']);
      if (method === 'GET' && Object.hasOwn(pages,path)) {
        if (!user) { res.writeHead(302,{ Location: '/login' }); return res.end(); }
        if (!hasRole(user,pages[path])) fail(403,'Você não tem acesso a esta página.');
        return serve(['index.html','text/html']);
      }
      if (method === 'POST' && path === '/api/login') {
        const body = await readBody(req);
        const email = label(body.email,'o usuário, e-mail ou telefone',254).toLowerCase();
        if (typeof body.password !== 'string' || !body.password.length || body.password.length > 256) fail(400,'Informe a senha.');
        const phone = /^[\d\s()+.-]+$/.test(email) ? customerPhoneKey(email) : null;
        const account = db.prepare("SELECT id,password,email FROM users WHERE deleted_at IS NULL AND ((email NOT LIKE 'phone:%' AND email = ?) OR phone = ?)").get(email,phone);
        if (!verifyPassword(body.password,account?.password || dummyPassword) || !account || (demoLogins.includes(account.email) && process.env.NODE_ENV === 'production')) fail(401,'Usuário ou senha inválidos.');
        const session = randomBytes(32).toString('hex');
        transaction(db, () => {
          db.prepare('DELETE FROM sessions WHERE expires <= ? OR token = ?').run(now,token ? digest(token) : '');
          db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(digest(session),account.id,now + sessionLifetime);
        });
        cookie(session,sessionLifetime / 1000);
        return json(200,{ ok: true });
      }
      if (!path.startsWith('/api/')) fail(404,'Página não encontrada.');
      if (!user) fail(401,'Entre para continuar.');
      if (method === 'GET') return json(200,getApi(db,user,path,searchParams,now));
      const body = await readBody(req);
      const currentUser = sessionUser();
      if (!currentUser) fail(401,'Entre para continuar.');
      if (method === 'POST' && path === '/api/logout') {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(digest(token));
        cookie('',0);
        return json(200,{ ok: true });
      }
      return json(method === 'POST' && ['/api/appointments','/api/users'].includes(path) ? 201 : 200,writeApi(db,currentUser,method,path,body,now));
    } catch (error) {
      if (!error.status) console.error(error);
      json(error.status || 500,{ error: error.status ? error.message : 'Não foi possível concluir a operação.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  createApp().listen(port,host,() => console.log('BarberPro disponível em http://' + host + ':' + port));
}



























