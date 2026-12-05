import { make, button } from "./ui.js";
import { words } from "./model.js";
// Browser assets from the pinned pdfjs-dist dependency, under vendor/LICENSE.
import { getDocument, GlobalWorkerOptions } from "./vendor/pdf.min.mjs";

GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;

export async function viewPdf(response, stage, tools, closed) {
  const data = await response.arrayBuffer();
  if (closed()) return;
  const loading = getDocument({data, isEvalSupported:false, useWasm:false, maxImageSize:16_000_000, enableXfa:false});
  const dispose = () => { void loading.destroy().catch(() => {}); };
  let pdf;
  try { pdf = await loading.promise; }
  catch (error) { dispose(); throw error; }
  if (closed()) { dispose(); return; }
  let pageNumber = 1, drawing = false;
  const count = make("span");
  const previous = button("‹", "link", () => void paint(pageNumber - 1));
  const next = button("›", "link", () => void paint(pageNumber + 1));
  previous.setAttribute("aria-label", words().back);
  next.setAttribute("aria-label", words().go);
  tools.append(previous,count,next);
  async function paint(number) {
    if (drawing || number < 1 || number > pdf.numPages) return;
    drawing = previous.disabled = next.disabled = true;
    try {
      const page = await pdf.getPage(number);
      if (closed()) return;
      const size = page.getViewport({scale:1});
      const width = Math.max(240, stage.clientWidth), density = Math.min(devicePixelRatio, 2);
      const viewport = page.getViewport({scale: Math.min(width * density / size.width, 2400 / size.height)});
      const canvas = make("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({canvas,viewport}).promise;
      page.cleanup();
      if (closed()) return;
      pageNumber = number;
      count.textContent = number + " / " + pdf.numPages;
      stage.replaceChildren(canvas);
      stage.scrollTop = 0;
    } catch {
      if (!closed()) stage.replaceChildren(make("p",words().fileInChat));
    } finally {
      drawing = false;
      previous.disabled = pageNumber === 1;
      next.disabled = pageNumber === pdf.numPages;
    }
  }
  void paint(pageNumber);
  return dispose;
}
