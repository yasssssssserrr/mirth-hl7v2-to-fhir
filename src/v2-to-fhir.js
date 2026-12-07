// HL7 v2 -> FHIR R4 mapping for ADT^A01, ADT^A03 and ORU^R01.
//
// Plain ES5 on purpose: the same file runs in Node (tests, CI) and inside the Mirth Connect transformer
// (Rhino), and scripts/build-channel.js copies it into the channel XML. No arrow functions, let/const,
// template literals or modern built-ins.
//
// Field mapping follows the HL7 Version 2 to FHIR implementation guide (hl7.org/fhir/uv/v2mappings):
// PID -> Patient, PV1 -> Encounter, OBX -> Observation, with the table maps for 0001, 0004, 0078 and 0085.
// Where this file decides something the guide leaves open, the comment says so ("choice:").

var V2ToFhir = (function () {
  var FULL_URL_BASE = 'https://example.org/fhir/';
  // choice: identifier and local code systems are urn:sid:<authority>:<kind>; the validator rejects example.org URLs
  var SID_BASE = 'urn:sid:';
  var ACT_CODE = 'http://terminology.hl7.org/CodeSystem/v3-ActCode';
  var V2_0004 = 'http://terminology.hl7.org/CodeSystem/v2-0004';
  var V2_0203 = 'http://terminology.hl7.org/CodeSystem/v2-0203';
  var INTERPRETATION = 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation';

  // Table 0001 -> administrative-gender (IG ConceptMap table-hl70001-to-administrative-gender)
  var GENDER = { F: 'female', M: 'male', O: 'other', U: 'unknown', A: 'other', N: 'other' };
  // Table 0004 -> v3-ActCode; the other codes keep their v2 code (IG ConceptMap table-hl70004-to-v3-actcode)
  var ENCOUNTER_CLASS = { E: 'EMER', I: 'IMP', O: 'AMB', P: 'PRENC' };
  var ENCOUNTER_CLASS_V2 = { R: 1, B: 1, C: 1, N: 1, U: 1 };
  // Table 0085 -> observation-status (IG ConceptMap table-hl70085-to-observation-status)
  var OBS_STATUS = { A: 'amended', C: 'corrected', D: 'entered-in-error', F: 'final', P: 'preliminary',
    X: 'cancelled', W: 'entered-in-error' };
  // Table 0078 codes the IG marks as unmatched in v3-ObservationInterpretation
  var NO_INTERPRETATION = { AC: 1, HM: 1, OBX: 1, QCF: 1, TOX: 1 };
  // choice: coding systems for the CWE.3 names we know; anything else is a local system of the sender
  var CODE_SYSTEMS = { LN: 'http://loinc.org', SCT: 'http://snomed.info/sct', SNM3: 'http://snomed.info/sct',
    UCUM: 'http://unitsofmeasure.org' };

  // ---- v2 parsing: segments, fields, components, repetitions -------------------------------------------

  function parse(raw) {
    var lines = String(raw).split(/\r\n|\r|\n/);
    var segments = [];
    var i;
    for (i = 0; i < lines.length; i++) {
      if (lines[i].replace(/\s+/g, '') !== '') {
        segments.push(lines[i]);
      }
    }
    if (segments.length === 0 || segments[0].substring(0, 3) !== 'MSH') {
      throw new Error('Not an HL7 v2 message: the first segment is not MSH');
    }
    var fieldSep = segments[0].charAt(3);
    var enc = segments[0].substring(4, segments[0].indexOf(fieldSep, 4));
    var delims = { field: fieldSep, comp: enc.charAt(0) || '^', rep: enc.charAt(1) || '~',
      esc: enc.charAt(2) || '\\', sub: enc.charAt(3) || '&' };
    var parsed = [];
    for (i = 0; i < segments.length; i++) {
      var parts = segments[i].split(fieldSep);
      // MSH-1 is the separator itself, so MSH fields are numbered from the split position + 1
      if (parts[0] === 'MSH') {
        parts.splice(1, 0, fieldSep);
      }
      parsed.push({ name: parts[0], fields: parts });
    }
    return { delims: delims, segments: parsed };
  }

  function unescape(text, d) {
    if (text.indexOf(d.esc) < 0) {
      return text;
    }
    var table = { F: d.field, S: d.comp, T: d.sub, R: d.rep, E: d.esc };
    return text.replace(new RegExp('\\' + d.esc + '([FSTRE])\\' + d.esc, 'g'), function (m, c) {
      return table[c];
    });
  }

  function find(msg, name) {
    for (var i = 0; i < msg.segments.length; i++) {
      if (msg.segments[i].name === name) {
        return msg.segments[i];
      }
    }
    return null;
  }

  // n-th field (1-based) of a segment, split into repetitions, each an array of components
  function repetitions(msg, seg, n) {
    var raw = seg && seg.fields[n] ? seg.fields[n] : '';
    if (raw === '') {
      return [];
    }
    var reps = raw.split(msg.delims.rep);
    var result = [];
    for (var i = 0; i < reps.length; i++) {
      var comps = reps[i].split(msg.delims.comp);
      for (var j = 0; j < comps.length; j++) {
        comps[j] = unescape(comps[j], msg.delims);
      }
      result.push(comps);
    }
    return result;
  }

  // first repetition of a field as components; [] when empty
  function field(msg, seg, n) {
    var reps = repetitions(msg, seg, n);
    return reps.length ? reps[0] : [];
  }

  function comp(comps, n) {
    return comps.length >= n && comps[n - 1] ? comps[n - 1] : '';
  }

  // first component of the first repetition, or ''
  function value(msg, seg, n) {
    return comp(field(msg, seg, n), 1);
  }

  // ---- data types ---------------------------------------------------------------------------------------

  function slug(text, what) {
    var s = String(text).toLowerCase().replace(/[^a-z0-9.\-]+/g, '-').replace(/^-+|-+$/g, '');
    if (s === '') {
      throw new Error('Cannot build an id from empty ' + what);
    }
    return s;
  }

  function resourceId(parts, what) {
    var id = [];
    for (var i = 0; i < parts.length; i++) {
      id.push(slug(parts[i], what));
    }
    id = id.join('-');
    // FHIR ids are at most 64 characters; failing is safer than truncating into a collision
    if (id.length > 64) {
      throw new Error('Resource id for ' + what + ' is longer than 64 characters: ' + id);
    }
    return id;
  }

  // v2 DTM -> FHIR date / dateTime. A time without UTC offset gets defaultOffset (choice: a fixed offset, no
  // daylight saving time; the default 'Z' reads it as UTC). Returns null for an empty value.
  function dtm(text, defaultOffset, where) {
    if (!text) {
      return null;
    }
    var m = /^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\.\d+)?([+-]\d{4})?$/.exec(text);
    if (!m || (m[3] === undefined && m[4] !== undefined) || (m[4] === undefined && m[8] !== undefined)) {
      throw new Error('Invalid HL7 timestamp' + (where ? ' in ' + where : '') + ': ' + text);
    }
    var month = m[2], day = m[3], hour = m[4];
    if ((month && (+month < 1 || +month > 12)) || (day && (+day < 1 || +day > 31)) ||
        (hour && +hour > 23) || (m[5] && +m[5] > 59) || (m[6] && +m[6] > 59)) {
      throw new Error('Invalid HL7 timestamp' + (where ? ' in ' + where : '') + ': ' + text);
    }
    var date = m[1] + (month ? '-' + month : '') + (day ? '-' + day : '');
    if (!hour) {
      return date;
    }
    var offset = defaultOffset || 'Z';
    if (m[8]) {
      offset = m[8].substring(0, 3) + ':' + m[8].substring(3);
    }
    return date + 'T' + hour + ':' + (m[5] || '00') + ':' + (m[6] || '00') + (m[7] || '') + offset;
  }

  // CWE/CE components starting at `first` -> Coding (IG datatype-cwe-to-coding); null when there is no code
  function coding(comps, localSystem, first) {
    var code = comp(comps, first);
    if (!code) {
      return null;
    }
    var c = { system: CODE_SYSTEMS[comp(comps, first + 2)] || localSystem, code: code };
    if (comp(comps, first + 1)) {
      c.display = comp(comps, first + 1);
    }
    return c;
  }

  // CWE/CE -> CodeableConcept: coding[1] from components 1-3, coding[2] from 4-6, text from 9
  // (IG datatype-cwe-to-codeableconcept)
  function codeableConcept(comps, localSystem) {
    var cc = {};
    var codings = [];
    var first = coding(comps, localSystem, 1);
    var second = coding(comps, localSystem, 4);
    if (first) {
      codings.push(first);
    }
    if (second) {
      codings.push(second);
    }
    if (codings.length) {
      cc.coding = codings;
    }
    if (comp(comps, 9)) {
      cc.text = comp(comps, 9);
    }
    return cc.coding || cc.text ? cc : null;
  }

  // CX -> Identifier (IG datatype-cx-to-identifier): CX.1 value, CX.4 assigning authority as system, CX.5 type
  function identifier(comps, authority, kind) {
    var id = { system: SID_BASE + slug(authority, 'assigning authority') + ':' + kind, value: comp(comps, 1) };
    if (comp(comps, 5)) {
      id.type = { coding: [{ system: V2_0203, code: comp(comps, 5) }] };
    }
    return id;
  }

  function reference(type, id) {
    return { reference: type + '/' + id };
  }

  function putEntry(resource) {
    var url = resource.resourceType + '/' + resource.id;
    // fullUrl must be absolute, and the relative references between the entries resolve against it; the server
    // addresses a PUT entry by request.url and ignores this base
    return { fullUrl: FULL_URL_BASE + url, resource: resource, request: { method: 'PUT', url: url } };
  }

  // ---- PID -> Patient -----------------------------------------------------------------------------------

  function mapName(comps) {
    var name = {};
    var given = [];
    if (comp(comps, 2)) {
      given.push(comp(comps, 2));
    }
    if (comp(comps, 3)) {
      given.push(comp(comps, 3));
    }
    if (comp(comps, 1)) {
      name.family = comp(comps, 1);
    }
    if (given.length) {
      name.given = given;
    }
    if (comp(comps, 4)) {
      name.suffix = [comp(comps, 4)];
    }
    if (comp(comps, 5)) {
      name.prefix = [comp(comps, 5)];
    }
    var use = { L: 'official', D: 'usual', M: 'maiden', N: 'nickname', A: 'anonymous', S: 'anonymous' }[comp(comps, 7)];
    if (use) {
      name.use = use;
    }
    return name.family || name.given ? name : null;
  }

  function mapAddress(comps) {
    var address = {};
    var lines = [];
    if (comp(comps, 1)) {
      lines.push(comp(comps, 1));
    }
    if (comp(comps, 2)) {
      lines.push(comp(comps, 2));
    }
    if (lines.length) {
      address.line = lines;
    }
    var parts = { city: 3, state: 4, postalCode: 5, country: 6 };
    for (var key in parts) {
      if (comp(comps, parts[key])) {
        address[key] = comp(comps, parts[key]);
      }
    }
    return address.line || address.city || address.state || address.postalCode || address.country ? address : null;
  }

  function mapAll(msg, seg, n, mapper) {
    var reps = repetitions(msg, seg, n);
    var result = [];
    for (var i = 0; i < reps.length; i++) {
      var item = mapper(reps[i]);
      if (item) {
        result.push(item);
      }
    }
    return result;
  }

  function mapPatient(msg, pid, facility, defaultOffset) {
    var identifiers = mapAll(msg, pid, 3, function (comps) {
      return comp(comps, 1) ? identifier(comps, comp(comps, 4) || facility, 'mrn') : null;
    });
    // PID-2 (patient id, legacy) is the only id some senders fill, for example the DB channel of
    // mirth-HL7v2-from-db; the IG maps it to an identifier as well
    var legacy = field(msg, pid, 2);
    if (comp(legacy, 1)) {
      identifiers.push(identifier(legacy, comp(legacy, 4) || facility, 'mrn'));
    }
    if (identifiers.length === 0) {
      throw new Error('PID-3 and PID-2 are empty: the patient has no identifier');
    }
    // choice: the id comes from the first identifier, so one patient keeps one id across messages
    var authority = identifiers[0].system.substring(SID_BASE.length).split(':')[0];
    var patient = { resourceType: 'Patient', id: resourceId([authority, identifiers[0].value], 'patient id'),
      identifier: identifiers };

    var names = mapAll(msg, pid, 5, mapName);
    if (names.length) {
      patient.name = names;
    }
    var birth = dtm(value(msg, pid, 7).substring(0, 8), defaultOffset, 'PID-7');
    if (birth) {
      patient.birthDate = birth;
    }
    var sex = value(msg, pid, 8);
    if (sex) {
      patient.gender = GENDER[sex] || 'unknown';
    }
    var addresses = mapAll(msg, pid, 11, mapAddress);
    if (addresses.length) {
      patient.address = addresses;
    }
    var died = dtm(value(msg, pid, 29), defaultOffset, 'PID-29');
    // choice, local rule (not in the IG): ZPD-2 of the mirth-HL7v2-from-db channel carries the date of death
    var zpd = find(msg, 'ZPD');
    if (!died && zpd) {
      died = dtm(value(msg, zpd, 2), defaultOffset, 'ZPD-2');
    }
    if (died) {
      patient.deceasedDateTime = died;
    } else if (value(msg, pid, 30) === 'Y') {
      patient.deceasedBoolean = true;
    }
    return { resource: patient, authority: authority };
  }

  // ---- PV1 -> Encounter ---------------------------------------------------------------------------------

  // Returns null when the message has no PV1 or no visit number (PV1-19): without a visit number there is no
  // stable Encounter id, so no Encounter is built.
  function mapEncounter(msg, pv1, patient, authority, isDischarge, defaultOffset) {
    var visit = pv1 ? field(msg, pv1, 19) : [];
    if (!comp(visit, 1)) {
      return null;
    }
    var cls = value(msg, pv1, 2);
    var classCoding = ENCOUNTER_CLASS[cls] ? { system: ACT_CODE, code: ENCOUNTER_CLASS[cls] }
      : ENCOUNTER_CLASS_V2[cls] ? { system: V2_0004, code: cls } : null;
    if (!classCoding) {
      throw new Error('PV1-2 (patient class) is empty or not in table 0004: "' + cls + '"; it fills Encounter.class, which is required');
    }
    var start = dtm(value(msg, pv1, 44), defaultOffset, 'PV1-44');
    var end = dtm(value(msg, pv1, 45), defaultOffset, 'PV1-45');
    var encounter = {
      resourceType: 'Encounter',
      id: resourceId([authority, comp(visit, 1)], 'encounter id'),
      identifier: [identifier(visit, comp(visit, 4) || authority, 'visit-number')],
      // choice: a discharge (A03, or PV1-45 present) finishes the Encounter, everything else is in progress
      status: isDischarge || end ? 'finished' : cls === 'P' ? 'planned' : 'in-progress',
      // quoted: a reserved word as a property name is not safe in every Rhino mode
      'class': classCoding,
      subject: reference('Patient', patient.id)
    };
    if (start || end) {
      encounter.period = {};
      if (start) {
        encounter.period.start = start;
      }
      if (end) {
        encounter.period.end = end;
      }
    }
    return encounter;
  }

  // ---- OBR + OBX -> Observation -------------------------------------------------------------------------

  function mapQuantity(msg, obx, text) {
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) {
      throw new Error('OBX-5 is not a number: ' + text);
    }
    var quantity = { value: Number(text) };
    var unit = field(msg, obx, 6);
    // IG datatype-cwe-to-quantity: CWE.1 code, CWE.2 unit text, CWE.3 system
    if (comp(unit, 1) || comp(unit, 2)) {
      quantity.unit = comp(unit, 2) || comp(unit, 1);
    }
    // Quantity.code needs Quantity.system (qty-3), so a unit without a declared system stays text only
    if (comp(unit, 1) && CODE_SYSTEMS[comp(unit, 3)]) {
      quantity.code = comp(unit, 1);
      quantity.system = CODE_SYSTEMS[comp(unit, 3)];
    }
    return quantity;
  }

  function mapValue(msg, obx, observation, localSystem) {
    var type = value(msg, obx, 2);
    var raw = field(msg, obx, 5);
    var text = comp(raw, 1);
    if (!text) {
      return;
    }
    if (type === 'NM') {
      observation.valueQuantity = mapQuantity(msg, obx, text);
    } else if (type === 'ST' || type === 'TX') {
      observation.valueString = text;
    } else if (type === 'CWE' || type === 'CE' || type === 'CNE') {
      observation.valueCodeableConcept = codeableConcept(raw, localSystem);
    } else {
      throw new Error('Unsupported OBX-2 value type "' + type + '"; supported: NM, ST, TX, CWE, CE, CNE');
    }
  }

  function mapObservation(msg, obx, obr, ctx, defaultOffset) {
    var setId = value(msg, obx, 1);
    var sub = value(msg, obx, 4);
    var order = obr ? (comp(field(msg, obr, 3), 1) || comp(field(msg, obr, 2), 1)) : '';
    // choice: observation id = sender + order number + OBX set id (+ sub id). A re-sent or corrected result
    // gets the same id, so PUT replaces it. Without an order number the message control id stands in.
    var key = [ctx.authority, order || ctx.controlId, setId || '1'];
    if (sub) {
      key.push(sub);
    }
    var localSystem = SID_BASE + ctx.authority + ':lab-codes';
    var code = codeableConcept(field(msg, obx, 3), localSystem);
    if (!code) {
      throw new Error('OBX-3 (observation identifier) is empty');
    }
    var observation = {
      resourceType: 'Observation',
      id: resourceId(key, 'observation id'),
      status: OBS_STATUS[value(msg, obx, 11)] || 'unknown',
      // choice: the IG leaves Observation.category to the realm; these messages are lab results
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category',
        code: 'laboratory' }] }],
      code: code,
      subject: reference('Patient', ctx.patient.id)
    };
    if (ctx.encounter) {
      observation.encounter = reference('Encounter', ctx.encounter.id);
    }
    // OBX-14; choice: the order's observation time (OBR-7) when OBX-14 is empty
    var effective = dtm(value(msg, obx, 14) || (obr ? value(msg, obr, 7) : ''), defaultOffset,
      'OBX-14 or OBR-7');
    if (effective) {
      observation.effectiveDateTime = effective;
    }
    mapValue(msg, obx, observation, localSystem);
    var interpretation = value(msg, obx, 8);
    if (interpretation && !NO_INTERPRETATION[interpretation]) {
      observation.interpretation = [{ coding: [{ system: INTERPRETATION, code: interpretation }] }];
    }
    var range = value(msg, obx, 7);
    if (range) {
      observation.referenceRange = [{ text: range }];
    }
    return observation;
  }

  function mapResults(msg, ctx, defaultOffset) {
    var entries = [];
    var obr = null;
    for (var i = 0; i < msg.segments.length; i++) {
      var seg = msg.segments[i];
      if (seg.name === 'OBR') {
        obr = seg;
      } else if (seg.name === 'OBX') {
        entries.push(putEntry(mapObservation(msg, seg, obr, ctx, defaultOffset)));
      }
    }
    if (entries.length === 0) {
      throw new Error('The ORU^R01 message has no OBX segment');
    }
    return entries;
  }

  // ---- message -> transaction Bundle --------------------------------------------------------------------

  var SUPPORTED = { 'ADT^A01': 1, 'ADT^A03': 1, 'ORU^R01': 1 };

  // opts.defaultOffset: UTC offset for times without one, '+01:00' or 'Z' (default).
  // Throws an Error that says what is wrong with the message; nothing is returned for a message it cannot map.
  function mapMessage(raw, opts) {
    var defaultOffset = opts && opts.defaultOffset;
    var msg = parse(raw);
    var msh = msg.segments[0];
    var type = comp(field(msg, msh, 9), 1) + '^' + comp(field(msg, msh, 9), 2);
    if (!SUPPORTED[type]) {
      throw new Error('Unsupported message type ' + type + '; supported: ADT^A01, ADT^A03, ORU^R01');
    }
    var facility = value(msg, msh, 4);
    if (!facility) {
      throw new Error('MSH-4 (sending facility) is empty');
    }
    var pid = find(msg, 'PID');
    if (!pid) {
      throw new Error('The message has no PID segment');
    }
    var mapped = mapPatient(msg, pid, facility, defaultOffset);
    var entries = [putEntry(mapped.resource)];
    var encounter = mapEncounter(msg, find(msg, 'PV1'), mapped.resource, mapped.authority,
      type === 'ADT^A03', defaultOffset);
    if (encounter) {
      entries.push(putEntry(encounter));
    }
    if (type === 'ORU^R01') {
      var ctx = { patient: mapped.resource, encounter: encounter, authority: mapped.authority,
        controlId: value(msg, msh, 10) };
      entries = entries.concat(mapResults(msg, ctx, defaultOffset));
    }
    return { resourceType: 'Bundle', type: 'transaction', entry: entries };
  }

  return { mapMessage: mapMessage, dtm: dtm };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = V2ToFhir;
}
