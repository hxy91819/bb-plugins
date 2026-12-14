export function mountIPadFocus() {
  const { userAgent, platform, maxTouchPoints } = navigator;
  const iPad =
    /\biPad\b/.test(userAgent) ||
    (platform === "MacIntel" && maxTouchPoints > 1);
  if (!iPad || !/\bAppleWebKit\//.test(userAgent)) return;

  const wide = window.matchMedia("(min-width: 768px)");
  let touch = false;
  function rememberPointer(event: PointerEvent) {
    touch = event.pointerType === "touch" && event.isPrimary;
  }
  function focusWithoutPan(event: MouseEvent) {
    if (!touch) return;
    touch = false;
    const target = event.target;
    if (
      !wide.matches ||
      event.defaultPrevented ||
      event.button !== 0 ||
      !(target instanceof HTMLElement) ||
      !target.isContentEditable ||
      target.closest("a,button,[contenteditable=false]")
    ) {
      return;
    }
    const editor = target.closest<HTMLElement>(
      '[data-app-composer] [data-promptbox-editor-scroll] [role="textbox"][contenteditable="true"]',
    );
    if (editor && document.activeElement !== editor) {
      editor.focus({ preventScroll: true });
    }
  }
  document.addEventListener("pointerdown", rememberPointer, true);
  document.addEventListener("mousedown", focusWithoutPan, true);
  return () => {
    document.removeEventListener("pointerdown", rememberPointer, true);
    document.removeEventListener("mousedown", focusWithoutPan, true);
  };
}
