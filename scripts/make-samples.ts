/**
 * Generates synthetic sample documents in ./samples. Every document is fictional
 * and watermarked as a sample. Filename tags drive the Phase 2 stub extractor:
 *   _fail (always fails), _flaky (fails once), _mismatch (different address), _slow,
 *   _stale (old statement date), _missing (unreadable name), _lowconf (low confidence).
 * With the Claude extractor, only the document content matters: _mismatch and _stale
 * contain a genuinely different address / old date.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees, rgb, type PDFPage, type PDFFont } from 'pdf-lib';
import { addressLines, DEMO_PEOPLE } from './demo-people.js';

const OUT = new URL('../samples/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const person = {
  name: 'Maya Chen',
  dob: '12 APR 1990',
  address: ['742 Evergreen Terrace', 'Springfield, OR 97403', 'United States'],
  altAddress: ['1200 Harbor Boulevard, Apt 4B', 'Portland, OR 97201', 'United States'],
};

function watermark(page: PDFPage, font: PDFFont) {
  const { width, height } = page.getSize();
  page.drawText('SAMPLE — FICTIONAL DOCUMENT', {
    x: width * 0.12, y: height * 0.3, size: 34, font, color: rgb(0.85, 0.2, 0.2), opacity: 0.18, rotate: degrees(30),
  });
}

async function idDocument(name = person.name, dob = person.dob): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([520, 330]);
  page.drawRectangle({ x: 10, y: 10, width: 500, height: 310, borderColor: rgb(0.2, 0.3, 0.6), borderWidth: 2, color: rgb(0.94, 0.96, 1) });
  page.drawText('REPUBLIC OF EXAMPLELAND · IDENTITY CARD', { x: 30, y: 285, size: 13, font: bold, color: rgb(0.15, 0.25, 0.55) });
  page.drawRectangle({ x: 30, y: 110, width: 120, height: 150, color: rgb(0.8, 0.84, 0.9) });
  page.drawText('PHOTO', { x: 68, y: 180, size: 12, font: bold, color: rgb(0.5, 0.55, 0.65) });
  const rows: [string, string][] = [
    ['Name', name.toUpperCase()], ['Date of birth', dob], ['Document no.', 'EX-0000-SAMPLE'],
    ['Date of issue', '15 JUN 2022'], ['Date of expiry', '15 JUN 2032'],
  ];
  rows.forEach(([k, v], i) => {
    page.drawText(k.toUpperCase(), { x: 170, y: 245 - i * 30, size: 8, font, color: rgb(0.4, 0.45, 0.55) });
    page.drawText(v, { x: 170, y: 232 - i * 30, size: 12, font: bold });
  });
  watermark(page, bold);
  return pdf.save();
}

async function proofOfAddress(address: string[], ageDays = 20, name = person.name): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const date = new Date(Date.now() - ageDays * 86400_000);
  const fmt = date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' });
  page.drawText('Example Power & Light Co.', { x: 50, y: 780, size: 20, font: bold, color: rgb(0.1, 0.45, 0.3) });
  page.drawText('Electricity statement', { x: 50, y: 758, size: 12, font });
  page.drawText(`Statement date: ${fmt}`, { x: 360, y: 780, size: 11, font });
  page.drawText('Account: 0000-SAMPLE-0000', { x: 360, y: 764, size: 11, font });
  page.drawText(name, { x: 50, y: 700, size: 12, font: bold });
  address.forEach((l, i) => page.drawText(l, { x: 50, y: 684 - i * 15, size: 12, font }));
  page.drawText('Service address', { x: 50, y: 610, size: 10, font: bold, color: rgb(0.4, 0.4, 0.4) });
  page.drawText(address.join(', '), { x: 50, y: 594, size: 11, font });
  page.drawRectangle({ x: 50, y: 470, width: 495, height: 90, borderColor: rgb(0.8, 0.8, 0.8), borderWidth: 1 });
  [['Previous balance', '$84.10'], ['Payment received', '-$84.10'], ['Current charges', '$91.37'], ['Amount due', '$91.37']].forEach(([k, v], i) => {
    page.drawText(k, { x: 65, y: 540 - i * 20, size: 11, font: i === 3 ? bold : font });
    page.drawText(v, { x: 470, y: 540 - i * 20, size: 11, font: i === 3 ? bold : font });
  });
  watermark(page, bold);
  return pdf.save();
}

const files: [string, Uint8Array][] = [
  ['maya_id.pdf', await idDocument()],
  ['maya_poa.pdf', await proofOfAddress(person.address)],
  ['maya_poa_mismatch.pdf', await proofOfAddress(person.altAddress)],
  ['maya_id_fail.pdf', await idDocument()],
  ['maya_id_flaky.pdf', await idDocument()],
  ['maya_poa_slow.pdf', await proofOfAddress(person.address)],
  ['maya_poa_stale.pdf', await proofOfAddress(person.address, 240)],
  ['maya_id_missing.pdf', await idDocument()],
  ['maya_id_lowconf.pdf', await idDocument()],
];
// One consistent document set per demo client, so the document matches the person on screen.
const dobLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
for (const d of DEMO_PEOPLE) {
  if (d.key === 'maya') continue; // Maya's set is above
  files.push([d.id, await idDocument(d.form.legalName, dobLabel(d.form.dateOfBirth))]);
  files.push([d.poa, await proofOfAddress(d.poaAddress ?? addressLines(d.form), d.poaAgeDays ?? 20, d.form.legalName)]);
}

for (const [name, bytes] of files) writeFileSync(new URL(name, OUT), bytes);
console.log(`Wrote ${files.length} synthetic documents to samples/`);
