import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api/client';
import { Backdrop, Button, Card, ErrorNote, Loading, Logo } from '../components/ui';
import { formatINR } from '../lib/format';

// Public page behind a WhatsApp pay link: amount, a button that opens the phone's UPI app, and the UPI ID to copy.
export default function PayPage() {
  const { code } = useParams();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.getPayLink(code).then(setD).catch((e) => setError(e.message)); }, [code]);
  const upi = d && `upi://pay?${Object.entries({ pa: d.upiId, pn: d.name, am: d.amount.toFixed(2), cu: 'INR' }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
  const copy = async () => { try { await navigator.clipboard.writeText(d.upiId); setCopied(true); } catch { setCopied(false); } };
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Backdrop />
      <Card className="w-full max-w-sm space-y-5 !p-8 text-center">
        <div className="flex items-center justify-center gap-2 text-[17px] font-black"><Logo /> FinLedger</div>
        {error ? <ErrorNote>{error}</ErrorNote> : !d ? <Loading /> : (
          <>
            <div>
              <p className="font-semibold text-muted">Pay {d.name}</p>
              <h1 className="text-4xl font-black tabnum">{formatINR(d.amount)}</h1>
            </div>
            <a href={upi} className="btn-primary w-full">Pay with a UPI app</a>
            <div className="glass-in space-y-3 rounded-2xl p-4">
              <p className="text-sm font-semibold text-muted">Button not opening your app? Pay to this UPI ID:</p>
              <p className="break-all font-extrabold">{d.upiId}</p>
              <Button variant="secondary" className="w-full" onClick={copy}><span role="status">{copied ? 'Copied' : 'Copy UPI ID'}</span></Button>
            </div>
            <p className="text-sm font-semibold text-muted">Check the name in your UPI app before you pay.</p>
          </>
        )}
      </Card>
    </div>
  );
}
