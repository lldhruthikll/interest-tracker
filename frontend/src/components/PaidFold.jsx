import React, { useState } from 'react';
import { Button, Table } from './ui';

// A month table that folds away the months already paid once there are more than three.
export default function PaidFold({ rows, isPaid, ...p }) {
  const [open, setOpen] = useState(false);
  const n = rows.filter(isPaid).length;
  if (n <= 3) return <Table rows={rows} {...p} />;
  return (
    <>
      <Table rows={open ? rows : rows.filter((r) => !isPaid(r))} {...p} empty="Every month so far is paid." />
      <Button variant="secondary" className="mt-3 w-full" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} {n} paid months</Button>
    </>
  );
}
