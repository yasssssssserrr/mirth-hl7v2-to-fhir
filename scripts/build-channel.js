'use strict';
// Builds channels/hl7v2-to-fhir.xml, the Mirth Connect 4.5 channel export, from src/v2-to-fhir.js and
// src/mirth-step.js, so the mapping is written and tested once. The XML is committed; CI runs
// `node scripts/build-channel.js --check` and fails when it is out of date.
// Usage: node scripts/build-channel.js [--check]
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const target = path.join(root, 'channels', 'hl7v2-to-fhir.xml');
const VERSION = '4.5.0';
const CHANNEL_ID = '6f1c6a4e-3b0d-4d57-9a53-5d1e0c7a21b4';
const FHIR_BASE = 'http://hapi:8080/fhir';
const MLLP_PORT = 6661;

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const read = (name) => fs.readFileSync(path.join(root, 'src', name), 'utf8').replace(/\r\n/g, '\n');

const script = read('v2-to-fhir.js') + '\n' + read('mirth-step.js');

const resources = `<resourceIds class="linked-hash-map">
          <entry>
            <string>Default Resource</string>
            <string>[Default Resource]</string>
          </entry>
        </resourceIds>`;

// The HL7 v2 data type is kept at its defaults: the listener needs it to generate the ACK. The mapping
// itself parses the raw message and does not use the XML form Mirth builds from it.
const hl7Properties = (tag, indent) => `<${tag} class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2DataTypeProperties" version="${VERSION}">
  <serializationProperties class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2SerializationProperties" version="${VERSION}">
    <handleRepetitions>true</handleRepetitions>
    <handleSubcomponents>true</handleSubcomponents>
    <useStrictParser>false</useStrictParser>
    <useStrictValidation>false</useStrictValidation>
    <stripNamespaces>false</stripNamespaces>
    <segmentDelimiter>\\r</segmentDelimiter>
    <convertLineBreaks>true</convertLineBreaks>
  </serializationProperties>
  <deserializationProperties class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2DeserializationProperties" version="${VERSION}">
    <useStrictParser>false</useStrictParser>
    <useStrictValidation>false</useStrictValidation>
    <segmentDelimiter>\\r</segmentDelimiter>
  </deserializationProperties>
  <batchProperties class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2BatchProperties" version="${VERSION}">
    <splitType>MSH_Segment</splitType>
    <batchScript></batchScript>
  </batchProperties>
  <responseGenerationProperties class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2ResponseGenerationProperties" version="${VERSION}">
    <segmentDelimiter>\\r</segmentDelimiter>
    <successfulACKCode>AA</successfulACKCode>
    <successfulACKMessage></successfulACKMessage>
    <errorACKCode>AE</errorACKCode>
    <errorACKMessage>The message could not be mapped to FHIR or the FHIR server rejected it.</errorACKMessage>
    <rejectedACKCode>AR</rejectedACKCode>
    <rejectedACKMessage>Message Rejected.</rejectedACKMessage>
    <msh15ACKAccept>false</msh15ACKAccept>
    <dateFormat>yyyyMMddHHmmss.SSS</dateFormat>
  </responseGenerationProperties>
  <responseValidationProperties class="com.mirth.connect.plugins.datatypes.hl7v2.HL7v2ResponseValidationProperties" version="${VERSION}">
    <successfulACKCode>AA,CA</successfulACKCode>
    <errorACKCode>AE,CE</errorACKCode>
    <rejectedACKCode>AR,CR</rejectedACKCode>
    <validateMessageControlId>true</validateMessageControlId>
    <originalMessageControlId>Destination_Encoded</originalMessageControlId>
    <originalIdMapVariable></originalIdMapVariable>
  </responseValidationProperties>
</${tag}>`.split('\n').map((line, i) => (i === 0 ? line : indent + line)).join('\n');

const transformer = (elements) => `<transformer version="${VERSION}">
        <elements>${elements}</elements>
        <inboundTemplate encoding="base64"></inboundTemplate>
        <outboundTemplate encoding="base64"></outboundTemplate>
        <inboundDataType>HL7V2</inboundDataType>
        <outboundDataType>HL7V2</outboundDataType>
        ${hl7Properties('inboundProperties', '        ')}
        ${hl7Properties('outboundProperties', '        ')}
      </transformer>`;

const mappingStep = `
          <com.mirth.connect.plugins.javascriptstep.JavaScriptStep version="${VERSION}">
            <name>HL7 v2 to FHIR transaction Bundle</name>
            <sequenceNumber>0</sequenceNumber>
            <enabled>true</enabled>
            <script>${escapeXml(script)}</script>
          </com.mirth.connect.plugins.javascriptstep.JavaScriptStep>
        `;

const connectorProperties = (extra) => `<sourceConnectorProperties version="${VERSION}">
          ${extra}
          <respondAfterProcessing>true</respondAfterProcessing>
          <processBatch>false</processBatch>
          <firstResponse>false</firstResponse>
          <processingThreads>1</processingThreads>
          ${resources}
          <queueBufferSize>1000</queueBufferSize>
        </sourceConnectorProperties>`;

const xml = `<channel version="${VERSION}">
  <id>${CHANNEL_ID}</id>
  <nextMetaDataId>2</nextMetaDataId>
  <name>HL7v2 to FHIR (MLLP to HAPI)</name>
  <description>Receives ADT^A01, ADT^A03 and ORU^R01 over MLLP, maps them to a FHIR R4 transaction Bundle (Patient, Encounter, Observation) and PUTs it to a FHIR server. The ACK is sent after the FHIR server answered: AA on success, AE when the message cannot be mapped or the server rejects it.</description>
  <revision>1</revision>
  <sourceConnector version="${VERSION}">
    <metaDataId>0</metaDataId>
    <name>sourceConnector</name>
    <properties class="com.mirth.connect.connectors.tcp.TcpReceiverProperties" version="${VERSION}">
      <pluginProperties/>
      <listenerConnectorProperties version="${VERSION}">
        <host>0.0.0.0</host>
        <port>${MLLP_PORT}</port>
      </listenerConnectorProperties>
      ${connectorProperties('<responseVariable>Auto-generate (Destinations completed)</responseVariable>')}
      <transmissionModeProperties class="com.mirth.connect.plugins.mllpmode.MLLPModeProperties">
        <pluginPointName>MLLP</pluginPointName>
        <startOfMessageBytes>0B</startOfMessageBytes>
        <endOfMessageBytes>1C0D</endOfMessageBytes>
        <useMLLPv2>false</useMLLPv2>
        <ackBytes>06</ackBytes>
        <nackBytes>15</nackBytes>
        <maxRetries>2</maxRetries>
      </transmissionModeProperties>
      <serverMode>true</serverMode>
      <remoteAddress></remoteAddress>
      <remotePort></remotePort>
      <overrideLocalBinding>false</overrideLocalBinding>
      <reconnectInterval>5000</reconnectInterval>
      <receiveTimeout>0</receiveTimeout>
      <bufferSize>65536</bufferSize>
      <maxConnections>10</maxConnections>
      <keepConnectionOpen>true</keepConnectionOpen>
      <dataTypeBinary>false</dataTypeBinary>
      <charsetEncoding>UTF-8</charsetEncoding>
      <respondOnNewConnection>0</respondOnNewConnection>
      <responseAddress></responseAddress>
      <responsePort></responsePort>
    </properties>
    ${transformer(mappingStep)}
    <filter version="${VERSION}">
      <elements/>
    </filter>
    <transportName>TCP Listener</transportName>
    <mode>SOURCE</mode>
    <enabled>true</enabled>
    <waitForPrevious>true</waitForPrevious>
  </sourceConnector>
  <destinationConnectors>
    <connector version="${VERSION}">
      <metaDataId>1</metaDataId>
      <name>HAPI FHIR transaction</name>
      <properties class="com.mirth.connect.connectors.http.HttpDispatcherProperties" version="${VERSION}">
        <pluginProperties/>
        <destinationConnectorProperties version="${VERSION}">
          <queueEnabled>false</queueEnabled>
          <sendFirst>false</sendFirst>
          <retryIntervalMillis>10000</retryIntervalMillis>
          <regenerateTemplate>false</regenerateTemplate>
          <retryCount>0</retryCount>
          <rotate>false</rotate>
          <includeFilterTransformer>false</includeFilterTransformer>
          <threadCount>1</threadCount>
          <threadAssignmentVariable></threadAssignmentVariable>
          <validateResponse>false</validateResponse>
          ${resources}
          <queueBufferSize>1000</queueBufferSize>
          <reattachAttachments>true</reattachAttachments>
        </destinationConnectorProperties>
        <host>${FHIR_BASE}</host>
        <useProxyServer>false</useProxyServer>
        <proxyAddress></proxyAddress>
        <proxyPort></proxyPort>
        <method>post</method>
        <headers class="linked-hash-map"/>
        <parameters class="linked-hash-map"/>
        <useHeadersVariable>false</useHeadersVariable>
        <headersVariable></headersVariable>
        <useParametersVariable>false</useParametersVariable>
        <parametersVariable></parametersVariable>
        <responseXmlBody>false</responseXmlBody>
        <responseParseMultipart>true</responseParseMultipart>
        <responseIncludeMetadata>false</responseIncludeMetadata>
        <responseBinaryMimeTypes>application/.*(?&lt;!json|xml)$|image/.*|video/.*|audio/.*</responseBinaryMimeTypes>
        <responseBinaryMimeTypesRegex>true</responseBinaryMimeTypesRegex>
        <multipart>false</multipart>
        <useAuthentication>false</useAuthentication>
        <authenticationType>Basic</authenticationType>
        <usePreemptiveAuthentication>false</usePreemptiveAuthentication>
        <username></username>
        <password></password>
        <content>\${fhirBundle}</content>
        <contentType>application/fhir+json</contentType>
        <dataTypeBinary>false</dataTypeBinary>
        <charset>UTF-8</charset>
        <socketTimeout>30000</socketTimeout>
      </properties>
      ${transformer('')}
      <responseTransformer version="${VERSION}">
        <elements/>
        <inboundDataType>HL7V2</inboundDataType>
        <outboundDataType>HL7V2</outboundDataType>
        ${hl7Properties('inboundProperties', '        ')}
        ${hl7Properties('outboundProperties', '        ')}
      </responseTransformer>
      <filter version="${VERSION}">
        <elements/>
      </filter>
      <transportName>HTTP Sender</transportName>
      <mode>DESTINATION</mode>
      <enabled>true</enabled>
      <waitForPrevious>true</waitForPrevious>
    </connector>
  </destinationConnectors>
  <preprocessingScript>// Modify the message variable below to pre process data
return message;</preprocessingScript>
  <postprocessingScript>// This script executes once after a message has been processed
// Responses returned from here will be stored as &quot;Postprocessor&quot; in the response map
return;</postprocessingScript>
  <deployScript>// This script executes once when the channel is deployed
// You only have access to the globalMap and globalChannelMap here to persist data
return;</deployScript>
  <undeployScript>// This script executes once when the channel is undeployed
// You only have access to the globalMap and globalChannelMap here to persist data
return;</undeployScript>
  <properties version="${VERSION}">
    <clearGlobalChannelMap>true</clearGlobalChannelMap>
    <messageStorageMode>DEVELOPMENT</messageStorageMode>
    <encryptData>false</encryptData>
    <encryptAttachments>false</encryptAttachments>
    <encryptCustomMetaData>false</encryptCustomMetaData>
    <removeContentOnCompletion>false</removeContentOnCompletion>
    <removeOnlyFilteredOnCompletion>false</removeOnlyFilteredOnCompletion>
    <removeAttachmentsOnCompletion>false</removeAttachmentsOnCompletion>
    <initialState>STARTED</initialState>
    <storeAttachments>true</storeAttachments>
    <metaDataColumns>
      <metaDataColumn>
        <name>SOURCE</name>
        <type>STRING</type>
        <mappingName>mirth_source</mappingName>
      </metaDataColumn>
      <metaDataColumn>
        <name>TYPE</name>
        <type>STRING</type>
        <mappingName>mirth_type</mappingName>
      </metaDataColumn>
    </metaDataColumns>
    <attachmentProperties version="${VERSION}">
      <type>None</type>
      <properties/>
    </attachmentProperties>
    ${resources}
  </properties>
</channel>
`;

if (process.argv.includes('--check')) {
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== xml) {
    console.error('channels/hl7v2-to-fhir.xml is out of date. Run: node scripts/build-channel.js');
    process.exit(1);
  }
  console.log('channels/hl7v2-to-fhir.xml is up to date');
} else {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, xml);
  console.log(`wrote ${path.relative(process.cwd(), target)}`);
}
