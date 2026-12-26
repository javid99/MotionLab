/**
 * Pure JSON serialization and validated parsing for MotionLab project
 * documents (T18). No React, DOM, store, or persistence dependencies.
 * Reuses the existing runtime validator (`validateProject`) per ADR-004.
 */

import type { Project } from "@/project/model";
import { validateProject } from "@/project/validate";

/**
 * Serializes a complete `Project` document as pretty-printed JSON without
 * mutating the input.
 */
export function serializeProjectJson(project: Project): string {
  return JSON.stringify(project, null, 2);
}

/**
 * Parses a JSON string and validates it against the runtime `Project` model.
 * Throws a descriptive `Error` on malformed JSON and `ProjectValidationError`
 * when the parsed value violates project invariants.
 */
export function parseProjectJson(text: string): Project {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new Error("Invalid JSON file: could not parse JSON", { cause });
  }
  return validateProject(parsed);
}
