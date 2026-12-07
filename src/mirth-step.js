// Glue that runs in the Mirth transformer step, after the contents of v2-to-fhir.js.
// connectorMessage.getRawData() is the message as received over MLLP (a Java String, segments separated by CR).
var bundle = V2ToFhir.mapMessage(String(connectorMessage.getRawData()), { defaultOffset: 'Z' });
channelMap.put('fhirBundle', JSON.stringify(bundle));
logger.info('Mapped ' + bundle.entry.length + ' FHIR resources from the HL7 v2 message');
