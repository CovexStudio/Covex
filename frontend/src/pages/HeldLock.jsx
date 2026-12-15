import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { heldLock } from '../lib/heldLocks';
import EventChrome from '../components/EventChrome.jsx';
import GreenWord from '../components/GreenWord.jsx';

function kas(sompi) {
  return (Number(sompi) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export default function HeldLock() {
  const { id } = useParams();
  const lock = heldLock(id);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!lock) return undefined;
    let live = true;
    fetch(`https://api.kaspa.org/addresses/${encodeURIComponent(lock.address)}/utxos`, {
      headers: { Accept: 'application/json' },
    })
      .then((response) => {
        if (!response.ok) throw new Error('The covenant could not be read.');
        return response.json();
      })
      .then((body) => { if (live) setRows(Array.isArray(body) ? body : []); })
      .catch((reason) => { if (live) setError(reason.message || 'The covenant could not be read.'); });
    return () => { live = false; };
  }, [lock]);

  if (!lock) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-[#f7f8fa]">
        <p className="text-lg">This covenant is not one of the seeded locks.</p>
        <EventChrome
          indexedOnly
          emptyCoin
          covenant={{
            name: 'Ticket lock',
            network: 'mainnet',
            description: 'This address is not one of the seeded locks. Nothing on this page can spend a coin.',
          }}
        />
      </div>
    );
  }

  const total = (rows || []).reduce((sum, row) => sum + Number(row?.utxoEntry?.amount || 0), 0);

  return (
    <div className="relative z-10">
      <EventChrome
        indexedOnly
        lockedKas={lock.seedKas}
        covenant={{
          name: lock.name,
          network: 'mainnet',
          tx_id: lock.seedTx,
          address: lock.address,
          description: `${lock.hook} The 10,000 KAS draw is a different address. This script does not return the seed until DAA score ${lock.refundAfter.toLocaleString()}.`,
        }}
      />
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="text-[12px] font-semibold uppercase tracking-[0.22em] text-[#49eacb]">A separate covenant</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-[-0.04em] text-[#f7f8fa] sm:text-6xl"><GreenWord text={lock.name} /></h1>
        <p className="mt-6 text-lg leading-relaxed text-[#f7f8fa]">{lock.hook}</p>

        <section className="mt-8 space-y-3 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 sm:p-8 text-[16px] leading-relaxed text-[#f7f8fa]">
          <p>{lock.tickets} tickets. Each ticket is {lock.ticketKas.toLocaleString()} KAS. One ticket is paid {lock.prizeKas.toLocaleString()} KAS. The creator share on a full draw is {lock.feeKas.toLocaleString()} KAS.</p>
          <p>The seed is {lock.seedKas} KAS. A return is allowed after DAA score {lock.refundAfter.toLocaleString()}.</p>
          <p>
            {rows == null && !error ? 'Reading the coins at this address.' : null}
            {error}
            {rows ? `This address currently holds ${kas(total)} KAS across ${rows.length} coin${rows.length === 1 ? '' : 's'}.` : null}
          </p>
          <p className="break-all text-[13px] text-[#49eacb]">{lock.address}</p>
          <p className="break-all text-[13px] text-[#49eacb]">
            Seed transaction {lock.seedTx}
          </p>
          <p>The 10,000 KAS draw is a different address. Buying a ticket there does not spend this covenant. This lock is not listed with the working events. The script does not return the seed until DAA score {lock.refundAfter.toLocaleString()}. The live score is still below that, so the coins stay here.</p>
        </section>
      </div>
    </div>
  );
}
