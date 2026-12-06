const test = require('node:test');
const assert = require('node:assert');
const C = require('../compare.js');

const SIEMENS = { lei: 'W38RGI023J3WT1HWRP32', legal_name: 'Siemens Aktiengesellschaft', registered_as: 'HRB 6684', country: 'DE', status: 'ACTIVE' };
const ENERGY = { lei: '5299005CTEHFVFIUX659', legal_name: 'Siemens Energy AG', registered_as: 'HRB 252581', country: 'DE', status: 'ACTIVE' };
const order = { supplier: 'Siemens AG', id: 'HRB 6684', total: '37000', currency: 'EUR', country: 'Germany' };
const clean = { supplier: 'Siemens AG', id: 'HRB 6684', total: '37,000.00', currency: 'EUR', payee: 'Siemens Aktiengesellschaft', bank_country: 'Germany' };
const st = (r, area) => (r.findings.find(f => f.area === area) || {}).status;

test('clean invoice: every point agrees, and it never says RELEASE', () => {
  const r = C.compare(order, clean, { invoice: SIEMENS });
  assert.strictEqual(r.verdict, 'AGREES');
  assert.match(r.why, /not a sanctions check/);
  assert.ok(r.findings.every(f => f.status === 'ok'));
});
test('register number belongs to another company (Siemens Energy case): HOLD', () => {
  const r = C.compare(order, { ...clean, id: 'HRB 252581' }, { invoice: ENERGY, order: SIEMENS });
  assert.strictEqual(r.verdict, 'HOLD');
  assert.strictEqual(st(r, 'Register number'), 'mismatch');
  assert.match(r.findings.find(f => f.area === 'Register number').text, /Siemens Energy AG/);
  assert.strictEqual(st(r, 'Register on the order'), 'mismatch');
});
test('money goes to a different name: HOLD', () => {
  const r = C.compare(order, { ...clean, payee: 'Global Trading Ltd' }, { invoice: SIEMENS });
  assert.strictEqual(r.verdict, 'HOLD');
  assert.strictEqual(st(r, 'Who gets paid'), 'mismatch');
});
test('invoice over the order: HOLD with the gap; under the order: ask', () => {
  const over = C.compare(order, { ...clean, total: '39000' }, { invoice: SIEMENS });
  assert.strictEqual(over.verdict, 'HOLD');
  assert.match(over.findings.find(f => f.area === 'Amount').text, /EUR 2,000\.00 over/);
  const under = C.compare(order, { ...clean, total: '30000' }, { invoice: SIEMENS });
  assert.strictEqual(under.verdict, 'REVIEW');
});
test('currency changed: HOLD', () => {
  assert.strictEqual(C.compare(order, { ...clean, currency: 'USD' }, { invoice: SIEMENS }).verdict, 'HOLD');
});
test('GLEIF unreachable: not checked, never clean', () => {
  const r = C.compare(order, clean, { invoice: { error: 'timeout' } });
  assert.strictEqual(r.verdict, 'REVIEW');
  assert.strictEqual(st(r, 'Register number'), 'unchecked');
});
test('no GLEIF record: ask, not a mismatch', () => {
  const r = C.compare(order, clean, { invoice: null });
  assert.strictEqual(st(r, 'Register number'), 'check');
  assert.strictEqual(r.verdict, 'REVIEW');
});
test('missing payee and totals are open points, not passes', () => {
  const r = C.compare({ supplier: 'Siemens AG' }, { supplier: 'Siemens AG' }, {});
  assert.strictEqual(r.verdict, 'REVIEW');
  assert.strictEqual(st(r, 'Who gets paid'), 'unchecked');
  assert.strictEqual(st(r, 'Amount'), 'unchecked');
});
test('bank abroad: ask; different supplier name: HOLD', () => {
  assert.strictEqual(st(C.compare(order, { ...clean, bank_country: 'Hong Kong' }, { invoice: SIEMENS }), 'Bank country'), 'check');
  assert.strictEqual(C.compare(order, { ...clean, supplier: 'Siemens Trading Co' }, { invoice: SIEMENS }).verdict, 'HOLD');
});
test('invoice without a supplier name is an input error', () => {
  assert.throws(() => C.compare(order, { supplier: ' ' }, {}), /supplier name/);
});
test('register lookup keeps only an exact number, preferring the claimed name', () => {
  const other = { ...ENERGY, registered_as: 'HRB 6684', legal_name: 'Other GmbH' };
  assert.strictEqual(C.pickRecord([other, SIEMENS], 'hrb6684', 'Siemens AG').legal_name, 'Siemens Aktiengesellschaft');
  assert.strictEqual(C.pickRecord([ENERGY], 'HRB 6684', 'Siemens AG'), null);
  assert.strictEqual(C.pickRecord([SIEMENS], 'W38RGI023J3WT1HWRP32', 'x').lei, SIEMENS.lei);
});
test('handoff from Buyer Check: read, capped and whitelisted; other links ignored', () => {
  const h = C.parseHandoff('?from=sbc&supplier=Siemens%20Aktiengesellschaft&lei=W38RGI023J3WT1HWRP32&country=Germany&total=80000&currency=usd&verdict=VERIFY%20FIRST&checked=2026-12-06T15:47:00Z');
  assert.deepStrictEqual({ ...h }, { supplier: 'Siemens Aktiengesellschaft', id: 'W38RGI023J3WT1HWRP32', country: 'Germany', total: '80000', currency: 'USD', verdict: 'VERIFY FIRST', checked: '2026-12-06' });
  assert.strictEqual(C.parseHandoff('?supplier=x'), null);
  assert.strictEqual(C.parseHandoff('?from=sbc&verdict=<script>&checked=yesterday').verdict, '');
});
test('dispute record lists both sides, every finding with its source, what to ask, and the earlier check', () => {
  const inv = { ...clean, id: 'HRB 252581', payee: 'Global Trading Ltd' };
  const r = C.compare(order, inv, { invoice: ENERGY, order: SIEMENS });
  const t = C.disputeRecord(order, inv, r, { now: '2026-12-06T16:00:00Z', handoff: { verdict: 'VERIFY FIRST', supplier: 'Siemens AG', checked: '2026-12-06' } });
  assert.match(t, /^INVOICE DISPUTE RECORD/);
  assert.match(t, /WHAT WAS AGREED[\s\S]*WHAT ARRIVED[\s\S]*FINDINGS[\s\S]*WHAT TO ASK THE SUPPLIER/);
  assert.match(t, /Global Trading Ltd/);
  assert.match(t, /Source: GLEIF public API/);
  assert.match(t, /Supplier Buyer Check gave VERIFY FIRST/);
  assert.match(t, /does not screen sanctions/);
});
