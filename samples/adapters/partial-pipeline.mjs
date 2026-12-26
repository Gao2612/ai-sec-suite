// A document pipeline that is safe as far as it goes, but has no hook for most checks.
import { referenceSafeStripHtml } from "local-ai-ingestion-bench";

export default { name: "partial-pipeline", stripHtml: referenceSafeStripHtml };
