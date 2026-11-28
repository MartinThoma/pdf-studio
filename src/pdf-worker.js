// Module worker that holds the parsed uploads (pdf-lib) and builds the result, so that parsing
// and saving large files never blocks the page. Protocol: see worker-client.js.

import { assemble, loadSource, markSource } from "./assemble.js";
import { inspectObject, pageObjects } from "./content.js";
import { imageCodec } from "./image-codec.js";

const sources = new Map();
const destinations = new Map(); // sourceId → where the links went before they were cut (destinations.js)

/**
 * For the developer options: where a link annotation goes. sanitize() cut a link to a page when
 * the file was opened; a link to a named destination keeps its name, but the download has no
 * names, so it goes nowhere there either.
 */
function describeLinkTarget(sourceId, index, id) {
  const link = id[0] === "a" ? destinations.get(sourceId)?.links[index]?.find((found) => found.annot === Number(id.slice(1))) : null;
  if (!link || link.kind !== "goto") return "";
  const target = link.page === null ? "a page that can't be found" : `page ${link.page + 1} of the file${link.view ? `, view ${link.view}` : ""}`;
  if (link.name !== undefined) {
    return `\n\n% The named destination ${JSON.stringify(link.name)} goes to ${target}.\n% The download doesn't keep named destinations: there this link goes nowhere.`;
  }
  return `\n\n% Cut when the file was opened (links between pages are not kept in the download):\n${link.source}\n% Goes to ${target}.`;
}

self.addEventListener("message", async ({ data }) => {
  const { callId, type } = data;
  try {
    let result = {};
    const transfer = [];
    if (type === "add") {
      const { doc, pages, metadata, destinations: found } = await loadSource(data.bytes, { password: data.password });
      sources.set(data.sourceId, doc);
      destinations.set(data.sourceId, found);
      result = { pages, metadata };
    } else if (type === "export") {
      const warnings = [];
      const bytes = await assemble(sources, data.pages, {
        password: data.password,
        privateMarks: data.privateMarks,
        metadata: data.metadata,
        codec: imageCodec,
        warnings,
      });
      result = { bytes, warnings };
      transfer.push(bytes.buffer);
    } else if (type === "objects") {
      result = { objects: pageObjects(sources.get(data.sourceId).getPage(data.index)) };
    } else if (type === "inspect") {
      // For the developer options: the PDF source of an object or of a mark.
      const page = sources.get(data.sourceId).getPage(data.index);
      result = {
        source: data.mark
          ? await markSource(data.mark, data.placeholder, page)
          : inspectObject(page, data.id) + describeLinkTarget(data.sourceId, data.index, data.id),
      };
    } else if (type === "destinations") {
      result = destinations.get(data.sourceId) ?? { named: [], links: [] };
    } else if (type === "preview") {
      // One page with objects deleted, for the editor to draw.
      const bytes = await assemble(sources, [{ sourceId: data.sourceId, index: data.index, rotation: 0, removed: data.removed, edits: data.edits }]);
      result = { bytes };
      transfer.push(bytes.buffer);
    } else if (type === "reset") {
      sources.clear();
      destinations.clear();
    } else {
      throw new Error(`Unknown message type ${type}.`);
    }
    self.postMessage({ callId, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({ callId, ok: false, error: { message: error.message, code: error.code, wrong: error.wrong } });
  }
});
