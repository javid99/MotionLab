"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useEditorStore } from "@/editor/editorStore";
import { useProjectStore } from "@/editor/projectStore";
import { evaluate } from "@/engine/evaluator";
import { screenToScene, type Point } from "@/lib/coords";
import {
  composeElementTransform,
  computeResizedGeometry,
  getElementSize,
  TEXT_HEIGHT_FACTOR,
  transformLocalPoint,
  type ResizedGeometry,
  type Size,
} from "@/lib/elementTransform";
import type {
  EvaluatedScene,
  Project,
  SceneElement,
  Transform,
} from "@/project/model";
import SceneRenderer from "@/render/SceneRenderer";

/**
 * Interactive canvas region (T6): renders the current project through the
 * prop-driven SceneRenderer and supports click-select, drag-move, and
 * corner-handle resize for the selected element. In-flight drag state is
 * component-local and transient; the project store is written only when the
 * gesture commits on pointer-up. The rendered scene is the engine's
 * `evaluate(project, playheadMs)` output (not the base transform), so
 * keyframes authored in the properties panel or timeline are visible on the
 * canvas while scrubbing/playing. All coordinate-space conversion goes
 * through `src/lib/coords.ts`.
 */

interface MoveDrag {
  kind: "move";
  id: string;
  startScene: Point;
  base: Transform;
  currentScene: Point;
}

interface ResizeDrag {
  kind: "resize";
  id: string;
  startScene: Point;
  baseSize: Size;
  baseTransform: Transform;
  currentScene: Point;
}

type DragState = MoveDrag | ResizeDrag | null;

function withGeometry(element: SceneElement, size: Size): SceneElement {
  switch (element.type) {
    case "rect":
      return { ...element, width: size.width, height: size.height };
    case "ellipse":
      return { ...element, rx: size.width / 2, ry: size.height / 2 };
    case "text":
      return { ...element, fontSize: size.height / TEXT_HEIGHT_FACTOR };
  }
}

function committedResize(drag: ResizeDrag): ResizedGeometry {
  return computeResizedGeometry(drag.baseSize, drag.baseTransform, {
    x: drag.currentScene.x - drag.startScene.x,
    y: drag.currentScene.y - drag.startScene.y,
  });
}

export default function CanvasPlaceholder() {
  const project = useProjectStore((s) => s.project);
  const updateElement = useProjectStore((s) => s.updateElement);
  const setAnimatableValue = useProjectStore((s) => s.setAnimatableValue);
  const selectedId = useEditorStore((s) => s.selectedElementId);
  const select = useEditorStore((s) => s.select);
  const view = useEditorStore((s) => s.view);
  const playheadMs = useEditorStore((s) => s.playheadMs);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<DragState>(null);
  const dragRef = useRef<DragState>(null);
  const viewRef = useRef(view);
  const playheadRef = useRef(playheadMs);
  useEffect(() => {
    viewRef.current = view;
    playheadRef.current = playheadMs;
  }, [view, playheadMs]);

  const canvasWidth = project.canvas.width;
  const canvasHeight = project.canvas.height;

  const resizePreview =
    drag?.kind === "resize" ? committedResize(drag) : undefined;

  const transformOverride =
    drag?.kind === "move"
      ? {
          id: drag.id,
          transform: {
            ...drag.base,
            x: drag.base.x + (drag.currentScene.x - drag.startScene.x),
            y: drag.base.y + (drag.currentScene.y - drag.startScene.y),
          },
        }
      : drag?.kind === "resize" && resizePreview
        ? {
            id: drag.id,
            transform: {
              ...drag.baseTransform,
              x: resizePreview.x,
              y: resizePreview.y,
            },
          }
        : undefined;

  const displayProject: Project =
    drag?.kind === "resize" && resizePreview
      ? {
          ...project,
          elements: project.elements.map((el) =>
            el.id === drag.id ? withGeometry(el, resizePreview.size) : el,
          ),
        }
      : project;
  const evaluatedScene = evaluate(displayProject, playheadMs);
  const displayScene: EvaluatedScene = transformOverride
    ? {
        ...evaluatedScene,
        elements: evaluatedScene.elements.map((el) =>
          el.id === transformOverride.id
            ? { ...el, transform: { ...transformOverride.transform } }
            : el,
        ),
      }
    : evaluatedScene;

  const selectedDisplay = selectedId
    ? displayProject.elements.find((el) => el.id === selectedId)
    : undefined;
  const selectedSceneElement = selectedId
    ? displayScene.elements.find((el) => el.id === selectedId)
    : undefined;
  const selectedSize = selectedDisplay
    ? getElementSize(selectedDisplay)
    : undefined;

  const clientToScreen = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      return {
        x: clientX - (rect?.left ?? 0),
        y: clientY - (rect?.top ?? 0),
      };
    },
    [],
  );

  const commitDrag = useCallback(
    (activeDrag: NonNullable<DragState>): void => {
      const latestProject = useProjectStore.getState().project;
      const latestPlayheadMs = playheadRef.current;
      if (activeDrag.kind === "move") {
        const dx = activeDrag.currentScene.x - activeDrag.startScene.x;
        const dy = activeDrag.currentScene.y - activeDrag.startScene.y;
        // A click-select without movement must not commit (and must not create
        // a keyframe on an already-animated property).
        if (dx !== 0 || dy !== 0) {
          const timeMs = Math.round(latestPlayheadMs);
          setAnimatableValue(activeDrag.id, "x", activeDrag.base.x + dx, timeMs);
          setAnimatableValue(activeDrag.id, "y", activeDrag.base.y + dy, timeMs);
        }
        return;
      }
      const resized = committedResize(activeDrag);
      const element = latestProject.elements.find(
        (el) => el.id === activeDrag.id,
      );
      if (element) {
        const timeMs = Math.round(latestPlayheadMs);
        if (resized.x !== activeDrag.baseTransform.x) {
          setAnimatableValue(element.id, "x", resized.x, timeMs);
        }
        if (resized.y !== activeDrag.baseTransform.y) {
          setAnimatableValue(element.id, "y", resized.y, timeMs);
        }
        switch (element.type) {
          case "rect":
            updateElement(element.id, {
              width: resized.size.width,
              height: resized.size.height,
            });
            break;
          case "ellipse":
            updateElement(element.id, {
              rx: resized.size.width / 2,
              ry: resized.size.height / 2,
            });
            break;
          case "text":
            updateElement(element.id, {
              fontSize: resized.size.height / TEXT_HEIGHT_FACTOR,
            });
            break;
        }
      }
    },
    [setAnimatableValue, updateElement],
  );

  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) {
      return;
    }
    const handleWindowPointerMove = (event: PointerEvent): void => {
      const current = dragRef.current;
      if (!current) {
        return;
      }
      const next: DragState = {
        ...current,
        currentScene: screenToScene(
          clientToScreen(event.clientX, event.clientY),
          viewRef.current,
        ),
      };
      dragRef.current = next;
      setDrag(next);
    };
    const handleWindowPointerUp = (): void => {
      const current = dragRef.current;
      if (!current) {
        return;
      }
      dragRef.current = null;
      setDrag(null);
      commitDrag(current);
    };
    const handleWindowPointerCancel = (): void => {
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
    };
  }, [isDragging, clientToScreen, commitDrag]);

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target as Element;
    const scenePoint = screenToScene(
      clientToScreen(event.clientX, event.clientY),
      view,
    );
    const latestProject = useProjectStore.getState().project;

    const resizeId = target
      .closest("[data-resize-handle]")
      ?.getAttribute("data-resize-handle");
    if (resizeId) {
      const element = latestProject.elements.find((el) => el.id === resizeId);
      if (element) {
        const evaluated = evaluate(latestProject, playheadMs).elements.find(
          (el) => el.id === element.id,
        );
        const nextDrag: DragState = {
          kind: "resize",
          id: element.id,
          startScene: scenePoint,
          baseSize: getElementSize(element),
          baseTransform: evaluated
            ? { ...evaluated.transform }
            : { ...element.transform },
          currentScene: scenePoint,
        };
        dragRef.current = nextDrag;
        setDrag(nextDrag);
        return;
      }
    }

    const elementId = target
      .closest("[data-element-id]")
      ?.getAttribute("data-element-id");
    if (elementId) {
      const element = latestProject.elements.find((el) => el.id === elementId);
      select(elementId);
      if (element) {
        // The drag starts from the value currently on screen (the evaluated
        // value at the playhead), not the masked base transform.
        const evaluated = evaluate(latestProject, playheadMs).elements.find(
          (el) => el.id === element.id,
        );
        const nextDrag: DragState = {
          kind: "move",
          id: element.id,
          startScene: scenePoint,
          base: evaluated
            ? { ...evaluated.transform }
            : { ...element.transform },
          currentScene: scenePoint,
        };
        dragRef.current = nextDrag;
        setDrag(nextDrag);
      }
      return;
    }

    select(null);
  }

  return (
    <section
      aria-label="Canvas"
      className="relative flex min-h-[16rem] min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(circle, #333333 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />
      <div
        data-testid="canvas-scroll-container"
        className="relative flex flex-1 items-start overflow-auto p-6"
      >
        {project.elements.length === 0 ? (
          <div className="m-auto text-center">
            <p className="text-sm font-medium text-neutral-400">Canvas</p>
            <p className="mt-1 text-xs text-neutral-500">
              Use the Rect, Ellipse, or Text buttons in the toolbar above to
              add your first element.
            </p>
          </div>
        ) : (
          <div
            ref={surfaceRef}
            data-testid="canvas-surface"
            className="relative mx-auto shrink-0 select-none [&>svg]:block"
            style={{ width: canvasWidth, height: canvasHeight }}
            onPointerDown={handlePointerDown}
          >
            <SceneRenderer project={displayProject} scene={displayScene} />
            {selectedDisplay && selectedSceneElement && selectedSize ? (
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                width={canvasWidth}
                height={canvasHeight}
                viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
              >
                <g
                  data-testid="selection-overlay-group"
                  transform={composeElementTransform(
                    selectedSceneElement.transform,
                    selectedSize,
                  )}
                >
                  <rect
                    data-testid="selection-box"
                    vectorEffect="non-scaling-stroke"
                    x={0}
                    y={0}
                    width={selectedSize.width}
                    height={selectedSize.height}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={1.5}
                  />
                </g>
                {(() => {
                  const handleCenter = transformLocalPoint(
                    selectedSceneElement.transform,
                    selectedSize,
                    { x: selectedSize.width, y: selectedSize.height },
                  );
                  return (
                    <rect
                      x={handleCenter.x - 4}
                      y={handleCenter.y - 4}
                      width={8}
                      height={8}
                      transform={
                        selectedSceneElement.transform.rotation !== 0
                          ? `rotate(${selectedSceneElement.transform.rotation} ${handleCenter.x} ${handleCenter.y})`
                          : undefined
                      }
                      fill="#38bdf8"
                      className="pointer-events-auto cursor-nwse-resize"
                      data-resize-handle={selectedDisplay.id}
                    />
                  );
                })()}
              </svg>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
