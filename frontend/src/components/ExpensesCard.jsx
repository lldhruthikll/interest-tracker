import React, { useState } from 'react';
import { api } from '../api/client';
import { Button, Card, ErrorNote, Table } from './ui';
import { formatINR, formatDate } from '../lib/format';
import ExpenseModal from '../pages/category/modals/ExpenseModal';

// Expense list with Edit and Delete, for a category or Lending. onChange reloads the page's figures.
export default function ExpensesCard({ cat, places, expenses, note, onChange }) {
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const remove = async (e) => {
    if (!window.confirm(`Delete "${e.description}" (${formatINR(e.amount)})? You can restore it from Settings → Change history.`)) return;
    setError('');
    try { await api.deleteExpense(e.id); await onChange(); } catch (err) { setError(err.message); }
  };
  return (
    <Card>
      <h2 className="mb-3 text-lg font-black">Expenses</h2>
      <ErrorNote>{error}</ErrorNote>
      <Table rows={expenses} empty="No expenses yet." columns={[
        { key: 'date', m: 'plain', header: 'Date', render: (e) => formatDate(e.date) },
        { key: 'description', m: 'title', header: 'Spent on' },
        ...(cat.placeLabel ? [{ key: 'placeName', m: 'plain', header: cat.placeLabel, render: (e) => e.placeName || 'Whole category' }] : []),
        { key: 'amount', m: 'amount', header: 'Amount', align: 'right', render: (e) => formatINR(e.amount) },
        { key: 'act', m: 'act', header: '', align: 'right', render: (e) => (
          <span className="inline-flex gap-2">
            <Button variant="secondary" className="!px-3 !py-1.5 text-sm" onClick={() => setEditing(e)}>Edit</Button>
            <Button variant="secondary" className="!px-3 !py-1.5 text-sm" onClick={() => remove(e)}>Delete</Button>
          </span>) },
      ]} />
      {note && <p className="mt-3 text-sm font-semibold text-muted">{note}</p>}
      {editing && <ExpenseModal cat={cat} places={places} expense={editing}
        onClose={() => setEditing(null)} onDone={() => { setEditing(null); onChange(); }} />}
    </Card>
  );
}
