import { revenueChart } from './revenue-chart.js';
import { titleCustomerName, customerNameKey, customerPhoneKey } from './customer-name.js';

const root = document.querySelector('#app');
const currency = new Intl.NumberFormat('pt-BR',{ style:'currency',currency:'BRL' });
const money = cents => typeof cents === 'bigint'
  ? currency.formatToParts(cents / 100n).map(part => part.type === 'fraction'
    ? String(cents % 100n).padStart(2,'0') : part.value).join('')
  : currency.format(cents / 100);
const roles = { owner:'Dono', barber:'Barbeiro', cashier:'Caixa' };
const methods = { card:'Cartão', pix:'Pix', cash:'Dinheiro' };
const kinds = { service:'Serviço', product:'Produto' };
const routes = [
  ['/atendimento','Atendimento',['owner','barber']],
  ['/gestao','Gestão',['owner','barber']],
  ['/caixa','Caixa',['owner','cashier']],
];
let user;
let content;
let version = 0;
const drafts = new WeakMap();
let activePrompt;

function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name,value] of Object.entries(attrs)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2),value);
    else if (value !== false && value != null) element.setAttribute(name,value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter(child => child != null));
  return element;
}

const button = (title, action, primary = false) => h('button',{type:'button',onclick:action,class:primary ? 'primary' : null},title);
const submit = title => h('button',{type:'submit',class:'primary'},title);
const field = (title, control) => h('label',{},title,control);
const input = attrs => h('input',attrs);
function moneyField(title,control) {
  control.classList.add('money-input');
  const adjust = direction => {
    if (control.readOnly || control.disabled) return;
    const current = Number.isFinite(control.valueAsNumber) ? Math.round(control.valueAsNumber * 100) : 0;
    const next = current + direction * 100;
    const minimum = Math.round(Number(control.min) * 100);
    const maximum = Math.round(Number(control.max) * 100);
    if (next < minimum || next > maximum) return;
    control.value = (next / 100).toFixed(2);
    control.dispatchEvent(new Event('input',{bubbles:true}));
  };
  control.addEventListener('keydown',event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    adjust(event.key === 'ArrowUp' ? 1 : -1);
  });
  const stepButton = (direction,symbol,action) => h('button',{
    type:'button','aria-label':action + ' R$ 1,00 em ' + title,
    onclick:() => adjust(direction),
  },symbol);
  return h('div',{class:'money-field'},field(title,control),control.readOnly ? null :
    h('div',{class:'money-stepper'},stepButton(1,'▴','Aumentar'),stepButton(-1,'▾','Diminuir')));
}

const panel = (...children) => h('section',{class:'panel stack'},children);
const empty = message => panel(h('p',{class:'muted'},message));
const heading = (title,description) => h('div',{class:'heading'},h('h1',{},title),h('p',{},description));
const errorBox = () => h('p',{class:'error',role:'alert'});
const select = (values, value, attrs = {}) => h('select',attrs,values.map(([key,name]) =>
  h('option',{value:key,selected:String(key) === String(value)},name)));
const dateTime = timestamp => new Intl.DateTimeFormat('pt-BR',{
  dateStyle:'short',timeStyle:'short',timeZone:user.timezone,
}).format(timestamp);

async function api(path, method = 'GET', body, signal) {
  const response = await fetch('/api/' + path,{
    method,signal, ...(body && { headers:{'Content-Type':'application/json'},body:JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && location.pathname !== '/login') location.replace('/login');
    throw Object.assign(new Error(result.error),{ status:response.status });
  }
  return result;
}

function form(error, action, ...children) {
  return h('form',{class:'stack',onsubmit:async event => {
    event.preventDefault();
    const element = event.currentTarget;
    const controls = [...element.querySelectorAll('[type=submit]:enabled')];
    controls.forEach(control => { control.disabled = true; });
    error.textContent = '';
    try { await action(() => drafts.delete(element),event.submitter); }
    catch (issue) { error.textContent = issue.message; }
    finally { controls.forEach(control => { control.disabled = false; }); }
  }},error,children);
}

function draftForm(error,snapshot,action,...children) {
  const element = form(error,action,...children);
  const original = JSON.stringify(snapshot());
  drafts.set(element,() => JSON.stringify(snapshot()) !== original);
  element.setAttribute('data-draft','');
  return element;
}

function activeDraft() {
  return content?.querySelector('form[data-draft]');
}

function hasChanges() {
  return drafts.get(activeDraft())?.() ?? false;
}

function confirmAction(title,body,cancelLabel,confirmLabel,validate = () => true) {
  if (activePrompt) return activePrompt;
  activePrompt = new Promise(resolve => {
    const previous = document.activeElement;
    const cancel = button(cancelLabel,() => dialog.close());
    const confirm = button(confirmLabel,() => { if (validate()) dialog.close('confirmed'); },true);
    const dialog = h('dialog',{class:'leave-dialog','aria-labelledby':'confirm-title',onclose:() => {
      const approved = dialog.returnValue === 'confirmed';
      dialog.remove();
      if (!approved && previous?.isConnected) previous.focus();
      activePrompt = undefined;
      resolve(approved);
    }},h('div',{class:'stack'},h('h2',{id:'confirm-title'},title),body,
      h('div',{class:'leave-actions'},cancel,confirm)));
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
  return activePrompt;
}

function askToLeave() {
  return confirmAction('Sair sem salvar?',h('p',{},'Você tem alterações pendentes neste formulário.'),
    'Continuar editando','Sair sem salvar');
}

window.addEventListener('beforeunload',event => {
  if (!hasChanges()) return;
  event.preventDefault();
  event.returnValue = '';
});

async function view(load, message = '', onLeave) {
  if (hasChanges() && !await askToLeave()) return;
  onLeave?.();

  const request = ++version;
  content.replaceChildren(h('p',{role:'status'},'Carregando…'));
  try {
    const output = await load();
    if (request === version) content.replaceChildren(
      h('p',{class:'notice',role:'status'},message),output);
  } catch (issue) {
    if (request === version) content.replaceChildren(h('p',{class:'error',role:'alert'},issue.message),button('Tentar novamente',() => view(load)));
  }
}

function tabs(options, active, change) {
  return h('div',{class:'tabs'},options.map(([key,title]) => h('button',{
    type:'button','aria-pressed':String(key === active),onclick:() => change(key),
  },title)));
}

function table(headers, rows) {
  return h('div',{class:'table-wrap'},h('table',{},h('thead',{},h('tr',{},headers.map(title => h('th',{scope:'col'},title)))),
    h('tbody',{},rows.map(row => h('tr',{},row.map(cell => h('td',{},cell)))))));
}

function waitLabel(timestamp) {
  const minutes = Math.max(0,Math.floor((Date.now() - timestamp) / 60000));
  return minutes ? 'Há ' + minutes + ' min' : 'Agora';
}

function cancellationLabel(row) {
  return row.is_open ? 'Cancelado em aberto' : 'Cancelado na fila do caixa';
}

function tile(row,open,{showWait = false,showBarber = true} = {}) {
  const paid = row.paid_at !== null;
  const cancelled = row.cancelled_at !== null;
  const waitingSince = row.queued_at ?? row.created_at;
  const status = cancelled ? cancellationLabel(row) : paid ? 'Pago' : row.is_open ? 'Em aberto' : 'Pendente de pagamento';
  const badge = cancelled ? 'cancelled' : paid ? 'paid' : row.is_open ? 'open' : '';
  return h('button',{type:'button',class:'tile',onclick:open},h('strong',{},row.customer),
    showBarber ? h('span',{class:'muted'},row.barber) : null,
    h('span',{class:'amount'},money(row.total)),
    showWait ? h('span',{class:'wait-time','data-waiting-since':waitingSince},waitLabel(waitingSince)) : null,
    h('span',{class:'badge ' + badge},status),
    cancelled ? [h('span',{class:'muted'},dateTime(row.cancelled_at)),
      h('span',{class:'cancellation-reason'},'Motivo: ' + row.cancellation_reason)]
      : paid ? h('span',{class:'muted'},dateTime(row.paid_at) + ' · ' + row.payments.map(part => methods[part.method]).join(' + '))
        : row.has_edits ? h('span',{class:'badge revised'},'Alterado') : null);
}

async function appointments() {
  const rows = await api('appointments');
  const group = (title,selected,emptyMessage) => h('section',{class:'stack'},h('h2',{},title),
    selected.length ? h('div',{class:'grid'},selected.map(row => tile(row,() => view(() => editor(row.id)))))
      : empty(emptyMessage));
  return h('div',{class:'stack'},
    h('div',{class:'row'},button('Novo atendimento',() => view(() => editor()),true)),
    group('Em aberto',rows.filter(row => row.is_open),'Nenhum atendimento em aberto.'),
    group('Pendentes de pagamento',rows.filter(row => !row.is_open),'Nenhum atendimento aguardando pagamento.'));
}

function formatPhone(digits) {
  if (!digits) return '';
  const area = '(' + digits.slice(0,2);
  if (digits.length <= 2) return area;
  const prefix = area + ') ' + digits.slice(2,7);
  return digits.length > 7 ? prefix + '-' + digits.slice(7) : prefix;
}

function maskPhone(event) {
  const control = event.currentTarget;
  const raw = control.value;
  const digits = raw.replace(/\D/g,'');
  const countryCode = digits.length === 13 && digits.startsWith('55') ? 2 : 0;
  const formatted = formatPhone(digits.slice(countryCode,countryCode + 11));
  if (raw === formatted) return;
  const digitsBeforeCursor = raw.slice(0,control.selectionStart).replace(/\D/g,'').length - countryCode;
  let cursor = 0;
  let remaining = Math.min(11,digitsBeforeCursor);
  while (cursor < formatted.length && remaining > 0) {
    if (/\d/.test(formatted[cursor])) remaining--;
    cursor++;
  }
  control.value = formatted;
  control.setSelectionRange(cursor,cursor);
}

function customerField(customer,phone) {
  const suggestions = h('div',{class:'customer-suggestions',id:'customer-suggestions',hidden:true});
  const feedback = h('p',{class:'customer-feedback',role:'status'});
  const wrapper = h('div',{class:'customer-field'},field('Nome do cliente',customer),suggestions,feedback);
  let request;
  const cache = new Map();
  customer.setAttribute('aria-controls',suggestions.id);

  function close() {
    request?.abort();
    suggestions.hidden = true;
    suggestions.replaceChildren();
    feedback.textContent = '';
  }

  function render(rows) {
    suggestions.replaceChildren(...rows.map(row => h('button',{
      type:'button',onclick:() => {
        customer.value = row.name;
        phone.value = row.phone;
        maskPhone({currentTarget:phone});
        phone.dispatchEvent(new Event('change',{bubbles:true}));
        close();
        phone.focus();
      },
    },h('strong',{},row.name),h('span',{class:'muted'},row.phone))));
    suggestions.hidden = !rows.length;
    feedback.textContent = rows.length ? rows.length + ' sugestões de clientes' : '';
  }

  customer.addEventListener('input',async () => {
    const raw = customer.value;
    const formatted = titleCustomerName(raw);
    if (raw !== formatted) {
      const position = titleCustomerName(raw.slice(0,customer.selectionStart)).length;
      customer.value = formatted;
      customer.setSelectionRange(position,position);
    }
    request?.abort();
    const search = customerNameKey(formatted);
    if (!search) return close();
    const cached = cache.get(search);
    if (cached) return render(cached);
    const prefix = [...cache.keys()].reverse().find(key => search.startsWith(key));
    render(prefix ? cache.get(prefix).filter(row => (' ' + customerNameKey(row.name)).includes(' ' + search)) : []);
    const current = new AbortController();
    request = current;
    try {
      const rows = await api('customers?q=' + encodeURIComponent(search),'GET',undefined,current.signal);
      if (current.signal.aborted || !wrapper.isConnected) return;
      if (cache.size >= 30) cache.delete(cache.keys().next().value);
      cache.set(search,rows);
      render(rows);
    } catch (issue) {
      if (!current.signal.aborted && wrapper.isConnected) feedback.textContent = issue.message;
    }
  });

  wrapper.addEventListener('focusout',event => {
    if (!wrapper.contains(event.relatedTarget)) close();
  });
  wrapper.addEventListener('keydown',event => {
    const buttons = [...suggestions.querySelectorAll('button')];
    const index = buttons.indexOf(event.target);
    if (event.key === 'Escape' && !suggestions.hidden) {
      event.preventDefault();
      close();
      customer.focus();
    } else if (event.key === 'ArrowDown' && buttons[index + 1]) {
      event.preventDefault();
      buttons[index + 1].focus();
    } else if (event.key === 'ArrowUp' && index >= 0) {
      event.preventDefault();
      (buttons[index - 1] || customer).focus();
    }
  });
  return wrapper;
}

async function confirmCancellation(stockReturns) {
  if (stockReturns.length) {
    const review = h('div',{class:'stack'},
      h('p',{},'Ao concluir o cancelamento, as unidades já baixadas neste atendimento voltarão ao estoque.'),
      h('ul',{class:'open-review'},stockReturns.map(item => h('li',{},item.quantity + ' × ' + item.name))));
    if (!await confirmAction('Devolver itens ao estoque?',review,'Voltar','Entendi, continuar')) return null;
  }
  const reason = h('textarea',{rows:3,maxlength:500,required:true});
  reason.addEventListener('input',() => reason.setCustomValidity(''));
  const confirmed = await confirmAction('Motivo do cancelamento',
    h('div',{class:'stack'},h('p',{},'Informe por que este atendimento será cancelado.'),
      field('Motivo (obrigatório)',reason)),
    'Voltar','Confirmar cancelamento',() => {
      reason.setCustomValidity(reason.value.trim() ? '' : 'Informe o motivo do cancelamento.');
      return reason.reportValidity();
    });
  return confirmed ? reason.value.trim() : null;
}

function appointmentCancelButton(row,error,back,draft) {
  if (!row || row.paid_at !== null || row.cancelled_at !== null || (!row.is_open && user.role !== 'owner')) return null;
  const icon = h('button',{
    type:'button',class:'catalog-delete',title:'Cancelar atendimento','aria-label':'Cancelar atendimento',
    onclick:async () => {
      icon.disabled = true;
      error.textContent = '';
      try {
        const reason = await confirmCancellation(row.stock_returns);
        if (!reason || !icon.isConnected) return;
        await api('appointments/' + row.id + '/cancel','POST',{version:row.version,reason});
        if (draft) drafts.delete(draft());
        if (icon.isConnected) await view(back,'Atendimento cancelado.');
      } catch (issue) {
        error.textContent = issue.message;
      } finally {
        icon.disabled = false;
      }
    },
  },h('span',{'aria-hidden':'true'},'🗑'));
  return icon;
}

async function editor(id) {
  const [catalog, existing, barbers] = await Promise.all([
    api('catalog?order=frequent'), id ? api('appointments/' + id) : null,
    user.role === 'owner' && !id ? api('barbers') : [],
  ]);
  if (existing?.cancelled_at != null) return panel(
    h('h2',{},'Atendimento cancelado'),h('p',{},existing.cancellation_reason),
    button('Voltar',() => view(appointments)));
  if (existing && existing.paid_at !== null) return panel(
    h('p',{},'Este atendimento já foi pago.'),button('Voltar',() => view(appointments)));
  const snapshots = new Map(existing?.items.map(item => [item.catalog_id,item]));
  const items = new Map([...snapshots].map(([key,item]) => [key,{...item}]));
  const customer = input({required:true,maxlength:120,value:existing ? titleCustomerName(existing.customer) : undefined,autocomplete:'off'});
  const storedPhone = existing?.phone.replace(/\D/g,'');
  const phone = input({
    required:true,type:'tel',inputmode:'tel',autocomplete:'off',
    value:storedPhone?.length === 11 ? formatPhone(storedPhone) : existing?.phone,
    oninput:maskPhone,
  });
  const barber = select([
    [user.id,user.name + ' (você)'],
    ...barbers.filter(row => row.role === 'barber' && row.active).map(row => [row.id,row.name]),
  ],user.id,{required:true});
  const picks = h('div',{class:'catalog-picker'});
  const added = h('p',{class:'catalog-feedback',role:'status'});
  const lines = h('div',{class:'stack'});
  const total = h('strong',{class:'metric'});
  const error = errorBox();
  const updateTotal = () => total.textContent = money([...items.values()].reduce((sum,item) => sum + item.price * item.quantity,0));
  const mergeNotice = h('p',{class:'notice',role:'status'});
  const mergeItems = new Map();
  let matched;
  let matchRequest;
  let lastMatchKey;
  function showMatch(next) {
    matched = next;
    mergeItems.clear();
    for (const item of next?.items ?? []) mergeItems.set(item.catalog_id,item);
    mergeNotice.textContent = !next ? '' : next.is_open
      ? 'Já existe um atendimento em aberto para este cliente. Os novos itens serão acrescentados a ele.'
      : 'Este cliente já está na fila do caixa. Os novos itens serão acrescentados ao mesmo atendimento.';
    for (const [key,item] of items) {
      const offering = mergeItems.get(key) || catalog.find(entry => entry.id === key);
      if (offering) Object.assign(item,{name:offering.name,price:offering.price,kind:offering.kind});
    }
    drawCatalog();
    drawLines();
  }

  async function refreshMatch(force = false) {
    if (id) return;
    const digits = customerPhoneKey(phone.value);
    const query = new URLSearchParams({phone:digits,barber:barber.value});
    const key = query.toString();
    if (!force && key === lastMatchKey) return;
    lastMatchKey = key;
    matchRequest?.abort();
    if (matched && !force) showMatch(null);
    if (digits.length < 8) return;
    const request = new AbortController();
    matchRequest = request;
    try {
      const next = await api('appointments/match?' + query,'GET',undefined,request.signal);
      if (!request.signal.aborted && editorForm.isConnected) showMatch(next);
    } catch {
      if (!request.signal.aborted) lastMatchKey = undefined;
    }
  }

  const catalogCards = new Map();
  function itemLimit(key) {
    const item = catalog.find(entry => entry.id === key);
    const previous = snapshots.get(key)?.quantity ?? 0;
    if (!item?.tracked) return Math.max(0,Math.max(999,previous) - (mergeItems.get(key)?.quantity ?? 0));
    if (item.allow_negative) return Number.MAX_SAFE_INTEGER;
    return Math.min(Number.MAX_SAFE_INTEGER,previous + Math.max(0,item.stock_quantity));
  }
  function syncStockCards() {
    for (const [key,card] of catalogCards) {
      const quantity = items.get(key)?.quantity ?? 0;
      card.disabled = quantity >= itemLimit(key);
    }
  }
  function drawCatalog() {
    catalogCards.clear();
    const groups = [['service','Serviços'],['product','Produtos']];
    picks.replaceChildren(...groups.map(([kind,title]) => {
      const choices = catalog.filter(item => item.kind === kind);
      const cards = choices.map(item => {
        const offering = snapshots.get(item.id) || mergeItems.get(item.id) || item;
        const availability = item.tracked ? item.stock_quantity + ' em estoque' : '';
        const card = h('button',{type:'button',class:'catalog-option',
          'aria-label':'Adicionar ' + offering.name + ' por ' + money(offering.price) +
            (availability ? ' · ' + availability : ''),
          onclick:() => {
            const current = items.get(item.id);
            if ((current?.quantity ?? 0) >= itemLimit(item.id)) return;
            const quantity = (current?.quantity || 0) + 1;
            items.set(item.id,{...offering,catalog_id:item.id,quantity});
            drawLines();
            added.textContent = offering.name + ' · ' + quantity + ' no atendimento';
          }},h('span',{class:'catalog-option-name'},offering.name,
          availability ? h('span',{class:'catalog-stock'},availability) : null),
        h('strong',{},money(offering.price)),h('span',{class:'catalog-plus','aria-hidden':'true'},'+'));
        catalogCards.set(item.id,card);
        return card;
      });
      return h('section',{class:'stack'},h('h3',{},title),cards.length
        ? h('div',{class:'catalog-options'},cards)
        : h('p',{class:'muted'},'Nenhum item disponível.'));
    }));
  }
  function drawLines() {
    lines.replaceChildren(items.size ? table(['Item','Qtd.','Unitário','Subtotal','Ação'],[...items.values()].map(item => {
      const subtotal = h('span',{},money(item.price * item.quantity));
      const limit = itemLimit(item.catalog_id);
      const quantity = input({type:'number',min:1,max:limit,step:1,required:true,value:item.quantity,'aria-label':'Quantidade de ' + item.name,
        oninput:event => {
          const field = event.currentTarget;
          if (field.valueAsNumber > limit && limit > 0) field.value = String(limit);
          item.quantity = Number(field.value);
          subtotal.textContent = money(item.price * item.quantity);
          updateTotal();
          syncStockCards();
        }});
      return [h('div',{},item.name,h('div',{class:'muted'},kinds[item.kind])),quantity,money(item.price),subtotal,
        h('button',{type:'button','aria-label':'Remover ' + item.name,onclick:() => { items.delete(item.catalog_id); drawLines(); added.textContent = item.name + ' removido.'; }},'Remover')];
    })) : h('p',{class:'muted'},'Adicione serviços ou produtos.'));
    updateTotal();
    syncStockCards();
    syncOpenAction();
  }

  const requestKey = id ? undefined : Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2,'0')).join('');
  const reopened = Boolean(existing?.is_open);
  const canKeepOpen = !id || reopened;
  const cancelIcon = appointmentCancelButton(existing,error,appointments,() => editorForm);
  const saveOpen = canKeepOpen ? h('button',{type:'submit',value:'open',hidden:reopened},'Salvar em aberto') : null;
  const syncOpenAction = () => {
    if (reopened) saveOpen.hidden = !drafts.get(editorForm)?.();
    else if (saveOpen) saveOpen.hidden = Boolean(matched && !matched.is_open);
  };
  const editorForm = draftForm(error,() => [
    customer.value,phone.value,barber.value,
    [...items].sort(([left],[right]) => left - right).map(([key,item]) => [key,item.quantity]),
  ],async (saved,submitter) => {
    if (!items.size) throw new Error('Adicione pelo menos um serviço ou produto.');
    const keepOpen = submitter?.value === 'open';
    const notifyingCash = (existing && !reopened && hasChanges()) || (matched && !matched.is_open);
    if (notifyingCash && !await confirmAction('Alterar atendimento na fila do caixa?',
      h('p',{},'Este atendimento já foi enviado ao caixa e ainda aguarda pagamento. O caixa verá o que foi alterado e precisará conferir a versão atual.'),
      'Continuar editando','Confirmar alterações')) return;
    if (keepOpen) {
      const review = h('div',{class:'stack'},h('p',{},
        'Os itens abaixo serão registrados no atendimento em aberto. Ele só entra na fila quando você clicar em Enviar ao caixa.'),
        h('ul',{class:'open-review'},[...items.values()].map(item => h('li',{},
          item.quantity + ' × ' + item.name + ' · ' + money(item.price * item.quantity)))),
        h('strong',{},'Total ' + total.textContent));
      if (!await confirmAction('Salvar em aberto?',review,'Continuar editando','Confirmar e salvar em aberto')) return;
    }
    let result;
    try {
      result = await api(id ? 'appointments/' + id : 'appointments',id ? 'PATCH' : 'POST',{
        customer:customer.value,phone:phone.value,version:existing?.version,request_key:requestKey,
        state:keepOpen ? 'open' : 'pending',
        barber_id:user.role === 'owner' && !id ? Number(barber.value) : undefined,
        items:[...items.values()].map(item => ({catalog_id:item.catalog_id,quantity:item.quantity,expected_price:item.price})),
      });
    } catch (issue) {
      if (issue.status === 409 && id) {
        const latest = await api('appointments/' + id);
        if (latest.paid_at !== null || latest.version !== existing.version) {
          return view(() => editor(id),issue.message);
        }
      }
      if (issue.status === 409 || issue.status === 422) {
        const latest = await api('catalog?order=frequent');
        catalog.splice(0,catalog.length,...latest);
        for (const [key,item] of items) {
          if (issue.status === 422 || snapshots.has(key)) continue;
          const active = latest.find(candidate => candidate.id === key);
          if (active) Object.assign(item,active);
          else items.delete(key);
        }
        await refreshMatch(true);
        drawCatalog();
        drawLines();
      }
      throw issue;
    }
    saved();
    const message = result.appended
      ? 'Itens acrescentados ao atendimento ' + (result.is_open ? 'em aberto.' : 'na fila do caixa.')
      : result.is_open ? 'Atendimento salvo em aberto.'
        : canKeepOpen ? 'Atendimento enviado ao caixa.' : 'Atendimento atualizado. O caixa pode conferir as alterações.';
    await view(appointments,message);
  },h('div',{class:'grid'},customerField(customer,phone),field('Telefone',phone),
    user.role === 'owner' && !id ? field('Barbeiro responsável',barber) : null),
  mergeNotice,picks,added,lines,h('div',{class:'row'},h('span',{},'Total'),total),
  h('div',{class:'row'},button('Voltar',() => view(appointments)),h('div',{class:'appointment-actions'},
    submit(canKeepOpen ? 'Enviar ao caixa' : 'Salvar alterações'),saveOpen)));
  editorForm.addEventListener('input',syncOpenAction);
  editorForm.addEventListener('change',syncOpenAction);
  phone.addEventListener('input',() => refreshMatch());
  phone.addEventListener('change',() => refreshMatch());
  barber.addEventListener('change',() => refreshMatch());
  drawCatalog();
  drawLines();
  return panel(h('div',{class:'row appointment-heading'},h('h2',{},id ? 'Editar atendimento' : 'Novo atendimento'),cancelIcon),
    reopened ? h('span',{class:'badge open'},'Em aberto')
      : existing?.has_edits ? h('span',{class:'badge revised'},'Alterado na fila') : null,
    existing && !reopened ? showEdits(existing.edits) : null,editorForm);
}

let cashTab = 'queue';
const historyFilters = {};

function reportQuery(filters) {
  const today = shopToday();
  const {preset,...range} = filters;
  return new URLSearchParams(Object.entries({from:today,to:today,...range}).filter(([,value]) => value));
}

function periodFields(filters,onChange) {
  const today = shopToday();
  const date = new Date(today + 'T00:00:00Z');
  const monday = new Date(+date - ((date.getUTCDay() + 6) % 7) * 86400000);
  const sunday = new Date(+monday + 6 * 86400000);
  const nextMonth = new Date(+date);
  nextMonth.setUTCDate(1);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  nextMonth.setUTCDate(0);
  const iso = value => value.toISOString().slice(0,10);
  const shortcuts = {
    day:[today,today],
    week:[iso(monday),iso(sunday)],
    month:[today.slice(0,7) + '-01',iso(nextMonth)],
  };
  function change(from,to,preset) {
    Object.assign(filters,{from,to,preset});
    onChange();
  }
  const preset = select([['day','Dia'],['week','Semana'],['month','Mês'],
    ...(filters.preset === 'custom' ? [['custom','Personalizado']] : [])],filters.preset || 'day',{
    onchange:() => {
      if (shortcuts[preset.value]) change(...shortcuts[preset.value],preset.value);
    },
  });
  const format = value => value.split('-').reverse().join('/');
  const chooser = button(format(filters.from || today) + ' a ' + format(filters.to || today),() => {
    const from = input({type:'date',value:filters.from || today,min:'0001-01-01',max:'9999-12-31',required:true});
    const to = input({type:'date',value:filters.to || today,min:'0001-01-01',max:'9999-12-31',required:true});
    const status = h('p',{class:'muted',role:'status'});
    const refresh = event => {
      if (!from.validity.valid || !to.validity.valid) return;
      if (from.value > to.value) {
        if (event.currentTarget === from) to.value = from.value;
        else from.value = to.value;
      }
      if (filters.from === from.value && filters.to === to.value) return;
      change(from.value,to.value,'custom');
      status.textContent = 'Período selecionado: ' + format(from.value) + ' a ' + format(to.value) + '.';
    };
    from.addEventListener('change',refresh);
    to.addEventListener('change',refresh);
    const close = button('Fechar',() => dialog.close());
    const dialog = h('dialog',{class:'leave-dialog','aria-labelledby':'date-range-title',onclose:() => {
      dialog.remove();
      (document.getElementById('period-value') || chooser).focus();
    }},h('div',{class:'stack'},h('h2',{id:'date-range-title'},'Selecionar período'),
      h('div',{class:'grid'},field('De',from),field('Até',to)),status,h('div',{class:'leave-actions'},close)));
    document.body.append(dialog);
    dialog.showModal();
    from.focus();
  });
  chooser.setAttribute('aria-haspopup','dialog');
  chooser.setAttribute('aria-labelledby','period-label period-value');
  chooser.id = 'period-value';
  return [field('Período',preset),h('div',{class:'period-field'},h('span',{id:'period-label'},'Intervalo de datas'),chooser)];
}

function shopToday() {
  return new Intl.DateTimeFormat('sv-SE',{
    timeZone:user.timezone,year:'numeric',month:'2-digit',day:'2-digit',
  }).format();
}

function pollCash(element,refresh) {
  async function tick() {
    if (!element.isConnected) return;
    try { await refresh(); }
    catch { /* The next refresh retries transient failures. */ }
    if (element.isConnected) window.setTimeout(tick,3000);
  }
  window.setTimeout(tick,3000);
}

async function cash() {
  const history = cashTab === 'history';
  const query = history ? reportQuery(historyFilters) : new URLSearchParams();
  query.set('view',cashTab);
  const period = history ? periodFields(historyFilters,() => view(cash)) : null;
  const [rows,lastReceipt] = await Promise.all([
    api('appointments?' + query),history ? null : api('last-receipt'),
  ]);
  const listing = h('div',{});
  const updates = h('p',{class:'notice',role:'status'});
  const renderRows = data => listing.replaceChildren(data.length
    ? h('div',{class:'grid'},data.map(row => tile(row,() => view(() => cashDetail(row.id)),{showWait:!history})))
    : empty(history ? 'Nenhum pagamento ou cancelamento neste período.' : 'Nenhum atendimento aguardando pagamento.'));
  renderRows(rows);
  if (!history) {
    let previous = rows;
    const signature = data => data.map(row => row.id + ':' + row.version).join(',');
    pollCash(listing,async () => {
      const latest = await api('appointments?view=queue');
      if (!listing.isConnected || signature(previous) === signature(latest)) return;
      const versions = new Map(previous.map(row => [row.id,row.version]));
      const changed = latest.filter(row => row.has_edits && versions.has(row.id) && versions.get(row.id) !== row.version);
      if (changed.length) updates.textContent = changed.length === 1
        ? 'Atendimento de ' + changed[0].customer + ' alterado. Confira os itens antes de receber.'
        : changed.length + ' atendimentos alterados. Confira os itens antes de receber.';
      previous = latest;
      renderRows(latest);
    });
  }
  return h('div',{},tabs([['queue','Fila'],['history','Histórico']],cashTab,key => { cashTab = key; view(cash); }),
    h('div',{class:'stack'},
      lastReceipt ? h('aside',{class:'last-receipt','aria-label':'Última baixa'},
        h('strong',{},'Última baixa'),h('span',{},[lastReceipt.customer,money(lastReceipt.total),
          lastReceipt.payments.map(part => methods[part.method]).join(' + ')].join(' · '))) : null,
      period ? panel(h('div',{class:'filters'},period)) : null,
      updates,listing));
}

function showEdits(edits) {
  if (!edits.length) return null;
  const describe = item => item.quantity + ' × ' + money(item.price) + ' = ' + money(item.quantity * item.price);
  return h('section',{class:'receipt-edits stack'},h('h3',{},edits.length === 1 ? 'Alterações no atendimento' : 'Alterações desde a última conferência'),
    edits.map(edit => h('ul',{},
      edit.fields.map(change => h('li',{},h('strong',{},change.field + ' '),change.before + ' → ' + change.after)),
      edit.items.map(change => {
        let text;
        if (!change.before) text = 'Adicionado · ' + describe(change.after);
        else if (!change.after) text = 'Removido · ' + describe(change.before);
        else text = describe(change.before) + ' → ' + describe(change.after);
        return h('li',{},h('strong',{},change.name + ' '),text);
      }),
      edit.beforeTotal !== edit.afterTotal ? h('li',{},h('strong',{},'Total '),
        money(edit.beforeTotal) + ' → ' + money(edit.afterTotal)) : null)));
}

function paymentPicker(total) {
  const selected = new Map();
  const controls = new Map();
  const display = h('div',{class:'grid'});
  const status = h('p',{role:'status',class:'muted'});
  const buttons = Object.entries(methods).map(([key,title]) => h('button',{
    type:'button','aria-pressed':'false',onclick:event => {
      if (selected.has(key)) selected.delete(key);
      else {
        if (total > 0 && selected.size >= total) {
          status.textContent = 'Total insuficiente para dividir entre mais formas.';
          return;
        }
        selected.set(key,0);
      }
      event.currentTarget.setAttribute('aria-pressed',String(selected.has(key)));
      split(total,[...selected.keys()]);
      drawAmounts();
    },
  },title));

  function split(amount,keys) {
    if (!keys.length) return;
    const share = Math.floor(amount / keys.length);
    const remainder = amount % keys.length;
    keys.forEach((key,index) => selected.set(key,share + Number(index < remainder)));
  }

  function drawAmounts() {
    controls.clear();
    status.textContent = '';
    const fixed = selected.size === 1 || total === 0;
    const max = Math.max(0,total - (selected.size - 1));
    display.replaceChildren(...[...selected].map(([key,amount]) => {
      const control = input({
        type:'number',step:'0.01',min:total === 0 ? '0' : '0.01',max:(max / 100).toFixed(2),
        required:true,readonly:fixed,value:(amount / 100).toFixed(2),
        oninput:event => {
          const edited = event.currentTarget;
          if (!edited.validity.valid || edited.value === '') return;
          const cents = Math.round(Number(edited.value) * 100);
          selected.set(key,cents);
          const others = [...selected.keys()].filter(candidate => candidate !== key);
          split(total - cents,others);
          for (const other of others) controls.get(other).value = (selected.get(other) / 100).toFixed(2);
        },
      });
      controls.set(key,control);
      return moneyField('Valor em ' + methods[key] + ' (R$)',control);
    }));
  }

  return {
    element:h('fieldset',{class:'payment-picker stack'},
      h('legend',{},'Formas de pagamento'),h('div',{class:'payment-options'},buttons),display,status),
    parts:() => {
      if (!selected.size) throw new Error('Selecione pelo menos uma forma de pagamento.');
      return [...selected].map(([method,amount]) => ({method,amount}));
    },
  };
}

async function cashDetail(id,since,back = cash,fromCash = true) {
  const query = new URLSearchParams();
  if (since) query.set('since',since);
  if (fromCash) query.set('view','cash');
  const row = await api('appointments/' + id + '?' + query);
  const cancelled = row.cancelled_at !== null;
  const payment = !cancelled && row.paid_at === null ? paymentPicker(row.total) : null;
  const error = errorBox();
  const cancelIcon = fromCash && user.role === 'owner' ? appointmentCancelButton(row,error,back) : null;
  const detail = panel(cancelIcon ? h('div',{class:'appointment-toolbar'},cancelIcon) : null,h('h2',{},row.customer),h('p',{class:'muted'},fromCash ? row.barber + ' · ' + row.phone : row.phone),
    showEdits(row.edits),
    table(['Item','Qtd.','Unitário','Subtotal'],row.items.map(item =>
      [item.name,String(item.quantity),money(item.price),money(item.price * item.quantity)])),
    h('div',{class:'row'},h('strong',{},'Total'),h('strong',{class:'metric'},money(row.total))),
    cancelled ? h('section',{class:'stack'},h('span',{class:'badge cancelled'},cancellationLabel(row)),
      h('p',{},dateTime(row.cancelled_at) + ' · ' + row.canceller),
      h('p',{class:'cancellation-reason'},h('strong',{},'Motivo: '),row.cancellation_reason))
    : payment ? form(error,async () => {
      try {
        await api('appointments/' + id + '/pay','POST',{payments:payment.parts(),version:row.version});
      } catch (issue) {
        if (issue.status === 409) return view(() => cashDetail(id,row.version),issue.message);
        throw issue;
      }
      await view(cash,'Recebimento confirmado.');
    },payment.element,h('div',{},submit('Confirmar recebimento')))
      : h('section',{class:'stack'},h('p',{},'Pago em ' + dateTime(row.paid_at) + ' por ' + row.receiver + '.'),
        table(['Forma de pagamento','Valor'],row.payments.map(part => [methods[part.method],money(part.amount)]))),
    h('div',{},button('Voltar',() => view(back))));
  if (fromCash && payment) {
    pollCash(detail,async () => {
      const next = await api('appointments/' + id + '?view=cash&since=' + row.version);
      if (!detail.isConnected || detail.querySelector('[type=submit]').disabled || next.version === row.version) return;
      const message = next.cancelled_at !== null ? 'Este atendimento foi cancelado.'
        : next.paid_at !== null ? 'Este atendimento já foi pago.'
        : 'O atendimento foi alterado. Confira as mudanças e selecione novamente a forma de pagamento.';
      await view(() => cashDetail(id,row.version),message);
    });
  }
  return detail;
}

let managementTab = 'revenue';
let registrationTab = 'service';
const registrationTabs = [['service','Serviços'],['product','Produtos'],['collaborators','Colaboradores']];
let revenueTab = 'company';
const companyRevenueFilters = {};
const professionalRevenueFilters = {barber:''};
const ownRevenueFilters = {};

const revenuePreferenceKey = () => 'barberpro:revenue:' + user.shop_id + ':' + user.id;

function restoreRevenuePreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(revenuePreferenceKey()));
    if (!saved) return;
    if (saved.tab === 'professionals') revenueTab = saved.tab;
    for (const [target,source] of [[companyRevenueFilters,saved.company],[professionalRevenueFilters,saved.professionals]]) {
      if (['day','week','month','custom'].includes(source?.preset)
          && /^\d{4}-\d{2}-\d{2}$/.test(source?.from) && /^\d{4}-\d{2}-\d{2}$/.test(source?.to)) {
        Object.assign(target,{preset:source.preset,from:source.from,to:source.to});
      }
    }
    if (/^[1-9]\d*$/.test(saved.professionals?.barber ?? '')) {
      professionalRevenueFilters.barber = saved.professionals.barber;
    }
  } catch { /* The page still works if browser storage is unavailable. */ }
}

function saveRevenuePreferences() {
  if (user.role !== 'owner') return;
  try {
    localStorage.setItem(revenuePreferenceKey(),JSON.stringify({
      tab:revenueTab,company:companyRevenueFilters,professionals:professionalRevenueFilters,
    }));
  } catch { /* Browser storage is optional. */ }
}

async function management(editor) {
  const isOwner = user.role === 'owner';
  const options = isOwner ? [['revenue','Faturamento'],['registration','Cadastro'],['stock','Estoque']]
    : [['revenue','Meu faturamento'],['history','Histórico']];
  const navigation = tabs(options,managementTab,key => view(management,'',() => {
    managementTab = key;
  }));
  if (isOwner && managementTab === 'stock') return h('div',{},navigation,await stockView());
  if (managementTab === 'history') return h('div',{},navigation,await barberHistory());
  if (managementTab === 'revenue') {
    const subsection = isOwner ? managementSubtabs('Abas de Faturamento',
      [['company','Empresa'],['professionals','Barbeiros']],revenueTab,key => {
        revenueTab = key;
        saveRevenuePreferences();
      }) : null;
    const filters = !isOwner ? ownRevenueFilters : revenueTab === 'company' ? companyRevenueFilters : professionalRevenueFilters;
    return h('div',{},navigation,subsection,await revenue(filters,isOwner && revenueTab === 'professionals'));
  }
  const subsection = managementSubtabs('Abas de Cadastro',registrationTabs,registrationTab,key => { registrationTab = key; });
  let body;
  if (registrationTab === 'collaborators') body = editor ? collaboratorEditor(editor.row) : await collaboratorsView();
  else body = editor ? catalogEditor(registrationTab,editor.row) : await catalogView(registrationTab);
  return h('div',{},navigation,subsection,body);
}

function managementSubtabs(label,options,active,change) {
  const subsection = tabs(options,active,key => view(management,'',() => change(key)));
  subsection.classList.add('registration-tabs');
  subsection.setAttribute('role','group');
  subsection.setAttribute('aria-label',label);
  return subsection;
}

const barberHistoryFilters = {name:'',phone:''};
async function barberHistory() {
  const query = reportQuery(barberHistoryFilters);
  const rows = await api('my-history?' + query);
  const name = input({type:'search',value:barberHistoryFilters.name,maxlength:120});
  const phone = input({type:'tel',value:barberHistoryFilters.phone,maxlength:30});
  const search = async () => {
    barberHistoryFilters.name = name.value.trim();
    barberHistoryFilters.phone = phone.value.trim();
    await view(management);
  };
  const period = periodFields(barberHistoryFilters,search);
  return h('div',{class:'stack'},
    panel(form(errorBox(),search,h('div',{class:'filters'},period,
      field('Nome do cliente',name),field('Telefone',phone),submit('Buscar')))),
    rows.length ? h('div',{class:'grid'},rows.map(row => tile(row,() => view(() => cashDetail(row.id,undefined,management,false)),{showBarber:false})))
      : empty('Nenhum pagamento ou cancelamento encontrado.'));
}

async function revenue(filters,selectProfessional) {
  const ranking = selectProfessional ? await api('barbers?rank=today') : null;
  const savedBarber = ranking?.barbers.find(row => String(row.id) === String(filters.barber));
  const selected = selectProfessional ? savedBarber?.id ?? ranking.leader : '';
  if (selectProfessional && selected && String(selected) !== String(filters.barber)) {
    filters.barber = String(selected);
    saveRevenuePreferences();
  }
  const query = reportQuery({...filters,barber:selected});
  const [report,history] = await Promise.all([
    !selectProfessional || selected ? api('revenue?' + query) : null,
    selectProfessional && selected ? api('barber-history?' + query) : null,
  ]);
  const refresh = () => { saveRevenuePreferences(); view(management); };
  const period = periodFields(filters,refresh);
  const barber = select((ranking?.barbers ?? []).map(row => [row.id,row.name]),selected,{
    onchange:() => { filters.barber = barber.value; refresh(); },
  });
  const group = report && {hour:'hora',day:'dia',month:'mês',year:'ano'}[report.granularity];
  const chart = panel(h('div',{class:'filters'},period,selectProfessional ? field('Barbeiro',barber) : null),
    report ? [
      h('div',{},h('p',{class:'muted'},user.role === 'barber' || selectProfessional ? 'Serviços pagos' : 'Serviços e produtos pagos'),
        h('strong',{class:'metric'},money(report.total))),
      h('h3',{},'Recebimentos por ' + group),
      revenueChart(report.points,report.granularity,money),
    ] : h('p',{class:'muted'},'Nenhum barbeiro disponível.'));
  if (!history) return chart;
  return h('div',{class:'stack'},chart,panel(h('h3',{},'Histórico de clientes'),
    history.length ? h('div',{class:'grid'},history.map(row =>
      tile(row,() => view(() => cashDetail(row.id,undefined,management,false)),{showBarber:false})))
      : h('p',{class:'muted'},'Nenhum pagamento ou cancelamento neste período.')));
}

async function catalogView(kind) {
  const rows = (await api('catalog?all=1')).filter(row => row.kind === kind);
  return h('div',{class:'stack'},h('div',{class:'row'},
    h('h2',{},kind === 'service' ? 'Serviços' : 'Produtos'),
    button('Cadastrar ' + kinds[kind].toLowerCase(),() => view(() => management({})),true)),
    rows.length ? panel(table(['Nome','Preço','Disponibilidade','Ação'],rows.map(row =>
      [row.name,money(row.price),row.active ? 'Ativo' : 'Inativo',button('Editar',() => view(() => management({row})))])))
      : empty('Nenhum item cadastrado.'));
}

function editorDelete(name,description,path,error,controls,afterDelete) {
  const confirm = h('div',{class:'catalog-delete-confirm stack',hidden:true});
  const toggle = open => {
    confirm.hidden = !open;
    icon.setAttribute('aria-expanded',String(open));
    (open ? cancel : icon).focus();
  };
  const icon = h('button',{
    type:'button',class:'catalog-delete','aria-label':'Excluir ' + name,'aria-expanded':'false',title:'Excluir ' + name,
    onclick:() => toggle(confirm.hidden),
  },h('span',{'aria-hidden':'true'},'🗑'));
  const cancel = button('Cancelar',() => toggle(false));
  const remove = h('button',{type:'button',class:'catalog-delete',onclick:async () => {
    error.textContent = '';
    const locked = [remove,cancel,icon,controls.querySelector('[type=submit]')];
    locked.forEach(control => { control.disabled = true; });
    try {
      await api(path,'DELETE',{});
      drafts.delete(controls.closest('form'));
      await afterDelete();
    } catch (issue) {
      error.textContent = issue.message;
    } finally {
      locked.forEach(control => { control.disabled = false; });
    }
  }},'Confirmar exclusão');
  confirm.append(h('p',{},description),h('div',{class:'row'},cancel,remove));
  return {icon,confirm};
}

async function stockView() {
  const products = await api('stock');
  let total = 0n;
  let lowCount = 0;
  let emptyCount = 0;
  let negativeCount = 0;
  const rows = products.map(({name,quantity,maximum,minimum,cost}) => {
    const suggested = quantity <= minimum ? BigInt(maximum) - BigInt(quantity) : 0n;
    const state = quantity <= 0 ? 'empty' : suggested ? 'low' : 'ok';
    total += suggested * BigInt(cost);
    if (suggested) lowCount++;
    if (quantity === 0) emptyCount++;
    if (quantity < 0) negativeCount++;
    const progress = h('progress',{
      max:maximum,value:Math.max(0,Math.min(quantity,maximum)),'aria-label':name,
      'aria-valuetext':quantity + ' de ' + maximum + ' unidades. Mínimo ' + minimum + '.',
    });
    const marker = h('span',{class:'stock-minimum','aria-hidden':'true',title:'Mínimo ' + minimum});
    marker.style.left = (minimum / maximum * 100) + '%';
    return h('li',{class:'stock-product','data-state':state},
      h('h3',{},name),h('div',{class:'stock-balance'},h('strong',{},String(quantity)),
        h('span',{class:'muted'},' / máx. ' + maximum)),
      h('div',{class:'stock-meter'},progress,marker),
      h('div',{class:'stock-state'},suggested ? 'Comprar ' + suggested : 'OK'));
  });
  const summary = lowCount + (lowCount === 1 ? ' produto para repor' : ' produtos para repor')
    + (emptyCount ? ' · ' + emptyCount + (emptyCount === 1 ? ' zerado' : ' zerados') : '')
    + (negativeCount ? ' · ' + negativeCount + (negativeCount === 1 ? ' negativo' : ' negativos') : '');
  return panel(h('div',{},h('h2',{},'Estoque e reposição'),
    products.length ? h('p',{class:'muted'},summary) : null),
    rows.length ? h('ul',{class:'stock-list','aria-label':'Produtos com controle de estoque'},rows)
      : h('p',{class:'muted'},'Nenhum produto com controle de estoque ativo.'),
    h('div',{class:'stock-total row'},h('h3',{},'Compra sugerida'),h('strong',{class:'metric'},money(total))));
}

function productStockFields(row = {}) {
  const tracked = input({type:'checkbox',checked:Boolean(row.tracked)});
  const negative = input({type:'checkbox',checked:Boolean(row.allow_negative)});
  const cost = input({type:'number',min:0,max:1000000,step:'0.01',
    value:row.cost == null ? '' : (row.cost / 100).toFixed(2)});
  const quantity = input({type:'number',min:0,step:1,required:true,value:row.quantity ?? 0});
  const maximum = input({type:'number',min:1,step:1,required:true,value:row.maximum});
  const minimum = input({type:'number',min:0,step:1,required:true,value:row.minimum ?? 0});
  const costField = moneyField('Preço de custo',cost);
  const costLabel = costField.querySelector('label').firstChild;
  const quantities = h('div',{class:'stock-quantities stack'},
    h('label',{class:'catalog-active'},negative,'Estoque negativo'),
    h('div',{class:'grid'},field('Estoque atual',quantity),field('Estoque máximo',maximum),field('Estoque mínimo',minimum)));

  function update() {
    cost.required = tracked.checked;
    costLabel.textContent = tracked.checked ? 'Preço de custo' : 'Preço de custo (opcional)';
    quantities.hidden = !tracked.checked;
    if (negative.checked) quantity.removeAttribute('min');
    else quantity.min = String(Math.min(0,row.quantity ?? 0));
    for (const control of [negative,quantity,maximum,minimum]) control.disabled = !tracked.checked;
  }

  tracked.addEventListener('change',update);
  negative.addEventListener('change',update);
  update();
  return {
    costField,
    controls:h('div',{class:'stack'},h('label',{class:'catalog-active'},tracked,'Controla estoque'),quantities),
    snapshot:() => [tracked.checked,cost.value,...(tracked.checked ? [negative.checked,quantity.value,maximum.value,minimum.value] : [])],
    payload:() => ({
      tracked:tracked.checked,version:row.stock_version ?? 0,cost:cost.value === '' ? null : Math.round(cost.valueAsNumber * 100),
      ...(tracked.checked && {allow_negative:negative.checked,quantity:quantity.valueAsNumber,maximum:maximum.valueAsNumber,minimum:minimum.valueAsNumber}),
    }),
  };
}

function catalogEditor(kind,row) {
  const name = input({required:true,maxlength:120,value:row?.name});
  const price = input({required:true,type:'number',min:'0',max:'1000000',step:'0.01',value:row ? (row.price / 100).toFixed(2) : null});
  const stock = kind === 'product' ? productStockFields(row) : null;
  const active = input({type:'checkbox',checked:!row || Boolean(row.active)});
  const error = errorBox();
  const controls = h('div',{class:'row'},button('Voltar',() => view(management)),submit('Salvar'));
  const removal = row ? editorDelete(row.name,
    'Excluir ' + row.name + ' do catálogo? Os atendimentos que já incluem este item mantêm o registro.',
    'catalog/' + row.id,error,controls,() => view(management,'Item excluído do catálogo.')) : null;

  return panel(h('div',{class:'row'},h('h2',{},(row ? 'Editar ' : 'Cadastrar ') + kinds[kind].toLowerCase()),removal?.icon),
    draftForm(error,() => [name.value,price.value,active.checked,stock?.snapshot()],async saved => {
      await api(row ? 'catalog/' + row.id : 'catalog',row ? 'PATCH' : 'POST',{
        name:name.value,price:Math.round(Number(price.value) * 100),kind,active:active.checked,stock:stock?.payload(),
      });
      saved();
      await view(management,'Catálogo atualizado.');
    },field('Nome',name),h('div',{class:'grid'},moneyField('Preço de venda',price),stock?.costField),
      row || stock ? h('div',{class:'stack'},h('span',{},'Disponibilidade'),
        h('label',{class:'catalog-active'},active,'Ativo')) : null,
    stock?.controls,
    controls,removal?.confirm));
}

let collaboratorFilter = '';
const collaboratorRole = row => roles[row.role] + (row.can_cashier ? ' e Caixa' : '');

async function collaboratorsView() {
  const all = await api('users');
  const rows = all.filter(row => !collaboratorFilter || row.role === collaboratorFilter ||
    (collaboratorFilter === 'cashier' && row.can_cashier));
  const filter = select([['','Todas as funções'],...Object.entries(roles)],collaboratorFilter,{
    onchange:event => { collaboratorFilter = event.target.value; view(management); },
  });
  return h('div',{class:'stack'},h('div',{class:'row'},h('h2',{},'Colaboradores'),
    button('Cadastrar colaborador',() => view(() => management({})),true)),
    panel(h('div',{class:'filters'},field('Filtrar por função',filter)),
      rows.length ? table(['Nome','Funções','Telefone','Acesso','Ação'],rows.map(row => [
        row.name,collaboratorRole(row),row.phone?.length === 11 ? formatPhone(row.phone)
          : row.phone?.replace(/^(\d{2})(\d{4})(\d{4})$/,(_,ddd,prefix,end) => '(' + ddd + ') ' + prefix + '-' + end) || '—',
        row.login || 'Por telefone',
        button('Editar',() => view(() => management({row}))),
      ])) : h('p',{class:'muted'},'Nenhum colaborador encontrado.')));
}

function collaboratorEditor(row) {
  const name = input({required:true,maxlength:120,autocomplete:'off',value:row?.name});
  const phone = input({
    required:!row?.login,type:'tel',inputmode:'tel',autocomplete:'off',
    value:row?.phone?.length === 11 ? formatPhone(row.phone) : row?.phone,oninput:maskPhone,
  });
  const profiles = Object.entries(roles).map(([key,title]) => ({
    key,title,control:input({type:'checkbox',checked:row?.role === key || (key === 'cashier' && Boolean(row?.can_cashier))}),
  }));
  const owner = profiles[0].control;
  const credentials = h('section',{class:'user-credentials stack',hidden:true});
  const error = errorBox();
  const controls = h('div',{class:'row'},button('Voltar',() => view(management)),submit(row ? 'Salvar' : 'Cadastrar colaborador'));
  const removal = row ? editorDelete(row.name,
    'Excluir ' + row.name + '? O acesso será encerrado. Os atendimentos anteriores continuam no histórico.',
    'users/' + row.id,error,controls,() => row.id === user.id ? location.replace('/login')
      : view(management,'Colaborador excluído.')) : null;
  function updateProfiles() {
    for (const {control} of profiles.slice(1)) {
      if (owner.checked) control.checked = false;
      control.disabled = owner.checked;
    }
  }
  owner.addEventListener('change',updateProfiles);
  updateProfiles();

  return panel(h('div',{class:'row'},h('h2',{},row ? 'Editar colaborador' : 'Cadastrar colaborador'),removal?.icon),
    row?.login ? h('p',{class:'muted'},'Login atual ',h('code',{},row.login)) : null,
    draftForm(error,() => [name.value,phone.value,...profiles.map(({control}) => control.checked)],async saved => {
      const selected = profiles.filter(({control}) => control.checked).map(({key}) => key);
      const result = await api(row ? 'users/' + row.id : 'users',row ? 'PATCH' : 'POST',{
        name:name.value,phone:phone.value,roles:selected,
      });
      if (row) {
        saved();
        if (row.id === user.id) {
          location.replace(selected.includes('owner') ? '/gestao' : '/');
          return;
        }
        return view(management,'Colaborador atualizado.');
      }
      credentials.replaceChildren(h('h3',{},'Acesso criado para ' + result.name),
        h('p',{},'O colaborador entra com o telefone. Copie a senha para entregar à pessoa.'),
        h('dl',{},h('dt',{},'Telefone'),h('dd',{},h('code',{},result.phone)),
          h('dt',{},'Senha'),h('dd',{},h('code',{},result.password))));
      credentials.hidden = false;
      credentials.tabIndex = -1;
      credentials.focus();
      name.value = '';
      phone.value = '';
      for (const {control} of profiles) control.checked = false;
      updateProfiles();
    },h('div',{class:'grid'},field('Nome do colaborador',name),field('Telefone com DDD',phone)),
    h('fieldset',{class:'user-profiles'},h('legend',{},'Funções'),
      profiles.map(({title,control}) => h('label',{class:'catalog-active'},control,title))),
    controls,removal?.confirm),
    credentials);
}

function login() {
  const email = input({type:'text',required:true,autocomplete:'username',autocapitalize:'none',spellcheck:'false'});
  const password = input({type:'password',required:true,autocomplete:'current-password'});
  root.replaceChildren(h('main',{class:'login'},heading('BarberPro','Acesse o ambiente da sua barbearia.'),
    panel(h('h2',{},'Entrar'),form(errorBox(),async () => {
      await api('login','POST',{email:email.value,password:password.value});
      location.replace('/');
    },field('Usuário, e-mail ou telefone',email),field('Senha',password),submit('Entrar')))));
}

async function start() {
  if (location.pathname === '/login') return login();
  user = await api('me');
  if (user.role === 'owner') restoreRevenuePreferences();
  const navigation = routes.filter(([, ,allowed]) => allowed.includes(user.role) || (user.can_cashier && allowed.includes('cashier')));
  if (location.pathname === '/') return location.replace(navigation[0][0]);
  const logoutError = errorBox();
  const signOut = button('Sair',async () => {
    if (hasChanges() && !await askToLeave()) return;
    try {
      await api('logout','POST',{});
      drafts.delete(activeDraft());
      location.replace('/login');
    }
    catch (issue) { logoutError.textContent = issue.message; }
  });
  content = h('div',{id:'content'});
  const [title,description,load] = {
    '/atendimento':['Atendimento','Registre os itens, deixe o atendimento em aberto ou envie ao caixa.',appointments],
    '/gestao':['Gestão',user.role === 'owner' ? 'Acompanhe os recebimentos e gerencie o catálogo.' : 'Acompanhe os recebimentos dos seus serviços.',management],
    '/caixa':['Caixa','Confira os atendimentos e registre os pagamentos recebidos.',cash],
  }[location.pathname];
  root.replaceChildren(h('header',{},h('div',{class:'top'},h('span',{class:'brand'},'BarberPro'),
    h('nav',{'aria-label':'Menu principal'},navigation.map(([path,name]) => h('a',{
      href:path,'aria-current':location.pathname === path ? 'page' : null,
      onclick:async event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !hasChanges()) return;
        event.preventDefault();
        if (!await askToLeave()) return;
        drafts.delete(activeDraft());
        location.assign(path);
      },
    },name))),
    h('div',{class:'identity'},h('div',{},h('strong',{},user.shop),h('small',{},user.name + ' · ' + roles[user.role] + (user.can_cashier ? ' e Caixa' : ''))),signOut))),
    h('main',{},logoutError,heading(title,description),content));
  if (location.pathname === '/caixa') {
    window.setInterval(() => {
      for (const waiting of content.querySelectorAll('[data-waiting-since]')) {
        const label = waitLabel(Number(waiting.dataset.waitingSince));
        if (waiting.textContent !== label) waiting.textContent = label;
      }
    },1000);
  }
  await view(load);
}

start().catch(issue => root.replaceChildren(h('main',{},h('p',{class:'error',role:'alert'},issue.message))));


































