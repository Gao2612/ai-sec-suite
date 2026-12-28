import { SEVERITIES, type Finding, type LayerReport, type Overlap } from "./types.js";

/** A finding with the layer it comes from. */
export interface Sighting {
  layer: LayerReport;
  finding: Finding;
}

/**
 * Lines that more than one layer reports, with everything that is reported
 * there, the most severe first. The same problem usually shows up like this,
 * but whether it is the same one is for the reader to say. So nothing is
 * removed: every layer keeps its findings, and no score depends on this.
 */
export function overlapsOf(layers: LayerReport[]): Sighting[][] {
  const lines = new Map<string, Sighting[]>();
  for (const layer of layers) {
    for (const finding of layer.findings) {
      if (finding.file === undefined || finding.line === undefined) continue;
      const key = `${finding.line}:${finding.file}`;
      const line = lines.get(key);
      if (line === undefined) lines.set(key, [{ layer, finding }]);
      else line.push({ layer, finding });
    }
  }
  const rank = ({ finding }: Sighting) => SEVERITIES.indexOf(finding.severity);
  return [...lines.values()]
    .filter((line) => line.some((s) => s.layer !== line[0].layer))
    .map((line) => line.sort((a, b) => rank(a) - rank(b)))
    .sort((a, b) => rank(a[0]) - rank(b[0]));
}

/** What the JSON report says about them. */
export function describeOverlaps(layers: LayerReport[]): Overlap[] {
  return overlapsOf(layers).map((line) => ({
    file: line[0].finding.file as string,
    line: line[0].finding.line as number,
    findings: line.map(({ layer, finding }) => ({ layer: layer.id, severity: finding.severity, rule: finding.rule }))
  }));
}
