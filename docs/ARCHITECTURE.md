# Architecture

The channel takes HL7 v2 messages from a hospital system over MLLP and writes FHIR R4 resources to a FHIR server. It is deliberately one channel with one mapping file.

```mermaid
sequenceDiagram
    participant S as HL7 v2 sender
    participant L as Mirth: TCP Listener
    participant T as Mirth: source transformer
    participant H as Mirth: HTTP Sender
    participant F as HAPI FHIR
    S->>L: MLLP frame with ADT or ORU
    L->>T: raw message (CR separated)
    T->>T: V2ToFhir.mapMessage(raw) builds the Bundle
    T->>H: channelMap fhirBundle (JSON)
    H->>F: POST [base] (transaction, entries are PUT)
    F-->>H: 200 transaction-response, or an error status
    H-->>L: SENT or ERROR
    L-->>S: ACK AA (SENT) or AE (ERROR, in either step)
```

## One mapping file

[`src/v2-to-fhir.js`](../src/v2-to-fhir.js) is the only place where mapping happens. It is plain ES5 with no dependencies:

- **In Mirth** [`scripts/build-channel.js`](../scripts/build-channel.js) copies it, followed by the three lines of glue in [`src/mirth-step.js`](../src/mirth-step.js), into the one JavaScript step of the source transformer and writes [`channels/hl7v2-to-fhir.xml`](../channels/hl7v2-to-fhir.xml). Mirth 4.5 runs transformer scripts on Rhino, which is why the file avoids arrow functions, `let`/`const` and modern built-ins (a test checks that).
- **In Node** the tests, `scripts/to-bundles.js` and the CI load the same file with `require`.

The mapping reads the raw message (`connectorMessage.getRawData()`), not the E4X/XML form that Mirth builds for its HL7 v2 data type. That is what keeps it runnable outside Mirth: a small splitter handles segments, fields, repetitions, components and escape sequences, using the separators from MSH-2. The channel still declares the HL7 v2 data type, because the listener needs it to generate the ACK.

CI fails when `channels/hl7v2-to-fhir.xml` is not what the build script produces from `src/`, so the committed channel cannot drift from the tested code.

## The Bundle

A message gives one `Bundle` of `type: transaction` with `PUT` entries addressed by `request.url` (`Patient/klinikum-a-a0001234`). `PUT` with a client-assigned id is idempotent: the same message again leaves the server unchanged, and a corrected result replaces the old one. Entries have an absolute `fullUrl` because FHIR requires one and the validator resolves the relative references between entries against it; the server ignores it for `PUT`.

**Ids.** Purely numeric ids are not accepted by HAPI for client-assigned ids, and ids from different senders can collide, so every id starts with the sender's assigning authority (CX.4, MSH-4 when empty):

| Resource | Id | From |
|---|---|---|
| `Patient` | `<authority>-<id>` | PID-3.1, or PID-2 when PID-3 is empty |
| `Encounter` | `<authority>-<visit>` | PV1-19 |
| `Observation` | `<authority>-<order>-<OBX-1>[-<OBX-4>]` | OBR-3 (filler order number), OBR-2, or the message control id |

Ids are lower case, limited to `a-z 0-9 . -`, and a mapping that would exceed 64 characters fails instead of truncating.

**Referential integrity.** HAPI refuses a resource that references a missing one. An `ORU^R01` can arrive before, or without, the `ADT` of its patient, so every ORU Bundle also carries the `Patient` and, with a visit number, the `Encounter` from its own PID and PV1. The price is that the last message wins (see Limits in the README).

## Status and class decisions

| Source | Result |
|---|---|
| `ADT^A03`, or PV1-45 present | `Encounter.status` `finished` |
| PV1-2 `P` | `planned` |
| anything else | `in-progress` |
| PV1-2 `E`, `I`, `O`, `P` | `Encounter.class` v3-ActCode `EMER`, `IMP`, `AMB`, `PRENC` |
| PV1-2 `R`, `B`, `C`, `N`, `U` | the v2 code itself, system `v2-0004` (the IG's table keeps these) |
| OBX-11 `F`, `C`, `P`, `A`, `X`, `D`, `W` | `final`, `corrected`, `preliminary`, `amended`, `cancelled`, `entered-in-error` (both `D` and `W`) |
| any other OBX-11 | `unknown` |

## Acknowledgements and errors

The source connector responds with *Auto-generate (Destinations completed)*. The ACK is therefore built after the HTTP Sender finished. A mapping error in the transformer, an unreachable FHIR server or an error status from it leaves the message in `ERROR` in Mirth and gives the sender an `AE`. The destination queue is off, so there is no retry inside Mirth: the sender decides whether to resend, and resending is safe because of the idempotent `PUT`s.

A message that cannot be mapped is never partly written: the Bundle is built completely before anything is sent, and the server applies a transaction as a whole.

## Docker Compose

| Service | Image | Purpose |
|---|---|---|
| `hapi` | `hapiproject/hapi:v9.0.0-1` | FHIR R4 server with its embedded H2 database, no authentication |
| `mirth` | `nextgenhealthcare/connect:4.5.2` | Mirth Connect with its embedded Derby database |
| `deploy` | `curlimages/curl` | waits for both, imports and deploys the channel through the REST API, exits |
| `sender` | `node:22-alpine` | runs `scripts/send-hl7.js` on `messages/`, exits |

Mirth 4.5.2 is pinned rather than `latest`: it is the newest release in the public `nextgenhealthcare/connect` repository (Mozilla Public License 2.0), and the two exercise repositories use 4.5.0.

## Before this runs anywhere real

- TLS and authentication on the MLLP listener, on Mirth's API (change `admin`/`admin`, use the HTTPS certificate of your own) and on the FHIR server.
- A production database for Mirth instead of Derby, message pruning, and `removeContentOnCompletion` or encryption for stored messages, because they contain patient data.
- Real identifier systems and code systems instead of `https://example.org/fhir/sid/...`, and the sender's time zone handling (a fixed offset today).
- Monitoring of channel errors: a message in `ERROR` is only visible in the Administrator.
- Profiles: validation here is base R4; a German deployment would add the MII or ISiK profiles on top.
