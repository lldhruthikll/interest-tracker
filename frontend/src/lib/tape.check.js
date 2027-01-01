// Checks for the "Mark paid" tape arithmetic. Run: npm test (plain node, no framework).
import assert from 'node:assert/strict';
import { amountAt, describe, fractionOf, loanTapeMonths, notesFor, split, stepFor, tenantTapeMonths } from './tape.js';

const june = [{ period: '2026-06', due: 31000, paid: 9000 }, { period: '2026-07', due: 31000, paid: 0 }, { period: '2026-08', due: 31000, paid: 0 }];
const here = (a) => split(june, a).map((r) => r.here);

// split: this month first, extra carried in order; junk amounts count as nothing
assert.deepEqual(here(6500), [6500, 0, 0]);
assert.deepEqual(here(22000), [22000, 0, 0]);
assert.deepEqual(here(31000), [22000, 9000, 0]);
assert.deepEqual(here(200000), [22000, 31000, 31000]);
for (const junk of ['', 'abc', -5, null, undefined]) assert.deepEqual(here(junk), [0, 0, 0]);
assert.deepEqual(split([{ period: '2026-06', due: 500, paid: 700 }], 100).map((r) => [r.cap, r.here]), [[0, 0]]); // overpaid month takes nothing

// describe and notes (Indian grouping, part months marked)
assert.equal(describe(june, 0), 'Drag the tape up or type the amount received.');
assert.equal(describe(june, 6500), '₹6,500 to Jun 2026 (₹15,500 left).');
assert.equal(describe(june, 22000), 'Clears Jun 2026.');
assert.equal(describe(june, 31000), 'Clears Jun 2026, ₹9,000 to Jul 2026 (₹22,000 left).');
assert.equal(describe(june, 200000), 'Clears Jun 2026, clears Jul 2026, clears Aug 2026, ₹1,16,000 to later months.');
assert.equal(describe(june, 0.5), '₹0.50 to Jun 2026 (₹21,999.50 left).');
assert.equal(notesFor(june, 31000), 'For: Jun 2026, Jul 2026 (part)');
assert.equal(notesFor(june, 84000), 'For: Jun 2026, Jul 2026, Aug 2026');

// drag position → amount: equal height per month, rounded to the step, clamped
assert.equal(amountAt(june, 0, 100), 0);
assert.equal(amountAt(june, -1, 100), 0);
assert.equal(amountAt(june, 1, 100), 84000);
assert.equal(amountAt(june, 2, 100), 84000);
assert.equal(amountAt(june, 1 / 3, 100), 22000);
assert.equal(amountAt(june, 0.5, 100), 37500);
assert.equal(amountAt(june, 0.1234, 100), 8100);
assert.equal(amountAt([{ period: '2026-12', due: 1000, paid: 0 }], 0.333, 10), 330);
assert.deepEqual([31000, 1000, 999, 0].map(stepFor), [100, 10, 1, 1]);
assert.equal(amountAt(june, 0.995, 100), 84000); // near the top snaps to everything
assert.equal(amountAt(june, 1 / 3 - 0.005, 100), 22000); // near a month's top snaps to that month full
assert.equal(amountAt(june, 0.005, 100), 0); // near the bottom snaps to nothing
for (const a of [0, 6500, 22000, 37500, 84000]) assert.equal(amountAt(june, fractionOf(june, a) + 0.00001, 100), a); // round trip
assert.equal(fractionOf(june, 200000), 1);
assert.equal(fractionOf([{ period: '2026-12', due: 1000, paid: 1000 }, { period: '2027-01', due: 1000, paid: 0 }], 500), 0.75); // a month with nothing left counts as passed

assert.equal(amountAt([{ period: '2026-12', due: 1612.9, paid: 0 }, { period: '2027-01', due: 5000, paid: 0 }], 0.5, 10), 1612.9); // a full month is exact

// tenant months: clicked, later unpaid ledger months, then the API's upcoming months (booked rent change kept)
const due = (period, amount, paidAmount = 0) => ({ period, amount: String(amount), paidAmount: String(paidAmount) });
const agreement = { dues: [due('0000-00', 2000), due('2026-09', 7500, 7500), due('2026-10', 7500), due('2026-11', 7500, 500)],
  upcoming: [{ period: '2026-12', amount: 7500 }, { period: '2027-01', amount: 9000 }, { period: '2027-02', amount: 9000 }] };
const per = (list) => list.map((m) => [m.period, m.due, m.paid]);
assert.deepEqual(per(tenantTapeMonths(agreement, agreement.dues[0])), [['0000-00', 2000, 0], ['2026-10', 7500, 0], ['2026-11', 7500, 500]]);
assert.deepEqual(per(tenantTapeMonths(agreement, agreement.dues[3])), [['2026-11', 7500, 500], ['2026-12', 7500, 0], ['2027-01', 9000, 0]]);
assert.deepEqual(per(tenantTapeMonths(agreement, { period: '2026-12', amount: 7500, paidAmount: 2000 })), [['2026-12', 7500, 2000], ['2027-01', 9000, 0], ['2027-02', 9000, 0]]);
assert.deepEqual(per(tenantTapeMonths({ ...agreement, upcoming: [] }, agreement.dues[3])), [['2026-11', 7500, 500]]); // ended: nothing ahead

// loan months: clicked, other unpaid oldest first, then months ahead only while the loan is active
const rec = (id, dueDate, amount, paidAmount) => ({ id, dueDate: `${dueDate}T00:00:00.000Z`, amount, paidAmount });
const loan = { status: 'ACTIVE', monthlyInterest: '1000', upcoming: [{ dueDate: '2026-08-10', amount: 733 }, { dueDate: '2026-10-10', amount: 1000 }],
  interestRecords: [rec(3, '2026-07-10', 1000, 0), rec(1, '2026-05-10', 1000, 1000), rec(2, '2026-06-10', 1000, 400)] };
assert.deepEqual(per(loanTapeMonths(loan, loan.interestRecords[0])), [['2026-07', 1000, 0], ['2026-06', 1000, 400], ['2026-08', 733, 0]]);
assert.deepEqual(per(loanTapeMonths({ ...loan, status: 'CLOSED' }, loan.interestRecords[0])), [['2026-07', 1000, 0], ['2026-06', 1000, 400]]);
assert.deepEqual(per(loanTapeMonths(loan, null)), [['2026-08', 733, 0], ['2026-10', 1000, 0]]); // September is paid already: money goes to the gap first
// January is a gap, February part-paid ahead: January comes first
assert.deepEqual(per(loanTapeMonths({ status: 'ACTIVE', upcoming: [{ dueDate: '2027-01-10', amount: 1000 }], interestRecords: [rec(1, '2026-12-10', 1000, 0), rec(2, '2027-02-10', 1000, 400)] }, rec(1, '2026-12-10', 1000, 0))), [['2026-12', 1000, 0], ['2027-01', 1000, 0], ['2027-02', 1000, 400]]);

console.log('tape checks passed');
