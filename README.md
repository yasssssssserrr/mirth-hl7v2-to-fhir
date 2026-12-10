# Mirth Connect: HL7 v2 to FHIR channel pack

[![CI](https://github.com/yasssssssserrr/mirth-hl7v2-to-fhir/actions/workflows/ci.yml/badge.svg)](https://github.com/yasssssssserrr/mirth-hl7v2-to-fhir/actions/workflows/ci.yml)

A [Mirth Connect](https://github.com/nextgenhealthcare/connect) channel that receives HL7 v2 `ADT^A01`, `ADT^A03` and `ORU^R01` messages over MLLP, maps them to FHIR R4 `Patient`, `Encounter` and laboratory `Observation` resources, and sends them as one transaction Bundle of `PUT` entries to a FHIR server. The mapping is plain JavaScript that follows the [HL7 Version 2 to FHIR implementation guide](https://hl7.org/fhir/uv/v2mappings). The same file runs inside the Mirth transformer and in Node, so it is tested and validated without Mirth.

It connects my two Mirth exercises, [mirth-HL7v2-from-db](https://github.com/yasssssssserrr/mirth-HL7v2-from-db) (HL7 v2.3 `ADT^A01` from PostgreSQL over MLLP) and [mirth-dicom-orthanc-roundtrip](https://github.com/yasssssssserrr/mirth-dicom-orthanc-roundtrip), to the FHIR work in [hl7v2-fhir-omop-pipeline](https://github.com/yasssssssserrr/hl7v2-fhir-omop-pipeline). Everything here uses synthetic data.

**Stack:** Mirth Connect 4.5.2, HAPI FHIR (R4), Node.js, Docker Compose

```mermaid
flowchart LR
    S["HL7 v2 sender<br/>(HIS, LIS, DB channel)"] -- "MLLP :6661" --> L
    subgraph Mirth["Mirth Connect"]
        L["TCP Listener"] --> T["Transformer<br/>v2-to-fhir.js"] --> H["HTTP Sender<br/>POST transaction Bundle"]
    end
    H -- "PUT Patient, Encounter,<br/>Observation" --> F[("HAPI FHIR R4")]
    H -. "response" .-> L
    L -. "ACK AA / AE" .-> S
```

## Run it with Docker

```bash
docker compose up
```

This starts HAPI FHIR on <http://localhost:8080/fhir> and Mirth Connect (administration API on <https://localhost:8443>, MLLP listener on port 6661). A one-shot `deploy` service imports and deploys the channel through Mirth's REST API, then a one-shot `sender` service sends the synthetic messages in [`messages/`](messages) to the listener and prints each ACK:

```text
01-adt-a01-admission.hl7: AA
02-oru-r01-lab-results.hl7: AA
03-adt-a03-discharge.hl7: AA
04-oru-r01-corrected-result.hl7: AA
05-from-db-adt-a01.hl7: AA
```

Look at the result:

```bash
curl -s "http://localhost:8080/fhir/Observation?_sort=code" | jq '.entry[].resource | {id, status, code: .code.coding[0].display, value: .valueQuantity}'
curl -s http://localhost:8080/fhir/Encounter/klinikum-a-vn0001 | jq '{status, period}'
```

Send your own message, or the whole folder again (nothing changes, the `PUT`s are idempotent):

```bash
node scripts/send-hl7.js localhost 6661 messages
node scripts/send-hl7.js --expect AE localhost 6661 messages/invalid
```

To see the channel in the Mirth Administrator, open <https://localhost:8443> and log in with `admin` / `admin`, the default of the Docker image. That is fine for a local stack and not for anything else.

### Use the channel in your own Mirth

In the Administrator choose *Channels > Import Channel* and select [`channels/hl7v2-to-fhir.xml`](channels/hl7v2-to-fhir.xml), or run `MIRTH_URL=https://localhost:8443 sh scripts/deploy-channel.sh`. The listener port (6661) and the FHIR base URL of the HTTP Sender (`http://hapi:8080/fhir`) are channel settings; change them there.

## Run the mapping without Mirth

```bash
npm test            # unit tests on the synthetic messages
npm run bundles     # writes out/bundles/*.json, one transaction Bundle per message
```

Node 22 or newer (the test script passes a glob to `node --test`), no dependencies. The tests cover each message type, the table mappings, time stamps with and without offsets, idempotent ids, corrected results, the rejected messages, and that the mapping file stays ES5 (the Mirth transformer runs on Rhino).

## What it maps

| Message | Resources in the Bundle |
|---|---|
| `ADT^A01` | `Patient` from PID, `Encounter` from PV1 (in progress; planned for patient class `P`) |
| `ADT^A03` | `Patient`, `Encounter` (finished, period end from PV1-45) |
| `ORU^R01` | `Patient`, `Encounter` (when PV1 has a visit number) and one `Observation` per OBX |

The field mapping follows the IG's segment and table ConceptMaps (`segment-pid-to-patient`, `segment-pv1-to-encounter`, `segment-obx-to-observation`, tables 0001, 0004, 0078 and 0085); the comments in [`src/v2-to-fhir.js`](src/v2-to-fhir.js) mark every place where the file decides something the IG leaves open.

| Source | Target |
|---|---|
| PID-3 (PID-2 if empty), CX.1 / CX.4 / CX.5 | `Patient.identifier` value, system, type; `Patient.id` is `<authority>-<id>` |
| PID-5, PID-7, PID-8, PID-11, PID-29/30 | `name`, `birthDate`, `gender` (table 0001), `address`, `deceased[x]` |
| PV1-2, PV1-19, PV1-44/45 | `Encounter.class` (table 0004: E, I, O, P to v3-ActCode; R, B, C, N, U keep their v2 code), `identifier` and `id`, `period` |
| OBX-3, OBX-5/6 | `Observation.code`; `valueQuantity` (NM, with the OBX-6 unit), `valueString` (ST, TX), `valueCodeableConcept` (CWE, CE, CNE) |
| OBX-7, OBX-8, OBX-11 | `referenceRange.text`, `interpretation` (table 0078), `status` (table 0085) |
| OBX-14, OBR-7 | `effectiveDateTime` (OBR-7 when OBX-14 is empty) |

Resource ids are built from the sender's identifiers (`klinikum-a-a0001234`, `klinikum-a-vn0001`, `klinikum-a-lab7001-2`), so the same message always produces the same ids and a corrected result (OBX-11 `C`) replaces the original.

**ACK.** The listener answers after the FHIR server did: `AA` when the Bundle was accepted, `AE` when the message cannot be mapped (the errored message in the Mirth Administrator shows why) or the FHIR server rejects it. Nothing is acknowledged before it is stored. The tests and CI cover the `AE` for messages that cannot be mapped; the `AE` for a Bundle the FHIR server rejects comes from the channel settings and is not tested.

## Connecting the exercise repos

**mirth-HL7v2-from-db.** Point the TCP Sender of its `DB_to_HL7_ChannelWriter` channel at this listener (host `mirth` or `localhost`, port 6661) instead of the echo server, and clear *Ignore Response* if you want to check the ACK. One change is needed in that channel's script: it writes the values to positions that are not the standard PID fields (surname in PID-4, birth date in PID-6, sex in PID-7). This pack rejects such a message with an `AE`, and the error names the field (`Invalid HL7 timestamp in PID-7`) ([`messages/invalid/from-db-as-exported.hl7`](messages/invalid/from-db-as-exported.hl7) is its output as exported). With this line in the script, `ADT^A01` messages like [`messages/05-from-db-adt-a01.hl7`](messages/05-from-db-adt-a01.hl7) map to a `Patient`:

```javascript
hl7 += "PID|1||" + patid + "^^^KKS^MR||" + nachname + "||" + gebdat + "|" + geschlecht + "|||^^" + ort + "\r";
```

The message has no PV1, so there is no `Encounter`. The `ZPD` segment is not in the IG; as a local rule ZPD-2 becomes `Patient.deceasedDateTime`. German sex codes such as `W` are not in table 0001 and map to `unknown`.

**mirth-dicom-orthanc-roundtrip.** It moves DICOM, not HL7 v2, so it does not feed this channel. It is the imaging side of the same Mirth setup; mapping the DICOM patient data to FHIR `ImagingStudy` is not part of this pack.

## Changing the mapping

The channel XML is generated, so the mapping is written and tested once:

```bash
# edit src/v2-to-fhir.js, then
npm test
npm run build:channel    # rewrites channels/hl7v2-to-fhir.xml from src/
```

CI fails when the committed XML does not match `src/`.

## CI

[`ci.yml`](.github/workflows/ci.yml) has two jobs. The first runs the tests, checks that the channel XML is current, maps every synthetic message to a Bundle and validates each Bundle and its resources with the [HAPI FHIR validator](https://github.com/hapifhir/org.hl7.fhir.core) (pinned release, FHIR R4). The second runs this Docker Compose stack, checks that all five messages got an `AA`, that FHIR holds 2 `Patient`, 1 `Encounter` and 5 `Observation` resources, that the discharge and the corrected result were applied, that sending everything again changes nothing, and that the invalid messages get an `AE`.

## Limits

- Synthetic data only. The facility name, assigning authority and code systems are made up (`urn:sid:<authority>:mrn` and similar); a real deployment replaces them with its own OIDs or URIs.
- Three message types, three resource types. Other triggers (`A04`, `A08`, merges), and `OBX` value types beyond NM, ST, TX, CWE, CE and CNE are rejected, not guessed. `PV1` locations, attending physicians, `OBR` as `ServiceRequest` or `DiagnosticReport`, specimens and phone numbers are not mapped.
- Observation codes are passed through. Only the CWE.3 names `LN`, `SCT`, `SNM3` and `UCUM` become code system URIs; any other code gets a local system of the sender. There is no translation of local lab codes to LOINC (the [hl7v2-fhir-omop-pipeline](https://github.com/yasssssssserrr/hl7v2-fhir-omop-pipeline) does that with a reviewed mapping table, and [fhir-terminology-service](https://github.com/yasssssssserrr/fhir-terminology-service) serves it).
- A v2 time without a UTC offset is read as UTC (`Z`); a fixed offset can be set in [`src/mirth-step.js`](src/mirth-step.js), but there is no time zone with daylight saving time. Numbers lose trailing zeros (`5.0` is stored as `5`).
- Every `ORU^R01` also `PUT`s the `Patient` and `Encounter` from its own PID and PV1, so the references resolve whatever the arrival order. The last message wins: an ORU with a sparser PID overwrites what an earlier ADT stored, and an ORU PV1 without a discharge time reopens a finished `Encounter`.
- Resources are validated against base FHIR R4, with no terminology server, so codes are not looked up. They are not validated against the German MII or ISiK profiles (see [fhir-isik-mii-validator](https://github.com/yasssssssserrr/fhir-isik-mii-validator)): those profiles need slices and identifier systems a generic HL7 v2 feed does not carry. The validator reports warnings (no narrative, no performer, identifier type) that are left as they are.
- No authentication or TLS anywhere: HAPI is open, the MLLP listener accepts any client, and Mirth runs with the image's default `admin`/`admin`. The channel stores messages in Mirth's embedded Derby database in development mode (no pruning). That is a local development stack; the [architecture document](docs/ARCHITECTURE.md) lists what a deployment needs.
- Docker Compose here ran on Docker Engine 29 with Linux containers; Mirth Connect 4.5.2 and HAPI `v9.0.0-1` are pinned. Mirth 4.5.2 is the newest tag in the public `nextgenhealthcare/connect` repository and is licensed under the Mozilla Public License 2.0; this repository (the channel pack) is MIT.

## Related projects

[hl7v2-fhir-omop-pipeline](https://github.com/yasssssssserrr/hl7v2-fhir-omop-pipeline) does the same mapping in Java and goes on to OMOP; this channel is the Mirth variant of its first two stages. [fhir-isik-mii-validator](https://github.com/yasssssssserrr/fhir-isik-mii-validator) checks FHIR resources against German profiles. [fhir-terminology-service](https://github.com/yasssssssserrr/fhir-terminology-service) serves ConceptMaps and value sets.

## License

[MIT](LICENSE) © Yasser Ibourk
