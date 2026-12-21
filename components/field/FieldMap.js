'use client';
/**
 * The rep's map of the day: one numbered pin per stop (the same numbers as
 * the Today list), coloured by where the stop stands, and a blue "you are
 * here" dot with its accuracy circle when the phone's position is known.
 * OpenStreetMap tiles through Leaflet, as on the office's hospital book;
 * next.config.mjs allows the tile host on the field app.
 *
 * The position is drawn here and nowhere else: this component is given it
 * and never sends it (check:field keeps it that way).
 *
 * Leaflet touches `window` when it loads, so it is imported inside the
 * effect, never at module level.
 *
 * stops:      [{ _id, n, name, status, pin: { lat, lng } | null }]
 * me:         { lat, lng, accuracy } | null
 * selectedId: the stop to bring forward. onSelect(id): a pin was tapped.
 * handle:     a ref that receives { showAll(), showMe() } for the buttons.
 * meLabel:    what the blue dot is called (VelBiz Mobile shows the rep's last
 *             check-in or check-out there, not the viewer's position).
 * trail:      [[lat, lng], ...] drawn as a dashed line, in order, or nothing.
 */
import { useEffect, useImperativeHandle, useRef } from 'react';
import 'leaflet/dist/leaflet.css';
import { haversineM } from '@/lib/cloud/field/geo';

// Tirunelveli, for a day with nothing pinned yet.
const HOME = [8.7139, 77.7567];
// "Show all" takes the rep in too when he is this close to a stop; further
// out (at home, in another town) it would shrink the stops to one dot.
const NEAR_ENOUGH_M = 25000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function token(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
}

function pinIcon(L, stop, selected) {
    const mark = stop.status === 'completed' ? '✓' : stop.status === 'skipped' ? '–' : String(stop.n);
    return L.divIcon({
        className: 'vbf-pin-icon',
        html: `<span class="vbf-pin vbf-pin--${esc(stop.status)}${selected ? ' is-selected' : ''}" aria-hidden="true">${esc(mark)}</span>`,
        iconSize: [40, 40],
        iconAnchor: [20, 20],
    });
}

export default function FieldMap({ stops, me, selectedId, onSelect, handle, meLabel = 'You are here', trail = null }) {
    const box = useRef(null);
    const map = useRef(null);
    const lib = useRef(null);
    const pins = useRef(new Map());
    const meLayer = useRef(null);
    const trailLayer = useRef(null);
    const touched = useRef(false); // the rep has panned or zoomed himself
    const meFitted = useRef(false);
    const selectRef = useRef(onSelect);
    const latest = useRef({ stops, me, selectedId, meLabel, trail });
    useEffect(() => { selectRef.current = onSelect; }, [onSelect]);
    useEffect(() => { latest.current = { stops, me, selectedId, meLabel, trail }; }, [stops, me, selectedId, meLabel, trail]);

    function boundsFor(L, withMe) {
        const pts = latest.current.stops.filter(s => s.pin).map(s => [s.pin.lat, s.pin.lng]);
        const m = latest.current.me;
        if (withMe && m) {
            const near = !pts.length || pts.some(([lat, lng]) => haversineM(m, { lat, lng }) <= NEAR_ENOUGH_M);
            if (near) pts.push([m.lat, m.lng]);
        }
        return pts.length ? L.latLngBounds(pts) : null;
    }

    function showAll() {
        const L = lib.current; const m = map.current;
        if (!L || !m) return;
        const b = boundsFor(L, true);
        if (!b) { m.setView(HOME, 13); return; }
        if (b.getNorthEast().equals(b.getSouthWest())) m.setView(b.getCenter(), 16);
        else m.fitBounds(b, { padding: [36, 36], maxZoom: 16 });
    }

    function showMe() {
        const m = map.current; const pos = latest.current.me;
        if (!m || !pos) return;
        touched.current = true;
        m.setView([pos.lat, pos.lng], Math.max(m.getZoom(), 16), { animate: true });
    }

    useImperativeHandle(handle, () => ({ showAll, showMe }));

    // The map, once.
    useEffect(() => {
        let cancelled = false;
        const markers = pins.current;
        (async () => {
            const L = (await import('leaflet')).default;
            if (cancelled || !box.current || map.current) return;
            lib.current = L;
            const m = L.map(box.current, { zoomControl: false, attributionControl: true, tap: true });
            L.control.zoom({ position: 'topleft', zoomInTitle: 'Zoom in', zoomOutTitle: 'Zoom out' }).addTo(m);
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
            }).addTo(m);
            m.on('dragstart', () => { touched.current = true; });
            map.current = m;
            drawTrail();
            drawStops();
            drawMe();
            showAll();
        })();
        return () => {
            cancelled = true;
            if (map.current) { map.current.remove(); map.current = null; }
            markers.clear();
            meLayer.current = null;
            trailLayer.current = null;
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    function drawStops() {
        const L = lib.current; const m = map.current;
        if (!L || !m) return;
        for (const p of pins.current.values()) p.remove();
        pins.current.clear();
        const { stops: list, selectedId: sel } = latest.current;
        for (const s of list) {
            if (!s.pin) continue;
            const marker = L.marker([s.pin.lat, s.pin.lng], {
                icon: pinIcon(L, s, s._id === sel),
                title: `${s.n}. ${s.name}`,
                alt: `${s.n}. ${s.name}`,
                keyboard: true,
                riseOnHover: true,
                zIndexOffset: s._id === sel ? 1000 : (s.status === 'planned' || s.status === 'in_progress' ? 100 : 0),
            }).addTo(m);
            marker.on('click', () => selectRef.current?.(s._id));
            pins.current.set(s._id, marker);
        }
    }

    function drawMe() {
        const L = lib.current; const m = map.current;
        if (!L || !m) return;
        const pos = latest.current.me;
        if (!pos) { meLayer.current?.remove(); meLayer.current = null; return; }
        const blue = token('--status-info-fg', '#1d4ed8');
        if (!meLayer.current) {
            const ring = L.circle([pos.lat, pos.lng], { radius: Math.min(pos.accuracy || 30, 1000), color: blue, weight: 1, opacity: 0.5, fillColor: blue, fillOpacity: 0.12, interactive: false });
            const dot = L.marker([pos.lat, pos.lng], {
                icon: L.divIcon({ className: 'vbf-pin-icon', html: '<span class="vbf-me" aria-hidden="true"></span>', iconSize: [22, 22], iconAnchor: [11, 11] }),
                title: latest.current.meLabel, alt: latest.current.meLabel, keyboard: false, interactive: false, zIndexOffset: 2000,
            });
            meLayer.current = L.layerGroup([ring, dot]).addTo(m);
            meLayer.current.ring = ring; meLayer.current.dot = dot;
        } else {
            meLayer.current.ring.setLatLng([pos.lat, pos.lng]).setRadius(Math.min(pos.accuracy || 30, 1000));
            meLayer.current.dot.setLatLng([pos.lat, pos.lng]);
            meLayer.current.dot.options.title = latest.current.meLabel;
        }
        // The first fix widens the view to take the rep in, unless he has
        // already moved the map himself.
        if (!meFitted.current && !touched.current) { meFitted.current = true; showAll(); }
    }

    function drawTrail() {
        const L = lib.current; const m = map.current;
        if (!L || !m) return;
        trailLayer.current?.remove();
        trailLayer.current = null;
        const pts = (latest.current.trail || []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (pts.length < 2) return;
        trailLayer.current = L.polyline(pts, { color: token('--accent', '#482683'), weight: 3, opacity: 0.7, dashArray: '6 8', interactive: false }).addTo(m);
    }

    useEffect(() => { drawTrail(); }, [trail]);
    useEffect(() => { drawStops(); }, [stops]);  
    useEffect(() => { drawMe(); }, [me]); // eslint-disable-line react-hooks/exhaustive-deps

    // Bring the selected stop forward, and into view.
    useEffect(() => {
        const L = lib.current;
        if (!L) return;
        for (const s of latest.current.stops) {
            const marker = pins.current.get(s._id);
            if (!marker) continue;
            marker.setIcon(pinIcon(L, s, s._id === selectedId));
            marker.setZIndexOffset(s._id === selectedId ? 1000 : (s.status === 'planned' || s.status === 'in_progress' ? 100 : 0));
        }
        const marker = selectedId ? pins.current.get(selectedId) : null;
        if (marker && map.current) map.current.panTo(marker.getLatLng(), { animate: true });
    }, [selectedId]);

    return <div ref={box} className="vbf-map" role="region" aria-label="Map of today's visits" />;
}
