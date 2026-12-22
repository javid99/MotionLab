import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import TimelineStrip from "./TimelineStrip";
import { useEditorStore } from "@/editor/editorStore";
import { useProjectStore } from "@/editor/projectStore";
import { evaluate } from "@/engine/evaluator";
import { createElement, createKeyframe, createProject } from "@/project/defaults";
import { FakeScheduler } from "../../../tests/helpers/fakeScheduler";
import { EASINGS, type Project } from "@/project/model";

function makeProject(): Project {
  return createProject({
    durationMs: 5000,
    elements: [
      createElement("rect", {
        name: "Box",
        transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
        keyframes: [
          createKeyframe("x", 1000, 10),
          createKeyframe("x", 3000, 30),
          createKeyframe("opacity", 2000, 0.5),
        ],
      }),
    ],
  });
}

function resetStores(project: Project = makeProject()): void {
  useProjectStore.setState({ project });
  useEditorStore.setState({
    playheadMs: 0,
    selectedElementId: null,
    selectedKeyframe: null,
  });
}

beforeEach(() => resetStores());

function pointer(
  type: "pointerdown" | "pointermove" | "pointerup",
  target: Element,
  x: number,
  y = 0,
): void {
  fireEvent(target, new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
}

/** jsdom rects are all-zero; mock a 1000px-wide lane for deterministic mapping. */
function mockLaneRects(container: HTMLElement, width = 1000, left = 0): void {
  const targets = [
    container.querySelector('[data-testid="time-ruler"]'),
    ...container.querySelectorAll("[data-lane]"),
  ].filter((el): el is Element => el !== null);
  for (const el of targets) {
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      left,
      top: 0,
      right: left + width,
      bottom: 20,
      width,
      height: 20,
      x: left,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
  }
}

function xLane(container: HTMLElement): Element {
  const lane = container.querySelector(
    '[data-lane][data-property="x"]',
  );
  if (!lane) throw new Error("x lane not rendered");
  return lane;
}

describe("TimelineStrip — static structure", () => {
  it("renders the ruler, readout, and playback controls", () => {
    render(<TimelineStrip />);

    expect(screen.getByTestId("time-ruler")).toBeInTheDocument();
    expect(screen.getByTestId("playhead-readout")).toHaveTextContent(
      "0 / 5000 ms",
    );
    for (const label of ["Play", "Pause", "Stop"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("renders a lane per animatable property with keyframe diamonds positioned by time", () => {
    const { container } = render(<TimelineStrip />);

    const lanes = container.querySelectorAll("[data-lane]");
    expect(lanes).toHaveLength(6); // ANIMATABLE_PROPERTIES per element

    const rect = container.querySelector('[data-testid="playhead-readout"]');
    expect(rect).toBeInTheDocument();
    // x@1000/5000 → 20%, x@3000/5000 → 60%, opacity@2000/5000 → 40%.
    const diamonds = [...container.querySelectorAll("[data-keyframe-id]")];
    const lefts = diamonds.map((d) => (d as HTMLElement).style.left);
    expect(lefts).toEqual(["20%", "60%", "40%"]);
  });

  it("renders the empty state for a project without elements", () => {
    resetStores(createProject());
    render(<TimelineStrip />);

    expect(screen.getByText(/No keyframes yet/)).toBeInTheDocument();
    expect(screen.getByTestId("playhead-readout")).toHaveTextContent(
      "0 / 5000 ms",
    );
  });

  it("reflects the current playhead position and value", () => {
    useEditorStore.setState({ playheadMs: 1250 });
    render(<TimelineStrip />);

    expect(screen.getByTestId("playhead-readout")).toHaveTextContent(
      "1250 / 5000 ms",
    );
    expect(screen.getByTestId("playhead-line").style.left).toBe("25%");
  });
});

describe("TimelineStrip — scrubbing", () => {
  it("scrubs via pointer down and drag on the ruler (Scrub semantics)", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const ruler = screen.getByTestId("time-ruler");
    const project = useProjectStore.getState().project;

    pointer("pointerdown", ruler, 250); // 0.25 → 1250 ms
    expect(useEditorStore.getState().playheadMs).toBe(1250);

    pointer("pointermove", ruler, 500); // 0.5 → 2500 ms
    expect(useEditorStore.getState().playheadMs).toBe(2500);

    pointer("pointerup", ruler, 0);
    pointer("pointermove", ruler, 999); // scrub drag ended → no further updates
    expect(useEditorStore.getState().playheadMs).toBe(2500);
    // Persistent project data untouched by scrubbing.
    expect(useProjectStore.getState().project).toBe(project);
  });

  it("clamps scrubbing to [0, durationMs]", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const ruler = screen.getByTestId("time-ruler");

    pointer("pointerdown", ruler, -100);
    expect(useEditorStore.getState().playheadMs).toBe(0);

    pointer("pointermove", ruler, 5000);
    expect(useEditorStore.getState().playheadMs).toBe(5000);
  });

  it("scrubbing pauses active playback", () => {
    const scheduler = new FakeScheduler();
    const { container } = render(<TimelineStrip scheduler={scheduler} />);
    mockLaneRects(container);
    const ruler = screen.getByTestId("time-ruler");

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(scheduler.hasPendingFrame).toBe(true);
    pointer("pointerdown", ruler, 250);

    expect(scheduler.hasPendingFrame).toBe(false);
    expect(useEditorStore.getState().playheadMs).toBe(1250);
  });
});

describe("TimelineStrip — transport controls", () => {
  it("play schedules frames and advances the playhead; pause and stop work", () => {
    const scheduler = new FakeScheduler();
    const project = useProjectStore.getState().project;
    render(<TimelineStrip scheduler={scheduler} />);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(scheduler.hasPendingFrame).toBe(true);
    scheduler.advance(1000);
    expect(useEditorStore.getState().playheadMs).toBe(1000);

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(scheduler.hasPendingFrame).toBe(false);
    expect(useEditorStore.getState().playheadMs).toBe(1000);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    scheduler.advance(500);
    expect(useEditorStore.getState().playheadMs).toBe(1500);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(useEditorStore.getState().playheadMs).toBe(0);
    // Playback frames never write the persistent project document.
    expect(useProjectStore.getState().project).toBe(project);
  });

  it("repeated play does not create concurrent loops", () => {
    const scheduler = new FakeScheduler();
    render(<TimelineStrip scheduler={scheduler} />);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    const scheduled = scheduler.scheduledHandles.length;
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));

    expect(scheduler.scheduledHandles).toHaveLength(scheduled);
  });

  it("disposes the controller on unmount, cancelling the pending frame", () => {
    const scheduler = new FakeScheduler();
    const { unmount } = render(<TimelineStrip scheduler={scheduler} />);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    unmount();

    expect(scheduler.hasPendingFrame).toBe(false);
    expect(scheduler.cancelledHandles).toHaveLength(1);
  });
});

describe("TimelineStrip — keyframe editing", () => {
  it("adds a keyframe on lane click with the current evaluated value", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const before = useProjectStore.getState().project;
    const lane = xLane(container);

    // x track has keyframes at 1000 and 3000; click the empty area at 0.5.
    pointer("pointerdown", lane, 500);

    const track = useProjectStore
      .getState()
      .project.elements[0].keyframes.filter((k) => k.property === "x");
    expect(track).toHaveLength(3);
    const added = track.find((k) => k.timeMs === 2500);
    expect(added).toBeDefined();
    expect(added?.value).toBe(25); // x at 2500 ms: 10 + (30−10)·0.75
    // One committed change: one new keyframe on top of the previous document.
    expect(
      useProjectStore.getState().project.elements[0].keyframes,
    ).toHaveLength(before.elements[0].keyframes.length + 1);
  });

  it("does not duplicate a keyframe when clicking an occupied time", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const lane = xLane(container);

    pointer("pointerdown", lane, 100); // 0.1 → 500 ms (empty) → added
    pointer("pointerdown", lane, 100); // 500 ms now occupied → rejected

    const track = useProjectStore
      .getState()
      .project.elements[0].keyframes.filter((k) => k.property === "x");
    expect(track.map((k) => k.timeMs)).toEqual([500, 1000, 3000]);
  });

  it("moves a keyframe on drag and commits once on pointer up", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const lane = xLane(container);
    const diamond = container.querySelector(
      '[data-testid^="keyframe-"]',
    ) as HTMLElement;
    const keyframeId = diamond.dataset.keyframeId as string;
    const storeKeyframe = () =>
      useProjectStore
        .getState()
        .project.elements[0].keyframes.find((k) => k.id === keyframeId);

    pointer("pointerdown", diamond, 100); // grab the keyframe at 1000 ms
    pointer("pointermove", lane, 400); // drag to 0.4 → 2000 ms

    // In-flight: store untouched until commit.
    expect(storeKeyframe()?.timeMs).toBe(1000);
    // Visual preview follows the drag.
    expect(diamond.style.left).toBe("40%");

    pointer("pointerup", lane, 0);

    expect(storeKeyframe()?.timeMs).toBe(2000);
    expect(storeKeyframe()?.value).toBe(10);
    const track = useProjectStore
      .getState()
      .project.elements[0].keyframes.filter((k) => k.property === "x");
    expect(track.map((k) => k.timeMs)).toEqual([2000, 3000]);
  });

  it("rejects moves onto occupied times without changing the store", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const lane = xLane(container);
    const diamonds = [
      ...container.querySelectorAll("[data-keyframe-id]"),
    ] as HTMLElement[];
    const first = diamonds[0]; // x @ 1000
    const before = useProjectStore.getState().project;

    pointer("pointerdown", first, 100);
    pointer("pointermove", lane, 600); // 0.6 → 3000 ms — occupied by the other x keyframe
    pointer("pointerup", lane, 0);

    expect(useProjectStore.getState().project).toBe(before);
  });
});

describe("TimelineStrip — keyframe selection & easing selector", () => {
  it("selects a keyframe without changing its time when pointer movement is below threshold", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const diamond = container.querySelector(
      '[data-testid^="keyframe-"]',
    ) as HTMLElement;
    const keyframeId = diamond.dataset.keyframeId as string;

    // Click at 198 (2px off 200) and nudge 2px (< 4px threshold).
    pointer("pointerdown", diamond, 198);
    pointer("pointermove", diamond, 200);
    pointer("pointerup", diamond, 200);

    expect(useEditorStore.getState().selectedKeyframe).toEqual({
      elementId: useProjectStore.getState().project.elements[0].id,
      keyframeId,
    });
    expect(diamond.getAttribute("data-selected")).toBe("true");
    const kf = useProjectStore
      .getState()
      .project.elements[0].keyframes.find((k) => k.id === keyframeId);
    expect(kf?.timeMs).toBe(1000);
  });

  it("cancels an in-flight keyframe drag on pointercancel without committing", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const lane = xLane(container);
    const diamond = container.querySelector(
      '[data-testid^="keyframe-"]',
    ) as HTMLElement;
    const keyframeId = diamond.dataset.keyframeId as string;

    pointer("pointerdown", diamond, 200);
    pointer("pointermove", lane, 400);
    fireEvent(lane, new MouseEvent("pointercancel", { bubbles: true }));

    const kf = useProjectStore
      .getState()
      .project.elements[0].keyframes.find((k) => k.id === keyframeId);
    expect(kf?.timeMs).toBe(1000);
  });

  it("displays and updates only the selected keyframe's easing using EASINGS", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    expect(screen.queryByRole("combobox", { name: "Keyframe easing" })).toBeNull();

    const diamonds = [
      ...container.querySelectorAll("[data-keyframe-id]"),
    ] as HTMLElement[];
    const first = diamonds[0]; // x @ 1000 ms (not last in x track)
    const second = diamonds[1]; // x @ 3000 ms (last in x track)
    const third = diamonds[2]; // opacity @ 2000 ms

    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);

    const select = screen.getByRole("combobox", {
      name: "Keyframe easing",
    }) as HTMLSelectElement;
    expect(select.value).toBe("linear");
    expect([...select.options].map((o) => o.value)).toEqual([...EASINGS]);
    expect(screen.queryByTestId("last-keyframe-hint")).toBeNull();

    fireEvent.change(select, { target: { value: "ease-in" } });

    const keyframes = useProjectStore.getState().project.elements[0].keyframes;
    expect(
      keyframes.find((k) => k.id === first.dataset.keyframeId)?.easing,
    ).toBe("ease-in");
    expect(
      keyframes.find((k) => k.id === second.dataset.keyframeId)?.easing,
    ).toBe("linear");
    expect(
      keyframes.find((k) => k.id === third.dataset.keyframeId)?.easing,
    ).toBe("linear");
  });

  it("handles the last keyframe in a track consistently with an informational cue", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const diamonds = [
      ...container.querySelectorAll("[data-keyframe-id]"),
    ] as HTMLElement[];
    const lastX = diamonds[1]; // x @ 3000 ms (last in x track)

    pointer("pointerdown", lastX, 600);
    pointer("pointerup", lastX, 600);

    expect(screen.getByTestId("last-keyframe-hint")).toHaveTextContent(
      "Last keyframe (no outgoing segment)",
    );
    const select = screen.getByRole("combobox", {
      name: "Keyframe easing",
    }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "ease-out" } });
    expect(
      useProjectStore
        .getState()
        .project.elements[0].keyframes.find(
          (k) => k.id === lastX.dataset.keyframeId,
        )?.easing,
    ).toBe("ease-out");
  });

  it("clears stale selectedKeyframe when keyframe is removed, element is deleted, or project changes", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const element = useProjectStore.getState().project.elements[0];
    const first = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;
    const kfId = first.dataset.keyframeId as string;

    // 1. Remove keyframe externally.
    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);
    expect(useEditorStore.getState().selectedKeyframe).not.toBeNull();
    act(() => {
      useProjectStore.getState().removeKeyframe(element.id, kfId);
    });
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Keyframe easing" })).toBeNull();

    // 2. Delete owning element externally.
    const remaining = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;
    pointer("pointerdown", remaining, 600);
    pointer("pointerup", remaining, 600);
    expect(useEditorStore.getState().selectedKeyframe).not.toBeNull();
    act(() => {
      useProjectStore.getState().removeElement(element.id);
    });
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();

    // 3. Load a different project.
    const nextProject = makeProject();
    act(() => {
      useProjectStore.getState().setProject(nextProject);
    });
    const nextDiamond = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;
    pointer("pointerdown", nextDiamond, 200);
    pointer("pointerup", nextDiamond, 200);
    expect(useEditorStore.getState().selectedKeyframe).not.toBeNull();
    act(() => {
      useProjectStore.getState().setProject(createProject());
    });
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();
  });

  it("reflects updated easing in animation evaluation during playback", () => {
    const scheduler = new FakeScheduler();
    const { container } = render(<TimelineStrip scheduler={scheduler} />);
    mockLaneRects(container);
    const first = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;

    // Segment is x: 10 (1000 ms) -> 30 (3000 ms). Midpoint at 2000 ms:
    // linear = 20, ease-in ≈ 16.308.
    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);
    fireEvent.change(
      screen.getByRole("combobox", { name: "Keyframe easing" }),
      { target: { value: "ease-in" } },
    );

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    scheduler.advance(2000);

    const playheadMs = useEditorStore.getState().playheadMs;
    expect(playheadMs).toBe(2000);
    const evaluated = evaluate(
      useProjectStore.getState().project,
      playheadMs,
    ).elements[0];
    expect(evaluated.transform.x).toBeLessThan(17);
    expect(evaluated.transform.x).toBeGreaterThan(16);
  });
});

describe("TimelineStrip — direct keyframe deletion", () => {
  it("renders accessible keyframe diamonds with property and time in aria-label", () => {
    const { container } = render(<TimelineStrip />);
    const first = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;

    expect(first).toHaveAttribute("role", "button");
    expect(first).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(first.getAttribute("aria-label")).toContain("x");
    expect(first.getAttribute("aria-label")).toContain("1000 ms");
  });

  it("deletes the selected keyframe with Delete, clears selection, and focuses timeline-body", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const diamonds = [
      ...container.querySelectorAll("[data-keyframe-id]"),
    ] as HTMLElement[];
    const first = diamonds[0];
    const firstId = first.dataset.keyframeId as string;

    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "Delete" });

    const remaining = useProjectStore.getState().project.elements[0].keyframes;
    expect(remaining.some((k) => k.id === firstId)).toBe(false);
    expect(remaining).toHaveLength(2);
    expect(useProjectStore.getState().project.elements).toHaveLength(1);
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("timeline-body"));

    // Subsequent Delete on timeline-body does nothing.
    fireEvent.keyDown(screen.getByTestId("timeline-body"), { key: "Delete" });
    expect(useProjectStore.getState().project.elements[0].keyframes).toHaveLength(
      2,
    );
  });

  it("deletes the selected keyframe with Backspace", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    const diamonds = [
      ...container.querySelectorAll("[data-keyframe-id]"),
    ] as HTMLElement[];
    const second = diamonds[1];
    const secondId = second.dataset.keyframeId as string;

    pointer("pointerdown", second, 600);
    pointer("pointerup", second, 600);
    fireEvent.keyDown(second, { key: "Backspace" });

    const remaining = useProjectStore.getState().project.elements[0].keyframes;
    expect(remaining.some((k) => k.id === secondId)).toBe(false);
    expect(remaining).toHaveLength(2);
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("timeline-body"));
  });

  it("deletes the selected keyframe via the visible Delete keyframe button", () => {
    const { container } = render(<TimelineStrip />);
    mockLaneRects(container);
    expect(screen.queryByTestId("delete-keyframe-button")).toBeNull();

    const first = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;
    const firstId = first.dataset.keyframeId as string;

    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);

    fireEvent.click(screen.getByRole("button", { name: "Delete selected keyframe" }));

    const remaining = useProjectStore.getState().project.elements[0].keyframes;
    expect(remaining.some((k) => k.id === firstId)).toBe(false);
    expect(remaining).toHaveLength(2);
    expect(useEditorStore.getState().selectedKeyframe).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("timeline-body"));
  });

  it("does nothing on Delete or Backspace when no keyframe is selected", () => {
    render(<TimelineStrip />);
    const before = useProjectStore.getState().project;
    const body = screen.getByTestId("timeline-body");

    fireEvent.keyDown(body, { key: "Delete" });
    fireEvent.keyDown(body, { key: "Backspace" });

    expect(useProjectStore.getState().project).toBe(before);
  });

  it("does not delete a keyframe when focus is in an input, textarea, select, or contentEditable element", () => {
    const { container } = render(
      <div>
        <input aria-label="Test input" />
        <textarea aria-label="Test textarea" />
        <div contentEditable suppressContentEditableWarning data-testid="editable-div">
          hello
        </div>
        <TimelineStrip />
      </div>,
    );
    mockLaneRects(container);
    const first = container.querySelector(
      "[data-keyframe-id]",
    ) as HTMLElement;

    pointer("pointerdown", first, 200);
    pointer("pointerup", first, 200);
    const before = useProjectStore.getState().project;

    const select = screen.getByRole("combobox", { name: "Keyframe easing" });
    for (const target of [
      screen.getByLabelText("Test input"),
      screen.getByLabelText("Test textarea"),
      select,
      screen.getByTestId("editable-div"),
    ]) {
      fireEvent.keyDown(target, { key: "Delete" });
      fireEvent.keyDown(target, { key: "Backspace" });
      expect(useProjectStore.getState().project).toBe(before);
    }

    // Even if a child inside timeline-body is contentEditable, guard blocks deletion.
    const body = screen.getByTestId("timeline-body");
    const nestedInput = document.createElement("input");
    body.appendChild(nestedInput);
    fireEvent.keyDown(nestedInput, { key: "Delete" });
    fireEvent.keyDown(nestedInput, { key: "Backspace" });
    expect(useProjectStore.getState().project).toBe(before);
  });
});

describe("TimelineStrip — ruler label alignment and right-edge spacing", () => {
  it("anchors first and last ruler labels inside the ruler bounds and aligns playhead-overlay with pr-4", () => {
    render(<TimelineStrip />);

    const ruler = screen.getByTestId("time-ruler");
    const ticks = [...ruler.querySelectorAll("span")];
    expect(ticks.map((t) => t.textContent)).toEqual([
      "0",
      "1250",
      "2500",
      "3750",
      "5000",
    ]);

    expect(ticks[0].className).toContain("translate-x-0");
    expect(ticks[0].className).not.toContain("-translate-x-1/2");
    for (const interior of ticks.slice(1, -1)) {
      expect(interior.className).toContain("-translate-x-1/2");
    }
    expect(ticks[4].className).toContain("-translate-x-full");
    expect(ticks[4].className).not.toContain("-translate-x-1/2");

    expect(screen.getByTestId("timeline-tracks-container").className).toContain(
      "pr-4",
    );
    expect(screen.getByTestId("playhead-overlay").className).toContain("right-4");
    expect(screen.getByTestId("playhead-overlay").className).not.toContain(
      "right-0",
    );
  });

  it("selects an element when clicking its Timeline row header without mutating playhead or project", () => {
    useEditorStore.setState({ playheadMs: 1200, selectedElementId: null });
    render(<TimelineStrip />);
    const beforeProject = useProjectStore.getState().project;
    const element = beforeProject.elements[0];

    const rowButton = screen.getByRole("button", {
      name: `Select element ${element.name}`,
    });
    expect(rowButton).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(rowButton);

    expect(useEditorStore.getState().selectedElementId).toBe(element.id);
    expect(rowButton).toHaveAttribute("aria-pressed", "true");
    expect(useEditorStore.getState().playheadMs).toBe(1200);
    expect(useProjectStore.getState().project).toBe(beforeProject);
  });
});
