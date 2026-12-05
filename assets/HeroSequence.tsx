import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/* ================= CONFIG (edit only this block) ================= */
export const FRAME_COUNT = 300;
// Public folder that holds frame_0001.webp ... frame_0300.webp. Must end with "/".
const FRAME_BASE = "https://YOUR-USER.github.io/YOUR-REPO/frames/";
const frameUrl = (i: number) => `${FRAME_BASE}frame_${String(i + 1).padStart(4, "0")}.webp`;
const HERO_VH = 650; // total hero height in viewport heights (scroll range = HERO_VH - 100)
const INTRO_END = 0.04; // scroll progress over which the static hero cross-fades into the film
const SMOOTH_K = 0.16; // scrub smoothing per 60fps frame
const BANDS: ReadonlyArray<readonly [number, number]> = [
  [0.05, 0.27],
  [0.29, 0.51],
  [0.53, 0.75],
  [0.77, 1.0],
]; // one [start, end] per chapter, in scroll progress 0..1
const STATIC_QUERIES = [
  "(max-width: 720px)",
  "(orientation: portrait) and (max-width: 1024px)",
  "(orientation: portrait) and (pointer: coarse)",
  "(orientation: landscape) and (pointer: coarse) and (max-height: 560px)",
  "(prefers-reduced-motion: reduce)",
];
/* ================================================================= */

export type Chapter = { kicker: string; title: string; cta?: { label: string; href: string } };

type Props = {
  stage: ReactNode; // absolutely positioned layers (bg, wordmark, cutout) that fill the 16:9 stage box
  ui: ReactNode; // interface overlay, positioned in viewport units
  chapters: Chapter[]; // must have BANDS.length items
  endImage: string; // hero-end.jpg, used by the static hero
  endAlt: string;
  onChapter?: (index: number) => void; // -1 when no chapter is active
};

// 16:9 box scaled to cover the viewport. Layers and the canvas share it, so they align at any window size.
export const STAGE_BOX: CSSProperties = {
  position: "absolute",
  left: "50%",
  top: "50%",
  width: "max(100vw, 177.7778svh)",
  height: "max(56.25vw, 100svh)",
  transform: "translate(-50%, -50%)",
};

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (p: number, e0: number, e1: number) => {
  const t = clamp((p - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function nearest(frames: (HTMLImageElement | null)[], idx: number) {
  if (frames[idx]) return frames[idx];
  for (let d = 1; d < FRAME_COUNT; d++) {
    const lo = frames[idx - d];
    if (lo) return lo;
    const hi = frames[idx + d];
    if (hi) return hi;
  }
  return null;
}

function useScrubEnabled() {
  const [on, setOn] = useState(
    () => typeof window !== "undefined" && !STATIC_QUERIES.some((q) => window.matchMedia(q).matches)
  );
  useEffect(() => {
    const mqls = STATIC_QUERIES.map((q) => window.matchMedia(q));
    const update = () => setOn(!mqls.some((m) => m.matches));
    mqls.forEach((m) => m.addEventListener("change", update));
    update();
    return () => mqls.forEach((m) => m.removeEventListener("change", update));
  }, []);
  return on;
}

// Loads coarse frames first (every 16th, then 8th) so scrubbing works early, then fills in the rest.
function useFrames(enabled: boolean) {
  const frames = useRef<(HTMLImageElement | null)[]>(Array.from({ length: FRAME_COUNT }, () => null));
  const [loaded, setLoaded] = useState(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const order: number[] = [];
    const seen = new Set<number>();
    const add = (i: number) => {
      if (i >= 0 && i < FRAME_COUNT && !seen.has(i)) {
        seen.add(i);
        order.push(i);
      }
    };
    add(0);
    add(FRAME_COUNT - 1);
    for (const step of [16, 8]) for (let i = 0; i < FRAME_COUNT; i += step) add(i);
    const coarse = order.length;
    for (const step of [4, 2, 1]) for (let i = 0; i < FRAME_COUNT; i += step) add(i);

    let next = 0;
    let attempted = 0;
    let ok = 0;
    const worker = async () => {
      while (!cancelled && next < order.length) {
        const i = order[next++];
        await new Promise<void>((resolve) => {
          const img = new Image();
          img.decoding = "async";
          img.src = frameUrl(i);
          img
            .decode()
            .then(() => {
              frames.current[i] = img;
              ok++;
            })
            .catch(() => {})
            .finally(resolve);
        });
        attempted++;
        if (cancelled) return;
        if (attempted === coarse) {
          if (ok === 0) setFailed(true);
          else setReady(true);
        }
        if (attempted % 6 === 0 || attempted === order.length) setLoaded(ok);
      }
    };
    for (let w = 0; w < 6; w++) worker();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { frames, loaded, ready, failed };
}

export default function HeroSequence({ stage, ui, chapters, endImage, endAlt, onChapter }: Props) {
  const scrubEnabled = useScrubEnabled();
  const { frames, loaded, ready, failed } = useFrames(scrubEnabled);
  const scrub = scrubEnabled && !failed;

  const trackRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layersRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const bandRefs = useRef<(HTMLDivElement | null)[]>([]);
  const kickRef = useRef<(() => void) | null>(null);
  const loadedRef = useRef(0);
  const onChapterRef = useRef(onChapter);
  onChapterRef.current = onChapter;

  const debug = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("debug");

  useEffect(() => {
    loadedRef.current = loaded;
    kickRef.current?.();
  }, [loaded, ready]);

  useEffect(() => {
    if (!scrub) return;
    const track = trackRef.current;
    const canvas = canvasRef.current;
    const layers = layersRef.current;
    if (!track || !canvas || !layers) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let lastT = 0;
    let shown = 0;
    let target = 0;
    let shownIdx = -1;
    let dirty = true;
    let onScreen = true;
    let opCanvas = -1;
    let opScrim = -1;
    let activeCh = -2;
    let hudAt = 0;
    let hudText = "";
    const bandOp = BANDS.map(() => -1);

    const progress = () => {
      const r = track.getBoundingClientRect();
      const range = r.height - window.innerHeight;
      return range > 0 ? clamp(-r.top / range) : 0;
    };

    const sizeCanvas = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      dirty = true;
    };

    const render = (p: number, now: number) => {
      const i = Math.round(p * (FRAME_COUNT - 1));
      if (dirty || i !== shownIdx) {
        const img = nearest(frames.current, i);
        if (img) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          shownIdx = i;
          dirty = false;
        }
      }

      const t = smooth(p, 0, INTRO_END);
      if (Math.abs(t - opCanvas) > 0.004 || opCanvas < 0) {
        opCanvas = t;
        canvas.style.opacity = String(t);
        layers.style.opacity = String(1 - t);
        layers.style.pointerEvents = t > 0.5 ? "none" : "auto";
      }

      let best = -1;
      let bestOp = 0.5;
      let maxOp = 0;
      BANDS.forEach(([a, b], k) => {
        const f = Math.min(0.02, (b - a) / 3);
        const isLast = k === BANDS.length - 1;
        const op = smooth(p, a, a + f) * (isLast ? 1 : 1 - smooth(p, b - f, b));
        if (Math.abs(op - bandOp[k]) > 0.004 || bandOp[k] < 0) {
          bandOp[k] = op;
          const el = bandRefs.current[k];
          if (el) {
            el.style.opacity = op.toFixed(3);
            el.style.transform = `translate3d(0, ${((1 - op) * 18).toFixed(1)}px, 0)`;
            el.style.pointerEvents = op > 0.6 ? "auto" : "none";
          }
        }
        if (op > bestOp) {
          bestOp = op;
          best = k;
        }
        if (op > maxOp) maxOp = op;
      });
      if (scrimRef.current && Math.abs(maxOp - opScrim) > 0.004) {
        opScrim = maxOp;
        scrimRef.current.style.opacity = maxOp.toFixed(3);
      }
      if (best !== activeCh) {
        activeCh = best;
        onChapterRef.current?.(best);
      }

      if (hudRef.current && now - hudAt > 100) {
        hudAt = now;
        const txt = `p ${p.toFixed(3)} | frame ${i + 1}/${FRAME_COUNT} | loaded ${loadedRef.current}/${FRAME_COUNT}`;
        if (txt !== hudText) {
          hudText = txt;
          hudRef.current.textContent = txt;
        }
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(100, now - (lastT || now));
      lastT = now;
      shown += (target - shown) * (1 - Math.pow(1 - SMOOTH_K, dt / 16.667));
      const settled = Math.abs(target - shown) < 0.0004;
      if (settled) shown = target;
      render(shown, now);
      if (settled) {
        raf = 0;
        lastT = 0;
      } else {
        raf = requestAnimationFrame(tick);
      }
    };

    const onScroll = () => {
      target = progress();
      if (!raf && onScreen) raf = requestAnimationFrame(tick);
    };
    const onResize = () => {
      sizeCanvas();
      onScroll();
    };

    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      if (onScreen) onScroll();
    });
    io.observe(track);

    kickRef.current = () => {
      dirty = true;
      target = progress();
      if (!raf) raf = requestAnimationFrame(tick);
    };

    sizeCanvas();
    target = shown = progress();
    render(shown, performance.now());
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      kickRef.current = null;
    };
  }, [scrub, frames]);

  const kickerStyle: CSSProperties = {
    fontFamily: "var(--font-mono)",
    fontSize: "0.75rem",
    letterSpacing: "0.2em",
    textTransform: "uppercase",
    color: "var(--gold)",
    marginBottom: "0.75rem",
  };
  const titleStyle: CSSProperties = {
    fontFamily: "var(--font-display)",
    fontSize: "clamp(2rem, 4.2vw, 4rem)",
    lineHeight: 1.05,
    color: "var(--text)",
    margin: 0,
    textShadow: "0 1px 2px rgba(5,5,10,.95), 0 3px 12px rgba(5,5,10,.78), 0 10px 44px rgba(5,5,10,.8)",
  };
  const ctaStyle: CSSProperties = {
    display: "inline-block",
    marginTop: "1.5rem",
    padding: "0.9rem 1.4rem",
    border: "1px solid var(--gold)",
    color: "var(--gold)",
    fontFamily: "var(--font-mono)",
    fontSize: "0.75rem",
    letterSpacing: "0.2em",
    textTransform: "uppercase",
    textDecoration: "none",
    background: "rgba(10,7,9,.55)",
  };

  if (!scrub) {
    return (
      <section id="calibre">
        <div style={{ position: "relative", height: "100svh", overflow: "hidden", background: "var(--ink)" }}>
          <div style={STAGE_BOX}>{stage}</div>
          {ui}
        </div>
        <div style={{ display: "grid", gap: "4rem", padding: "5rem 6vw", background: "var(--ink)" }}>
          <img src={endImage} alt={endAlt} style={{ width: "100%", height: "auto", display: "block" }} />
          {chapters.map((c) => (
            <div key={c.kicker}>
              <div style={kickerStyle}>{c.kicker}</div>
              <h2 style={titleStyle}>{c.title}</h2>
              {c.cta && (
                <a href={c.cta.href} style={ctaStyle}>
                  {c.cta.label}
                </a>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  }

  const pct = Math.round((loaded / FRAME_COUNT) * 100);

  return (
    <section id="calibre" ref={trackRef} style={{ position: "relative", height: `${HERO_VH}vh` }}>
      <div style={{ position: "sticky", top: 0, height: "100svh", width: "100%", overflow: "hidden", background: "var(--ink)" }}>
        <div style={STAGE_BOX}>
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, willChange: "transform" }}
          />
        </div>

        <div ref={layersRef} style={{ position: "absolute", inset: 0 }}>
          <div style={STAGE_BOX}>{stage}</div>
          {ui}
        </div>

        <div
          ref={scrimRef}
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            opacity: 0,
            pointerEvents: "none",
            background:
              "linear-gradient(90deg, rgba(10,7,9,.78) 0%, rgba(10,7,9,.38) 30%, rgba(10,7,9,0) 55%), linear-gradient(0deg, rgba(10,7,9,.55) 0%, rgba(10,7,9,0) 40%)",
          }}
        />

        {chapters.map((c, k) => (
          <div
            key={c.kicker}
            ref={(el) => {
              bandRefs.current[k] = el;
            }}
            style={{
              position: "absolute",
              left: "6vw",
              bottom: "14svh",
              maxWidth: "min(34rem, 42vw)",
              opacity: 0,
              pointerEvents: "none",
              willChange: "transform, opacity",
            }}
          >
            <div style={kickerStyle}>{c.kicker}</div>
            <h2 style={titleStyle}>{c.title}</h2>
            {c.cta && (
              <a href={c.cta.href} style={ctaStyle}>
                {c.cta.label}
              </a>
            )}
          </div>
        ))}

        {loaded < FRAME_COUNT && (
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              left: "50%",
              bottom: "2.5svh",
              transform: "translateX(-50%)",
              fontFamily: "var(--font-mono)",
              fontSize: "0.7rem",
              letterSpacing: "0.2em",
              color: "var(--muted)",
              pointerEvents: "none",
            }}
          >
            {ready ? `LOADING FILM ${pct}%` : "LOADING FILM"}
          </div>
        )}

        {debug && (
          <div
            ref={hudRef}
            style={{
              position: "fixed",
              top: 8,
              left: 8,
              zIndex: 9999,
              padding: "4px 8px",
              background: "rgba(0,0,0,.8)",
              color: "#7CFF9B",
              fontFamily: "monospace",
              fontSize: 12,
            }}
          />
        )}
      </div>
    </section>
  );
}
