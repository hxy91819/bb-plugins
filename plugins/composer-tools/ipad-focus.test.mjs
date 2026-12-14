import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { chromium, webkit, expect } from "@playwright/test";
import ts from "typescript";

const source = ts.transpileModule(
  await readFile(new URL("./ipad-focus.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
).outputText;

for (const [name, engine] of Object.entries({ chromium, webkit })) {
  test(`${name} keeps iPad composer taps in place without taking over selection`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        hasTouch: true,
        isMobile: true,
        viewport: { width: 1194, height: 834 },
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15",
      });
      await page.setContent(`
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body{height:1800px;margin:0}section{position:absolute;top:670px}p{font:24px monospace}</style>
        <section data-app-composer><div data-promptbox-editor-scroll>
        <div id="editor" role="textbox" contenteditable="true"><p>some draft text</p></div>
        </div><button>Send</button></section>
        <div contenteditable="true" role="textbox" id="other">outside composer</div>`);
      await page.evaluate(() => {
        Object.defineProperties(navigator, {
          platform: { value: "MacIntel" },
          maxTouchPoints: { value: 5, configurable: true },
        });
        window.calls = [];
        window.focusEvents = [];
        document.addEventListener("focusin", (event) => {
          window.focusEvents.push(event.target.id);
        });
        window.keyboardHeight = (height) => {
          Object.defineProperty(visualViewport, "height", {
            value: innerHeight - height,
            configurable: true,
          });
          visualViewport.dispatchEvent(new Event("resize"));
        };
        const focus = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function (options) {
          window.calls.push([this.id, options?.preventScroll]);
          return focus.call(this, options);
        };
      });
      await page.addScriptTag({
        type: "module",
        content: `${source}\nwindow.mount = mountIPadFocus; window.dispose = window.mount();`,
      });
      await page.waitForFunction(() => !!window.mount);
      const editor = page.locator("#editor p");
      await editor.tap({ position: { x: 20, y: 10 } });
      await expect(page.locator("#editor")).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await page.evaluate(() => window.calls)).toEqual([["editor", true]]);
      const caret = () => page.evaluate(() => getSelection().anchorOffset);
      const first = await caret();
      await page.evaluate(() => window.keyboardHeight(284));
      await editor.tap({ position: { x: 140, y: 10 } });
      expect(await caret()).toBeGreaterThan(first);
      await page.keyboard.insertText("文");
      await expect(editor).toContainText("文");
      expect(await page.evaluate(() => window.focusEvents)).toEqual(["editor"]);
      for (const x of [20, 140]) {
        await page.evaluate(() => {
          window.keyboardHeight(250);
          window.keyboardHeight(0);
        });
        await expect(page.locator("#editor")).toBeFocused();
        await editor.tap({ position: { x, y: 10 } });
        await page.evaluate(() => window.keyboardHeight(284));
        await expect(editor).toContainText("文");
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
      expect(await page.evaluate(() => window.focusEvents)).toEqual(["editor", "editor", "editor"]);
      expect(await page.evaluate(() => window.calls)).toEqual([
        ["editor", true],
        ["editor", true],
        ["editor", true],
      ]);
      await page.evaluate(() => {
        window.keyboardHeight(0);
        window.calls = [];
      });
      await page.locator("button").tap();
      await page.locator("#other").tap();
      await editor.click();
      await page.evaluate(() => document.activeElement.blur());
      await page.setViewportSize({ width: 730, height: 834 });
      await editor.tap();
      await page.setViewportSize({ width: 1194, height: 834 });
      await page.evaluate(() => {
        document.activeElement.blur();
        window.dispose();
      });
      await editor.tap();
      await page.evaluate(() => {
        document.activeElement.blur();
        Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
        window.mount();
      });
      await editor.tap();
      expect(await page.evaluate(() => window.calls)).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}
