/** The day's progress as a ring: visits done out of visits planned. */
const R = 44;
const C = 2 * Math.PI * R;

export default function ProgressRing({ done = 0, total = 0 }) {
    const share = total > 0 ? Math.min(1, done / total) : 0;
    return (
        <div className="vbf-ring" role="img" aria-label={`${done} of ${total} visits done`}>
            <svg viewBox="0 0 104 104" aria-hidden="true">
                <circle className="vbf-ring__track" cx="52" cy="52" r={R} fill="none" strokeWidth="10" />
                <circle className="vbf-ring__bar" cx="52" cy="52" r={R} fill="none" strokeWidth="10" strokeLinecap="round"
                    strokeDasharray={C} strokeDashoffset={C * (1 - share)} />
            </svg>
            <div className="vbf-ring__label" aria-hidden="true">
                <span className="vbf-ring__num">{done}</span>
                <span className="vbf-ring__of">of {total}</span>
            </div>
        </div>
    );
}
