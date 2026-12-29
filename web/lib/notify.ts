/**
 * Toasts for results of background work and API failures, callable from anywhere (components, query caches, plain
 * functions). A foreground action still confirms in place (Silicon UI rule); use these for what happens out of view, and for
 * errors in addition to an inline message near the cause.
 *
 *   notifyError(error, "Could not save the item")      // title + what happened, in plain words
 *   notify.success("Shared", "si:scout can see this item now")
 *
 * The Arc toast stack (components/silicon-ui/toast-stack) lives in the providers; <ToastBridge> hands its API to this module.
 * Toasts raised before it mounts are queued and shown once it does. Adapted from the developer site's lib/notify.ts.
 */
import type { ToastOptions, ToastStackApi } from "@teamofsilicons/silicon-ui/toast-stack";
import { ApiError } from "./errors";
import { plainWords } from "./plain";

let stack: ToastStackApi | null = null;
const queue: ToastOptions[] = [];
let counter = 0;

const newId = () => {
  counter += 1;
  return `toast-${Date.now().toString(36)}-${counter}`;
};

/** Connects the mounted toast stack (called by ToastBridge). Returns a disconnect function. */
export function connectToasts(next: ToastStackApi): () => void {
  stack = next;
  for (const options of queue.splice(0)) next.toast(options);
  return () => {
    if (stack === next) stack = null;
  };
}

function show(options: ToastOptions): string {
  const id = options.id ?? newId();
  const full = { ...options, id };
  if (stack) stack.toast(full);
  else queue.push(full);
  return id;
}

/** Shows a failure in plain words (lib/plain.ts). Returns the toast id. */
export function notifyError(error: unknown, title = "That didn’t work"): string {
  // One network toast at a time: every failing request would otherwise stack its own.
  return show({ type: "error", title, description: plainWords(error), id: ApiError.from(error).isNetwork ? "network_error" : undefined });
}

export const notify = {
  success: (title: string, description?: string, action?: ToastOptions["action"]) => show({ type: "success", title, description, action }),
  info: (title: string, description?: string) => show({ type: "info", title, description }),
  warning: (title: string, description?: string) => show({ type: "warning", title, description }),
  error: notifyError,
  /** A toast that stays until updated: `const id = notify.loading("Importing"); notify.update(id, { type: "success", … })`. */
  loading: (title: string, description?: string) => show({ type: "loading", title, description }),
  update: (id: string, patch: Partial<Omit<ToastOptions, "id">>) => stack?.update(id, patch),
  dismiss: (id?: string) => stack?.dismiss(id),
};
