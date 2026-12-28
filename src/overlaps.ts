import { SEVERITIES, type Finding, type LayerReport, type Overlap, type Place } from "./types.js";

/** Every place that a finding is about. */
export function placesOf({ file, line, alsoAt = [] }: Finding): Place[] {
  return [...(file === undefined || line === undefined ? [] : [{ file, line }]), ...alsoAt];
}

/** A finding with the layer it comes from. */
export interface Sighting {
  layer: LayerReport;
  finding: Finding;
}

/** A line, and what is reported there. */
export interface Shared {
  place: Place;
  sightings: Sighting[];
}

/**
 * Lines that more than one layer reports, with everything that is reported
 * there, the most severe first. The same problem usually shows up like this,
 * but whether it is the same one is for the reader to say. So nothing is
 * removed: every layer keeps its findings, and no score depends on this.
 */
export function overlapsOf(layers: LayerReport[]): Shared[] {
  const lines = new Map<string, Shared>();
  for (const layer of layers) {
    for (const finding of layer.findings) {
      for (const place of placesOf(finding)) {
        const key = `${place.line}:${place.file}`;
        const shared = lines.get(key) ?? { place, sightings: [] };
        // A place that is listed twice still is one.
        if (shared.sightings.at(-1)?.finding !== finding) shared.sightings.push({ layer, finding });
        lines.set(key, shared);
      }
    }
  }
  const rank = ({ finding }: Sighting) => SEVERITIES.indexOf(finding.severity);
  return [...lines.values()]
    .filter(({ sightings }) => sightings.some((s) => s.layer !== sightings[0].layer))
    .map(({ place, sightings }) => ({ place, sightings: sightings.sort((a, b) => rank(a) - rank(b)) }))
    .sort((a, b) => rank(a.sightings[0]) - rank(b.sightings[0]));
}

/** What the JSON report says about them. */
export function describeOverlaps(layers: LayerReport[]): Overlap[] {
  return overlapsOf(layers).map(({ place, sightings }) => ({
    file: place.file,
    line: place.line,
    findings: sightings.map(({ layer, finding }) => ({ layer: layer.id, severity: finding.severity, rule: finding.rule }))
  }));
}
