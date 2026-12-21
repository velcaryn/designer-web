'use client';
/**
 * One purchase order in full: the supplier's bill it was booked against,
 * every line with the batches, expiry and MRP received, the purchase voucher
 * and what happened to the order, in order. Read-only; it is opened from
 * the PO number on the Purchases list.
 */
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { formatExpiry } from '@/lib/cloud/inventory/batches';
import './poDetails.css';

const money = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
const when = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
const qtyFmt = (v) => { const n = Number(v) || 0; return Number.isInteger(n) ? String(n) : n.toLocaleString('en-IN', { maximumFractionDigits: 3 }); };

export default function PurchaseOrderDetails({ order, status, onClose }) {
    const closeRef = useRef(null);
    useEffect(() => {
        closeRef.current?.focus();
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const bill = order.supplierBill || null;
    const lines = order.lineItems || [];
    const posted = order.ledgerPosting?.status === 'posted' ? order.ledgerPosting : null;
    const taxable = lines.reduce((s, l) => s + (Number(l.totalPrice) || 0), 0);

    const facts = [
        ['Vendor', order.vendorName],
        ['Supplier bill', bill?.number || (order.status === 'received' || order.status === 'billed' || order.status === 'paid' ? 'Not recorded' : 'Not received yet')],
        bill?.date ? ['Bill date', day(bill.date)] : null,
        bill?.amount ? ['Bill net amount', money(bill.amount)] : null,
        bill && Number(bill.roundOff) ? ['Round off', `${bill.roundOff > 0 ? '+' : '-'} ${money(Math.abs(bill.roundOff))}`] : null,
        order.receivedAt ? ['Goods received', when(order.receivedAt)] : null,
        posted ? ['Purchase voucher', posted.voucherNumber] : null,
        order.expectedDate ? ['Expected', day(order.expectedDate)] : null,
        ['Ordered', day(order.createdAt)],
    ].filter(Boolean);

    return (
        <div className="vpo-scrim" role="dialog" aria-modal="true" aria-labelledby="vpo-title" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            <section className="vpo-panel">
                <header className="vpo-head">
                    <div>
                        <p className="vpo-kicker">Purchase order</p>
                        <h2 id="vpo-title" className="vpo-title">{order.poNumber}</h2>
                    </div>
                    <span className="vpo-status" style={{ background: status.bg, color: status.text }}>{status.label}</span>
                    <button ref={closeRef} type="button" className="vpo-close" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button>
                </header>

                <dl className="vpo-facts">
                    {facts.map(([k, v]) => (
                        <div key={k} className="vpo-fact"><dt>{k}</dt><dd>{v}</dd></div>
                    ))}
                </dl>

                <div className="vpo-tablewrap">
                    <table className="vpo-table">
                        <thead>
                            <tr><th>#</th><th>Item</th><th>HSN</th><th className="r">Qty</th><th className="r">Rate</th><th className="r">GST</th><th className="r">Amount</th></tr>
                        </thead>
                        <tbody>
                            {lines.map((l, i) => (
                                <LineRows key={i} n={i + 1} line={l} />
                            ))}
                        </tbody>
                        <tfoot>
                            <tr><td colSpan={6} className="r">Taxable value</td><td className="r">{money(order.subtotal ?? taxable)}</td></tr>
                            <tr><td colSpan={6} className="r">GST</td><td className="r">{money(order.taxAmount)}</td></tr>
                            <tr className="vpo-grand"><td colSpan={6} className="r">PO total</td><td className="r">{money(order.grandTotal)}</td></tr>
                            {bill?.amount ? <tr className="vpo-grand"><td colSpan={6} className="r">Payable on bill {bill.number}</td><td className="r">{money(bill.amount)}</td></tr> : null}
                        </tfoot>
                    </table>
                </div>

                {order.notes ? <p className="vpo-notes"><b>Notes.</b> {order.notes}</p> : null}

                {(order.history || []).length > 0 && (
                    <div className="vpo-history">
                        <h3>What happened</h3>
                        <ol>
                            {[...order.history].reverse().map((h, i) => (
                                <li key={i}><time>{when(h.at)}</time><span>{h.message}</span></li>
                            ))}
                        </ol>
                    </div>
                )}
            </section>
        </div>
    );
}

function LineRows({ n, line }) {
    const batches = line.batches || [];
    return (
        <>
            <tr className={batches.length ? 'vpo-has-batches' : ''}>
                <td className="num">{n}</td>
                <td className="prod">{line.product}</td>
                <td>{line.hsnCode || ''}</td>
                <td className="r">{qtyFmt(line.qty)} {line.unit || ''}</td>
                <td className="r">{money(line.unitPrice)}</td>
                <td className="r">{line.taxRate ?? 0}%</td>
                <td className="r strong">{money(line.totalPrice)}</td>
            </tr>
            {batches.map((b, j) => (
                <tr key={j} className="vpo-batch">
                    <td></td>
                    <td colSpan={6}>
                        Batch <b>{b.batchNo}</b>
                        {b.expiryDate ? <> · Exp <b>{formatExpiry(b.expiryDate)}</b></> : null}
                        {' '}· {qtyFmt(b.qty)} {line.unit || ''}
                        {b.mrp ? <> · MRP {money(b.mrp)} a {String(line.unit || 'unit').toLowerCase()}</> : null}
                    </td>
                </tr>
            ))}
        </>
    );
}
