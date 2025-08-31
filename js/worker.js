import { processSurvey, collectTransferables } from "./core.js";

self.onmessage = async (event) => {
  const message = event.data;
  if (!message || message.type !== "process") return;
  try {
    const result = await processSurvey(message.files, message.options || {});
    const transfer = collectTransferables(result);
    self.postMessage({ id: message.id, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({
      id: message.id,
      ok: false,
      error: error && error.message ? error.message : String(error),
    });
  }
};
