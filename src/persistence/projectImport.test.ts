import { describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { createElement, createKeyframe, createProject } from "@/project/defaults";
import { serializeProjectJson } from "@/project/json";
import { ProjectValidationError } from "@/project/validate";
import {
  createProjectRepository,
  type ProjectRepository,
} from "./projectRepository";
import { importProjectFromJson } from "./projectImport";

let dbCounter = 0;

function makeSetup(): {
  repository: ProjectRepository;
  verify: ProjectRepository;
} {
  dbCounter += 1;
  const dbName = `motionlab-import-${dbCounter}`;
  return {
    repository: createProjectRepository(dbName),
    verify: createProjectRepository(dbName),
  };
}

function makeProject(name: string) {
  return createProject({
    name,
    elements: [
      createElement("rect", {
        name: "Box",
        keyframes: [
          createKeyframe("x", 0, 20, "linear"),
          createKeyframe("x", 1000, 180, "ease-out"),
        ],
      }),
    ],
  });
}

describe("importProjectFromJson", () => {
  it("preserves the original id when there is no collision and round-trips all fields", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Imported");

    const imported = await importProjectFromJson(
      serializeProjectJson(project),
      repository,
    );

    expect(imported.id).toBe(project.id);
    expect(JSON.stringify(imported)).toBe(JSON.stringify(project));
    const stored = await verify.get(project.id);
    expect(JSON.stringify(stored)).toBe(JSON.stringify(project));
  });

  it("mints a fresh UUID on id collision and leaves the existing project untouched", async () => {
    const { repository, verify } = makeSetup();
    const existing = makeProject("Existing");
    await repository.put(existing);

    const incoming = {
      ...structuredClone(existing),
      name: "Incoming Copy",
      elements: [createElement("ellipse", { name: "Oval" })],
    };

    const imported = await importProjectFromJson(
      serializeProjectJson(incoming),
      repository,
    );

    expect(imported.id).not.toBe(existing.id);
    expect(imported.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(imported).toEqual({ ...incoming, id: imported.id });

    const storedOriginal = await verify.get(existing.id);
    expect(JSON.stringify(storedOriginal)).toBe(JSON.stringify(existing));
    const storedImported = await verify.get(imported.id);
    expect(JSON.stringify(storedImported)).toBe(JSON.stringify(imported));
    expect(await verify.list()).toHaveLength(2);
  });

  it("rejects malformed JSON without calling repository.get or repository.put", async () => {
    const { repository } = makeSetup();
    const getSpy = vi.spyOn(repository, "get");
    const putSpy = vi.spyOn(repository, "put");

    await expect(
      importProjectFromJson("{ not json", repository),
    ).rejects.toThrow(/Invalid JSON file/);

    expect(getSpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it("rejects invalid project structure without calling repository.get or repository.put", async () => {
    const { repository } = makeSetup();
    const getSpy = vi.spyOn(repository, "get");
    const putSpy = vi.spyOn(repository, "put");

    await expect(
      importProjectFromJson(JSON.stringify({ id: "", name: "Bad" }), repository),
    ).rejects.toThrow(ProjectValidationError);

    expect(getSpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it("propagates repository.get failures and leaves stored data untouched", async () => {
    const { repository, verify } = makeSetup();
    const existing = makeProject("Safe");
    await repository.put(existing);
    const failing: ProjectRepository = {
      ...repository,
      get: () => Promise.reject(new Error("read failed")),
    };

    await expect(
      importProjectFromJson(serializeProjectJson(makeProject("New")), failing),
    ).rejects.toThrow("read failed");

    expect(await verify.list()).toHaveLength(1);
    expect(JSON.stringify(await verify.get(existing.id))).toBe(
      JSON.stringify(existing),
    );
  });

  it("propagates repository.put failures and leaves stored data untouched", async () => {
    const { repository, verify } = makeSetup();
    const existing = makeProject("Safe");
    await repository.put(existing);
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("write failed")),
    };

    await expect(
      importProjectFromJson(serializeProjectJson(makeProject("New")), failing),
    ).rejects.toThrow("write failed");

    expect(await verify.list()).toHaveLength(1);
    expect(JSON.stringify(await verify.get(existing.id))).toBe(
      JSON.stringify(existing),
    );
  });
});
