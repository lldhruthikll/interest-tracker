const bcrypt = require('bcryptjs');
const prisma = require('../config/db');
const { issueToken, loginLimiter } = require('../middleware/auth');
const { ValidationError, HttpError, fields } = require('../lib/errors');
const { logEvent, diff } = require('../services/history');

// Compared against when the user is missing/inactive so response time doesn't reveal account existence.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', 10);

async function login(req, res) {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    throw new ValidationError('Username and password are required');
  }
  if (loginLimiter.blocked(req)) throw new HttpError(429, 'Too many failed attempts, try again later');

  const user = await prisma.user.findUnique({ where: { username } });
  const usable = user && user.active;
  const ok = await bcrypt.compare(password, usable ? user.password : DUMMY_HASH);
  if (!usable || !ok) {
    loginLimiter.fail(req);
    throw new HttpError(401, 'Invalid credentials');
  }
  loginLimiter.reset(req);

  res.json({
    token: issueToken(user),
    user: { id: user.id, username: user.username, name: user.name, role: user.role, mustChangePassword: user.mustChangePassword },
  });
}

async function getProfile(req, res) {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { id: true, username: true, name: true, role: true, mustChangePassword: true, smsReminders: true,
      lendingSmsReminders: true, lendingSmsReceipts: true, remindBeforeDays: true, remindAfterDays: true, upiId: true, upiName: true, createdAt: true },
  });
  res.json(user);
}

async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    throw new ValidationError('New password must be at least 8 characters');
  }
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (typeof currentPassword !== 'string' || !(await bcrypt.compare(currentPassword, user.password))) {
    throw new HttpError(400, 'Current password is incorrect'); // not 401: the client logs out on 401
  }
  if (newPassword === currentPassword) throw new ValidationError('Choose a password different from the current one');
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { password: await bcrypt.hash(newPassword, 10), mustChangePassword: false, tokenVersion: { increment: 1 } },
  });
  await logEvent(user.id, 'Password changed; other devices signed out');
  res.json({ ok: true, token: issueToken(updated) }); // a fresh token keeps this device signed in
}

async function signOutOthers(req, res) {
  const user = await prisma.user.update({ where: { id: req.user.id }, data: { tokenVersion: { increment: 1 } } });
  await logEvent(user.id, 'Signed out other devices');
  res.json({ token: issueToken(user) });
}

// Owner-only (mounted under the ADMIN/MEMBER routes): the SMS master switch and Lending's two SMS switches.
// Any subset; the response echoes the fields that were sent.
// Also the extra reminder days (0 = off) and the UPI ID used in WhatsApp pay links.
const PREFS = { smsReminders: 'bool', lendingSmsReminders: 'bool', lendingSmsReceipts: 'bool', upiId: 'opt', upiName: 'opt' };
const DAYS = ['remindBeforeDays', 'remindAfterDays'];
async function updatePreferences(req, res) {
  const data = fields(req.body, PREFS, true);
  for (const k of DAYS) {
    if (req.body?.[k] === undefined) continue;
    if (!Number.isInteger(req.body[k]) || req.body[k] < 0 || req.body[k] > 15) throw new ValidationError(`${k} must be a whole number from 0 to 15`);
    data[k] = req.body[k];
  }
  if (data.upiId && !/^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/.test(data.upiId)) throw new ValidationError('That is not a UPI ID (it looks like name@bank)');
  if (!Object.keys(data).length) throw new ValidationError(`Send one of ${[...Object.keys(PREFS), ...DAYS].join(', ')}`);
  const select = Object.fromEntries(Object.keys(data).map((k) => [k, true]));
  const before = await prisma.user.findUnique({ where: { id: req.user.id }, select });
  const after = await prisma.user.update({ where: { id: req.user.id }, data, select });
  const changes = diff(before, after);
  if (changes) await logEvent(req.user.id, 'Settings', 'UPDATED', changes);
  res.json(after);
}

module.exports = { login, getProfile, changePassword, signOutOthers, updatePreferences };
