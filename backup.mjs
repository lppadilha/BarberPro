import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = resolve('.');
if (!existsSync(join(root,'package.json')) || !existsSync(join(root,'database.js'))) {
  throw new Error('Execute o backup na raiz do BarberPro.');
}

const timezone = 'America/Cuiaba';
const now = new Date();
const stamp = new Intl.DateTimeFormat('sv-SE',{
  timeZone:timezone,dateStyle:'short',timeStyle:'medium',
}).format(now).replace(' ','_').replaceAll(':','-');
const version = 'v' + stamp + '-' + String(now.getMilliseconds()).padStart(3,'0');
const backups = join(root,'backups');
const destination = join(backups,version);
const staging = join(backups,'.' + version + '-incompleto');
const project = join(staging,'projeto');
mkdirSync(backups,{recursive:true});
mkdirSync(staging);
mkdirSync(project);

const excluded = new Set([
  'backups','data','node_modules','.git','.agents','.codex','.aws','dist','coverage',
]);
const databasePath = resolve(process.env.DB_PATH || 'data/barberpro.sqlite');
function include(path) {
  const name = basename(path).toLowerCase();
  return path !== databasePath && !excluded.has(name) && !/^\.env(?:\.|$)/.test(name) &&
    !/\.(sqlite[0-9]*|db)(?:-(wal|shm|journal))?$/.test(name);
}
for (const entry of readdirSync(root,{withFileTypes:true})) {
  const source = join(root,entry.name);
  if (include(source) && !entry.isSymbolicLink()) {
    cpSync(source,join(project,entry.name),{recursive:true,filter:include});
  }
}

let database = null;
if (existsSync(databasePath)) {
  database = 'barberpro.sqlite';
  const snapshot = join(staging,database);
  const source = new DatabaseSync(databasePath,{readOnly:true});
  try {
    source.exec('PRAGMA busy_timeout = 5000');
    source.prepare('VACUUM INTO ?').run(snapshot);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(snapshot,{readOnly:true});
  try {
    if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error('A cópia do banco não passou na verificação.');
    }
  } finally {
    copy.close();
  }
}

writeFileSync(join(staging,'versao.json'),JSON.stringify({
  version,createdAt:now.toISOString(),timezone,project:'projeto',database,
},null,2) + '\n');
renameSync(staging,destination);
console.log(JSON.stringify({version,path:destination,database}));
