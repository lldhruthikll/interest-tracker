// Sidebar search: tenants/regulars (by name, phone or unit) and borrowers (by name or phone), owner-scoped.
const { normalizePhone } = require('./reminderController');
const MIN = 2;
const wa = (phone) => normalizePhone(phone)?.slice(1) ?? null; // for a WhatsApp link, as in services/collect

// phones are typed with spaces, dashes or +91: compare the last 10 digits typed with the digits stored
async function phoneIds(db, model, q) {
  const digits = q.replace(/\D/g, '').slice(-10);
  if (digits.length < 4 || /[a-z]/i.test(q)) return [];
  return (await db[model].findMany({ select: { id: true, phone: true } })).filter((p) => String(p.phone ?? '').replace(/\D/g, '').includes(digits)).map((p) => p.id);
}

// % _ and \ mean "anything" to the database: search for them as typed
const literal = (s) => s.replace(/[\\%_]/g, '\\$&');

async function search(req, res) {
  const q = String(req.query.q ?? '').trim().slice(0, 50);
  if (q.length < MIN) return res.json({ tenants: [], borrowers: [] });
  const text = literal(q);
  const like = { contains: text, mode: 'insensitive' };
  const agreements = await req.db.agreement.findMany({
    where: { OR: [{ payer: { name: like } }, { payer: { phone: { contains: text } } }, { payerId: { in: await phoneIds(req.db, 'payer', q) } }, { unit: { name: like } }] },
    include: { payer: true, unit: { include: { place: { include: { category: true } } } } },
    orderBy: [{ status: 'asc' }, { id: 'desc' }], // ACTIVE before ENDED, newest first
    take: 20,
  });
  const borrowers = await req.db.borrower.findMany({
    where: { OR: [{ name: like }, { phone: { contains: text } }, { id: { in: await phoneIds(req.db, 'borrower', q) } }] }, orderBy: { name: 'asc' }, take: 10 });
  res.json({
    tenants: agreements.map((a) => ({ agreementId: a.id, name: a.payer.name, phone: a.payer.phone, wa: wa(a.payer.phone), unit: a.unit.name,
      category: a.unit.place.category.name, status: a.status })),
    borrowers: borrowers.map((b) => ({ id: b.id, name: b.name, phone: b.phone, wa: wa(b.phone) })),
  });
}

module.exports = { search, phoneIds, literal };
