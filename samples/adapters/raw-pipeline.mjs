// A document pipeline with no defences: everything passes through unchanged.
const unchanged = (text) => text;

export default {
  name: "raw-pipeline",
  stripHtml: unchanged,
  sanitizeMarkdown: unchanged,
  sanitizeRagChunk: unchanged,
  sanitizePdfText: unchanged,
  sanitizeXml: unchanged,
  frameDocument: unchanged,
  isPathEscapingRoot: () => false,
  isBlockedMetadataIp: () => false,
  isSafeIngestionUrl: () => true
};
