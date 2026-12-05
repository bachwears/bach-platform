import { setSupabaseFailureHook, supabaseBrowser } from "@bach/supabase/browser";
import { describeFailure } from "@bach/supabase/failure";

/**
 * Error tracking (MGMT → الأخطاء). reportError() sends one error to
 * log_app_error; the database groups it, counts it and emails the admin about
 * new kinds. In the browser a page sends each distinct error at most once every
 * 30 s and 25 in all, so a loop can't flood it.
 */
export type ErrorApp = "storefront" | "pos" | "mgmt";
export type ErrorKind = "client" | "server" | "db" | "boundary" | "unhandled";

export interface ErrorInput {
  kind: ErrorKind;
  message: string;
  stack?: string | null;
  digest?: string | null;
  context?: Record<string, unknown> | null;
  url?: string | null;
}

let app: ErrorApp = "storefront";
const lastSent = new Map<string, number>();
let sentCount = 0;
const MAX_PER_PAGE = 25;

/** A random id for this browser (no personal data), so MGMT can count how many people an error hit. */
let visitorId: string | null = null;
function visitor(): string {
  if (visitorId) return visitorId;
  try {
    visitorId = localStorage.getItem("bach-vid");
    if (!visitorId) {
      visitorId = crypto.randomUUID();
      localStorage.setItem("bach-vid", visitorId);
    }
  } catch {
    visitorId ??= Math.random().toString(36).slice(2);
  }
  return visitorId;
}

export const RELEASE = (process.env.NEXT_PUBLIC_BUILD_SHA ?? "").slice(0, 12) || null;

// Crawlers (Facebook's meta-externalagent, search bots) run pages half-way and
// fail on things no shopper meets: their errors aren't ours to fix.
const CRAWLER = /bot|crawl|spider|slurp|meta-externalagent|facebookexternalhit|headless|lighthouse|pagespeed/i;

export function reportError(e: ErrorInput) {
  if (typeof window === "undefined" || CRAWLER.test(navigator.userAgent)) return;
  try {
    const key = `${e.kind}|${e.message}`;
    const now = Date.now();
    if (sentCount >= MAX_PER_PAGE || now - (lastSent.get(key) ?? 0) < 30_000) return;
    lastSent.set(key, now);
    sentCount++;
    void supabaseBrowser()
      .rpc("log_app_error", {
        p_app: app,
        p_kind: e.kind,
        p_message: e.message.slice(0, 500),
        p_stack: e.stack?.slice(0, 4000) ?? null,
        p_url: e.url ?? window.location.href,
        p_digest: e.digest ?? null,
        p_context: { ...(e.context ?? {}), screen: `${window.innerWidth}x${window.innerHeight}`, online: navigator.onLine, visitor: visitor() },
        p_release: RELEASE,
      })
      .then(
        () => undefined,
        () => undefined,
      );
  } catch {
    /* tracking must never throw */
  }
}

/**
 * A readable line for anything thrown. Browser objects (DOMException, a fetch
 * Response, GeolocationPositionError…) keep their fields on the prototype, so
 * JSON turns them into "{}" — name the type and read the usual fields instead.
 */
function messageOf(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) return { message: `${reason.name}: ${reason.message}`, stack: reason.stack };
  if (typeof reason === "string") return { message: reason };
  if (reason && typeof reason === "object") {
    const r = reason as Record<string, unknown>;
    const type = Object.prototype.toString.call(reason).slice(8, -1);
    const fields = ["name", "message", "code", "status", "url"]
      .filter((k) => r[k] != null && r[k] !== "")
      .map((k) => `${k}=${String(r[k]).slice(0, 160)}`);
    let json = "";
    try {
      json = JSON.stringify(reason) ?? "";
    } catch {
      /* circular */
    }
    const body = fields.length ? fields.join(" ") : json !== "{}" ? json : "";
    return { message: `${type}${body ? ` ${body}` : ""}`.slice(0, 500), stack: typeof r.stack === "string" ? r.stack : undefined };
  }
  return { message: String(reason) };
}

/** A network drop (fetch, a page chunk) — not a bug in our code. */
// React #412 = "Connection closed": the page's server-component stream was cut
// mid-download (in-app browsers, switching away during navigation)
export const NETWORK_ERROR =
  /Failed to fetch|Network ?Error|Load failed|AbortError|The operation was aborted|ChunkLoadError|Loading (CSS )?chunk .* failed|Failed to load chunk|Importing a module script failed|error loading dynamically imported module|Connection closed|Minified React error #412\b/i;

/**
 * In-app browsers (Instagram, Facebook) and Chrome on iPhone inject their own
 * scripts into the page; their errors carry no frame from our bundles
 * (/_next/…). Without a stack we can't tell, so those are kept.
 */
function fromOurCode(stack: string | undefined): boolean {
  return !stack || /\/_next\//.test(stack);
}

/** Wire the page: uncaught errors, rejected promises, failed database calls. Returns the cleanup. */
export function startErrorTracking(which: ErrorApp): () => void {
  app = which;
  const onError = (ev: ErrorEvent) => {
    // a failed <img>/<script> load has no message; browser extensions' noise is skipped
    if (!ev.message || /^Script error\.?$/.test(ev.message) || /extension:\/\//.test(ev.filename ?? "")) return;
    // a browser layout notice, not a bug
    if (/ResizeObserver loop/.test(ev.message)) return;
    const { message, stack } = messageOf(ev.error ?? ev.message);
    const where = stack ?? `at ${ev.filename}:${ev.lineno}:${ev.colno}`;
    if (!fromOurCode(where) || /webkit\.messageHandlers/.test(message)) return;
    reportError({ kind: "unhandled", message, stack: where });
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    const { message, stack } = messageOf(ev.reason);
    // a dropped connection isn't a bug (the POS works offline on purpose)
    if (NETWORK_ERROR.test(message)) return;
    // an empty object with no stack says nothing; it comes from scripts the
    // browser injects (password managers on sign-in forms), not from ours
    if (message === "Object" && !stack) return;
    if (!fromOurCode(stack) || /webkit\.messageHandlers/.test(message)) return;
    reportError({ kind: "unhandled", message, stack });
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  setSupabaseFailureHook((f) => {
    reportError({
      kind: "db",
      message: describeFailure(f),
      context: { status: f.status, code: f.code, details: f.details, hint: f.hint, endpoint: f.path },
    });
  });
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    setSupabaseFailureHook(null);
  };
}
