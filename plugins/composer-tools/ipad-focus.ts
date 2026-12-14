const editorSelector =
  '[data-app-composer] [data-promptbox-editor-scroll] [role="textbox"][contenteditable="true"]';
const keyboardShrink = 80;

export function mountIPadFocus() {
  const { userAgent, platform, maxTouchPoints } = navigator;
  const iPad = /\biPad\b/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  if (!iPad || !/\bAppleWebKit\//.test(userAgent)) return;

  const wide = window.matchMedia("(min-width: 768px)");
  const viewport = window.visualViewport;
  let session: {
    editor: HTMLElement;
    width: number;
    height: number;
    sawKeyboard: boolean;
  } | null = null;
  function onFocus(event: FocusEvent) {
    const editor = event.target;
    if (
      viewport &&
      wide.matches &&
      viewport.scale === 1 &&
      editor instanceof HTMLElement &&
      editor.matches(editorSelector)
    ) {
      session = {
        editor,
        width: viewport.width,
        height: viewport.height,
        sawKeyboard: false,
      };
    }
  }
  function clearFocus() {
    session = null;
  }
  function trackKeyboard() {
    if (!session || !viewport) return;
    if (viewport.scale !== 1 || viewport.width !== session.width) {
      clearFocus();
    } else if (session.height - viewport.height >= keyboardShrink) {
      session.sawKeyboard = true;
    }
  }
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
    const editor = target.closest<HTMLElement>(editorSelector);
    if (!editor) return;
    if (document.activeElement === editor) {
      if (
        !session?.sawKeyboard ||
        session.editor !== editor ||
        !viewport ||
        session.height - viewport.height >= keyboardShrink
      )
        return;
      editor.blur();
      if (!editor.isConnected || document.activeElement !== document.body) return;
    }
    editor.focus({ preventScroll: true });
  }
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("focusout", clearFocus, true);
  viewport?.addEventListener("resize", trackKeyboard);
  document.addEventListener("pointerdown", rememberPointer, true);
  document.addEventListener("mousedown", focusWithoutPan, true);
  return () => {
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("focusout", clearFocus, true);
    viewport?.removeEventListener("resize", trackKeyboard);
    document.removeEventListener("pointerdown", rememberPointer, true);
    document.removeEventListener("mousedown", focusWithoutPan, true);
  };
}
