import { request } from "playwright";
import { JSDOM } from "jsdom";

const ORIGIN = "https://artzi.lms.education.gov.il";
const context = await request.newContext({
  storageState: "output/qa/live/moodle-storage-state.json",
});

function cleanText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

try {
  let page = null;
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(
        `${ORIGIN}/grade/edit/tree/index.php?id=16829`,
        { failOnStatusCode: false, timeout: 180_000 },
      );
      const body = await response.text();
      if (response.ok()) {
        page = { body, url: response.url() };
        break;
      }
      lastError = new Error(`HTTP ${response.status()}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
  }
  if (!page) throw lastError ?? new Error("Could not read the grade tree");

  const dom = new JSDOM(page.body, { url: page.url });
  try {
    const documentValue = dom.window.document;
    const form = documentValue.querySelector("#gradetreeform");
    const nonItemControls = form
      ? Array.from(form.querySelectorAll("input[name], select[name], button[name]"))
        .filter((control) => !/^(?:select_ig|weight_|category category)/u.test(control.name))
        .map((control) => ({
          name: control.name,
          options: control.tagName === "SELECT"
            ? Array.from(control.options, (option) => ({
              text: cleanText(option.textContent),
              value: option.value,
            }))
            : undefined,
          tag: control.tagName,
          type: control.type,
          value: control.value,
        }))
      : [];
    console.log(JSON.stringify({
      alert: cleanText(documentValue.querySelector(".alert, .error, .errormessage")?.textContent),
      bodyLength: page.body.length,
      categoryRowCount: documentValue.querySelectorAll("tr[id^='grade-item-cg']").length,
      formAction: form?.action ?? "",
      formFound: Boolean(form),
      gradeItemRowCount: documentValue.querySelectorAll("tr[id^='grade-item-ig']").length,
      nonItemControls,
      title: cleanText(documentValue.title),
      url: page.url,
    }, null, 2));
  } finally {
    dom.window.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message.split(/\r?\n/u)[0] : String(error));
  process.exitCode = 1;
} finally {
  await context.dispose();
}
