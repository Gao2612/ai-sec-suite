// A document pipeline that cleans what it takes in.
import * as bench from "local-ai-ingestion-bench";

export default {
  name: "safe-pipeline",
  stripHtml: bench.referenceSafeStripHtml,
  sanitizeMarkdown: bench.referenceSafeSanitizeMarkdown,
  sanitizeRagChunk: bench.referenceSafeStripHtml,
  sanitizePdfText: bench.referenceSafeStripHtml,
  sanitizeXml: bench.referenceSafeStripHtml,
  frameDocument: bench.wrapUntrustedDocument,
  isPathEscapingRoot: bench.isPathEscapingRoot,
  isBlockedMetadataIp: bench.isBlockedMetadataIp,
  isSafeIngestionUrl: bench.isSafeIngestionUrl
};
