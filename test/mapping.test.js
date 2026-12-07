'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V2ToFhir = require('../src/v2-to-fhir.js');

const messages = path.join(__dirname, '..', 'messages');
const read = (name) => fs.readFileSync(path.join(messages, name), 'utf8');
const map = (name, opts) => V2ToFhir.mapMessage(read(name), opts);
const resources = (bundle, type) => bundle.entry.map((e) => e.resource).filter((r) => r.resourceType === type);

test('the mapping file stays ES5 so it runs in the Mirth (Rhino) transformer', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'v2-to-fhir.js'), 'utf8')
    .split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(source, /=>|`|\blet\b|\bconst\b|\bclass\s+\w|\.padStart\(|Object\.entries|\.includes\(/);
});

test('ADT^A01 gives a transaction Bundle with Patient and Encounter, both PUT', () => {
  const bundle = map('01-adt-a01-admission.hl7');
  assert.equal(bundle.type, 'transaction');
  assert.deepEqual(bundle.entry.map((e) => e.request), [
    { method: 'PUT', url: 'Patient/klinikum-a-a0001234' },
    { method: 'PUT', url: 'Encounter/klinikum-a-vn0001' },
  ]);
  const [patient] = resources(bundle, 'Patient');
  assert.deepEqual(patient.name, [{ family: 'Mustermann', given: ['Erika', 'Maria'] }]);
  assert.equal(patient.birthDate, '1975-06-21');
  assert.equal(patient.gender, 'female');
  assert.deepEqual(patient.address, [{ line: ['Musterweg 1'], city: 'Hamburg', state: 'HH', postalCode: '20095', country: 'DE' }]);
  assert.deepEqual(patient.identifier, [{
    system: 'https://example.org/fhir/sid/klinikum-a/mrn', value: 'A0001234',
    type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] },
  }]);
  const [encounter] = resources(bundle, 'Encounter');
  assert.equal(encounter.status, 'in-progress');
  assert.deepEqual(encounter['class'], { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'IMP' });
  assert.deepEqual(encounter.period, { start: '2024-03-14T09:25:00+01:00' });
  assert.deepEqual(encounter.subject, { reference: 'Patient/klinikum-a-a0001234' });
});

test('ADT^A03 finishes the Encounter and sets the end of the period', () => {
  const [encounter] = resources(map('03-adt-a03-discharge.hl7'), 'Encounter');
  assert.equal(encounter.status, 'finished');
  assert.deepEqual(encounter.period, { start: '2024-03-14T09:25:00+01:00', end: '2024-03-18T10:55:00+01:00' });
});

test('ORU^R01 also PUTs Patient and Encounter so the Observation references resolve', () => {
  const bundle = map('02-oru-r01-lab-results.hl7');
  assert.deepEqual(bundle.entry.map((e) => e.resource.resourceType),
    ['Patient', 'Encounter', 'Observation', 'Observation', 'Observation', 'Observation', 'Observation']);
});

test('numeric OBX becomes a Quantity with LOINC code, UCUM unit, interpretation and range', () => {
  const [sodium, potassium, creatinine] = resources(map('02-oru-r01-lab-results.hl7'), 'Observation');
  assert.equal(sodium.id, 'klinikum-a-lab7001-1');
  assert.equal(sodium.status, 'final');
  assert.deepEqual(sodium.code, { coding: [{ system: 'http://loinc.org', code: '2951-2', display: 'Natrium' }] });
  assert.deepEqual(sodium.valueQuantity, { value: 139, unit: 'mmol/L', code: 'mmol/L', system: 'http://unitsofmeasure.org' });
  assert.deepEqual(sodium.referenceRange, [{ text: '135-145' }]);
  assert.equal(sodium.interpretation[0].coding[0].code, 'N');
  assert.equal(potassium.valueQuantity.value, 5.4);
  assert.equal(potassium.interpretation[0].coding[0].code, 'H');
  // OBX-6 without a coding system gives the unit text only (Quantity.code needs a system); OBX-11 P is preliminary
  assert.deepEqual(creatinine.valueQuantity, { value: 1.9, unit: 'mg/dL' });
  assert.equal(creatinine.status, 'preliminary');
});

test('Observation time is OBX-14, or OBR-7 when OBX-14 is empty', () => {
  const [sodium, potassium] = resources(map('02-oru-r01-lab-results.hl7'), 'Observation');
  assert.equal(sodium.effectiveDateTime, '2024-03-14T10:00:00+01:00');
  assert.equal(potassium.effectiveDateTime, '2024-03-14T10:00:00+01:00');
});

test('string and coded OBX values; a local code gets the sender local code system', () => {
  const [, , , note, colour] = resources(map('02-oru-r01-lab-results.hl7'), 'Observation');
  assert.equal(note.valueString, 'Probe leicht lipaemisch');
  assert.deepEqual(note.code.coding[0], { system: 'https://example.org/fhir/sid/klinikum-a/lab-codes', code: 'ZZ-NOTE', display: 'Kommentar' });
  assert.deepEqual(colour.valueCodeableConcept, { coding: [{ system: 'https://example.org/fhir/sid/klinikum-a/lab-codes', code: 'YE', display: 'Gelb' }] });
});

test('mapping a message twice gives identical ids and content (idempotent PUT)', () => {
  assert.deepEqual(map('02-oru-r01-lab-results.hl7'), map('02-oru-r01-lab-results.hl7'));
});

test('a corrected result keeps the id of the original so PUT replaces it', () => {
  const original = resources(map('02-oru-r01-lab-results.hl7'), 'Observation')[1];
  const [corrected] = resources(map('04-oru-r01-corrected-result.hl7'), 'Observation');
  assert.equal(corrected.id, original.id);
  assert.equal(corrected.status, 'corrected');
  assert.equal(corrected.valueQuantity.value, 5.0);
});

test('the DB channel message of mirth-HL7v2-from-db: v2.3, leading CR, ZPD date of death', () => {
  const bundle = map('05-from-db-adt-a01.hl7');
  assert.deepEqual(bundle.entry.map((e) => e.request.url), ['Patient/kks-12345']);
  const [patient] = resources(bundle, 'Patient');
  assert.equal(patient.birthDate, '1980-01-01');
  assert.equal(patient.gender, 'male');
  assert.equal(patient.deceasedDateTime, '2024-04-30');
});

test('PID-2 is used as the identifier when PID-3 is empty', () => {
  const raw = 'MSH|^~\\&|A|FAC|B|C|20240101||ADT^A01|1|P|2.3\rPID|1|777||Doe^Jan\r';
  const [patient] = resources(V2ToFhir.mapMessage(raw), 'Patient');
  assert.equal(patient.id, 'fac-777');
});

test('a PID that puts name, birth date and sex in the wrong fields is rejected with the field named', () => {
  assert.throws(() => map('invalid/from-db-as-exported.hl7'), /Invalid HL7 timestamp in PID-7: M/);
});

test('messages it cannot map throw an error that says why', () => {
  assert.throws(() => map('invalid/no-pid.hl7'), /no PID segment/);
  assert.throws(() => map('invalid/unsupported-type.hl7'), /Unsupported message type ORM\^O01/);
  assert.throws(() => V2ToFhir.mapMessage('hello'), /first segment is not MSH/);
});

test('an ORU without OBX, an unknown OBX value type and a bad number are rejected', () => {
  const head = 'MSH|^~\\&|LIS|FAC|B|C|20240101||ORU^R01|1|P|2.5.1\rPID|1||9^^^FAC^MR||Doe\rOBR|1||L1\r';
  assert.throws(() => V2ToFhir.mapMessage(head), /no OBX/);
  assert.throws(() => V2ToFhir.mapMessage(head + 'OBX|1|ED|X^x^L||abc\r'), /Unsupported OBX-2 value type "ED"/);
  assert.throws(() => V2ToFhir.mapMessage(head + 'OBX|1|NM|X^x^L||12abc\r'), /OBX-5 is not a number/);
});

test('an Encounter needs a patient class from table 0004', () => {
  const raw = 'MSH|^~\\&|HIS|FAC|B|C|20240101||ADT^A01|1|P|2.5.1\rPID|1||9^^^FAC^MR||Doe\rPV1|1||' + '|'.repeat(16) + 'V1\r';
  assert.throws(() => V2ToFhir.mapMessage(raw), /PV1-2/);
});

test('without a visit number there is no Encounter', () => {
  const raw = 'MSH|^~\\&|HIS|FAC|B|C|20240101||ADT^A01|1|P|2.5.1\rPID|1||9^^^FAC^MR||Doe\rPV1|1|O\r';
  assert.deepEqual(V2ToFhir.mapMessage(raw).entry.map((e) => e.resource.resourceType), ['Patient']);
});

test('table 0001 gender: F, M, O, U map as in the IG, an unlisted code is unknown', () => {
  const gender = (code) => resources(V2ToFhir.mapMessage(
    'MSH|^~\\&|H|FAC|B|C|20240101||ADT^A01|1|P|2.5.1\rPID|1||9^^^FAC^MR||Doe||19900101|' + code + '\r'), 'Patient')[0].gender;
  assert.deepEqual(['F', 'M', 'O', 'U', 'W'].map(gender), ['female', 'male', 'other', 'unknown', 'unknown']);
});

test('v2 escape sequences are decoded', () => {
  const raw = 'MSH|^~\\&|H|FAC|B|C|20240101||ADT^A01|1|P|2.5.1\rPID|1||9^^^FAC^MR||Doe\\T\\Roe^Jan\r';
  assert.equal(resources(V2ToFhir.mapMessage(raw), 'Patient')[0].name[0].family, 'Doe&Roe');
});

test('timestamps: precision, offsets, default offset and invalid values', () => {
  const { dtm } = V2ToFhir;
  assert.equal(dtm('1975'), '1975');
  assert.equal(dtm('197506'), '1975-06');
  assert.equal(dtm('19750621'), '1975-06-21');
  assert.equal(dtm('2024031409'), '2024-03-14T09:00:00Z');
  assert.equal(dtm('20240314093015.25-0500'), '2024-03-14T09:30:15.25-05:00');
  assert.equal(dtm('20240314093000'), '2024-03-14T09:30:00Z');
  assert.equal(dtm('20240314093000', '+01:00'), '2024-03-14T09:30:00+01:00');
  assert.equal(dtm(''), null);
  assert.throws(() => dtm('20241341'), /Invalid HL7 timestamp/);
  assert.throws(() => dtm('2024031425'), /Invalid HL7 timestamp/);
  assert.throws(() => dtm('M'), /Invalid HL7 timestamp/);
});

test('ids that FHIR would reject are not built', () => {
  const long = 'x'.repeat(70);
  const raw = 'MSH|^~\\&|H|FAC|B|C|20240101||ADT^A01|1|P|2.5.1\rPID|1||' + long + '^^^FAC^MR||Doe\r';
  assert.throws(() => V2ToFhir.mapMessage(raw), /longer than 64/);
});
