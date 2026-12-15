/**
 * A business's postal address as printed on its documents, from the stored
 * parts (`contact.address`: line1, line2, city, state, pin). Pure, so the
 * browser and the server print the same thing.
 *
 * Two lines: the street as typed, then the locality, city, state and PIN.
 *
 *   1st Floor, MAK Plaza, Door No. 2/11, Kuruguthurai Road
 *   Opp. Arunagiri Theatre, Tirunelveli, Tamil Nadu - 627006
 *
 * One long run-on line used to wrap wherever the page width fell, which on
 * A5 was mid-phrase.
 */
export function postalAddressText(address) {
    if (!address || typeof address !== 'object') return '';
    const part = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/,$/, '');
    const first = part(address.line1);
    const tail = [address.line2, address.city, address.state].map(part).filter(Boolean).join(', ');
    const pin = part(address.pin);
    const second = pin ? (tail ? `${tail} - ${pin}` : pin) : tail;
    return [first, second].filter(Boolean).join('\n');
}

/**
 * The company's own details as stored on a document, from the company record,
 * never from the request. Every server path that makes a document (create,
 * edit, sales-order invoicing, recurring invoices, the field app) takes its
 * seller block from here.
 *
 * The address is postalAddressText, so line 2 (the landmark) is kept and the
 * break between street and locality is stored with the document. It used to
 * be built here as one line from line1, city and state, which dropped line 2
 * altogether.
 */
export function sellerInfoOf(tenant) {
    const a = tenant?.contact?.address;
    return {
        name: tenant?.businessName || '',
        address: postalAddressText(a),
        phone: tenant?.contact?.phone || '',
        email: tenant?.contact?.email || '',
        gstin: tenant?.contact?.gstin || '',
        state: a?.state || '',
    };
}
