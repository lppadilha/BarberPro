export function titleCustomerName(name) {
  return name.toLocaleLowerCase('pt-BR').replace(/(^|[^\p{L}\p{M}])(\p{L})/gu,
    (_,separator,letter) => separator + letter.toLocaleUpperCase('pt-BR'));
}

export function customerNameKey(name) {
  return name.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g,' ');
}

export function customerPhoneKey(phone) {
  const digits = phone.replace(/\D/g,'');
  return digits.length === 13 && digits.startsWith('55') ? digits.slice(2) : digits;
}
