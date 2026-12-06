/* Supplier.Detective: invoice against order check (runs in the browser, free).
   Compares what was agreed (the order) with what arrived (the invoice), reads GLEIF for
   the register number or LEI on the invoice, and writes a record a buyer can attach to a
   dispute or a Trade Assurance claim. No paid calls, no sanctions screening. */
(function (root) {
  const SUFFIX = /\b(aktiengesellschaft|ag|gmbh|co|company|corp|corporation|inc|incorporated|ltd|limited|llc|plc|sa|sas|srl|spa|bv|nv|oy|ab|as|kg|se|pte|pvt|private|public|group|holding|holdings|the|and)\b/g;
  function core(s) {
    return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
  }
  const sameName = (a, b) => !!core(a) && core(a) === core(b);
  const idKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isLei = s => /^[A-Z0-9]{18}[0-9]{2}$/.test(idKey(s)) && idKey(s).length === 20;

  const COUNTRY = { germany: 'DE', deutschland: 'DE', china: 'CN', 'hong kong': 'HK', 'united states': 'US', usa: 'US', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB', france: 'FR', italy: 'IT', spain: 'ES', netherlands: 'NL', india: 'IN', japan: 'JP', 'south korea': 'KR', korea: 'KR', taiwan: 'TW', vietnam: 'VN', 'viet nam': 'VN', turkey: 'TR', turkiye: 'TR', nigeria: 'NG', 'united arab emirates': 'AE', uae: 'AE', singapore: 'SG', russia: 'RU', 'russian federation': 'RU', switzerland: 'CH', poland: 'PL', mexico: 'MX', brazil: 'BR', canada: 'CA', australia: 'AU', thailand: 'TH', malaysia: 'MY', indonesia: 'ID', bangladesh: 'BD', pakistan: 'PK', ghana: 'GH', kenya: 'KE', 'south africa': 'ZA', egypt: 'EG' };
  function cc(s) {
    const t = String(s || '').trim();
    if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
    return COUNTRY[t.toLowerCase()] || (t ? t.toLowerCase() : '');
  }
  function num(v) {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  const money = (n, c) => (c ? c + ' ' : '') + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  /* From a GLEIF search result, keep the record whose register number (or LEI) is exactly the one asked.
     When several share the number (registers differ by court), prefer the one named like the claimed supplier. */
  function pickRecord(list, id, name) {
    const k = idKey(id);
    const exact = (list || []).filter(r => r && (idKey(r.registered_as) === k || idKey(r.lei) === k));
    if (!exact.length) return null;
    return exact.find(r => sameName(r.legal_name, name)) || exact[0];
  }

  /* order: { supplier, id, total, currency, country }
     invoice: { supplier, id, total, currency, payee, bank_country }
     look: { invoice: record | null | { error }, order: record | null | { error } }  (GLEIF answers) */
  function compare(order, invoice, look) {
    order = order || {}; invoice = invoice || {}; look = look || {};
    const f = [];
    const add = (area, status, text, source) => f.push({ area, status, text, source });

    if (!String(invoice.supplier || '').trim()) throw new Error('Type the supplier name as the invoice shows it.');

    // 1. The supplier named on the invoice is the one you ordered from.
    if (!String(order.supplier || '').trim()) add('Supplier name', 'unchecked', 'The order has no supplier name, so the invoice name could not be compared.', 'Order vs invoice');
    else if (sameName(order.supplier, invoice.supplier)) add('Supplier name', 'ok', `The invoice names ${invoice.supplier}, the supplier on the order.`, 'Order vs invoice');
    else add('Supplier name', 'mismatch', `The order is with ${order.supplier}; the invoice is from ${invoice.supplier}.`, 'Order vs invoice');

    // 2. The money goes to the supplier, not to someone else.
    if (!String(invoice.payee || '').trim()) add('Who gets paid', 'unchecked', 'The invoice gives no account holder name. Ask for it in writing before paying.', 'Invoice');
    else if (sameName(invoice.payee, invoice.supplier) || sameName(invoice.payee, order.supplier)) add('Who gets paid', 'ok', `The bank account is in the supplier's name (${invoice.payee}).`, 'Invoice');
    else add('Who gets paid', 'mismatch', `The bank account is in the name of ${invoice.payee}, not ${invoice.supplier}. Paying a different name than the supplier is a known sign of invoice fraud.`, 'Invoice');

    // 3. The amount is the amount agreed.
    const ot = num(order.total), it = num(invoice.total);
    const oc = String(order.currency || '').trim().toUpperCase(), ic = String(invoice.currency || '').trim().toUpperCase();
    if (ot == null || it == null) add('Amount', 'unchecked', 'Both totals are needed to compare the amount.', 'Order vs invoice');
    else if (oc && ic && oc !== ic) add('Amount', 'mismatch', `The order is in ${oc}; the invoice is in ${ic}. A currency change moves the exchange-rate risk to you.`, 'Order vs invoice');
    else if (Math.abs(it - ot) < 0.005) add('Amount', 'ok', `The invoice total, ${money(it, ic || oc)}, matches the order.`, 'Order vs invoice');
    else {
      const d = it - ot, pct = ot ? Math.abs(d) / ot * 100 : null;
      add('Amount', d > 0 ? 'mismatch' : 'check', `The invoice is ${money(Math.abs(d), ic || oc)} ${d > 0 ? 'over' : 'under'} the order (${money(it, ic || oc)} against ${money(ot, oc || ic)}${pct != null ? `, ${pct.toFixed(1)}%` : ''}).${d > 0 ? '' : ' Ask whether part of the order is missing.'}`, 'Order vs invoice');
    }

    // 4. The register number or LEI on the invoice belongs to the supplier named on it.
    const rec = look.invoice;
    if (!String(invoice.id || '').trim()) add('Register number', 'unchecked', 'The invoice shows no register number or LEI. Ask for the company register extract.', 'Invoice');
    else if (rec && rec.error) add('Register number', 'unchecked', `GLEIF could not be reached (${rec.error}), so ${invoice.id} was not checked. Not checked is not the same as clean.`, 'GLEIF public API');
    else if (!rec) add('Register number', 'check', `GLEIF has no record for ${invoice.id}. Many small firms have no LEI; ask for the company register extract.`, 'GLEIF public API');
    else if (!sameName(rec.legal_name, invoice.supplier)) add('Register number', 'mismatch', `${invoice.id} belongs to ${rec.legal_name} (LEI ${rec.lei}), not to ${invoice.supplier}.`, 'GLEIF public API');
    else if (rec.status && rec.status !== 'ACTIVE') add('Register number', 'mismatch', `${invoice.id} belongs to ${rec.legal_name}, but GLEIF lists the company as ${rec.status}.`, 'GLEIF public API');
    else add('Register number', 'ok', `${invoice.id} belongs to ${rec.legal_name} (LEI ${rec.lei}, ${rec.status || 'status not given'}).`, 'GLEIF public API');

    // 5. The register number on the invoice is the one on the order.
    if (String(order.id || '').trim() && String(invoice.id || '').trim() && idKey(order.id) !== idKey(invoice.id)) {
      const orec = look.order;
      const same = orec && !orec.error && rec && !rec.error && orec.lei === rec.lei;
      if (same) add('Register on the order', 'ok', `The order gives ${order.id} and the invoice ${invoice.id}; both lead to ${rec.legal_name}.`, 'GLEIF public API');
      else add('Register on the order', 'mismatch', `The order gives ${order.id}; the invoice gives ${invoice.id}.${orec && !orec.error ? ` ${order.id} is ${orec.legal_name}.` : ''}`, 'Order vs invoice');
    }

    // 6. The bank is in the supplier's country.
    const home = cc(order.country) || (rec && !rec.error && rec.country ? cc(rec.country) : '');
    const bank = cc(invoice.bank_country);
    if (bank && home && bank !== home) add('Bank country', 'check', `The bank is in ${invoice.bank_country}; the supplier is in ${order.country || rec.country}. This can be legitimate, for example an account held by a regional office, but ask why in writing.`, order.country ? 'Order vs invoice' : 'GLEIF vs invoice');
    else if (bank && home) add('Bank country', 'ok', `The bank is in the supplier's country (${invoice.bank_country}).`, 'Order vs invoice');

    const has = s => f.some(x => x.status === s);
    const verdict = has('mismatch') ? 'HOLD' : (has('check') || has('unchecked')) ? 'REVIEW' : 'AGREES';
    const why = verdict === 'HOLD' ? 'The invoice disagrees with the order. Do not pay until the supplier explains in writing.'
      : verdict === 'REVIEW' ? 'Nothing contradicts the order, but some points are open. Close them before paying.'
      : 'The invoice agrees with the order on every point checked here. This is not a sanctions check: run the full check before releasing the money.';
    return { verdict, why, findings: f };
  }

  /* Data handed over from Supplier Buyer Check in the page address. Everything is capped and whitelisted. */
  function parseHandoff(search) {
    const p = new URLSearchParams(search || '');
    if (p.get('from') !== 'sbc') return null;
    const s = k => String(p.get(k) || '').slice(0, 120).trim();
    const v = s('verdict').toUpperCase();
    const verdict = /^STOP/.test(v) ? 'STOP' : /^VERIFY/.test(v) ? 'VERIFY FIRST' : /^PROCEED/.test(v) ? 'PROCEED WITH STANDARD CARE' : '';
    const checked = /^\d{4}-\d{2}-\d{2}/.test(s('checked')) ? s('checked').slice(0, 10) : '';
    const total = num(s('total'));
    return { supplier: s('supplier'), id: s('lei'), country: s('country'), total: total != null ? String(total) : '', currency: s('currency').toUpperCase().slice(0, 3), verdict, checked };
  }

  const LABEL = { ok: 'OK', check: 'Ask', unchecked: 'Not checked', mismatch: 'Mismatch' };
  /* A plain-text record to attach to a dispute or a Trade Assurance claim. */
  function disputeRecord(order, invoice, result, ctx) {
    ctx = ctx || {};
    const line = (k, v) => v ? `  ${k}: ${v}\n` : '';
    let t = `${result.verdict === 'HOLD' ? 'INVOICE DISPUTE RECORD' : 'INVOICE CHECK RECORD'}\n`;
    t += `Prepared ${ctx.now || new Date().toISOString()} with Supplier.Detective (https://telegraph-supplier-detective.vercel.app/)\n\n`;
    t += `Result: ${result.verdict}. ${result.why}\n\n`;
    t += 'WHAT WAS AGREED (the order)\n' + line('Supplier', order.supplier) + line('Register number or LEI', order.id) + line('Country', order.country) + line('Total', order.total ? `${order.currency || ''} ${order.total}`.trim() : '') + '\n';
    t += 'WHAT ARRIVED (the invoice)\n' + line('Supplier', invoice.supplier) + line('Register number or LEI', invoice.id) + line('Total', invoice.total ? `${invoice.currency || ''} ${invoice.total}`.trim() : '') + line('Account holder', invoice.payee) + line('Bank country', invoice.bank_country) + '\n';
    t += 'FINDINGS\n';
    result.findings.forEach((x, i) => { t += `  ${i + 1}. [${LABEL[x.status] || x.status}] ${x.area}: ${x.text}\n     Source: ${x.source}\n`; });
    const asks = result.findings.filter(x => x.status !== 'ok');
    if (asks.length) { t += '\nWHAT TO ASK THE SUPPLIER\n'; asks.forEach(x => { t += `  - ${x.area}: ${x.text}\n`; }); t += '  Please answer each point in writing before payment.\n'; }
    if (ctx.handoff && ctx.handoff.verdict) t += `\nEARLIER CHECK\n  Supplier Buyer Check gave ${ctx.handoff.verdict} for ${ctx.handoff.supplier || 'this supplier'}${ctx.handoff.checked ? ` on ${ctx.handoff.checked}` : ''} (https://supplier-buyer-check.vercel.app).\n`;
    if (ctx.gleifUrl) t += `\nGLEIF record read: ${ctx.gleifUrl}\n`;
    t += '\nLIMITS\n  This record compares the order with the invoice and reads the free GLEIF register. It does not screen sanctions lists and is not legal advice.\n';
    return t;
  }

  const api = { compare, parseHandoff, disputeRecord, pickRecord, core, sameName, isLei, cc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.InvoiceCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
