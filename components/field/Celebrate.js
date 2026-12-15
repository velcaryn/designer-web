'use client';
/**
 * The reward at check-out: a stamp lands, confetti falls, and the next stop
 * is one tap away. Confetti positions come from a fixed sequence rather than
 * Math.random, so rendering stays pure; with reduced motion there is none.
 */
import { motion, useReducedMotion } from 'motion/react';

// Bright on the brand gradient in light and dark themes alike: each status
// colour is lifted toward the on-accent colour, not taken as is (the -bg
// tokens are dark in the dark themes, the -fg ones dark in the light ones).
const lift = (token) => `color-mix(in srgb, var(${token}) 45%, var(--text-on-accent))`;
const COLORS = ['var(--text-on-accent)', lift('--status-success-fg'), lift('--status-warning-fg'), lift('--status-info-fg'), lift('--primary-light'), lift('--status-active-fg')];
const frac = (i, k) => { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
const BITS = Array.from({ length: 40 }, (_, i) => ({
    left: frac(i, 1) * 100, delay: frac(i, 2) * 0.5, duration: 1.8 + frac(i, 3) * 1.4,
    rotate: (frac(i, 4) - 0.5) * 900, drift: (frac(i, 5) - 0.5) * 160, color: COLORS[i % COLORS.length], round: frac(i, 6) > 0.6,
}));

export default function Celebrate({ stamp = 'Done', title, sub, children }) {
    const reduce = useReducedMotion();
    return (
        <div className="vbf-celebrate" role="dialog" aria-modal="true" aria-label={title}>
            {!reduce && BITS.map((b, i) => (
                <motion.span
                    key={i}
                    className="vbf-confetti"
                    style={{ left: `${b.left}%`, background: b.color, borderRadius: b.round ? '50%' : 2 }}
                    initial={{ y: -40, x: 0, rotate: 0, opacity: 1 }}
                    animate={{ y: '110vh', x: b.drift, rotate: b.rotate, opacity: [1, 1, 0.2] }}
                    transition={{ duration: b.duration, delay: b.delay, ease: 'easeIn' }}
                />
            ))}
            <motion.div
                className="vbf-stamp"
                initial={reduce ? false : { scale: 2.4, rotate: -24, opacity: 0 }}
                animate={{ scale: 1, rotate: -8, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 260, damping: 16 }}
            >
                <span className="vbf-stamp__tick" aria-hidden="true">✓</span>
                <span>{stamp}</span>
            </motion.div>
            <motion.div
                initial={reduce ? false : { y: 16, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.25, duration: 0.35 }}
                style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}
            >
                <p className="vbf-celebrate__title">{title}</p>
                {sub && <p className="vbf-celebrate__sub">{sub}</p>}
            </motion.div>
            <motion.div
                initial={reduce ? false : { y: 16, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.45, duration: 0.35 }}
                style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}
            >
                {children}
            </motion.div>
        </div>
    );
}
