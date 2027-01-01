import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ThemeSwitch } from '../../lib/theme';
import { Button, Card, Table, Field, Select, Loading, ErrorNote, PageHeader } from '../../components/ui';

function SmsRemindersCard() {
  const [on, setOn] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.getProfile().then((p) => setOn(!!p.smsReminders)).catch((e) => setError(e.message)); }, []);
  const toggle = async (e) => {
    const next = e.target.checked;
    setError('');
    try { setOn((await api.updatePreferences({ smsReminders: next })).smsReminders); } catch (err) { setError(err.message); }
  };
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-black">SMS reminders and receipts</h2>
      <ErrorNote>{error}</ErrorNote>
      <label className="flex items-start gap-3 font-semibold">
        <input type="checkbox" className="mt-1 h-5 w-5 accent-current" checked={!!on} disabled={on === null} onChange={toggle} />
        <span>
          Text my tenants and borrowers on their due date and when I record a payment
          <span className="block text-sm text-muted">
            Once a day (9:00 AM IST), each tenant or regular whose payment is due that day, and each borrower whose interest
            is due that day, gets an SMS with the amount due and their total still owed if it is more, as long as it isn't
            fully paid. When you record a payment, the person gets a receipt: which months it cleared and what is
            still due, month by month. Sent from the phone running SMS Push Gateway, to the number on their record.
            This is the master switch: each category (on its settings page) and Lending (on the Lending page) also has
            its own reminder and receipt boxes.
          </span>
        </span>
      </label>
    </Card>
  );
}

const DAYS = [{ value: 0, label: 'Off' }, ...Array.from({ length: 15 }, (_, i) => ({ value: i + 1, label: `${i + 1} day${i ? 's' : ''}` }))];

// Extra reminder days, and the UPI ID that WhatsApp reminders link to.
function CollectingCard() {
  const [p, setP] = useState(null);
  const [upi, setUpi] = useState({ upiId: '', upiName: '' });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const { refresh } = useAuth();
  useEffect(() => { api.getProfile().then((d) => { setP(d); setUpi({ upiId: d.upiId || '', upiName: d.upiName || '' }); }).catch((e) => setError(e.message)); }, []);
  const save = async (d) => {
    setError(''); setSaved(false);
    try { const r = await api.updatePreferences(d); setP({ ...p, ...r }); refresh(); return true; } catch (e) { setError(e.message); return false; }
  };
  if (!p) return <ErrorNote>{error}</ErrorNote>;
  return (
    <Card className="space-y-5">
      <h2 className="text-lg font-black">Collecting payments</h2>
      <ErrorNote>{error}</ErrorNote>
      <div className="space-y-3">
        <h3 className="font-extrabold">Extra SMS reminders</h3>
        <div className="grid max-w-md grid-cols-2 gap-4">
          <Select label="Before the due date" value={p.remindBeforeDays} onChange={(e) => save({ remindBeforeDays: Number(e.target.value) })} options={DAYS} />
          <Select label="After, if still unpaid" value={p.remindAfterDays} onChange={(e) => save({ remindAfterDays: Number(e.target.value) })} options={DAYS} />
        </div>
        <p className="text-sm font-semibold text-muted">One extra SMS each, on top of the one on the due date. The SMS switches above, on each category and on each person still apply.</p>
      </div>
      <form className="space-y-3 border-t border-line pt-5" onSubmit={async (e) => { e.preventDefault(); if (await save({ upiId: upi.upiId.trim(), upiName: upi.upiName.trim() })) setSaved(true); }}>
        <h3 className="font-extrabold">UPI ID for WhatsApp reminders</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="UPI ID" placeholder="name@bank" autoCapitalize="none" autoCorrect="off" value={upi.upiId} onChange={(e) => { setSaved(false); setUpi({ ...upi, upiId: e.target.value }); }} />
          <Field label="Name shown to the payer" value={upi.upiName} onChange={(e) => { setSaved(false); setUpi({ ...upi, upiName: e.target.value }); }} />
        </div>
        <p className="text-sm font-semibold text-muted">"Remind on WhatsApp" then adds a link that opens the payer's UPI app with the amount filled in. Anyone with that link can see this name, UPI ID and the amount. Payments made this way still have to be recorded here. Leave the UPI ID empty to turn it off.</p>
        <div className="flex items-center gap-3"><Button type="submit">Save</Button>{saved && <span role="status" className="font-bold">Saved.</span>}</div>
      </form>
    </Card>
  );
}

function DevicesCard() {
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const run = async () => { setMsg(''); setError(''); try { await api.signOutOthers(); setMsg('Every other phone and computer is signed out.'); } catch (e) { setError(e.message); } };
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-black">Signed-in devices</h2>
      <p className="text-sm font-semibold text-muted">Lost a phone, or signed in somewhere you shouldn't have? This keeps you signed in here only. Changing your password does the same.</p>
      <ErrorNote>{error}</ErrorNote>
      {msg && <p role="status" className="font-bold">{msg}</p>}
      <Button variant="secondary" onClick={run}>Sign out other devices</Button>
    </Card>
  );
}

function PasswordCard() {
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [error, setError] = useState('');
  const [ok, setOk] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setError(''); setOk(false);
    if (f.newPassword.length < 8) return setError('New password must be at least 8 characters.');
    if (f.newPassword !== f.confirm) return setError('New passwords do not match.');
    try { await api.changePassword({ currentPassword: f.currentPassword, newPassword: f.newPassword }); setOk(true); setF({ currentPassword: '', newPassword: '', confirm: '' }); }
    catch (err) { setError(err.message); }
  };
  return (
    <Card>
      <form onSubmit={submit} className="max-w-sm space-y-4" noValidate>
        <h2 className="text-lg font-black">Change password</h2>
        <Field label="Current password" type="password" value={f.currentPassword} onChange={set('currentPassword')} autoComplete="current-password" />
        <Field label="New password (min 8 characters)" type="password" value={f.newPassword} onChange={set('newPassword')} autoComplete="new-password" />
        <Field label="Confirm new password" type="password" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" />
        <ErrorNote>{error}</ErrorNote>
        {ok && <p role="status" className="font-bold">Password updated. Other devices are signed out.</p>}
        <Button type="submit">Update password</Button>
      </form>
    </Card>
  );
}

function FamilyCard() {
  const [rows, setRows] = useState(null);
  const [f, setF] = useState({ username: '', name: '', password: '' });
  const [pw, setPw] = useState({}); // id -> new password being typed
  const [error, setError] = useState('');
  const load = useCallback(() => api.getMembers().then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn) => { setError(''); try { await fn(); await load(); } catch (e) { setError(e.message); } };

  const create = (e) => {
    e.preventDefault();
    if (!f.username.trim() || !f.name.trim()) return setError('Username and name are required.');
    if (f.password.length < 8) return setError('Password must be at least 8 characters.');
    run(async () => { await api.createMember({ username: f.username.trim(), name: f.name.trim(), password: f.password }); setF({ username: '', name: '', password: '' }); });
  };
  const reset = (m) => {
    const v = pw[m.id] || '';
    if (v.length < 8) return setError('Password must be at least 8 characters.');
    run(async () => { await api.updateMember(m.id, { password: v }); setPw({ ...pw, [m.id]: '' }); });
  };
  const cols = [
    { key: 'name', m: 'title', header: 'Name' },
    { key: 'username', m: 'plain', header: 'Username' },
    { key: 'active', m: 'amount', header: 'Status', render: (m) => (m.active ? 'Enabled' : 'Disabled') },
    { key: 'reset', m: 'act', header: 'Reset password', render: (m) => (
      <span className="flex gap-2">
        <input aria-label={`New password for ${m.username}`} className="field !py-1" type="text" autoComplete="off" placeholder="Min 8 characters" value={pw[m.id] || ''} onChange={(e) => setPw({ ...pw, [m.id]: e.target.value })} />
        <Button className="!px-3 !py-1 text-sm" onClick={() => reset(m)}>Reset</Button>
      </span>) },
    { key: 'toggle', m: 'act', header: '', render: (m) => <Button className="!px-3 !py-1 text-sm" onClick={() => run(() => api.updateMember(m.id, { active: !m.active }))}>{m.active ? 'Disable' : 'Enable'}</Button> },
  ];
  return (
    <Card className="space-y-4">
      <h2 className="text-lg font-black">Family accounts</h2>
      <p className="font-semibold text-muted">Each family member gets a separate, empty workspace. They must change the starting password at first login.</p>
      <form onSubmit={create} className="grid gap-3 sm:grid-cols-4 sm:items-end" noValidate>
        <Field label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Field label="Username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" autoCapitalize="none" autoCorrect="off" />
        <Field label="Starting password (min 8)" type="text" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="off" />
        <Button type="submit">Create account</Button>
      </form>
      <ErrorNote>{error}</ErrorNote>
      {rows ? <Table columns={cols} rows={rows} empty="No family accounts yet." /> : <Loading />}
    </Card>
  );
}

function ArchivedCard() {
  const [rows, setRows] = useState(null);
  useEffect(() => { api.getAllCategories().then((c) => setRows(c.filter((x) => x.archived))).catch(() => setRows([])); }, []);
  if (!rows?.length) return null;
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-black">Archived categories</h2>
      <ul className="space-y-2">
        {rows.map((c) => (
          <li key={c.id} className="glass-in flex items-center justify-between gap-3 rounded-2xl p-3.5">
            <span className="font-extrabold">{c.name}</span>
            <Link className="btn !px-3 !py-1.5 text-sm" to={`/c/${c.id}/settings`}>Open to restore</Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" sub={user?.name} />
      <Card><ThemeSwitch /></Card>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-black">Change history</h2><p className="text-sm font-semibold text-muted">What was added, changed or deleted, and Restore for deleted entries</p></div>
        <Link className="btn" to="/settings/history">Open</Link>
      </Card>
      <SmsRemindersCard />
      <CollectingCard />
      <PasswordCard />
      <DevicesCard />
      <ArchivedCard />
      {user?.role === 'ADMIN' && <FamilyCard />}
    </div>
  );
}
