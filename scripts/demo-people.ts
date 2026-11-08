/** Fictional demo clients shared by the sample-document generator and the demo seed. */
export interface DemoPerson {
  key: string;
  email: string;
  form: {
    legalName: string; email: string; phone: string; dateOfBirth: string;
    addressLine1: string; addressLine2: string; city: string; region: string; postalCode: string; country: string;
  };
  /** Filenames of this person's sample documents (tags drive the stub extractor). */
  id: string;
  poa: string;
  /** Address printed on the proof of address, when it differs from the form (mismatch scenario). */
  poaAddress?: string[];
  /** Age of the proof of address in days (stale scenario). */
  poaAgeDays?: number;
}

const p = (key: string, form: DemoPerson['form'], extra: Partial<DemoPerson> = {}): DemoPerson => ({
  key, email: `${key}@clientflow.test`, form, id: `${key}_id.pdf`, poa: `${key}_poa.pdf`, ...extra,
});

export const DEMO_PEOPLE: DemoPerson[] = [
  p('priya', { legalName: 'Priya Patel', email: 'priya.patel@example.com', phone: '+1 206 555 0147', dateOfBirth: '1988-02-21', addressLine1: '1450 Alder Street', addressLine2: 'Unit 3', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'United States' }),
  p('maya', { legalName: 'Maya Chen', email: 'maya.chen@example.com', phone: '+1 415 555 0134', dateOfBirth: '1990-04-12', addressLine1: '742 Evergreen Terrace', addressLine2: '', city: 'Springfield', region: 'OR', postalCode: '97403', country: 'United States' },
    { id: 'maya_id.pdf', poa: 'maya_poa_mismatch.pdf' }),
  p('jordan', { legalName: 'Jordan Lee', email: 'jordan.lee@example.com', phone: '+1 312 555 0188', dateOfBirth: '1979-11-03', addressLine1: '88 Lakeview Avenue', addressLine2: '', city: 'Chicago', region: 'IL', postalCode: '60614', country: 'United States' },
    { id: 'jordan_id_fail.pdf' }),
  p('aisha', { legalName: 'Aisha Bello', email: 'aisha.bello@example.com', phone: '+1 617 555 0102', dateOfBirth: '1993-07-30', addressLine1: '19 Beacon Hill Road', addressLine2: '', city: 'Boston', region: 'MA', postalCode: '02108', country: 'United States' },
    { poa: 'aisha_poa_stale.pdf', poaAgeDays: 240 }),
  p('lucas', { legalName: 'Lucas Martin', email: 'lucas.martin@example.com', phone: '+1 512 555 0163', dateOfBirth: '1985-05-17', addressLine1: '2301 Congress Avenue', addressLine2: '', city: 'Austin', region: 'TX', postalCode: '78704', country: 'United States' },
    { id: 'lucas_id_lowconf.pdf' }),
  p('sam', { legalName: 'Sam Rivera', email: 'sam.rivera@example.com', phone: '+1 503 555 0199', dateOfBirth: '1985-09-30', addressLine1: '88 Willow Lane', addressLine2: '', city: 'Eugene', region: 'OR', postalCode: '97401', country: 'United States' }),
  p('elena', { legalName: 'Elena Rossi', email: 'elena.rossi@example.com', phone: '+1 646 555 0121', dateOfBirth: '1991-12-09', addressLine1: '55 Mercer Street', addressLine2: 'Apt 6F', city: 'New York', region: 'NY', postalCode: '10013', country: 'United States' }),
  p('tomas', { legalName: 'Tomás Okafor', email: 'tomas.okafor@example.com', phone: '+1 303 555 0175', dateOfBirth: '1982-03-14', addressLine1: '1700 Larimer Street', addressLine2: '', city: 'Denver', region: 'CO', postalCode: '80202', country: 'United States' }),
  // Noah submits on camera in the recorded walkthrough.
  p('noah', { legalName: 'Noah Kim', email: 'noah.kim@example.com', phone: '+1 415 555 0110', dateOfBirth: '1994-08-22', addressLine1: '742 Evergreen Terrace', addressLine2: '', city: 'Springfield', region: 'OR', postalCode: '97403', country: 'United States' },
    { poa: 'noah_poa_slow.pdf' }),
];

export const addressLines = (f: DemoPerson['form']) =>
  [[f.addressLine1, f.addressLine2].filter(Boolean).join(', '), `${f.city}, ${f.region} ${f.postalCode}`, f.country];
