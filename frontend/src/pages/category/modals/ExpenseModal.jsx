import React, { useState } from 'react';
import { api } from '../../../api/client';
import { Button, Modal, Field, Select, ErrorNote } from '../../../components/ui';
import { todayIST } from '../../../lib/format';

// cat: the category, or {name: 'Lending'} (no id). places: its active places [{id, name}]. expense = edit mode. placeId pre-selects a place for a new one.
export default function ExpenseModal({ cat, places = [], expense, placeId = '', onClose, onDone }) {
  const [f, setF] = useState({ amount: expense?.amount ?? '', date: expense?.date ?? todayIST(),
    description: expense?.description ?? '', placeId: String(expense ? expense.placeId ?? '' : placeId) });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // an expense on a since-archived place keeps that place as a choice
  const choices = expense?.placeId && !places.some((p) => p.id === expense.placeId)
    ? [...places, { id: expense.placeId, name: expense.placeName }] : places;

  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      const body = { ...f, description: f.description.trim(), placeId: f.placeId ? Number(f.placeId) : null };
      await (expense ? api.updateExpense(expense.id, body) : api.createExpense(cat.id, body));
      onDone();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <Modal open title={expense ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorNote>{error}</ErrorNote>
        <p className="font-extrabold">{cat.name}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount (₹)" type="number" min="0.01" step="0.01" required value={f.amount} onChange={set('amount')} />
          <Field label="Date" type="date" required max={todayIST()} value={f.date} onChange={set('date')} />
          <Field label="Spent on" required placeholder="e.g. Gate repair" value={f.description} onChange={set('description')} />
          {cat.placeLabel && choices.length > 0 && (
            <Select label={cat.placeLabel} value={f.placeId} onChange={set('placeId')}
              options={[{ value: '', label: 'Whole category' }, ...choices.map((p) => ({ value: String(p.id), label: p.name }))]} />
          )}
        </div>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save expense'}</Button>
        </div>
      </form>
    </Modal>
  );
}
