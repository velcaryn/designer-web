'use client';
/** A bottom sheet: closes on the backdrop, on Escape, or from its own buttons. */
import { useEffect, useId } from 'react';

export default function Sheet({ title, icon, children, onClose, tall = false }) {
    const id = useId();
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        document.addEventListener('keydown', onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
    }, [onClose]);
    return (
        <div className="vbf-sheet-wrap" role="dialog" aria-modal="true" aria-labelledby={id} onClick={e => { if (e.target === e.currentTarget) onClose?.(); }}>
            <div className={`vbf-sheet${tall ? ' vbf-sheet--tall' : ''}`}>
                {icon && <div className="vbf-sheet__icon" aria-hidden="true">{icon}</div>}
                <h2 id={id} className="vbf-sheet__title">{title}</h2>
                {children}
            </div>
        </div>
    );
}
