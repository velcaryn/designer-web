'use client';
/**
 * The two ways to send a quote or invoice: the PDF first (the big button),
 * the digital link second. The PDF is fetched as soon as the buttons show,
 * so the tap shares it at once (see share.js).
 */
import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { FileText, Link2 } from 'lucide-react';
import { preparePdf, sharePdfFile, shareLink } from './share';

export default function ShareButtons({ doc, businessName, size = 'block' }) {
    const [file, setFile] = useState(null);
    const [state, setState] = useState(doc?.pdf ? 'preparing' : 'none'); // preparing | ready | failed | none

    useEffect(() => {
        let alive = true;
        if (!doc?.pdf) return undefined;
        preparePdf(doc).then(f => {
            if (!alive) return;
            setFile(f);
            setState(f ? 'ready' : 'failed');
        });
        return () => { alive = false; };
    }, [doc]);

    async function sharePdf() {
        if (!file) return;
        const r = await sharePdfFile(file, doc, businessName);
        if (r === 'saved') toast.success('PDF saved to your downloads.');
    }
    function retry() {
        setState('preparing');
        preparePdf(doc).then(f => { setFile(f); setState(f ? 'ready' : 'failed'); });
    }

    const big = size === 'block';
    return (
        <div className={big ? 'vbf-share' : 'vbf-share vbf-share--row'}>
            {state !== 'none' && (
                state === 'failed' ? (
                    <button type="button" className={`vbf-btn vbf-btn--primary${big ? ' vbf-btn--block' : ' vbf-btn--sm'}`} onClick={retry}>
                        <FileText size={big ? 18 : 16} aria-hidden="true" /> PDF not ready · Try again
                    </button>
                ) : (
                    <button type="button" className={`vbf-btn vbf-btn--primary${big ? ' vbf-btn--block' : ' vbf-btn--sm'}`} onClick={sharePdf} disabled={state !== 'ready'} aria-busy={state === 'preparing'}>
                        <FileText size={big ? 18 : 16} aria-hidden="true" /> {state === 'ready' ? 'Share PDF' : 'Preparing PDF…'}
                    </button>
                )
            )}
            {doc?.link && (
                <button type="button" className={`vbf-btn${big ? ' vbf-btn--block' : ' vbf-btn--sm'}`} onClick={() => shareLink(doc, businessName)}>
                    <Link2 size={big ? 18 : 16} aria-hidden="true" /> Share link
                </button>
            )}
        </div>
    );
}
