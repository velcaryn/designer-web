/**
 * A visit's card photo. A plain <img>: the photo is private and served behind
 * the session cookie, which next/image's optimiser would fetch without.
 */
export default function Photo({ src, alt }) {
    return (
        <a href={src} target="_blank" rel="noopener noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={alt} loading="lazy" />
        </a>
    );
}
