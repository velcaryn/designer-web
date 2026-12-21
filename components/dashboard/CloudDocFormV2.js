'use client';
import { useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { useCloudUser } from '@/app/(erp)/cloud/dashboard/layout';
import CloudDocPDFPreview from './CloudDocPDFPreview';
import { normalizePhone } from '@/lib/phone';
import { contact } from '@/config/site';
import { computeInvoice, resolveSupply, placeOfSupplyLabel, GST_STATES } from '@/lib/cloud/invoice/calc';
import { formatExpiry } from '@/lib/cloud/inventory/batches';
import { unitFactor, unitChoices, packOf, perLineUnit, fromBaseQty } from '@/lib/cloud/inventory/units';
import { PAPER_SIZES, BILL_TYPES } from '@/lib/cloud/invoice/settings';
import { postalAddressText } from '@/lib/cloud/address';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD'];
const UNITS = ['Nos', 'Pcs', 'Box', 'Set', 'Pack', 'Dozen', 'Carton', 'Roll', 'Kg', 'Litre', 'Metre'];

function newLineItem() {
    return {
        itemId: null, product: '', hsnCode: '', description: '', manufacturer: '', pack: '',
        batchNo: '', expiryDate: null, mrp: 0,
        qty: 1, freeQty: 0, unit: 'Nos', unitPrice: 0, discountPct: 0, taxRate: 18, totalPrice: 0,
    };
}

function Card({ title, children, accent }) {
    return (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', marginBottom: '20px', overflow: 'hidden', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
            <div style={{ background: accent || 'var(--surface-sunken)', borderBottom: '1px solid var(--border)', padding: '11px 20px', fontSize: '13px', fontWeight: 700, color: 'var(--text-main)' }}>
                {title}
            </div>
            <div style={{ padding: '20px' }}>{children}</div>
        </div>
    );
}

function Field({ label, children }) {
    return (
        <div>
            <label style={labelStyle}>{label}</label>
            {children}
        </div>
    );
}

function TotalRow({ label, value, bold, accent, color }) {
    return (
        <div style={{
            display: 'flex', justifyContent: 'space-between',
            padding: '9px 14px',
            background: accent ? 'var(--secondary-color)' : 'transparent',
            borderBottom: '1px solid var(--border)',
            fontWeight: bold ? 700 : 400,
            fontSize: bold ? '14px' : '13px',
            color: accent ? 'white' : color || 'var(--text-main)',
        }}>
            <span>{label}</span><span>{value}</span>
        </div>
    );
}

function btnStyle(bg) {
    return {
        background: bg, color: 'white', border: 'none', borderRadius: '7px',
        padding: '10px 18px', fontWeight: 600, fontSize: '13px', cursor: 'pointer',
        opacity: 1, transition: 'opacity 0.2s', fontFamily: 'inherit',
        display: 'inline-flex', alignItems: 'center', gap: '8px',
    };
}

function SavingLabel({ label }) {
    return (
        <>
            <span style={{ width: '13px', height: '13px', borderRadius: '50%', border: '2px solid rgba(255,255,255,0.4)', borderTopColor: '#fff', display: 'inline-block', animation: 'cdf-spin 0.7s linear infinite' }} />
            {label}
        </>
    );
}

export default function CloudDocFormV2() {
    const router = useRouter();
    const searchParams = useSearchParams();
    // The "New Quote"/"New Invoice" links pass ?type=Quote or ?type=Invoice - the 'v2'
    // suffix only exists internally on the Document Type <select>'s own option values
    // (docType + 'v2'), never in the URL. Accepting only 'Quotev2' here meant every
    // fresh document silently defaulted to Invoice regardless of which link was clicked.
    const typeParam = searchParams.get('type') || 'Invoice';
    const initialDocType = typeParam === 'Quote' ? 'Quote' : 'Invoice';
    
    const user = useCloudUser();
    const editId = searchParams.get('edit') || '';
    const convertId = searchParams.get('convert') || '';

    const [items, setItems] = useState([]);
    const [clients, setClients] = useState([]);
    const [sentQuotes, setSentQuotes] = useState([]);
    const [quoteSearch, setQuoteSearch] = useState('');
    const [quoteSearchOpen, setQuoteSearchOpen] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [previewOpen, setPreviewOpen] = useState(false);

    // Form states
    const [docType, setDocType] = useState(initialDocType);
    const [docNumber, setDocNumber] = useState('');
    const [currency, setCurrency] = useState('INR');
    const [validity, setValidity] = useState('30 days');
    
    // References & Order Details
    const [orderReferences, setOrderReferences] = useState({
        deliveryNote: '', termsOfPayment: '', suppliersRef: '', otherReference: '',
        buyersOrderNo: '', buyersOrderDate: '', despatchDocumentNo: '',
        despatchedThrough: '', destination: '', eWayBillNo: '', termsOfDelivery: '',
        deliveryContactPerson: '', deliveryContactNumber: ''
    });

    const [selectedClientId, setSelectedClientId] = useState('');
    const [customer, setCustomer] = useState({ name: '', company: '', phone: '', email: '', address: '', gstin: '', country: 'India' });
    
    // Shipping Address
    const [shippingAddress, setShippingAddress] = useState({
        sameAsBilling: true, name: '', address: '', gstin: ''
    });

    const [lineItems, setLineItems] = useState([newLineItem()]);
    
    // Taxes & Discount
    const [isInterState, setIsInterState] = useState(false); // true = IGST, false = CGST+SGST
    const [discountRate, setDiscountRate] = useState(0); // the number the user typed - meaning depends on discountType
    const [discountType, setDiscountType] = useState('percent'); // 'percent' | 'flat'
    const [notes, setNotes] = useState('');
    const [hideDocumentDetails, setHideDocumentDetails] = useState(false);
    
    // Structured Terms
    const [termsList, setTermsList] = useState([
        { key: 'Price Basis', value: 'Ex-Works' },
        { key: 'Delivery', value: 'Immediate' },
        { key: 'Payment', value: '100% Advance' },
        { key: 'Validity', value: '15 days' },
    ]);
    const [includeTerms, setIncludeTerms] = useState(initialDocType === 'Quote');
    // Plain-text terms, printed exactly as typed. A new invoice starts from the
    // tenant's Invoicing settings; a quotation from the old four defaults.
    const [termsText, setTermsText] = useState('');

    // Custom branding
    const [brandingOverrides, setBrandingOverrides] = useState({
        enabled: false, customHexColor: '#4A1088', letterheadPage1: '', letterheadPage2: ''
    });

    // Custom key-value pairs
    const [sellerCustomFields, setSellerCustomFields] = useState([]);
    const [customerCustomFields, setCustomerCustomFields] = useState([]);
    const [tcOpen, setTcOpen] = useState(false);

    // Template selection - tenant's own saved templates first, platform default as fallback
    const [templates, setTemplates] = useState([]);
    const [platformDefault, setPlatformDefault] = useState(null);
    const [templateId, setTemplateId] = useState('');
    const [taxProfiles, setTaxProfiles] = useState([]);

    // Invoicing settings (Settings > Invoicing) and the stock picture, so the
    // form can offer batches and print options. Every amount shown here is
    // worked out by lib/cloud/invoice/calc.js, the same code the server runs
    // again on save; the server never trusts these totals.
    const [invCfg, setInvCfg] = useState(null);
    const [stockCfg, setStockCfg] = useState({ batchTracking: false, expiryTracking: false });
    const [warehouses, setWarehouses] = useState([]);
    const [warehouseId, setWarehouseId] = useState('');
    const [batchLevels, setBatchLevels] = useState([]);
    const [columns, setColumns] = useState({ freeQty: false, lineDiscount: false, mrp: true });
    const [billType, setBillType] = useState('Credit');
    const [paperSize, setPaperSize] = useState('A4');
    const [printLayout, setPrintLayout] = useState('standard');
    const [freightAmount, setFreightAmount] = useState(0);
    const [placeOfSupply, setPlaceOfSupply] = useState('');
    const [assignedOnIssue, setAssignedOnIssue] = useState(false);
    const [lockedDoc, setLockedDoc] = useState(null); // an issued invoice opened for editing
    // An invoice numbered by financial year takes its number when it is issued,
    // so a saved draft has none. New documents learn this from the next-number
    // call; an opened draft from the settings. Without the second half a draft
    // could never be issued: the number was required but its box is read-only.
    const numberOnIssue = assignedOnIssue || (!!editId && docType === 'Invoice' && invCfg?.numbering === 'fy');
    // Unsaved-changes tracking: a fingerprint of everything editable, taken
    // once the document and the settings have loaded, compared on every render.
    const [docReady, setDocReady] = useState(!editId && !convertId);
    const [settingsReady, setSettingsReady] = useState(false);
    const [baseline, setBaseline] = useState(null);
    const [confirm, setConfirm] = useState(null); // { kind: 'leave' | 'alter', href? }
    const leavingRef = useRef(false);

    useEffect(() => {
        Promise.all([
            fetch('/api/cloud/items').then(r => r.json()),
            fetch('/api/cloud/clients').then(r => r.json()),
            fetch('/api/cloud/templates').then(r => r.json()),
            fetch('/api/cloud/erp/config/tax-profiles').then(r => r.ok ? r.json() : { profiles: [] }).catch(() => ({ profiles: [] })),
            fetch('/api/cloud/documents').then(r => r.json()).catch(() => ({ documents: [] })),
            fetch('/api/cloud/erp/sales/invoice-settings').then(r => r.ok ? r.json() : null).catch(() => null),
            fetch('/api/cloud/erp/inventory/warehouses').then(r => r.ok ? r.json() : null).catch(() => null),
            // Needs the Inventory module; without it the batch picker is not
            // offered and the server issues earliest expiry first on its own.
            fetch('/api/cloud/erp/inventory/stock').then(r => r.ok ? r.json() : null).catch(() => null),
        ]).then(([itemsData, clientsData, templatesData, taxData, docsData, billData, whData, stockData]) => {
            const cfg = billData?.settings || null;
            setInvCfg(cfg);
            if (!editId) {
                setTermsText(prev => prev || (initialDocType === 'Quote'
                    ? 'Price Basis: Ex-Works\nDelivery: Immediate\nPayment: 100% Advance\nValidity: 15 days'
                    : (cfg?.terms || '')));
            }
            if (cfg && !editId) {
                setColumns({ freeQty: !!cfg.showFreeQty, lineDiscount: !!cfg.showLineDiscount, mrp: cfg.showMrp !== false });
                setBillType(cfg.defaultBillType || 'Credit');
                setPaperSize(cfg.paperSize || 'A4');
                setPrintLayout(cfg.wholesaleLayout || cfg.paperSize === 'A5L' ? 'wholesale' : 'standard');
            }
            const whs = whData?.warehouses || [];
            setWarehouses(whs);
            setWarehouseId(prev => prev || (whs.find(w => w.isDefault) || whs[0])?._id || '');
            if (stockData?.settings) setStockCfg(stockData.settings);
            setBatchLevels(stockData?.batchLevels || []);
            setItems(itemsData.items || []);
            setClients(clientsData.clients || []);
            setTaxProfiles(taxData.profiles || []);
            setTemplates(templatesData.templates || []);
            setPlatformDefault(templatesData.platformDefault || null);
            const defaultTemplate = (templatesData.templates || []).find(t => t.isDefault);
            if (defaultTemplate && !editId && !convertId) setTemplateId(defaultTemplate._id);
            // Quotes worth linking an invoice to - sent ones only (a draft quote hasn't
            // been agreed to yet, so there's nothing to bill against).
            setSentQuotes((docsData.documents || []).filter(d => d.docType === 'Quote' && d.status === 'sent'));
        }).catch(() => {}).finally(() => setSettingsReady(true));
    }, []);

    // Fetch next-number sequential number for new documents
    useEffect(() => {
        if (!editId) {
            fetch(`/api/cloud/documents?action=next-number&type=${docType}`)
                .then(r => r.json())
                .then(data => {
                    if (data.nextNumber) setDocNumber(data.nextNumber);
                    setAssignedOnIssue(!!data.assignedOnIssue);
                }).catch(() => {});
        }
    }, [docType, editId]);

    // Pre-load existing document details if editing or converting
    useEffect(() => {
        const idToFetch = editId || convertId;
        if (idToFetch) {
            fetch(`/api/cloud/documents/${idToFetch}`)
                .then(r => r.json())
                .then(data => {
                    if (data.document) {
                        const d = data.document;
                        if (editId) {
                            setDocType(d.docType || 'Invoice');
                            setDocNumber(d.docNumber || '');
                            if (d.docType === 'Invoice' && d.status !== 'draft') setLockedDoc(d);
                        } else {
                            setDocType('Invoice');
                        }
                        setCurrency(d.currency || 'INR');
                        setValidity(d.validity || '30 days');
                        setOrderReferences(d.orderReferences || {});
                        setCustomer({
                            name: d.customer?.name || '',
                            company: d.customer?.company || '',
                            phone: d.customer?.phone || '',
                            email: d.customer?.email || '',
                            address: d.customer?.address || '',
                            gstin: d.customer?.gstin || '',
                            drugLicenceNo: d.customer?.drugLicenceNo || '',
                            registrationNo: d.customer?.registrationNo || '',
                            country: d.customer?.country || 'India'
                        });
                        setShippingAddress(d.shippingAddress || { sameAsBilling: true });
                        setLineItems((d.lineItems || []).length ? d.lineItems.map(l => ({ ...newLineItem(), ...l })) : [newLineItem()]);
                        if (d.columns) setColumns(c => ({ ...c, ...d.columns }));
                        if (d.billType) setBillType(d.billType);
                        if (d.paperSize) setPaperSize(d.paperSize);
                        if (d.printLayout) setPrintLayout(d.printLayout);
                        setFreightAmount(d.freightAmount || 0);
                        if (d.warehouseId) setWarehouseId(d.warehouseId);
                        if (d.placeOfSupply && !d.customer?.gstin) setPlaceOfSupply(d.placeOfSupply);
                        setIsInterState(d.taxType === 'IGST');
                        setDiscountType(d.discountType === 'flat' ? 'flat' : 'percent');
                        setDiscountRate((d.discountType === 'flat' ? d.discountFlatValue : d.discountRate) || 0);
                        setNotes(d.notes || '');
                        setHideDocumentDetails(!!d.hideDocumentDetails);
                        setTemplateId(d.templateId || '');
                        setTermsText(typeof d.termsText === 'string'
                            ? d.termsText
                            : (d.termsList || []).filter(x => x.key || x.value).map(x => (x.key ? `${x.key}: ${x.value}` : x.value)).join('\n'));
                        if (d.termsList) {
                            setTermsList(d.termsList);
                            setIncludeTerms(d.termsList.length > 0);
                        } else {
                            // If termsList is completely missing (legacy), set default based on docType
                            setIncludeTerms(d.docType === 'Quote');
                        }
                        if (d.sellerCustomFields) setSellerCustomFields(d.sellerCustomFields);
                        if (d.customerCustomFields) setCustomerCustomFields(d.customerCustomFields);
                        if (d.brandColor) {
                            setBrandingOverrides({
                                enabled: true,
                                customHexColor: d.brandColor,
                                letterheadPage1: d.letterheadPage1 || '',
                                letterheadPage2: d.letterheadPage2 || ''
                            });
                        }
                    }
                    setDocReady(true);
                }).catch(() => toast.error('Failed to load document details.'));
        }
    }, [editId, convertId]);

    // Pre-fill client profile
    function handleClientSelect(e) {
        const cId = e.target.value;
        setSelectedClientId(cId);
        if (!cId) return;
        const c = clients.find(cl => cl._id === cId);
        if (c) {
            setCustomer({
                name: c.name || '',
                company: c.company || c.name || '',
                phone: c.phone || '',
                email: c.email || '',
                address: c.address || '',
                gstin: c.gstin || '',
                drugLicenceNo: c.drugLicenceNo || '',
                registrationNo: c.registrationNo || '',
                country: c.country || 'India'
            });
        }
    }

    // Batches of an item on hand in the chosen warehouse, earliest expiry first
    // (the stock endpoint already sorts them that way).
    const stockLinked = !!invCfg?.issueStockOnInvoice && docType === 'Invoice';
    const batchPicker = stockLinked && stockCfg.batchTracking;
    const showBatchCols = docType === 'Invoice' && (batchPicker || printLayout === 'wholesale' || !!invCfg?.wholesaleLayout);
    function batchesFor(itemId) {
        if (!itemId) return [];
        return batchLevels.filter(b => b.itemId === itemId && b.warehouseId === warehouseId && b.qty > 0 && b.batchNo);
    }
    function firstUsableBatch(itemId) {
        return batchesFor(itemId).find(b => b.status !== 'expired') || null;
    }
    // The catalog item behind a line, for its pack (Box of 100) and base unit.
    const itemOf = (line) => (line?.itemId ? items.find(it => it.itemId === line.itemId) : null) || null;
    const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

    // Line item modifiers
    function updateLineItem(idx, field, value) {
        setLineItems(prev => {
            const updated = [...prev];
            updated[idx] = { ...updated[idx], [field]: value };
            
            if (field === 'product') {
                const matched = items.find(it => it.name.toLowerCase() === value.toLowerCase().trim());
                if (matched) {
                    updated[idx].itemId = matched.itemId || null;
                    updated[idx].hsnCode = matched.hsnCode || '';
                    // Lines start in the base unit (Pcs); prices and MRP on the
                    // item and its batches are per base unit.
                    updated[idx].unit = matched.unit || 'Nos';
                    updated[idx].unitPrice = matched.defaultUnitPrice || 0;
                    updated[idx].taxRate = matched.taxRate ?? 18;
                    updated[idx].manufacturer = matched.manufacturer || '';
                    updated[idx].pack = matched.pack || '';
                    updated[idx].mrp = matched.mrp || 0;
                    // Earliest-expiry batch that is not expired, as the default.
                    const first = batchPicker ? firstUsableBatch(matched.itemId) : null;
                    updated[idx].batchNo = first?.batchNo || '';
                    updated[idx].expiryDate = first?.expiryDate || null;
                    if (first?.mrp) updated[idx].mrp = r4(first.mrp);
                } else {
                    updated[idx].itemId = null;
                }
            }

            if (field === 'batchNo' && batchPicker) {
                const lot = batchesFor(updated[idx].itemId).find(b => b.batchNo === value);
                updated[idx].expiryDate = lot?.expiryDate || null;
                if (lot?.mrp) updated[idx].mrp = r4(perLineUnit(itemOf(updated[idx]), lot.mrp, updated[idx].unit));
            }

            // Switching a line between pieces and boxes keeps its value: the
            // rate and MRP scale by the pack size, the quantity is retyped.
            if (field === 'unit') {
                const item = itemOf(prev[idx]);
                const from = unitFactor(item, prev[idx].unit);
                const to = unitFactor(item, value);
                if (item && from !== to) {
                    updated[idx].unitPrice = r4((parseFloat(prev[idx].unitPrice) || 0) * to / from);
                    updated[idx].mrp = r4((parseFloat(prev[idx].mrp) || 0) * to / from);
                    updated[idx].totalPrice = (parseFloat(updated[idx].qty) || 0) * updated[idx].unitPrice;
                }
            }
            
            // Tax Configuration (Phase 7c): typing/changing an HSN code auto-applies the
            // matching tax profile's rate, taking priority over the catalog item's default
            // rate since HSN is the more specific, tax-authority-facing signal.
            if (field === 'hsnCode') {
                const profile = taxProfiles.find(p => (p.hsnCodes || []).includes(String(value).trim()));
                if (profile) updated[idx].taxRate = profile.isExempt ? 0 : profile.rate;
            }

            if (field === 'qty' || field === 'unitPrice') {
                const qty = field === 'qty' ? parseFloat(value) || 0 : parseFloat(updated[idx].qty) || 0;
                const up = field === 'unitPrice' ? parseFloat(value) || 0 : parseFloat(updated[idx].unitPrice) || 0;
                updated[idx].totalPrice = qty * up;
            }
            return updated;
        });
    }

    function addRow() { setLineItems(prev => [...prev, newLineItem()]); }
    function removeRow(idx) { if (lineItems.length > 1) setLineItems(prev => prev.filter((_, i) => i !== idx)); }

    // Dynamic Lists (Custom Fields & Terms)
    function addToList(setter, defaultObj) { setter(p => [...p, defaultObj]); }
    function removeFromList(setter, idx) { setter(p => p.filter((_, i) => i !== idx)); }
    function updateListItem(setter, idx, f, v) {
        setter(p => {
            const copy = [...p];
            copy[idx] = { ...copy[idx], [f]: v };
            return copy;
        });
    }

    // Pricing maths: the shared calculator, the same one the server runs.
    const supply = resolveSupply({
        sellerGstin: user?.contact?.gstin,
        sellerState: user?.contact?.address?.state,
        buyerGstin: customer.gstin,
        placeOfSupply: placeOfSupply || null,
        fallbackInterState: isInterState,
    });
    const priced = computeInvoice({
        lines: lineItems,
        billDiscount: { type: discountType, value: discountRate },
        freight: { amount: freightAmount },
        interState: supply.interState,
        roundOff: invCfg ? invCfg.roundOff !== false : true,
    });
    const t = priced.totals;
    const subtotal = t.subtotal;
    const discountAmount = t.billDiscountAmount;
    const grandTotal = t.grandTotal;
    const roundOff = t.roundOff;
    const buyerHasGstin = /^\d{2}[A-Z0-9]{13}$/.test(String(customer.gstin || '').trim().toUpperCase());

    function buildPayload() {
        return {
            version: 'v2',
            docType,
            docNumber,
            customer,
            shippingAddress,
            orderReferences,
            // Priced lines and totals, for the preview. On save the server
            // recomputes all of them from qty, rate, discount and GST rate.
            lineItems: priced.lines,
            taxSlabs: priced.slabs,
            calcVersion: 2,
            currency,
            validity,
            grossTotal: t.grossTotal,
            lineDiscountTotal: t.lineDiscountTotal,
            subtotal,
            taxRate: 0,
            taxType: supply.interState ? 'IGST' : 'CGST_SGST',
            interState: supply.interState,
            placeOfSupply: supply.placeOfSupply || placeOfSupply || '',
            placeOfSupplyLabel: placeOfSupplyLabel(supply.placeOfSupply),
            taxAmount: t.taxTotal,
            cgstTotal: t.cgstTotal,
            sgstTotal: t.sgstTotal,
            igstTotal: t.igstTotal,
            totalTaxable: t.taxableTotal,
            discountRate: discountType === 'percent' ? (parseFloat(discountRate) || 0) : 0,
            discountType,
            discountFlatValue: discountType === 'flat' ? (parseFloat(discountRate) || 0) : 0,
            discountAmount,
            freightAmount: t.freightAmount,
            freightTaxRate: t.freightTaxRate,
            freightTax: t.freightTax,
            grandTotal,
            roundOff,
            totalQty: t.totalQty,
            totalFreeQty: t.totalFreeQty,
            billType,
            paperSize,
            printLayout: paperSize === 'A5L' ? 'wholesale' : printLayout,
            columns,
            warehouseId: warehouseId || null,
            bank: invCfg?.bank || null,
            footerNote: invCfg?.footerNote || '',
            createdAt: new Date().toISOString(),
            notes,
            termsText,
            termsList: [],
            upi: invCfg?.upiId ? { id: invCfg.upiId, name: invCfg.upiName || user?.businessName || '' } : null,
            hideDocumentDetails,
            templateId: templateId || null,
            // Resolved client-side purely so the in-form "Preview PDF" button reflects the
            // chosen template immediately - the server re-resolves and snapshots it from
            // templateId independently on save, this is not trusted as the source of truth.
            templateConfig: templateId
                ? (templates.find(t => t._id === templateId)?.config || null)
                : null,
            businessName: user?.businessName || 'My Business',
            brandColor: brandingOverrides.enabled ? brandingOverrides.customHexColor : (user?.branding?.customHexColor || '#4A1088'),
            letterheadPage1: brandingOverrides.enabled ? brandingOverrides.letterheadPage1 : (user?.branding?.letterheadPage1 || ''),
            letterheadPage2: brandingOverrides.enabled ? brandingOverrides.letterheadPage2 : (user?.branding?.letterheadPage2 || ''),
            useUploadedLetterhead: brandingOverrides.enabled ? !!brandingOverrides.letterheadPage1 : (user?.branding?.useUploadedLetterhead || false),
            brandLogo: user?.branding?.brandLogo || '',
            signatoryImage: user?.branding?.signatoryImage || '',
            companyTag1: user?.companyTag1 || '',
            companyTag2: user?.companyTag2 || '',
            companyTag3: user?.companyTag3 || '',
            sellerCustomFields,
            customerCustomFields,
            sellerInfo: {
                name: user?.businessName || '',
                address: postalAddressText(user?.contact?.address),
                gstin: user?.contact?.gstin || '',
                email: user?.contact?.email || user?.email || '',
                phone: user?.contact?.phone || '',
                state: user?.contact?.address?.state || '',
            }
        };
    }

    // Paper is a print option, saved with everything else. Trying a paper to
    // preview it changes nothing until Save; the Documents list still has a
    // one-step paper switch for an issued invoice.
    function choosePaper(size, layout) {
        const nextLayout = size === 'A5L' ? 'wholesale' : (layout || printLayout);
        setPaperSize(size);
        setPrintLayout(nextLayout);
    }

    /*
     * UNSAVED CHANGES. `fingerprint` covers what a person can edit; `printOnly`
     * the part an issued invoice may change without touching its books (the
     * server's LOCKED_EDITABLE). Leaving with changes asks first; leaving
     * without any never does.
     */
    function fingerprint() {
        return JSON.stringify({
            docType, docNumber: editId ? docNumber : '', customer, shippingAddress, orderReferences,
            lines: lineItems.map(({ id, ...l }) => l), currency, validity, discountType, discountRate,
            freightAmount, placeOfSupply, isInterState, billType, notes, termsText, hideDocumentDetails,
            templateId, columns, paperSize, printLayout, warehouseId,
        });
    }
    function moneyPrint() {
        const f = JSON.parse(fingerprint());
        for (const k of ['orderReferences', 'notes', 'termsText', 'hideDocumentDetails', 'templateId', 'columns', 'paperSize', 'printLayout']) delete f[k];
        return JSON.stringify(f);
    }
    const ready = docReady && settingsReady;
    const currentPrint = fingerprint();
    const currentMoney = moneyPrint();
    useEffect(() => {
        if (ready && baseline === null) setBaseline({ all: currentPrint, money: currentMoney });
    }, [ready, baseline, currentPrint, currentMoney]);
    const dirty = baseline !== null && currentPrint !== baseline.all;
    const dirtyRef = useRef(false);
    useEffect(() => { dirtyRef.current = dirty && !isSaving; }, [dirty, isSaving]);

    // Closing the tab or reloading with changes: the browser's own prompt.
    useEffect(() => {
        const onBefore = (e) => { if (dirtyRef.current && !leavingRef.current) { e.preventDefault(); e.returnValue = ''; } };
        // A sidebar or any other in-app link: our own prompt.
        const onClick = (e) => {
            if (!dirtyRef.current || leavingRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
            const a = e.target.closest?.('a[href]');
            if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
            const url = new URL(a.href, location.href);
            if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
            e.preventDefault();
            e.stopPropagation();
            setConfirm({ kind: 'leave', href: url.pathname + url.search });
        };
        window.addEventListener('beforeunload', onBefore);
        document.addEventListener('click', onClick, true);
        return () => { window.removeEventListener('beforeunload', onBefore); document.removeEventListener('click', onClick, true); };
    }, []);

    function leave(href = '/cloud/dashboard/documents') {
        if (dirty) { setConfirm({ kind: 'leave', href }); return; }
        leavingRef.current = true;
        router.push(href);
    }
    function leaveNow(href) {
        leavingRef.current = true;
        setConfirm(null);
        router.push(href);
    }

    // Saving changes to an issued invoice. Print-only changes take the narrow
    // path that never touches the books; anything else alters the invoice,
    // after the person has seen what that does.
    const PRINT_KEYS = ['dueDate', 'notes', 'termsText', 'orderReferences', 'paperSize', 'printLayout', 'columns', 'templateId', 'hideDocumentDetails'];
    const alteringBooks = !!lockedDoc && baseline !== null && currentMoney !== baseline.money;
    async function saveIssued(confirmed = false) {
        if (!lockedDoc || !dirty) return;
        if (alteringBooks && !confirmed) { setConfirm({ kind: 'alter' }); return; }
        if (!customer.name.trim()) { toast.error('Please enter customer name.'); return; }
        if (lineItems.some(i => !i.product.trim())) { toast.error('Please specify a product name for all rows.'); return; }
        setConfirm(null);
        setIsSaving(true);
        try {
            const payload = buildPayload();
            const body = alteringBooks
                ? { ...payload, docNumber: lockedDoc.docNumber, alter: true }
                : Object.fromEntries(PRINT_KEYS.filter(k => payload[k] !== undefined).map(k => [k, payload[k]]));
            const res = await fetch(`/api/cloud/documents/${editId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const data = await res.json();
            if (!res.ok) { toast.error(data.error || 'Save failed.'); return; }
            if (alteringBooks) {
                const was = Number(data.previousTotal ?? lockedDoc.grandTotal ?? 0).toFixed(2);
                const now = Number(data.grandTotal ?? grandTotal).toFixed(2);
                toast.success(`${lockedDoc.docNumber} altered${was !== now ? `: ${currency} ${was} to ${currency} ${now}` : ''}. Stock and books updated.`, { duration: 7000 });
            } else {
                toast.success(`${lockedDoc.docNumber} saved.`);
            }
            (data.warnings || []).forEach(w => toast.error(w, { duration: 8000 }));
            leavingRef.current = true;
            router.push('/cloud/dashboard/documents');
        } catch { toast.error('Network error.'); }
        finally { setIsSaving(false); }
    }

    async function handleSave(status) {
        if (!customer.name.trim()) { toast.error('Please enter customer name.'); return; }
        if (lineItems.some(i => !i.product.trim())) { toast.error('Please specify a product name for all rows.'); return; }
        if (!numberOnIssue && !docNumber.trim()) { toast.error('Please enter document number.'); return; }
        if (lockedDoc) { saveIssued(); return; }
        if (status === 'sent' && docType === 'Invoice' && stockLinked && !warehouseId) { toast.error('Choose the warehouse this invoice is issued from.'); return; }

        setIsSaving(true);
        try {
            const payload = buildPayload();
            if (assignedOnIssue && !editId) payload.docNumber = '';
            const url = editId ? `/api/cloud/documents/${editId}` : '/api/cloud/documents';
            const method = editId ? 'PUT' : 'POST';

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...payload, status }),
            });
            const data = await res.json();
            if (!res.ok) { toast.error(data.error || 'Save failed.'); return; }

            const finalNum = data.docNumber || docNumber;
            if (status === 'sent' && finalNum) {
                toast.success(`${docType} ${finalNum} issued for ${currency} ${Number(data.grandTotal ?? grandTotal).toFixed(2)}.`);
            } else {
                toast.success(`${docType} draft saved.`);
            }
            (data.warnings || []).forEach(w => toast.error(w, { duration: 8000 }));
            leavingRef.current = true;
            router.push('/cloud/dashboard/documents');
        } catch { toast.error('Network error.'); }
        finally { setIsSaving(false); }
    }

    const cancelledDoc = lockedDoc?.status === 'cancelled';
    const paidSoFar = Number(lockedDoc?.paidAmount) || 0;
    const issuedButtons = (
        <>
            <button onClick={() => setPreviewOpen(true)} style={btnStyle('#4f46e5')}>👁 Preview PDF</button>
            {!cancelledDoc && (
                <button onClick={() => saveIssued()} disabled={isSaving || !dirty} title={dirty ? '' : 'Nothing has changed yet'} style={{ ...btnStyle('#16a34a'), opacity: dirty ? 1 : 0.55, cursor: dirty ? 'pointer' : 'not-allowed' }}>
                    {isSaving ? <SavingLabel label="Saving…" /> : '💾 Save changes'}
                </button>
            )}
            <button onClick={() => leave()} disabled={isSaving} style={btnStyle('#6b7280')}>✕ Close</button>
        </>
    );

    return (
        <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
            {/* Top action bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '28px', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                    <h1 style={{ fontSize: '22px', fontWeight: 700, color: 'var(--secondary-color)', margin: 0 }}>
                        {docType === 'Invoice' ? '🧾 New Tax Invoice' : '📝 New Quotation'}
                    </h1>
                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '4px' }}>
                        Build and preview the document specifications before saving.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    {dirty && <span role="status" style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--status-warning-fg)', background: 'var(--status-warning-bg)', padding: '6px 10px', borderRadius: '8px' }}>Unsaved changes</span>}
                    {lockedDoc ? issuedButtons : (
                        <>
                            <button onClick={() => setPreviewOpen(true)} style={btnStyle('#4f46e5')}>👁 Preview PDF</button>
                            <button onClick={() => handleSave('draft')} disabled={isSaving} style={btnStyle('#f59e0b')}>
                                {isSaving ? <SavingLabel label="Saving…" /> : '💾 Save Draft'}
                            </button>
                            <button onClick={() => handleSave('sent')} disabled={isSaving} style={btnStyle('#16a34a')}>
                                {isSaving ? <SavingLabel label="Saving…" /> : '✅ Save & Mark Sent'}
                            </button>
                            <button onClick={() => leave()} disabled={isSaving} style={btnStyle('#6b7280')}>✕ Cancel</button>
                        </>
                    )}
                </div>
            </div>

            {lockedDoc && (
                <div role="status" style={{ background: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 16px', marginBottom: 20, fontSize: 13.5, lineHeight: 1.55 }}>
                    {cancelledDoc ? (
                        <><strong>{lockedDoc.docNumber} was cancelled.</strong> You can look at it and preview its PDF; it cannot be changed.</>
                    ) : (
                        <>
                            <strong>{lockedDoc.docNumber} is issued{paidSoFar > 0 ? `, ${currency} ${paidSoFar.toFixed(2)} received against it` : ''}.</strong>{' '}
                            Change anything and preview the PDF as you like: nothing is saved until you press <b>Save changes</b>, and closing without saving leaves it exactly as it is.
                            {' '}Changes to notes, terms, paper or layout save straight away. Changes to the customer, items, rates or totals alter the invoice: same number, its stock and its sales voucher are put right, and the version it replaces is kept.
                            {(lockedDoc.revisions || []).length > 0 && (
                                <span style={{ display: 'block', marginTop: 6 }}>
                                    Altered before: {lockedDoc.revisions.map(r => `version ${r.version} (${currency} ${Number(r.grandTotal || 0).toFixed(2)}) replaced ${new Date(r.replacedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}${r.replacedBy ? ` by ${r.replacedBy}` : ''}`).join('; ')}.
                                </span>
                            )}
                        </>
                    )}
                </div>
            )}

            {/* Document Settings & References Card */}
            <Card title="Document Settings & References">
                {(docType === 'Invoice' || docType === 'Quote') && (
                    <div style={{ marginBottom: '20px' }}>
                        <span id="cdf-paper-label" style={labelStyle}>Paper</span>
                        <div role="group" aria-labelledby="cdf-paper-label" style={{ display: 'inline-flex', flexWrap: 'wrap', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden' }}>
                            {Object.entries(PAPER_SIZES).map(([key, p]) => {
                                const on = paperSize === key;
                                return (
                                    <button
                                        key={key} type="button" aria-pressed={on}
                                        onClick={() => choosePaper(key)}
                                        style={{ minHeight: '44px', padding: '8px 18px', border: 'none', borderLeft: key === 'A4' ? 'none' : '1px solid var(--border)', background: on ? 'var(--accent)' : 'var(--surface)', color: on ? 'var(--text-on-accent)' : 'var(--text-main)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
                                    >
                                        <span style={{ display: 'block', fontSize: '13px', fontWeight: 700 }}>{p.label}</span>
                                        <span style={{ display: 'block', fontSize: '11px', fontWeight: 500, opacity: 0.85 }}>{p.use}, {p.fits} lines a page</span>
                                    </button>
                                );
                            })}
                        </div>
                        {paperSize === 'A4' && (
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginLeft: '14px', fontSize: '12px', color: 'var(--text-main)', verticalAlign: 'middle' }}>
                                Layout
                                <select value={printLayout} onChange={e => choosePaper('A4', e.target.value)} style={{ ...inputStyle, width: 'auto' }}>
                                    <option value="wholesale">Wholesale (batch, expiry, MRP)</option>
                                    <option value="standard">Standard</option>
                                </select>
                            </label>
                        )}
                        {paperSize === 'A5L' && lineItems.length > PAPER_SIZES.A5L.fits && (
                            <p role="status" style={{ fontSize: '12px', color: 'var(--status-warning-fg)', margin: '6px 0 0' }}>
                                This {docType === 'Quote' ? 'quotation' : 'bill'} has {lineItems.length} lines; on A5 it runs to a second page. A4 keeps up to {PAPER_SIZES.A4.fits} on one.
                            </p>
                        )}
                        {lockedDoc && !cancelledDoc && <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: '6px 0 0' }}>Pick a paper and press Preview PDF to see it; Save changes keeps it.</p>}
                    </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', marginBottom: '20px' }}>
                    <Field label="Document Type">
                        <select 
                            value={docType + 'v2'} 
                            onChange={e => {
                                const val = e.target.value;
                                const newType = val.replace('v2', '');
                                setDocType(newType);
                                if (!editId) {
                                    setIncludeTerms(newType === 'Quote');
                                }
                            }} 
                            style={inputStyle}
                            disabled={!!editId}
                        >
                            <option value="Quotev2">Quotation</option>
                            <option value="Invoicev2">Invoice</option>
                        </select>
                    </Field>
                    <Field label={docType === 'Invoice' ? 'Invoice Number' : 'Quotation Number'}>
                        <input 
                            value={assignedOnIssue && !editId ? `${docNumber} (on issue)` : docNumber} 
                            onChange={e => setDocNumber(e.target.value)} 
                            style={inputStyle} 
                            placeholder={numberOnIssue ? 'Given when issued' : 'e.g. prefix-INV-0001'}
                            readOnly={numberOnIssue}
                            title={numberOnIssue ? 'Numbered by financial year: the number is taken when the invoice is issued, so the series has no gaps.' : undefined}
                        />
                    </Field>
                    <Field label="Currency">
                        <select value={currency} onChange={e => setCurrency(e.target.value)} style={inputStyle}>
                            {CURRENCIES.map(c => <option key={c}>{c}</option>)}
                        </select>
                    </Field>
                    <Field label="Validity">
                        <input value={validity} onChange={e => setValidity(e.target.value)} style={inputStyle} placeholder="e.g. 30 days" />
                    </Field>
                    {/* Only worth showing once the tenant has actually created a custom
                        template - with zero templates there's no real choice to make,
                        and surfacing a "VelBiz Default" option just invites the question
                        "what's that?" for no benefit. */}
                    {templates.length > 0 && (
                        <Field label="Template">
                            <select value={templateId} onChange={e => setTemplateId(e.target.value)} style={inputStyle}>
                                <option value="">{platformDefault?.name || 'Standard'}</option>
                                {templates.map(t => (
                                    <option key={t._id} value={t._id}>{t.name}{t.isDefault ? ' (your default)' : ''}</option>
                                ))}
                            </select>
                        </Field>
                    )}
                </div>

                {/* Link an existing Quotation - only relevant when starting a fresh
                    Invoice from scratch (not already editing or converting one via the
                    Documents list's own "Convert to Invoice" button). Picking a quote here
                    reloads the form in that same, already-populated convert flow, so the
                    customer/line-items/discount are filled in instead of retyped. */}
                {docType === 'Invoice' && !editId && !convertId && (
                    <div style={{ marginBottom: '20px', position: 'relative' }}>
                        <label style={labelStyle}>Link to a Quotation (Optional)</label>
                        <input
                            value={quoteSearch}
                            onChange={e => { setQuoteSearch(e.target.value); setQuoteSearchOpen(true); }}
                            onFocus={() => setQuoteSearchOpen(true)}
                            onBlur={() => setTimeout(() => setQuoteSearchOpen(false), 150)}
                            style={inputStyle}
                            placeholder="Search by quote number or customer name…"
                        />
                        {quoteSearchOpen && quoteSearch.trim() && (() => {
                            const q = quoteSearch.trim().toLowerCase();
                            const matches = sentQuotes.filter(d =>
                                (d.docNumber || '').toLowerCase().includes(q) ||
                                (d.customer?.name || '').toLowerCase().includes(q) ||
                                (d.customer?.company || '').toLowerCase().includes(q)
                            ).slice(0, 8);
                            return (
                                <div style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, background: 'var(--surface-raised)', border: '1px solid var(--border)', borderRadius: '8px', marginTop: '4px', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', maxHeight: '260px', overflowY: 'auto' }}>
                                    {matches.length === 0 ? (
                                        <div style={{ padding: '12px 14px', fontSize: '13px', color: 'var(--text-muted)' }}>No sent quotations match &ldquo;{quoteSearch}&rdquo;.</div>
                                    ) : matches.map(d => (
                                        <button
                                            key={d._id}
                                            type="button"
                                            onMouseDown={() => router.push(`/cloud/dashboard/documents/new?convert=${d._id}`)}
                                            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', border: 'none', borderBottom: '1px solid var(--border)', background: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                                        >
                                            <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--secondary-color)' }}>{d.docNumber}</div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{d.customer?.name || 'No customer'}{d.customer?.company ? ` (${d.customer.company})` : ''}</div>
                                        </button>
                                    ))}
                                </div>
                            );
                        })()}
                    </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ ...sectionHeadingStyle, margin: 0 }}>Order & Transport References</h4>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: 'var(--text-muted)', cursor: 'pointer', fontWeight: 600 }}>
                        <input type="checkbox" checked={hideDocumentDetails} onChange={e => setHideDocumentDetails(e.target.checked)} />
                        Hide Document Details Box on Print
                    </label>
                </div>
                {!hideDocumentDetails && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                        <Field label="Delivery Note"><input value={orderReferences.deliveryNote} onChange={e => setOrderReferences(p => ({...p, deliveryNote: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Terms of Payment"><input value={orderReferences.termsOfPayment} onChange={e => setOrderReferences(p => ({...p, termsOfPayment: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Suppliers Ref"><input value={orderReferences.suppliersRef} onChange={e => setOrderReferences(p => ({...p, suppliersRef: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Buyers Order No"><input value={orderReferences.buyersOrderNo} onChange={e => setOrderReferences(p => ({...p, buyersOrderNo: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Buyers Order Date"><input type="date" value={orderReferences.buyersOrderDate} onChange={e => setOrderReferences(p => ({...p, buyersOrderDate: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Despatch Doc No"><input value={orderReferences.despatchDocumentNo} onChange={e => setOrderReferences(p => ({...p, despatchDocumentNo: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Despatched Through"><input value={orderReferences.despatchedThrough} onChange={e => setOrderReferences(p => ({...p, despatchedThrough: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Destination"><input value={orderReferences.destination} onChange={e => setOrderReferences(p => ({...p, destination: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="e-Way Bill No"><input value={orderReferences.eWayBillNo} onChange={e => setOrderReferences(p => ({...p, eWayBillNo: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Terms of Delivery"><input value={orderReferences.termsOfDelivery} onChange={e => setOrderReferences(p => ({...p, termsOfDelivery: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Delivery Contact Person"><input value={orderReferences.deliveryContactPerson || ''} onChange={e => setOrderReferences(p => ({...p, deliveryContactPerson: e.target.value}))} style={inputStyle} /></Field>
                        <Field label="Delivery Contact Number"><input value={orderReferences.deliveryContactNumber || ''} onChange={e => setOrderReferences(p => ({...p, deliveryContactNumber: e.target.value}))} style={inputStyle} /></Field>
                    </div>
                )}
            </Card>

            {/* Seller profile block (onboarded data + custom tags) */}
            <Card title={`Seller - ${user?.businessName || 'My Business'}`} accent="var(--accent-subtle)">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', fontSize: '13px', color: 'var(--text-main)', lineHeight: 1.7 }}>
                    <div>
                        <strong style={{ color: 'var(--primary-color)' }}>{user?.businessName}</strong><br />
                        GSTIN: {user?.contact?.gstin || '-'}<br />
                        Phone: {user?.contact?.phone || '-'}
                    </div>
                    <div style={{ whiteSpace: 'pre-line' }}>
                        Address:<br />
                        {postalAddressText(user?.contact?.address) || '-'}
                    </div>
                    <div>
                        Authorized signatory:<br />
                        <strong>{user?.contact?.owner || '-'}</strong><br />
                        Email: {user?.contact?.email || user?.email}
                    </div>
                </div>

                {/* Custom Seller Fields */}
                <div style={{ marginTop: '16px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                    <h4 style={{ fontSize: '12px', fontWeight: 700, color: 'var(--secondary-color)', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Custom Seller Tags</h4>
                    {sellerCustomFields.map((field, idx) => (
                        <div key={idx} style={{ display: 'flex', gap: '10px', marginBottom: '8px', alignItems: 'center' }}>
                            <input style={{ ...inputStyle, width: '180px' }} placeholder="Tag Name (e.g. Bank Acc)" value={field.label} onChange={e => updateListItem(setSellerCustomFields, idx, 'label', e.target.value)} />
                            <input style={inputStyle} placeholder="Value" value={field.value} onChange={e => updateListItem(setSellerCustomFields, idx, 'value', e.target.value)} />
                            <button type="button" onClick={() => removeFromList(setSellerCustomFields, idx)} style={{ color: 'var(--status-danger-fg)', border: 'none', background: 'none', cursor: 'pointer', fontSize: '15px' }}>✕</button>
                        </div>
                    ))}
                    <button type="button" onClick={() => addToList(setSellerCustomFields, { label: '', value: '' })} style={{ background: 'var(--bg-light)', color: 'var(--primary-color)', border: '1px solid var(--border)', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 600 }}>+ Add Seller Tag</button>
                </div>
            </Card>

            {/* Customer Details block */}
            <Card title="Customer / Bill To">
                <div style={{ marginBottom: '14px' }}>
                    <label style={labelStyle}>Select Existing Client profile</label>
                    <select style={inputStyle} value={selectedClientId} onChange={handleClientSelect}>
                        <option value="">- Select or type manually -</option>
                        {clients.map(c => <option key={c._id} value={c._id}>{c.name} {c.contactPerson ? `(${c.contactPerson})` : ''}</option>)}
                    </select>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
                    <Field label="Name *"><input value={customer.name || ''} onChange={e => setCustomer(p => ({ ...p, name: e.target.value }))} style={inputStyle} placeholder="Contact name" /></Field>
                    <Field label="Company / Hospital"><input value={customer.company || ''} onChange={e => setCustomer(p => ({ ...p, company: e.target.value }))} style={inputStyle} placeholder="Company name" /></Field>
                    <Field label="Email"><input type="email" value={customer.email || ''} onChange={e => setCustomer(p => ({ ...p, email: e.target.value }))} style={inputStyle} placeholder="buyer@email.com" /></Field>
                    <Field label="Phone"><input value={customer.phone || ''} onChange={e => setCustomer(p => ({ ...p, phone: e.target.value }))} onBlur={e => setCustomer(p => ({ ...p, phone: normalizePhone(e.target.value) }))} style={inputStyle} placeholder={contact.phonePlaceholder} /></Field>
                    <Field label="Address"><input value={customer.address || ''} onChange={e => setCustomer(p => ({ ...p, address: e.target.value }))} style={inputStyle} placeholder="Street, City, State, Zip" /></Field>
                    <Field label="GSTIN"><input value={customer.gstin || ''} onChange={e => setCustomer(p => ({ ...p, gstin: e.target.value.toUpperCase() }))} style={inputStyle} placeholder="33AAAAA1234A1Z1" maxLength="15" /></Field>
                    {(invCfg?.wholesaleLayout || printLayout === 'wholesale' || customer.drugLicenceNo) && (
                        <>
                            <Field label="Drug Licence No"><input value={customer.drugLicenceNo || ''} onChange={e => setCustomer(p => ({ ...p, drugLicenceNo: e.target.value.toUpperCase() }))} style={inputStyle} placeholder="20B / 21B numbers" /></Field>
                            <Field label="Registration No"><input value={customer.registrationNo || ''} onChange={e => setCustomer(p => ({ ...p, registrationNo: e.target.value }))} style={inputStyle} placeholder="Doctor's council no, if any" /></Field>
                        </>
                    )}
                </div>

                <h4 style={sectionHeadingStyle}>Shipping Address / Ship To</h4>
                <div style={{ marginBottom: '12px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text-muted)', cursor: 'pointer' }}>
                        <input type="checkbox" checked={shippingAddress.sameAsBilling} onChange={e => setShippingAddress(p => ({ ...p, sameAsBilling: e.target.checked }))} />
                        Same as Billing Address
                    </label>
                </div>
                {!shippingAddress.sameAsBilling && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', background: 'var(--surface-sunken)', padding: '16px', borderRadius: '8px', border: '1px solid var(--border)', marginBottom: '16px' }}>
                        <Field label="Ship To Name"><input value={shippingAddress.name || ''} onChange={e => setShippingAddress(p => ({ ...p, name: e.target.value }))} style={inputStyle} placeholder="Shipping Contact/Company" /></Field>
                        <Field label="Ship To Address"><input value={shippingAddress.address || ''} onChange={e => setShippingAddress(p => ({ ...p, address: e.target.value }))} style={inputStyle} placeholder="Shipping Address" /></Field>
                        <Field label="Ship To GSTIN"><input value={shippingAddress.gstin || ''} onChange={e => setShippingAddress(p => ({ ...p, gstin: e.target.value.toUpperCase() }))} style={inputStyle} placeholder="Shipping GSTIN" maxLength="15" /></Field>
                    </div>
                )}

                {/* Custom Customer Fields */}
                <div style={{ marginTop: '16px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                    <h4 style={{ fontSize: '12px', fontWeight: 700, color: 'var(--secondary-color)', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Custom Customer Tags</h4>
                    {customerCustomFields.map((field, idx) => (
                        <div key={idx} style={{ display: 'flex', gap: '10px', marginBottom: '8px', alignItems: 'center' }}>
                            <input style={{ ...inputStyle, width: '180px' }} placeholder="Tag Name (e.g. DL No)" value={field.label} onChange={e => updateListItem(setCustomerCustomFields, idx, 'label', e.target.value)} />
                            <input style={inputStyle} placeholder="Value" value={field.value} onChange={e => updateListItem(setCustomerCustomFields, idx, 'value', e.target.value)} />
                            <button type="button" onClick={() => removeFromList(setCustomerCustomFields, idx)} style={{ color: 'var(--status-danger-fg)', border: 'none', background: 'none', cursor: 'pointer', fontSize: '15px' }}>✕</button>
                        </div>
                    ))}
                    <button type="button" onClick={() => addToList(setCustomerCustomFields, { label: '', value: '' })} style={{ background: 'var(--bg-light)', color: 'var(--primary-color)', border: '1px solid var(--border)', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 600 }}>+ Add Customer Tag</button>
                </div>
            </Card>

            {/* Line Items Card */}
            <Card title="Line Items">
                {docType === 'Invoice' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'flex-end', marginBottom: '14px' }}>
                        {stockLinked && (
                            <div style={{ minWidth: 220 }}>
                                <label style={labelStyle}>Issue stock from</label>
                                <select value={warehouseId} onChange={e => setWarehouseId(e.target.value)} style={inputStyle}>
                                    {warehouses.length === 0 && <option value="">No warehouse set up</option>}
                                    {warehouses.map(w => <option key={w._id} value={w._id}>{w.name}{w.isDefault ? ' (default)' : ''}</option>)}
                                </select>
                            </div>
                        )}
                        <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '13px', fontWeight: 600, color: 'var(--text-main)' }}>
                            <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>Columns:</span>
                            {[['mrp', 'MRP'], ['freeQty', 'Free qty'], ['lineDiscount', 'Disc %']].map(([k, label]) => (
                                <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={!!columns[k]} onChange={e => setColumns(c => ({ ...c, [k]: e.target.checked }))} />
                                    {label}
                                </label>
                            ))}
                        </div>
                    </div>
                )}
                <div className="cdf-line-items-wrap" style={{ overflowX: 'auto' }}>
                    <table className="responsive-table" style={{ width: '100%', borderCollapse: 'collapse', minWidth: showBatchCols ? '1040px' : '900px' }}>
                        <thead>
                            <tr style={{ background: 'var(--secondary-color)', color: 'white' }}>
                                {[
                                    { label: 'S.No', w: '34px', align: 'center' },
                                    { label: 'Product Description', w: 'auto', min: '170px' },
                                    { label: 'HSN', w: '82px', align: 'center' },
                                    ...(showBatchCols ? [{ label: 'Batch', w: '150px' }, { label: 'Exp', w: '64px', align: 'center' }] : []),
                                    ...(columns.mrp && docType === 'Invoice' ? [{ label: 'MRP', w: '70px', align: 'right' }] : []),
                                    { label: 'Qty', w: '62px', align: 'center' },
                                    ...(columns.freeQty && docType === 'Invoice' ? [{ label: 'Free', w: '52px', align: 'center' }] : []),
                                    { label: 'Unit', w: '70px' },
                                    { label: 'Rate', w: '78px', align: 'right' },
                                    ...(columns.lineDiscount ? [{ label: 'Disc %', w: '56px', align: 'center' }] : []),
                                    { label: 'GST %', w: '54px', align: 'center' },
                                    { label: 'Amount', w: '100px', align: 'right' },
                                    { label: '', w: '32px' },
                                ].map((h, hi) => (
                                    <th key={`${h.label}-${hi}`} style={{ padding: '10px 6px', fontSize: '11.5px', fontWeight: 600, textAlign: h.align || 'left', width: h.w, minWidth: h.min || h.w, whiteSpace: 'nowrap' }}>
                                        {h.label}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {lineItems.map((item, idx) => {
                                const lots = batchPicker ? batchesFor(item.itemId) : [];
                                const lot = lots.find(b => b.batchNo === item.batchNo);
                                // Batch balances are in base units (pieces); this line may be in boxes.
                                const cat = itemOf(item);
                                const factor = unitFactor(cat, item.unit);
                                const need = ((parseFloat(item.qty) || 0) + (parseFloat(item.freeQty) || 0)) * factor;
                                const shortHere = batchPicker && item.itemId && item.batchNo && lot && lot.qty < need;
                                const leftIn = (b) => `${fromBaseQty(cat, b.qty, item.unit).toLocaleString('en-IN')} ${item.unit || ''}`.trim();
                                return (
                                <tr key={idx} style={{ borderBottom: '1px solid var(--border)', background: idx % 2 === 0 ? 'var(--surface)' : 'var(--surface-sunken)' }}>
                                    <td data-label="S.No" style={{ padding: '6px 4px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12px' }}>{idx + 1}</td>
                                    <td data-label="Product" className="cd-stack-cell" style={{ padding: '6px 4px', minWidth: '200px' }}>
                                        <input list={`product-list-${idx}`} value={item.product} onChange={e => updateLineItem(idx, 'product', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', marginBottom: '4px' }} placeholder="Type or select product..." />
                                        <input value={item.description} onChange={e => updateLineItem(idx, 'description', e.target.value)} style={{ ...inputStyle, fontSize: '11.5px', background: 'transparent', border: 'none', borderBottom: '1px dashed var(--border)' }} placeholder="+ Extra description" />
                                        {(item.manufacturer || item.pack) && (
                                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>
                                                {[item.manufacturer && `Mfr ${item.manufacturer}`, item.pack && `Pack ${item.pack}`].filter(Boolean).join(' · ')}
                                            </div>
                                        )}
                                        <datalist id={`product-list-${idx}`}>
                                            {items.map(it => <option key={it._id} value={it.name}>{it.name}</option>)}
                                        </datalist>
                                    </td>
                                    <td data-label="HSN" style={{ padding: '6px 4px' }}><input value={item.hsnCode} onChange={e => updateLineItem(idx, 'hsnCode', e.target.value)} style={{ ...inputStyle, fontSize: '12px', textAlign: 'center', padding: '8px 3px' }} placeholder="HSN" /></td>
                                    {showBatchCols && (
                                        <td data-label="Batch" style={{ padding: '6px 4px' }}>
                                            {batchPicker && item.itemId ? (
                                                <select value={item.batchNo || ''} onChange={e => updateLineItem(idx, 'batchNo', e.target.value)} style={{ ...inputStyle, fontSize: '12px', padding: '8px 6px' }} aria-label={`Batch for ${item.product || 'line ' + (idx + 1)}`}>
                                                    <option value="">Earliest expiry first</option>
                                                    {lots.map(b => (
                                                        <option key={b.batchNo} value={b.batchNo} disabled={b.status === 'expired' && stockCfg.blockExpiredIssue}>
                                                            {b.batchNo} · {leftIn(b)} left{b.expiryDate ? ` · exp ${formatExpiry(b.expiryDate)}` : ''}{b.status === 'expired' ? ' (expired)' : ''}
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : (
                                                <input value={item.batchNo || ''} onChange={e => updateLineItem(idx, 'batchNo', e.target.value.toUpperCase())} style={{ ...inputStyle, fontSize: '12px' }} placeholder={batchPicker ? 'Pick a product' : 'Batch'} disabled={batchPicker} />
                                            )}
                                            {shortHere && <div style={{ fontSize: '11px', color: 'var(--status-danger-fg)', marginTop: 3 }}>Only {leftIn(lot)} in this batch</div>}
                                        </td>
                                    )}
                                    {showBatchCols && (
                                        <td data-label="Exp" style={{ padding: '6px 4px', textAlign: 'center', fontSize: '12.5px', color: 'var(--text-main)' }}>
                                            {batchPicker ? (formatExpiry(item.expiryDate) || (item.itemId && !item.batchNo ? 'auto' : '-')) : (
                                                <input type="month" value={item.expiryDate ? String(item.expiryDate).slice(0, 7) : ''} onChange={e => updateLineItem(idx, 'expiryDate', e.target.value)} style={{ ...inputStyle, fontSize: '12px', padding: '8px 4px' }} aria-label="Expiry month" />
                                            )}
                                        </td>
                                    )}
                                    {columns.mrp && docType === 'Invoice' && (
                                        <td data-label="MRP" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" step="0.01" value={item.mrp || ''} onChange={e => updateLineItem(idx, 'mrp', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'right' }} placeholder="0.00" /></td>
                                    )}
                                    <td data-label="Qty" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" value={item.qty} onChange={e => updateLineItem(idx, 'qty', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'center' }} /></td>
                                    {columns.freeQty && docType === 'Invoice' && (
                                        <td data-label="Free" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" value={item.freeQty || 0} onChange={e => updateLineItem(idx, 'freeQty', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'center' }} /></td>
                                    )}
                                    <td data-label="Unit" style={{ padding: '6px 4px' }}>
                                        <select value={item.unit} onChange={e => updateLineItem(idx, 'unit', e.target.value)} style={{ ...inputStyle, fontSize: '12px' }}>
                                            {(packOf(itemOf(item)) ? unitChoices(itemOf(item)) : [...new Set([...UNITS, item.unit].filter(Boolean))]).map(u => <option key={u}>{u}</option>)}
                                        </select>
                                    </td>
                                    <td data-label="Rate" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" step="0.01" value={item.unitPrice} onChange={e => updateLineItem(idx, 'unitPrice', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'right' }} /></td>
                                    {columns.lineDiscount && (
                                        <td data-label="Disc %" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" max="100" step="0.01" value={item.discountPct || 0} onChange={e => updateLineItem(idx, 'discountPct', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'center' }} /></td>
                                    )}
                                    <td data-label="GST %" style={{ padding: '6px 4px' }}><input type="number" onFocus={(e) => e.target.select()} min="0" step="0.5" value={item.taxRate} onChange={e => updateLineItem(idx, 'taxRate', e.target.value)} style={{ ...inputStyle, fontSize: '12.5px', textAlign: 'center' }} /></td>
                                    <td data-label="Amount" style={{ padding: '6px 4px', textAlign: 'right', fontWeight: 700, fontSize: '13px', color: 'var(--primary-color)', whiteSpace: 'nowrap' }}>
                                        {currency} {(priced.lines[idx]?.totalPrice || 0).toFixed(2)}
                                    </td>
                                    <td data-label="" style={{ padding: '4px', textAlign: 'center' }}>
                                        {lineItems.length > 1 && (
                                            <button onClick={() => removeRow(idx)} aria-label={`Remove line ${idx + 1}`} style={{ background: 'var(--status-danger-bg)', border: 'none', cursor: 'pointer', color: 'var(--status-danger-fg)', fontSize: '14px', padding: '6px 10px', borderRadius: '6px', fontWeight: 700 }}>✕</button>
                                        )}
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <div style={{ marginTop: '14px', display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
                    <button onClick={addRow} style={{ background: 'var(--status-success-bg)', border: '1.5px dashed var(--status-success-fg)', color: 'var(--status-success-fg)', padding: '8px 18px', borderRadius: '7px', cursor: 'pointer', fontWeight: 600, fontSize: '13px', fontFamily: 'inherit' }}>
                        + Add Line Item
                    </button>
                    {batchPicker && (
                        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                            Issuing takes paid and free quantity out of the batch shown. With no batch chosen, stock is taken earliest expiry first and the line is split per batch.
                        </span>
                    )}
                </div>
            </Card>

            {/* Customizations, Branding, Terms & Summaries */}
            <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ flex: '1 1 500px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    <Card title="Customizations">
                        <div style={{ marginBottom: '16px', fontSize: '13px', color: 'var(--text-main)', lineHeight: 1.6 }}>
                            <div>
                                <strong>Place of supply:</strong> {placeOfSupplyLabel(supply.placeOfSupply) || 'not known'}{' '}
                                <span style={{ color: 'var(--text-muted)' }}>({supply.interState ? 'IGST, inter-state' : 'CGST + SGST, within the state'})</span>
                            </div>
                            {buyerHasGstin ? (
                                <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Decided by the customer&apos;s GSTIN.</div>
                            ) : (
                                <div style={{ marginTop: '6px' }}>
                                    <label style={labelStyle}>Customer has no GSTIN. Goods are delivered to:</label>
                                    <select value={placeOfSupply} onChange={e => setPlaceOfSupply(e.target.value)} style={{ ...inputStyle, maxWidth: 320 }}>
                                        <option value="">Our own state</option>
                                        {Object.entries(GST_STATES).map(([code, name]) => <option key={code} value={code}>{code} - {name}</option>)}
                                    </select>
                                </div>
                            )}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '14px', marginBottom: '16px' }}>
                            <Field label="Discount">
                                <div style={{ display: 'flex', gap: '8px' }}>
                                    <input
                                        type="number" onFocus={(e) => e.target.select()}
                                        min="0"
                                        max={discountType === 'percent' ? 100 : undefined}
                                        value={discountRate}
                                        onChange={e => setDiscountRate(parseFloat(e.target.value) || 0)}
                                        style={{ ...inputStyle, flex: 1 }}
                                    />
                                    <select value={discountType} onChange={e => setDiscountType(e.target.value)} style={{ ...inputStyle, width: '90px', flex: '0 0 auto' }}>
                                        <option value="percent">%</option>
                                        <option value="flat">{currency}</option>
                                    </select>
                                </div>
                                <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: '4px 0 0' }}>On the whole bill, after any line discounts.</p>
                            </Field>
                            {docType === 'Invoice' && (
                                <>
                                    <Field label="Freight charges">
                                        <input type="number" onFocus={(e) => e.target.select()} min="0" step="0.01" value={freightAmount} onChange={e => setFreightAmount(parseFloat(e.target.value) || 0)} style={inputStyle} />
                                        <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: '4px 0 0' }}>Taxed at the highest GST rate on the bill.</p>
                                    </Field>
                                    <Field label="Bill type">
                                        <select value={billType} onChange={e => setBillType(e.target.value)} style={inputStyle}>
                                            {BILL_TYPES.map(b => <option key={b} value={b}>{b} bill</option>)}
                                        </select>
                                    </Field>
                                </>
                            )}
                        </div>
                        <div>
                            <label style={labelStyle}>Notes / Description (Optional)</label>
                            <textarea
                                value={notes} onChange={e => setNotes(e.target.value)}
                                style={{ ...inputStyle, minHeight: '60px', resize: 'vertical' }}
                                placeholder="Additional notes or specifications for this document..."
                            />
                        </div>
                    </Card>

                    {/* Per-document branding/letterhead overrides - archived for now (not a
                        current requirement); brandingOverrides stays at its default
                        (enabled: false) so the save payload below is unaffected. Revisit
                        if/when there's an actual need for per-document brand overrides. */}

                    {/* Terms & conditions: plain text, printed as typed */}
                    <div style={{ border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', background: 'var(--surface)' }}>
                        <div style={{ background: 'var(--surface-sunken)', padding: '10px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
                            <label htmlFor="cdf-terms" style={{ fontWeight: 600, color: 'var(--text-main)', fontSize: '13px' }}>Terms &amp; conditions</label>
                            <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>Printed exactly as typed. A new invoice starts from Settings, Invoicing.</span>
                        </div>
                        <div style={{ padding: '12px 16px 14px' }}>
                            <textarea
                                id="cdf-terms"
                                rows={7}
                                value={termsText}
                                maxLength={2000}
                                onChange={e => setTermsText(e.target.value)}
                                placeholder={'1. Please check batch number, expiry date and quantity at the time of delivery.\n2. Subject to local jurisdiction only.\nE. & O.E.'}
                                style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.55, fontSize: '13px' }}
                            />
                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 4, textAlign: 'right' }}>{termsText.length} / 2000</div>
                        </div>
                    </div>
                </div>
                
                {/* Pricing Summary */}
                <div style={{ flex: '1 1 300px' }}>
                    <Card title="Pricing Summary">
                        <div style={{ background: 'var(--surface-sunken)', border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden' }}>
                            <TotalRow label="Gross" value={`${currency} ${t.grossTotal.toFixed(2)}`} />
                            {t.lineDiscountTotal > 0 && <TotalRow label="Line discounts" value={`- ${currency} ${t.lineDiscountTotal.toFixed(2)}`} color="var(--status-danger-fg)" />}
                            {discountAmount > 0 && (
                                <TotalRow
                                    label={`Bill discount (${discountType === 'percent' ? `${discountRate}%` : `${currency} ${discountRate}`})`}
                                    value={`- ${currency} ${discountAmount.toFixed(2)}`}
                                    color="var(--status-danger-fg)"
                                />
                            )}
                            {t.freightAmount > 0 && <TotalRow label="Freight" value={`${currency} ${t.freightAmount.toFixed(2)}`} />}
                            <TotalRow label="Taxable value" value={`${currency} ${t.taxableTotal.toFixed(2)}`} bold />

                            {priced.slabs.some(sl => sl.tax > 0) && (
                                <div style={{ padding: '8px 14px', background: 'var(--surface-raised)', borderBottom: '1px solid var(--border)', fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>
                                    GST BY RATE
                                </div>
                            )}
                            {priced.slabs.filter(sl => sl.tax > 0).map(sl => (
                                <div key={sl.rate} style={{ padding: '8px 14px', borderBottom: '1px dashed var(--border)', fontSize: '12px', color: 'var(--text-main)' }}>
                                    <div style={{ marginBottom: '2px', fontWeight: 600, color: 'var(--text-main)' }}>GST @ {sl.rate}% on {currency} {sl.taxable.toFixed(2)}</div>
                                    {supply.interState ? (
                                        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>IGST</span> <span>{currency} {sl.igst.toFixed(2)}</span></div>
                                    ) : (
                                        <>
                                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>CGST @ {sl.rate / 2}%</span> <span>{currency} {sl.cgst.toFixed(2)}</span></div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>SGST @ {sl.rate / 2}%</span> <span>{currency} {sl.sgst.toFixed(2)}</span></div>
                                        </>
                                    )}
                                </div>
                            ))}
                            {roundOff !== 0 && <TotalRow label="Round off" value={`${roundOff > 0 ? '+' : '-'} ${currency} ${Math.abs(roundOff).toFixed(2)}`} />}
                            <TotalRow label={`Net Amount`} value={`${currency} ${grandTotal.toFixed(2)}`} bold accent />
                        </div>
                    </Card>
                </div>
            </div>

            {/* Bottom action buttons */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '4px', paddingBottom: '48px', flexWrap: 'wrap' }}>
                {lockedDoc ? issuedButtons : (
                    <>
                        <button onClick={() => setPreviewOpen(true)} style={btnStyle('#4f46e5')}>👁 Preview PDF</button>
                        <button onClick={() => handleSave('draft')} disabled={isSaving} style={btnStyle('#f59e0b')}>{isSaving ? <SavingLabel label="Saving…" /> : '💾 Save Draft'}</button>
                        <button onClick={() => handleSave('sent')} disabled={isSaving} style={btnStyle('#16a34a')}>{isSaving ? <SavingLabel label="Saving…" /> : '✅ Save & Mark Sent'}</button>
                    </>
                )}
            </div>
            
            {previewOpen && (
                 <CloudDocPDFPreview document={buildPayload()} onClose={() => setPreviewOpen(false)} />
            )}
            {confirm && (
                <div role="dialog" aria-modal="true" aria-labelledby="cdf-confirm-title" onClick={e => { if (e.target === e.currentTarget && !isSaving) setConfirm(null); }}
                    style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.45)', display: 'grid', placeItems: 'center', zIndex: 1000, padding: '16px' }}>
                    <div style={{ background: 'var(--surface)', color: 'var(--text-main)', borderRadius: '14px', border: '1px solid var(--border)', maxWidth: '520px', width: '100%', padding: '22px 22px 18px', boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
                        {confirm.kind === 'leave' ? (
                            <>
                                <h2 id="cdf-confirm-title" style={{ fontSize: '17px', margin: '0 0 8px' }}>Leave without saving?</h2>
                                <p style={{ fontSize: '14px', lineHeight: 1.55, margin: 0, color: 'var(--text-muted)' }}>
                                    You have changed {lockedDoc ? lockedDoc.docNumber : (docNumber || 'this document')}. If you leave now, those changes are thrown away{lockedDoc ? ' and the invoice stays exactly as it was' : ''}.
                                </p>
                                <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '18px', flexWrap: 'wrap' }}>
                                    <button autoFocus onClick={() => setConfirm(null)} style={btnStyle('#4f46e5')}>Keep editing</button>
                                    <button onClick={() => leaveNow(confirm.href || '/cloud/dashboard/documents')} style={btnStyle('#6b7280')}>Leave without saving</button>
                                </div>
                            </>
                        ) : (
                            <>
                                <h2 id="cdf-confirm-title" style={{ fontSize: '17px', margin: '0 0 8px' }}>Alter {lockedDoc?.docNumber}?</h2>
                                <div style={{ fontSize: '14px', lineHeight: 1.55, color: 'var(--text-main)' }}>
                                    <p style={{ margin: '0 0 8px' }}>
                                        Net amount <b>{currency} {Number(lockedDoc?.grandTotal || 0).toFixed(2)}</b> becomes <b>{currency} {grandTotal.toFixed(2)}</b>.
                                        {paidSoFar > 0 && <> {currency} {paidSoFar.toFixed(2)} is already received, so {grandTotal - paidSoFar > 0.004 ? <>{currency} {(grandTotal - paidSoFar).toFixed(2)} will be due</> : grandTotal - paidSoFar < -0.004 ? <>the customer will have paid {currency} {(paidSoFar - grandTotal).toFixed(2)} more than the invoice</> : <>it stays fully paid</>}.</>}
                                    </p>
                                    <ul style={{ margin: '0 0 8px', paddingLeft: '18px', color: 'var(--text-muted)' }}>
                                        <li>The invoice keeps its number and date.</li>
                                        <li>Its goods go back into stock and are issued again as now listed.</li>
                                        <li>Its sales voucher is reversed and a new one is posted.</li>
                                        <li>The current version is kept, and shown here as altered.</li>
                                    </ul>
                                    <p style={{ margin: 0, fontSize: '13px', color: 'var(--status-warning-fg)' }}>If this invoice is already in a GST return you have filed, correct it with a credit or debit note instead.</p>
                                </div>
                                <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '18px', flexWrap: 'wrap' }}>
                                    <button autoFocus onClick={() => setConfirm(null)} disabled={isSaving} style={btnStyle('#6b7280')}>Go back</button>
                                    <button onClick={() => saveIssued(true)} disabled={isSaving} style={btnStyle('#16a34a')}>{isSaving ? <SavingLabel label="Saving…" /> : `Alter ${lockedDoc?.docNumber}`}</button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
            <style>{`@keyframes cdf-spin { to { transform: rotate(360deg); } } .cdf-line-items-wrap input[type=number] { -moz-appearance: textfield; appearance: textfield; padding-left: 6px; padding-right: 6px; } .cdf-line-items-wrap input[type=number]::-webkit-inner-spin-button, .cdf-line-items-wrap input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; } .cdf-line-items-wrap select { padding-left: 6px; padding-right: 4px; }`}</style>
        </div>
    );
}

const labelStyle = { fontSize: '12px', fontWeight: '600', color: 'var(--text-main)', marginBottom: '4px', display: 'block' };
const inputStyle = {
    padding: '9px 12px', border: '1px solid var(--border-strong)', borderRadius: '6px',
    fontSize: '13px', width: '100%', boxSizing: 'border-box',
    background: 'var(--surface-sunken)', color: 'var(--text-main)', outline: 'none',
};
const sectionHeadingStyle = { fontSize: '14px', fontWeight: 700, color: 'var(--text-main)', marginTop: '24px', marginBottom: '12px', borderBottom: '1px solid var(--border)', paddingBottom: '6px' };
const btnSmall = { background: 'var(--bg-light)', color: 'var(--primary-color)', border: '1px solid var(--border)', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 600, marginTop: '8px' };
