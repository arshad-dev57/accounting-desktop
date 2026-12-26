// Keep matching consistent with mobile's core/utils/party_search.dart.
function partySearch(query) {
  const normalize = value => String(value ?? '').toLowerCase()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[^\p{L}\p{N}]/gu, '');
  const terms = String(query ?? '').split(/\s+/).map(normalize).filter(Boolean);
  const compact = terms.join('');
  if (!compact) return () => true;
  const numeric = /^\d+$/.test(compact);
  return (fields, phones = []) => {
    const values = fields.filter(Boolean).map(normalize);
    for (const phone of phones) {
      if (!phone) continue;
      const number = normalize(phone);
      values.push(number);
      const national = number.match(/^(?:0092|92|0)?(\d{9,10})$/)?.[1];
      if (national) values.push('0' + national, '92' + national, '0092' + national);
    }
    if (values.some(v => v.includes(compact))) return true;
    // A spaced phone number must match in sequence, never in unrelated fields.
    return !numeric && terms.length > 1 && terms.every(term => values.some(v => v.includes(term)));
  };
}
if (typeof module !== 'undefined') module.exports = partySearch;
