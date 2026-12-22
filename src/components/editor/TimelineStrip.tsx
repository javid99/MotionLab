"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { FrameScheduler } from "@/editor/playback";
import { usePlayback } from "./usePlayback";
import { useEditorStore } from "@/editor/editorStore";
import { useProjectStore } from "@/editor/projectStore";
import { evaluate } from "@/engine/evaluator";
import {
  fractionToTime,
  keyframesForProperty,
  timeToFraction,
} from "@/engine/timeline";
import { createKeyframe } from "@/project/defaults";
import {
  ANIMATABLE_PROPERTIES,
  EASINGS,
  type AnimatableProperty,
  type Easing,
} from "@/project/model";

/**
 * Timeline panel (T11): time ruler, per-element/property tracks with
 * draggable keyframes, playhead overlay, and transport controls.
 *
 * Interactions (all committed once through the stores — never per frame):
 * - Ruler pointer down/drag → scrub via the `PlaybackController` (pauses
 *   playback per the documented Scrub semantics).
 * - Empty lane click → adds a keyframe at that time with the current
 *   evaluated value (via the T9 evaluator).
 * - Keyframe diamond drag → moves the keyframe on release via
 *   `moveKeyframe` (duplicate/invalid targets are rejected by the store).
 *
 * Time↔position mapping goes through the pure engine helpers
 * `timeToFraction`/`fractionToTime`; pixel fractions are clamped to [0, 1]
 * and re-measured from the lane rect on every event (resize-safe).
 *
 * Layout contract: this section is a flex item of the `h-dvh flex-col`
 * editor shell and must stay height-bounded (max-h, never h-full) — a full
 * -height root collapsed the workspace region and made the panels overlap,
 * so pointer events landed on the wrong panel.
 */

const DRAG_THRESHOLD_PX = 4;

interface KeyframeDrag {
  keyframeId: string;
  elementId: string;
  lane: HTMLElement;
  startClientX: number;
  initialFraction: number;
  fraction: number;
  dragging: boolean;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isEditableOrButtonTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON"
  );
}

export default function TimelineStrip({
  scheduler,
}: {
  /** Test injection point; defaults to the rAF scheduler. */
  scheduler?: FrameScheduler;
}) {
  const project = useProjectStore((s) => s.project);
  const addKeyframe = useProjectStore((s) => s.addKeyframe);
  const moveKeyframe = useProjectStore((s) => s.moveKeyframe);
  const removeKeyframe = useProjectStore((s) => s.removeKeyframe);
  const setKeyframeEasing = useProjectStore((s) => s.setKeyframeEasing);
  const playheadMs = useEditorStore((s) => s.playheadMs);
  const selectedElementId = useEditorStore((s) => s.selectedElementId);
  const select = useEditorStore((s) => s.select);
  const selectedKeyframe = useEditorStore((s) => s.selectedKeyframe);
  const selectKeyframe = useEditorStore((s) => s.selectKeyframe);
  const playback = usePlayback(scheduler);
  const timelineBodyRef = useRef<HTMLDivElement | null>(null);
  const scrubLaneRef = useRef<HTMLElement | null>(null);
  const [drag, setDrag] = useState<KeyframeDrag | null>(null);

  const duration = project.durationMs;
  const playheadFraction = timeToFraction(playheadMs, duration);

  const resolvedSelection = (() => {
    if (!selectedKeyframe) {
      return null;
    }
    const element = project.elements.find(
      (el) => el.id === selectedKeyframe.elementId,
    );
    const keyframe = element?.keyframes.find(
      (k) => k.id === selectedKeyframe.keyframeId,
    );
    if (!element || !keyframe) {
      return null;
    }
    const track = keyframesForProperty(element, keyframe.property);
    const isLastInTrack =
      track.length > 0 && track[track.length - 1].id === keyframe.id;
    return { element, keyframe, isLastInTrack };
  })();

  useEffect(() => {
    if (selectedKeyframe && !resolvedSelection) {
      selectKeyframe(null);
    }
  }, [selectedKeyframe, resolvedSelection, selectKeyframe]);

  function laneTimeFromEvent(
    event: ReactPointerEvent,
    lane: HTMLElement,
  ): number {
    const rect = lane.getBoundingClientRect();
    const fraction =
      rect.width > 0 ? clamp01((event.clientX - rect.left) / rect.width) : 0;
    return fractionToTime(fraction, duration);
  }

  function capturePointer(event: ReactPointerEvent): void {
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // jsdom does not implement pointer capture; tests dispatch events
      // directly on the container, so interactions still work there.
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target as Element;

    const keyframeEl = target.closest<HTMLElement>("[data-keyframe-id]");
    if (keyframeEl) {
      const lane = keyframeEl.closest<HTMLElement>("[data-lane]");
      if (lane) {
        const keyframeId = keyframeEl.dataset.keyframeId as string;
        const elementId = keyframeEl.dataset.elementId as string;
        selectKeyframe({ elementId, keyframeId });
        const owner = project.elements.find((el) => el.id === elementId);
        const kf = owner?.keyframes.find((k) => k.id === keyframeId);
        const initialFraction = kf ? timeToFraction(kf.timeMs, duration) : 0;
        keyframeEl.focus();
        setDrag({
          keyframeId,
          elementId,
          lane,
          startClientX: event.clientX,
          initialFraction,
          fraction: initialFraction,
          dragging: false,
        });
        capturePointer(event);
        return;
      }
    }

    const laneEl = target.closest<HTMLElement>("[data-lane]");
    if (laneEl) {
      const elementId = laneEl.dataset.elementId as string;
      const property = laneEl.dataset.property as AnimatableProperty;
      const timeMs = Math.round(laneTimeFromEvent(event, laneEl));
      const evaluated = evaluate(project, timeMs).elements.find(
        (el) => el.id === elementId,
      );
      const value =
        evaluated === undefined
          ? 0
          : property === "opacity"
            ? evaluated.opacity
            : evaluated.transform[property];
      addKeyframe(elementId, createKeyframe(property, timeMs, value));
      return;
    }

    const ruler = target.closest<HTMLElement>("[data-ruler]");
    if (ruler) {
      scrubLaneRef.current = ruler;
      playback.current?.scrub(laneTimeFromEvent(event, ruler));
      capturePointer(event);
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (drag) {
      if (
        !drag.dragging &&
        Math.abs(event.clientX - drag.startClientX) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      const rect = drag.lane.getBoundingClientRect();
      const fraction =
        rect.width > 0
          ? clamp01((event.clientX - rect.left) / rect.width)
          : drag.fraction;
      setDrag({ ...drag, dragging: true, fraction });
      return;
    }
    if (scrubLaneRef.current) {
      playback.current?.scrub(laneTimeFromEvent(event, scrubLaneRef.current));
    }
  }

  function handlePointerUp(): void {
    if (drag) {
      if (drag.dragging) {
        moveKeyframe(
          drag.elementId,
          drag.keyframeId,
          Math.round(fractionToTime(drag.fraction, duration)),
        );
      }
      setDrag(null);
      return;
    }
    scrubLaneRef.current = null;
  }

  function handlePointerCancel(): void {
    setDrag(null);
    scrubLaneRef.current = null;
  }

  function deleteSelectedKeyframe(): void {
    if (!resolvedSelection) {
      return;
    }
    const removed = removeKeyframe(
      resolvedSelection.element.id,
      resolvedSelection.keyframe.id,
    );
    if (!removed) {
      return;
    }
    selectKeyframe(null);
    timelineBodyRef.current?.focus();
  }

  function handleTimelineKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>,
  ): void {
    if (event.key !== "Delete" && event.key !== "Backspace") {
      return;
    }
    if (!resolvedSelection || isEditableOrButtonTarget(event.target)) {
      return;
    }
    event.preventDefault();
    deleteSelectedKeyframe();
  }

  return (
    <section aria-label="Timeline" className="flex max-h-[45dvh] min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-neutral-800 px-4 py-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
          Timeline
        </h2>
        <div
          role="group"
          aria-label="Playback controls"
          className="flex items-center gap-1"
        >
          <button
            type="button"
            aria-label="Play"
            onClick={() => playback.current?.play()}
            className="rounded-md px-2 py-0.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Play
          </button>
          <button
            type="button"
            aria-label="Pause"
            onClick={() => playback.current?.pause()}
            className="rounded-md px-2 py-0.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Pause
          </button>
          <button
            type="button"
            aria-label="Stop"
            onClick={() => playback.current?.stop()}
            className="rounded-md px-2 py-0.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Stop
          </button>
        </div>
        {resolvedSelection ? (
          <div
            data-testid="keyframe-easing-control"
            className="flex items-center gap-2"
          >
            <label
              htmlFor="keyframe-easing"
              className="text-xs font-medium text-neutral-400"
            >
              Easing
            </label>
            <select
              id="keyframe-easing"
              aria-label="Keyframe easing"
              value={resolvedSelection.keyframe.easing}
              onChange={(e) =>
                setKeyframeEasing(
                  resolvedSelection.element.id,
                  resolvedSelection.keyframe.id,
                  e.target.value as Easing,
                )
              }
              className="rounded-md border border-neutral-700 bg-neutral-950 px-2 py-0.5 text-xs text-neutral-200 focus:border-sky-400 focus:outline-none"
            >
              {EASINGS.map((easing) => (
                <option key={easing} value={easing}>
                  {easing}
                </option>
              ))}
            </select>
            {resolvedSelection.isLastInTrack ? (
              <span
                data-testid="last-keyframe-hint"
                className="text-[11px] text-neutral-500"
              >
                Last keyframe (no outgoing segment)
              </span>
            ) : null}
            <button
              type="button"
              aria-label="Delete selected keyframe"
              data-testid="delete-keyframe-button"
              onClick={deleteSelectedKeyframe}
              className="rounded-md border border-red-900/60 px-2 py-0.5 text-xs font-medium text-red-400 hover:bg-red-950/40 focus:outline-none focus-visible:ring-1 focus-visible:ring-red-400"
            >
              Delete keyframe
            </button>
          </div>
        ) : null}
        <span
          data-testid="playhead-readout"
          className="ml-auto text-xs text-neutral-400"
        >
          {Math.round(playheadMs)} / {duration} ms
        </span>
      </div>

      {project.elements.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-4">
          <p className="text-xs text-neutral-500">
            No keyframes yet. Add an element, then click one of its property
            lanes to place a keyframe.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <p className="border-b border-neutral-800 px-4 py-1 text-[10px] leading-4 text-neutral-500">
            Click a lane to add a keyframe at that time &middot; drag a diamond
            to retime &middot; click the ruler to scrub. The diamond buttons in
            Properties add keyframes at the playhead.
          </p>
          <div
            ref={timelineBodyRef}
            tabIndex={-1}
            data-testid="timeline-body"
            className="relative min-h-0 flex-1 overflow-y-auto focus:outline-none"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onKeyDown={handleTimelineKeyDown}
          >
            <div data-testid="timeline-tracks-container" className="relative pb-2 pr-4">
            <div className="flex border-b border-neutral-800">
              <div className="w-20 shrink-0" />
              <div
                data-testid="time-ruler"
                data-ruler="true"
                aria-label="Time ruler"
                className="relative h-6 flex-1 cursor-ew-resize border-l border-neutral-800"
              >
                {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                  const translateClass =
                    f === 0
                      ? "translate-x-0"
                      : f === 1
                        ? "-translate-x-full"
                        : "-translate-x-1/2";
                  return (
                    <span
                      key={f}
                      className={`absolute top-1 ${translateClass} text-[9px] text-neutral-500`}
                      style={{ left: `${f * 100}%` }}
                    >
                      {Math.round(fractionToTime(f, duration))}
                    </span>
                  );
                })}
              </div>
            </div>

            {project.elements.map((element) => (
              <div
                key={element.id}
                className="border-b border-neutral-800/60 pb-1"
              >
                <div className="px-2 py-0.5">
                  <button
                    type="button"
                    aria-label={`Select element ${element.name}`}
                    aria-pressed={selectedElementId === element.id}
                    onClick={() => select(element.id)}
                    className={`rounded px-1 py-0.5 text-[10px] font-medium focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 ${
                      selectedElementId === element.id
                        ? "bg-sky-950/60 text-sky-300"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    {element.name}
                  </button>
                </div>
                {ANIMATABLE_PROPERTIES.map((property) => (
                  <div key={property} className="flex items-stretch">
                    <div className="w-20 shrink-0 px-2 text-[9px] leading-[14px] text-neutral-500">
                      {property}
                    </div>
                    <div
                      data-lane="true"
                      data-element-id={element.id}
                      data-property={property}
                      className="relative flex-1 border-l border-neutral-800"
                      style={{ height: 14 }}
                    >
                      {keyframesForProperty(element, property).map(
                        (keyframe) => {
                          const isSelected =
                            resolvedSelection?.keyframe.id === keyframe.id;
                          const fraction =
                            drag?.dragging && drag.keyframeId === keyframe.id
                              ? drag.fraction
                              : timeToFraction(keyframe.timeMs, duration);
                          return (
                            <div
                              key={keyframe.id}
                              role="button"
                              tabIndex={0}
                              aria-label={`${element.name} ${property} keyframe at ${keyframe.timeMs} ms`}
                              aria-pressed={isSelected}
                              data-keyframe-id={keyframe.id}
                              data-element-id={element.id}
                              data-selected={isSelected ? "true" : "false"}
                              data-testid={`keyframe-${keyframe.id}`}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  selectKeyframe({
                                    elementId: element.id,
                                    keyframeId: keyframe.id,
                                  });
                                }
                              }}
                              className={`absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                                isSelected
                                  ? "bg-amber-300 ring-2 ring-white"
                                  : "bg-sky-400"
                              }`}
                              style={{ left: `${fraction * 100}%` }}
                            />
                          );
                        },
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ))}

              <div
                aria-hidden="true"
                data-testid="playhead-overlay"
                className="pointer-events-none absolute bottom-0 left-20 right-4 top-0"
              >
                <div
                  data-testid="playhead-line"
                  className="absolute bottom-0 top-0 w-px bg-sky-400"
                  style={{ left: `${playheadFraction * 100}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
