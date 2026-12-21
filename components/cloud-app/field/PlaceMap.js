'use client';
/**
 * Hospitals and clinics on a map: one dot per pinned place, coloured by how
 * its latest visit ended (grey: not visited yet; ringed: a follow-up is
 * open). OpenStreetMap tiles through Leaflet; next.config.mjs allows the
 * tile host on the pages that show this map, and only there.
 *
 * Leaflet touches `window` when it loads, so it is imported inside the
 * effect, never at module level.
 */
import { useEffect, useRef } from 'react';
import 'leaflet/dist/leaflet.css';
import { outcomeLabel } from '@/lib/cloud/field/constants';

const TONE_OF = { order: 'success', follow_up: 'info', info: 'neutral', not_met: 'warning', not_interested: 'danger' };
// Tirunelveli, for an empty map.
const HOME = [8.7139, 77.7567];

function toneColour(tone) {
    const css = getComputedStyle(document.documentElement);
    const v = css.getPropertyValue(`--status-${tone}-fg`).trim();
    return v || ({ success: '#15803d', info: '#1d4ed8', neutral: '#475569', warning: '#b45309', danger: '#b91c1c' }[tone] || '#475569');
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/**
 * places: [{ _id, name, area, pin: {lat,lng}, lastVisit, followUp, visits }]
 * selectedId: highlights one dot. onSelect(id): a dot was clicked.
 * single: one place's record page (no popups, closer zoom).
 */
export default function PlaceMap({ places, selectedId = null, onSelect, single = false, label = 'Map of hospitals and clinics' }) {
    const box = useRef(null);
    const map = useRef(null);
    const layer = useRef(null);
    const dots = useRef(new Map());
    const selectRef = useRef(onSelect);
    useEffect(() => { selectRef.current = onSelect; }, [onSelect]);

    // The map, once.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            const L = (await import('leaflet')).default;
            if (cancelled || !box.current || map.current) return;
            const m = L.map(box.current, { zoomControl: true, scrollWheelZoom: !single, attributionControl: true });
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
            }).addTo(m);
            m.setView(HOME, 13);
            map.current = m;
            layer.current = L.layerGroup().addTo(m);
            draw(L);
        })();
        return () => {
            cancelled = true;
            if (map.current) { map.current.remove(); map.current = null; }
        };
    }, [single]); // eslint-disable-line react-hooks/exhaustive-deps

    function draw(Lmod) {
        const L = Lmod || window.L;
        const m = map.current;
        if (!m || !layer.current || !L) return;
        layer.current.clearLayers();
        dots.current.clear();
        const pinned = places.filter(p => p.pin);
        for (const p of pinned) {
            const outcome = p.lastVisit?.outcome || '';
            const tone = p.visits ? (TONE_OF[outcome] || 'neutral') : 'neutral';
            const colour = toneColour(tone);
            const visited = p.visits > 0;
            const dot = L.circleMarker([p.pin.lat, p.pin.lng], {
                radius: single ? 10 : 8,
                color: p.followUp ? toneColour('info') : '#ffffff',
                weight: p.followUp ? 3 : 2,
                fillColor: visited ? colour : '#9ca3af',
                fillOpacity: visited ? 0.95 : 0.75,
            }).addTo(layer.current);
            if (!single) {
                dot.bindTooltip(esc(p.name), { direction: 'top', offset: [0, -8] });
                dot.bindPopup(
                    `<strong>${esc(p.name)}</strong>${p.area ? `<br/><span>${esc(p.area)}</span>` : ''}`
                    + `<br/>${p.visits ? `${p.visits} visit${p.visits === 1 ? '' : 's'}, latest: ${esc(outcomeLabel(outcome) || 'done')}` : 'Not visited yet'}`
                    + (p.followUp ? `<br/>Follow-up open${p.followUp.due ? `, due ${esc(p.followUp.due)}` : ''}` : '')
                    + `<br/><a href="/cloud/dashboard/field/places/${encodeURIComponent(p._id)}">Open record</a>`,
                );
                dot.on('click', () => selectRef.current?.(p._id));
            }
            dots.current.set(p._id, dot);
        }
        if (pinned.length === 1) m.setView([pinned[0].pin.lat, pinned[0].pin.lng], single ? 16 : 15);
        else if (pinned.length > 1) m.fitBounds(L.latLngBounds(pinned.map(p => [p.pin.lat, p.pin.lng])), { padding: [28, 28], maxZoom: 15 });
    }

    // Redraw when the filtered places change.
    useEffect(() => {
        if (!map.current) return;
        (async () => { draw((await import('leaflet')).default); })();
    }, [places]); // eslint-disable-line react-hooks/exhaustive-deps

    // Bring the selected place forward.
    useEffect(() => {
        const dot = selectedId ? dots.current.get(selectedId) : null;
        if (!dot || !map.current) return;
        dot.bringToFront();
        dot.openPopup();
        map.current.panTo(dot.getLatLng(), { animate: true });
    }, [selectedId]);

    return <div ref={box} className={`vpb-map${single ? ' vpb-map--single' : ''}`} role="region" aria-label={label} />;
}
