'use client';
/**
 * Localhost only: stand in for the GPS so a day can be tested on a laptop.
 * Stand near one of today's pinned places (40 m off, or 2 km away), walk on
 * from where you are (for a place with no pin yet, whose first check-in pins
 * it), or switch back to the real GPS. Never rendered on any other host.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import { simulatedFix, setSimulatedFix } from './location';

// Moves a point about `m` metres north-east.
function offset(lat, lng, m) {
    const d = m / Math.SQRT2;
    return { lat: lat + d / 111320, lng: lng + d / (111320 * Math.cos((lat * Math.PI) / 180)) };
}

export default function SimulateLocation() {
    const [open, setOpen] = useState(false);
    const [places, setPlaces] = useState([]);
    const [current, setCurrent] = useState(null);
    const [manual, setManual] = useState({ lat: '', lng: '' });

    useEffect(() => {
        const read = () => setCurrent(simulatedFix());
        read();
        window.addEventListener('vbf-sim-changed', read);
        return () => window.removeEventListener('vbf-sim-changed', read);
    }, []);

    useEffect(() => {
        if (!open) return;
        api('/api/cloud/field/today').then(r => {
            if (!r.ok) return;
            const seen = new Set();
            setPlaces((r.data.visits || []).filter(v => v.place?.pin && !seen.has(v.clientId) && seen.add(v.clientId))
                .map(v => ({ _id: v._id, name: v.place.name, lat: v.place.pin.lat, lng: v.place.pin.lng })));
        });
    }, [open]);

    function walk(m) {
        const from = current || places[0];
        if (!from) return;
        stand(from, m, `${m >= 1000 ? `${m / 1000} km` : `${m} m`} on from ${current?.label ? 'there' : from.name}`);
    }

    function stand(p, metresOff, label) {
        const at = metresOff ? offset(p.lat, p.lng, metresOff) : { lat: p.lat, lng: p.lng };
        setSimulatedFix({ ...at, accuracy: 15, label });
        setOpen(false);
    }

    return (
        <>
            <button type="button" className={`vbf-sim-bar${current ? ' is-on' : ''}`} onClick={() => setOpen(true)} aria-label="Simulate location (testing only)">
                <span aria-hidden="true">🧪</span>
                <span className="vbf-sim-bar__text">Testing location: <strong>{current ? (current.label || 'Simulated') : 'Real GPS'}</strong></span>
                <span className="vbf-sim-bar__go">Change</span>
            </button>
            {open && (
                <div className="vbf-sheet-wrap" role="dialog" aria-modal="true" aria-label="Simulate location" onClick={e => { if (e.target === e.currentTarget) setOpen(false); }}>
                    <div className="vbf-sheet vbf-sheet--tall">
                        <h2 className="vbf-sheet__title">Simulate location</h2>
                        <p className="vbf-sheet__text">Testing on localhost only. The real app always uses the phone&apos;s GPS.</p>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => { setSimulatedFix(null); setOpen(false); }}>Use the real GPS</button>
                        <ul className="vbf-sim-list">
                            {places.map(p => (
                                <li key={p._id}>
                                    <strong>{p.name}</strong>
                                    <div className="vbf-sim-row">
                                        <button type="button" className="vbf-chip" onClick={() => stand(p, 40, `${p.name} (40 m)`)}>40 m off</button>
                                        <button type="button" className="vbf-chip" onClick={() => stand(p, 2000, `2 km from ${p.name}`)}>2 km away</button>
                                    </div>
                                </li>
                            ))}
                            {places.length === 0 && <li className="vbf-muted">None of today&apos;s places has a pin yet. Type a point below.</li>}
                        </ul>
                        <div className="vbf-sim-row">
                            <button type="button" className="vbf-chip" onClick={() => walk(3000)} disabled={!current && !places.length}>Walk 3 km on</button>
                            <button type="button" className="vbf-chip" onClick={() => walk(600)} disabled={!current && !places.length}>Walk 600 m on</button>
                        </div>
                        <div className="vbf-sim-row">
                            <input className="vbf-input" inputMode="decimal" placeholder="Latitude" value={manual.lat} onChange={e => setManual(m => ({ ...m, lat: e.target.value }))} />
                            <input className="vbf-input" inputMode="decimal" placeholder="Longitude" value={manual.lng} onChange={e => setManual(m => ({ ...m, lng: e.target.value }))} />
                        </div>
                        <button
                            type="button"
                            className="vbf-btn vbf-btn--primary vbf-btn--block"
                            onClick={() => { const lat = Number(manual.lat), lng = Number(manual.lng); if (Number.isFinite(lat) && Number.isFinite(lng)) stand({ lat, lng }, 0, `${lat.toFixed(4)}, ${lng.toFixed(4)}`); }}
                        >
                            Stand here
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
