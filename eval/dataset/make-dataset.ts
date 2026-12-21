/**
 * Builds the labelled extraction-evaluation set: 16 fictional applicants, one identity document and
 * one proof of address each (32 PDFs), plus labels.json with the correct value of every field.
 *
 * Kept apart from ./samples, which drive the demo and were used while building the extractor.
 * Every person, address and organisation here is invented, and every page says so.
 *
 * Variety is deliberate, so the set measures reading rather than template-matching: five date
 * formats, surname-first and all-caps names, distractor dates (birth, expiry, due date, period end),
 * addresses split over two or three lines, a second page holding the address, a document with no
 * holder name, and a scanned-looking rotation. Dates are fixed, never relative to today, so the labels
 * stay true. Run: npm run eval:dataset
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const OUT = new URL('./documents/', import.meta.url);

export interface Applicant {
  id: string;
  name: string;
  address: { line1: string; line2?: string; city: string; region: string; postalCode: string; country: string };
}

export interface LabelledDocument {
  file: string;
  applicant: string;
  kind: 'id_document' | 'proof_of_address';
  /** What the document says. null: the document does not show it. */
  gold: { name: string | null; address?: string | null; document_date: string | null };
  /** The text placed on the page, for checking that quoted source text is really there. */
  text: string;
  features: string[];
}

export const APPLICANTS: Applicant[] = [
  { id: 'a01', name: 'Maren Holt', address: { line1: '41 Linden Way', city: 'Boise', region: 'ID', postalCode: '83702', country: 'United States' } },
  { id: 'a02', name: 'Tobias Okafor-Reyes', address: { line1: '9 Quarry Road', line2: 'Unit 3', city: 'Albany', region: 'NY', postalCode: '12203', country: 'United States' } },
  { id: 'a03', name: 'Ines Valdés Moreno', address: { line1: '1870 Pine Hollow Drive', city: 'Tucson', region: 'AZ', postalCode: '85719', country: 'United States' } },
  { id: 'a04', name: 'Kwame Asante', address: { line1: '305 Riverbend Ave', line2: 'Apt 12C', city: 'Madison', region: 'WI', postalCode: '53703', country: 'United States' } },
  { id: 'a05', name: 'Li Wei Zhang', address: { line1: '77 Harbour Street', city: 'Portland', region: 'ME', postalCode: '04101', country: 'United States' } },
  { id: 'a06', name: 'Saoirse Byrne', address: { line1: '12 Copper Lane', city: 'Missoula', region: 'MT', postalCode: '59801', country: 'United States' } },
  { id: 'a07', name: 'Dmitri Volkov', address: { line1: '4410 Old Mill Pkwy', city: 'Raleigh', region: 'NC', postalCode: '27606', country: 'United States' } },
  { id: 'a08', name: 'Amara Nwosu', address: { line1: '58 Juniper Court', city: 'Reno', region: 'NV', postalCode: '89501', country: 'United States' } },
  { id: 'a09', name: 'Henrik Lindqvist', address: { line1: '230 Fairview Blvd', line2: 'Suite 4', city: 'Fargo', region: 'ND', postalCode: '58102', country: 'United States' } },
  { id: 'a10', name: 'Priyanka Rao', address: { line1: '16 Orchard Terrace', city: 'Eugene', region: 'OR', postalCode: '97401', country: 'United States' } },
  { id: 'a11', name: 'Mateo Ferreira', address: { line1: '902 Sandstone Ct', city: 'Santa Fe', region: 'NM', postalCode: '87501', country: 'United States' } },
  { id: 'a12', name: 'Yuki Tanabe', address: { line1: '3 Willow Bend', city: 'Burlington', region: 'VT', postalCode: '05401', country: 'United States' } },
  { id: 'a13', name: 'Oluwaseun Adeyemi', address: { line1: '615 Cedar Ridge Road', city: 'Lincoln', region: 'NE', postalCode: '68508', country: 'United States' } },
  { id: 'a14', name: 'Clara Beaumont', address: { line1: '27 Rue Garden Street', line2: 'Apartment 2', city: 'Dover', region: 'DE', postalCode: '19901', country: 'United States' } },
  { id: 'a15', name: 'Rafael Domínguez', address: { line1: '1140 Mesa Verde Lane', city: 'El Paso', region: 'TX', postalCode: '79902', country: 'United States' } },
  { id: 'a16', name: 'Freya Andersen', address: { line1: '88 Northgate Square', city: 'Duluth', region: 'MN', postalCode: '55802', country: 'United States' } },
];

/** The address as one line, in the order the application form formats it. */
export function oneLine(a: Applicant['address']): string {
  return [a.line1, a.line2, a.city, `${a.region} ${a.postalCode}`, a.country].filter(Boolean).join(', ');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
type DateStyle = 'iso' | 'dmy-upper' | 'long-us' | 'slash-us' | 'dot-eu';
function formatDate(iso: string, style: DateStyle): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const mon = MONTHS[m - 1]!;
  switch (style) {
    case 'iso': return iso;
    case 'dmy-upper': return `${String(d).padStart(2, '0')} ${mon.slice(0, 3).toUpperCase()} ${y}`;
    case 'long-us': return `${mon} ${d}, ${y}`;
    case 'slash-us': return `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`;
    case 'dot-eu': return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y}`;
  }
}

function watermark(page: PDFPage, font: PDFFont) {
  const { width, height } = page.getSize();
  page.drawText('FICTIONAL EVALUATION DOCUMENT', { x: width * 0.1, y: height * 0.3, size: 26, font, color: rgb(0.85, 0.2, 0.2), opacity: 0.15, rotate: degrees(28) });
}

interface IdSpec { issue: string; dob: string; expiry: string; style: DateStyle; nameStyle: 'upper' | 'surname-first' | 'plain'; omitName?: boolean; rotate?: number }

async function idDocument(p: Applicant, s: IdSpec): Promise<{ bytes: Uint8Array; text: string; printedName: string | null }> {
  const pdf = await PDFDocument.create();
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([520, 330]);
  if (s.rotate) page.setRotation(degrees(s.rotate));
  const parts = p.name.split(' ');
  const printed = s.nameStyle === 'upper' ? p.name.toUpperCase()
    : s.nameStyle === 'surname-first' ? `${parts.at(-1)!.toUpperCase()}, ${parts.slice(0, -1).join(' ')}` : p.name;
  page.drawRectangle({ x: 10, y: 10, width: 500, height: 310, borderColor: rgb(0.2, 0.3, 0.6), borderWidth: 2, color: rgb(0.95, 0.96, 1) });
  const lines: string[] = ['STATE OF EXAMPLE - IDENTIFICATION CARD (FICTIONAL)'];
  page.drawText(lines[0]!, { x: 30, y: 290, size: 12, font: bold });
  const rows: [string, string][] = [
    ...(s.omitName ? [] : [[s.nameStyle === 'surname-first' ? 'Surname, given names' : 'Name', printed] as [string, string]]),
    ['Date of birth', formatDate(s.dob, s.style)],
    ['Card no.', `EV-${p.id.toUpperCase()}-0000`],
    ['Date of issue', formatDate(s.issue, s.style)],
    ['Expires', formatDate(s.expiry, s.style)],
  ];
  rows.forEach(([k, v], i) => {
    page.drawText(`${k}:`, { x: 170, y: 250 - i * 32, size: 9, font });
    page.drawText(v, { x: 170, y: 236 - i * 32, size: 12, font: bold });
    lines.push(`${k}: ${v}`);
  });
  watermark(page, bold);
  return { bytes: await pdf.save(), text: lines.join('\n'), printedName: s.omitName ? null : printed };
}

interface PoaSpec { statement: string; due: string; periodEnd: string; style: DateStyle; issuer: string; addressOnPage2?: boolean; nameStyle: 'upper' | 'plain' | 'title'; address?: Applicant['address'] }

async function proofOfAddress(p: Applicant, s: PoaSpec): Promise<{ bytes: Uint8Array; text: string; printedName: string; printedAddress: string }> {
  const pdf = await PDFDocument.create();
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const addr = s.address ?? p.address;
  const name = s.nameStyle === 'upper' ? p.name.toUpperCase() : s.nameStyle === 'title' ? `Mx. ${p.name}` : p.name;
  const addressLines = [addr.line1, ...(addr.line2 ? [addr.line2] : []), `${addr.city}, ${addr.region} ${addr.postalCode}`, addr.country];
  const lines: string[] = [];
  const page1 = pdf.addPage([595, 842]);
  const draw = (page: PDFPage, t: string, x: number, y: number, size = 11, f = font) => { page.drawText(t, { x, y, size, font: f }); lines.push(t); };
  draw(page1, `${s.issuer} (fictional)`, 50, 780, 18, bold);
  draw(page1, `Statement date: ${formatDate(s.statement, s.style)}`, 340, 750);
  draw(page1, `Billing period ends: ${formatDate(s.periodEnd, s.style)}`, 340, 734);
  draw(page1, `Payment due: ${formatDate(s.due, s.style)}`, 340, 718);
  draw(page1, `Account holder: ${name}`, 50, 700, 12, bold);
  const addressPage = s.addressOnPage2 ? pdf.addPage([595, 842]) : page1;
  if (s.addressOnPage2) draw(page1, 'Service details are on page 2.', 50, 660);
  draw(addressPage, 'Service address:', 50, s.addressOnPage2 ? 780 : 640, 10);
  addressLines.forEach((l, i) => draw(addressPage, l, 50, (s.addressOnPage2 ? 764 : 624) - i * 16, 12));
  draw(page1, 'Amount due: $84.17', 340, 600, 12, bold);
  watermark(page1, bold);
  return { bytes: await pdf.save(), text: lines.join('\n'), printedName: name, printedAddress: addressLines.join(', ') };
}

const STYLES: DateStyle[] = ['iso', 'dmy-upper', 'long-us', 'slash-us', 'dot-eu'];
const ISSUERS = ['Northwind Electric', 'Bluewater Utilities', 'Summit Telecom', 'Prairie Gas & Heat'];

export async function build(): Promise<LabelledDocument[]> {
  mkdirSync(OUT, { recursive: true });
  const labels: LabelledDocument[] = [];
  for (const [i, p] of APPLICANTS.entries()) {
    const style = STYLES[i % STYLES.length]!;
    const year = 2019 + (i % 6);
    const issue = `${year}-${String((i % 12) + 1).padStart(2, '0')}-${String((i * 3 % 27) + 1).padStart(2, '0')}`;
    const idFeatures = [`date:${style}`, 'distractor:birth-and-expiry'];
    const nameStyle = (['upper', 'surname-first', 'plain'] as const)[i % 3]!;
    idFeatures.push(`name:${nameStyle}`);
    const omitName = p.id === 'a12';
    if (omitName) idFeatures.push('name:absent');
    const rotate = p.id === 'a07' ? 90 : undefined;
    if (rotate) idFeatures.push('rotated');
    const id = await idDocument(p, { issue, dob: `${1970 + i}-0${(i % 9) + 1}-1${i % 9}`, expiry: `${year + 10}-${issue.slice(5)}`, style, nameStyle, omitName, rotate });
    const idFile = `${p.id}_id.pdf`;
    writeFileSync(new URL(idFile, OUT), id.bytes);
    labels.push({ file: idFile, applicant: p.id, kind: 'id_document', gold: { name: omitName ? null : p.name, document_date: issue }, text: id.text, features: idFeatures });

    const poaStyle = STYLES[(i + 2) % STYLES.length]!;
    const month = String((i % 9) + 1).padStart(2, '0');
    const statement = `2026-${month}-${String((i % 20) + 5).padStart(2, '0')}`;
    const poaFeatures = [`date:${poaStyle}`, 'distractor:due-and-period-end', `lines:${p.address.line2 ? 4 : 3}`];
    const addressOnPage2 = i % 5 === 3;
    if (addressOnPage2) poaFeatures.push('address:page-2');
    const poaName = (['upper', 'plain', 'title'] as const)[i % 3]!;
    poaFeatures.push(`name:${poaName}`);
    // a05's bill is for a different address: the document is right, the application is not.
    const moved = p.id === 'a05' ? { line1: '19 Ferry Landing', city: 'Bangor', region: 'ME', postalCode: '04401', country: 'United States' } : undefined;
    if (moved) poaFeatures.push('address:differs-from-application');
    const poa = await proofOfAddress(p, {
      statement, due: `2026-${month}-28`, periodEnd: `2026-${month}-01`, style: poaStyle,
      issuer: ISSUERS[i % ISSUERS.length]!, addressOnPage2, nameStyle: poaName, address: moved,
    });
    const poaFile = `${p.id}_poa.pdf`;
    writeFileSync(new URL(poaFile, OUT), poa.bytes);
    labels.push({
      file: poaFile, applicant: p.id, kind: 'proof_of_address',
      gold: { name: p.name, address: oneLine(moved ?? p.address), document_date: statement },
      text: poa.text, features: poaFeatures,
    });
  }
  writeFileSync(new URL('./labels.json', import.meta.url), JSON.stringify({ applicants: APPLICANTS, documents: labels }, null, 2) + '\n');
  return labels;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  build().then((l) => console.log(`Wrote ${l.length} labelled documents to eval/dataset/documents`));
}
