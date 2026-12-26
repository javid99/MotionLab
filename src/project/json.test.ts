import { describe, expect, it } from "vitest";
import { createElement, createKeyframe, createProject } from "@/project/defaults";
import { ProjectValidationError } from "@/project/validate";
import { parseProjectJson, serializeProjectJson } from "./json";

function makeSampleProject() {
  const rect = createElement("rect", {
    name: "Hero Box",
    keyframes: [
      createKeyframe("x", 0, 100, "linear"),
      createKeyframe("x", 1500, 320, "ease-in-out"),
    ],
  });
  const ellipse = createElement("ellipse", { name: "Dot" });
  const text = createElement("text", { name: "Title", text: "MotionLab" });
  return createProject({
    name: "Sample Export",
    elements: [rect, ellipse, text],
  });
}

describe("serializeProjectJson / parseProjectJson", () => {
  it("serializes the complete project without mutating the source", () => {
    const project = makeSampleProject();
    const before = structuredClone(project);

    const json = serializeProjectJson(project);

    expect(project).toEqual(before);
    expect(JSON.parse(json)).toEqual(project);
    expect(json).toContain("\n  ");
  });

  it("round-trips a valid project identically", () => {
    const project = makeSampleProject();

    const parsed = parseProjectJson(serializeProjectJson(project));

    expect(JSON.stringify(parsed)).toBe(JSON.stringify(project));
  });

  it("throws a descriptive error for malformed JSON", () => {
    expect(() => parseProjectJson("{ bad")).toThrow(/Invalid JSON file/);
    expect(() => parseProjectJson("")).toThrow(/Invalid JSON file/);
  });

  it("throws ProjectValidationError for structurally invalid projects", () => {
    expect(() => parseProjectJson(JSON.stringify({}))).toThrow(
      ProjectValidationError,
    );

    const base = makeSampleProject();
    const badType = {
      ...base,
      elements: [{ ...base.elements[0], type: "triangle" }],
    };
    expect(() => parseProjectJson(JSON.stringify(badType))).toThrow(
      ProjectValidationError,
    );

    const duplicateTime = {
      ...base,
      elements: [
        {
          ...base.elements[0],
          keyframes: [
            createKeyframe("x", 500, 10, "linear"),
            createKeyframe("x", 500, 20, "linear"),
          ],
        },
      ],
    };
    expect(() => parseProjectJson(JSON.stringify(duplicateTime))).toThrow(
      ProjectValidationError,
    );

    const badEasing = {
      ...base,
      elements: [
        {
          ...base.elements[0],
          keyframes: [{ ...base.elements[0].keyframes[0], easing: "bounce" }],
        },
      ],
    };
    expect(() => parseProjectJson(JSON.stringify(badEasing))).toThrow(
      ProjectValidationError,
    );
  });
});
