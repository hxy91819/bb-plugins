import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { atom, createStore, useAtom } from "jotai";
import { useId, useState } from "react";
import {
  REDUCED_MOTION_QUERY,
  useMediaQuery,
  usePrefersReducedMotion,
} from "@/components/ui/hooks/use-media-query";

const touchQuery = "(pointer: coarse)";
const store = createStore();
const choice = atom<boolean | null>(null);

function storageKey(pluginId: string) {
  return `bb.${pluginId}.reduceMotion`;
}

function readChoice(key: string) {
  try {
    const value = window.localStorage.getItem(key);
    if (value === "true" || value === "false") return value === "true";
  } catch {}
  return null;
}

function activityStyles(reduce: boolean | null) {
  const list = '[data-bb-plugin="thread-list-extras"]';
  const hidden =
    ':where([inert], [aria-hidden="true"], [data-state="collapsed"])';
  const icons = `${list} :is(.animate-spin, .motion-safe\\:animate-pulse, .bb-motion-spin, .bb-motion-pulse)`;
  const shine = `:is(${list}, [data-thread-window]) :is(.animate-shine, .animate-shine-icon, .bb-motion-shine)`;
  const staticShine = `
    -webkit-mask-image: none;
    mask-image: none;
    will-change: auto;
  `;
  const visibleRules = `
    ${icons} { animation: none; }
    ${shine} { ${staticShine} }
  `;
  const query =
    reduce === null
      ? `${touchQuery}, ${REDUCED_MOTION_QUERY}`
      : REDUCED_MOTION_QUERY;
  return `
    ${hidden} ${icons} { animation: none; }
    ${hidden} ${shine} { ${staticShine} }
    ${reduce ? visibleRules : `@media ${query} { ${visibleRules} }`}
  `;
}

export function mountActivityMotion({ pluginId }: { pluginId: string }) {
  const key = storageKey(pluginId);
  const style = document.createElement("style");
  const refresh = () => {
    style.textContent = activityStyles(store.get(choice));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null)
      store.set(choice, readChoice(key));
  };
  store.set(choice, readChoice(key));
  refresh();
  document.head.appendChild(style);
  const unsubscribe = store.sub(choice, refresh);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
    unsubscribe();
    style.remove();
  };
}

export function MotionSettings() {
  const pluginId = experimental_usePluginId();
  const [value, setValue] = useAtom(choice, { store });
  const [temporary, setTemporary] = useState(false);
  const coarse = useMediaQuery(touchQuery);
  const system = usePrefersReducedMotion();
  const description = useId();
  const checked = value ?? coarse;
  function toggle() {
    setValue(!checked);
    try {
      window.localStorage.setItem(storageKey(pluginId), String(!checked));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }
  return (
    <div className="rounded-lg border border-border px-4 py-3">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description}
        onClick={toggle}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-4 rounded-md text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring"
      >
        Reduce motion
        <span
          aria-hidden
          className={`flex h-5 w-9 shrink-0 items-center rounded-full border px-px ${checked ? "justify-end bg-foreground" : "justify-start bg-muted"}`}
        >
          <span
            className={`size-4 rounded-full ${checked ? "bg-background" : "bg-foreground"}`}
          />
        </span>
      </button>
      <p id={description} className="text-sm text-muted-foreground">
        Keep running icons and working text still on this device.
        {system &&
          " Your system also requests reduced motion, so these effects stay off even when this switch is off."}
      </p>
      {temporary && (
        <p role="status" className="text-sm text-muted-foreground">
          Storage is unavailable. This change lasts until you reload.
        </p>
      )}
    </div>
  );
}
