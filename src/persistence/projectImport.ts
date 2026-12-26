/**
 * Project JSON import workflow (T18). Parses and validates untrusted JSON
 * before touching the repository, and applies the approved ID collision
 * policy:
 * - Preserve the imported project's original `id` when absent in storage.
 * - Generate a fresh UUID via `createId()` when that `id` already exists,
 *   preserving every other field verbatim so existing projects are never
 *   overwritten.
 *
 * Independent of React, Next.js, and Zustand; accesses storage solely
 * through the `ProjectRepository` abstraction.
 */

import { createId } from "@/lib/id";
import type { Project } from "@/project/model";
import { parseProjectJson } from "@/project/json";
import type { ProjectRepository } from "./projectRepository";

export async function importProjectFromJson(
  rawJson: string,
  repository: ProjectRepository,
): Promise<Project> {
  const parsed = parseProjectJson(rawJson);
  const existing = await repository.get(parsed.id);
  const toStore =
    existing !== null
      ? { ...structuredClone(parsed), id: createId() }
      : parsed;
  await repository.put(toStore);
  return toStore;
}
