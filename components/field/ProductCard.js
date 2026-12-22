/**
 * One product as the rep needs it in front of a buyer: what it is (name, types,
 * brand), what it costs the hospital (rate a piece before GST, the box price,
 * MRP, GST) and whether Velcaryn has it in hand. `action` is the button at the
 * right (Add, or Quote it).
 */
import { formatRupees } from '@/components/field/fmt';
import { perLineUnit } from '@/lib/cloud/inventory/units';

export default function ProductCard({ item: i, action = null, active = false }) {
    const box = i.packUnit && i.unitsPerPack > 1 ? { unit: i.packUnit, size: i.unitsPerPack } : null;
    const hasPrice = i.price > 0;
    return (
        <li className={`vbf-prod${active ? ' is-active' : ''}`}>
            <div className="vbf-prod__main">
                <span className="vbf-prod__name">{i.title || i.name}</span>
                {i.types && <span className="vbf-prod__types">{i.types}</span>}
                <span className="vbf-prod__tags">
                    {i.manufacturer && <span className="vbf-pill vbf-pill--info">{i.manufacturer}</span>}
                    {i.section && <span className="vbf-prod__section">{i.section}</span>}
                </span>
                <span className={`vbf-prod__stock${i.stock > 0 ? ' is-in' : ''}`}>{i.stock > 0 ? `✓ In stock: ${i.stockText}` : 'Not in stock now'}</span>
            </div>
            <div className="vbf-prod__price">
                {hasPrice ? (
                    <>
                        <strong className="vbf-prod__rate">{formatRupees(i.price)}</strong>
                        <span className="vbf-prod__unit">a {String(i.unit || 'piece').toLowerCase() === 'pcs' ? 'piece' : i.unit}</span>
                        {box && <span className="vbf-prod__box">{box.unit} of {box.size}: <strong>{formatRupees(perLineUnit(i, i.price, box.unit))}</strong></span>}
                    </>
                ) : <span className="vbf-prod__unit">Price not set</span>}
                <span className="vbf-prod__small">{[i.mrp > 0 ? `MRP ${formatRupees(i.mrp)}` : '', i.taxRate ? `GST ${i.taxRate}%` : ''].filter(Boolean).join(' · ')}</span>
                {action}
            </div>
        </li>
    );
}
