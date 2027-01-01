// "Remind on WhatsApp": the message, and a pay link for the owner's UPI ID.
// The link is /pay/<ownerId>-<paise>-<signature>. The signature stops anyone changing the amount or making links of
// their own on this site; the UPI ID is looked up when the link is opened, so it always goes to the current one.
const crypto = require('crypto');
const prisma = require('../config/db');
const { NotFound } = require('../lib/errors');
const { todayIST } = require('../lib/dates');

const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const sign = (ownerId, paise) => crypto.createHmac('sha256', process.env.JWT_SECRET).update(`pay:${ownerId}:${paise}`).digest('hex').slice(0, 24);
const payPath = (owner, paise) => (owner.upiId ? `/pay/${owner.id}-${paise}-${sign(owner.id, paise)}` : null);

const CAP = 6; // months named; the total always counts all
// items: [{ label, paise }], oldest first. null when nothing is due or the phone number can't be used.
function dueMessage({ owner, name, phone, unitName, items, normalizePhone, dayLabel }) {
  const open = items.filter((i) => i.paise > 0);
  const total = open.reduce((s, i) => s + i.paise, 0);
  const to = normalizePhone(phone);
  if (!total || !to) return null;
  const months = open.slice(0, CAP).map((i) => `${i.label} ${inr(i.paise)}`).join(', ') + (open.length > CAP ? `, and ${open.length - CAP} more` : '');
  const what = unitName ? `${inr(total)} is due for ${unitName}` : `${inr(total)} interest is due`;
  return { phone: to.slice(1), text: `Hi ${name.trim()}, ${what} as of ${dayLabel(todayIST())}: ${months}.`, payPath: payPath(owner, total) };
}

// Public: whoever holds the link sees the name, UPI ID and amount, nothing else.
async function openPayLink(req, res) {
  const [, id, paise, sig] = /^([1-9]\d{0,8})-([1-9]\d{0,11})-([0-9a-f]{24})$/.exec(req.params.code) ?? [];
  const valid = sig && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(Number(id), Number(paise))));
  const owner = valid && await prisma.user.findUnique({ where: { id: Number(id) }, select: { active: true, name: true, upiId: true, upiName: true } });
  if (!owner?.active || !owner.upiId) throw new NotFound('This payment link is not valid');
  res.json({ name: owner.upiName || owner.name, upiId: owner.upiId, amount: Number(paise) / 100 });
}

module.exports = { dueMessage, openPayLink };
