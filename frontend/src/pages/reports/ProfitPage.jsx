import React, { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Card, Chips, ErrorNote, Loading, PageHeader, Select, StatCard, Table } from '../../components/ui';
import { formatINR, periodLabel, todayIST } from '../../lib/format';

const money = (key, header) => ({ key, header, m: 'skip0', align: 'right', render: (r) => formatINR(r[key]) });
const COLS = [money('collected', 'Collected'), money('advanceKept', 'Advance kept'), money('expenses', 'Expenses'), money('writtenOff', 'Written off'),
  { key: 'profit', m: 'amount', header: 'Profit', align: 'right', render: (r) => <strong className="font-black">{formatINR(r.profit)}</strong> }];

export default function ProfitPage() {
  const thisYear = Number(todayIST().slice(0, 4));
  const YEARS = Array.from({ length: 6 }, (_, i) => thisYear - i);
  const [year, setYear] = useState(thisYear);
  const [ledger, setLedger] = useState('');
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setD(null); setError('');
    api.getProfit(year).then((r) => live && setD(r)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [year]);
  const one = d?.ledgers.find((l) => l.key === ledger);
  const view = one || d;
  const months = view?.months.map((m, i) => ({ ...m, id: `${year}-${String(i + 1).padStart(2, '0')}` })).filter((m) => m.id <= todayIST().slice(0, 7));
  return (
    <div className="space-y-6">
      <PageHeader inline title="Profit" sub="Interest and rent collected, less what you spent">
        <Select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))} options={YEARS} />
      </PageHeader>
      <ErrorNote>{error}</ErrorNote>
      {!d ? !error && <Loading /> : (
        <>
          <Chips value={one ? ledger : ''} onChange={setLedger}
            options={[{ value: '', label: 'All ledgers' }, ...d.ledgers.map((l) => ({ value: l.key, label: `${l.name}${l.archived ? ' (archived)' : ''}` }))]} />
          <div className="stats grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label={`Profit ${year}`} value={formatINR(view.total.profit)} tone="paid" />
            <StatCard label="Collected" value={formatINR(view.total.collected)} note={view.total.advanceKept ? `+ ${formatINR(view.total.advanceKept)} advance kept` : undefined} tone="paid" />
            <StatCard label="Expenses" value={formatINR(view.total.expenses)} tone="partial" />
            <StatCard label="Principal written off" value={formatINR(view.total.writtenOff)} note="On closed loans" tone="overdue" />
          </div>
          <Card>
            <h2 className="mb-3 text-lg font-black">By month</h2>
            <Table rows={months} columns={[{ key: 'id', m: 'title', header: 'Month', render: (m) => periodLabel(m.id) }, ...COLS]} />
          </Card>
          {!one && (
            <Card>
              <h2 className="mb-3 text-lg font-black">By ledger</h2>
              <Table rows={d.ledgers.map((l) => ({ ...l.total, id: l.key, name: l.name }))} columns={[{ key: 'name', m: 'title', header: 'Ledger' }, ...COLS]} />
            </Card>
          )}
          <p className="text-sm font-semibold text-muted">Money counts in the month it was received or spent. Principal given or returned, advances you hold, and credit are not income, so they are left out.</p>
        </>
      )}
    </div>
  );
}
