import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "fake-indexeddb/auto";

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import ProjectList from "./ProjectList";
import {
  createProjectRepository,
  type ProjectRepository,
} from "@/persistence/projectRepository";
import { createElement, createKeyframe, createProject } from "@/project/defaults";
import { serializeProjectJson } from "@/project/json";
import { useProjectStore } from "@/editor/projectStore";
import type { Project } from "@/project/model";
import * as exportActions from "@/components/editor/exportActions";

/**
 * Integration tests: the real repository backed by fake-indexeddb, with a
 * unique database per test (isolation without mocks). This exercises the
 * actual persistence + runtime-validation path the screen uses in production.
 */

let dbCounter = 0;

function makeSetup(): {
  repository: ProjectRepository;
  verify: ProjectRepository;
} {
  dbCounter += 1;
  const dbName = `motionlab-projectlist-${dbCounter}`;
  const repository = createProjectRepository(dbName);
  return { repository, verify: createProjectRepository(dbName) };
}

async function seed(repository: ProjectRepository, projects: Project[]): Promise<void> {
  for (const project of projects) {
    await repository.put(project);
  }
}

function makeProject(name: string): Project {
  return createProject({
    name,
    elements: [createElement("rect", { name: "Box" })],
  });
}

beforeEach(() => {
  useProjectStore.setState({ project: createProject() });
  pushMock.mockReset();
});

describe("ProjectList — loading, empty, and list states", () => {
  it("shows a loading state before the list resolves", async () => {
    const { repository } = makeSetup();
    render(<ProjectList repository={repository} />);

    expect(screen.getByTestId("projects-loading")).toBeInTheDocument();
    await screen.findByText("No projects yet.");
  });

  it("renders saved projects from the repository with Open links", async () => {
    const { repository } = makeSetup();
    const project = makeProject("Intro animation");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    const item = await screen.findByText("Intro animation");
    expect(item).toBeInTheDocument();

    const openLink = screen.getByRole("link", { name: "Open Intro animation" });
    expect(openLink).toHaveAttribute("href", `/editor?id=${project.id}`);
    expect(screen.getByText("1 element")).toBeInTheDocument();
  });

  it("shows an intentional empty state when no projects exist", async () => {
    const { repository } = makeSetup();
    render(<ProjectList repository={repository} />);

    expect(await screen.findByTestId("projects-empty")).toHaveTextContent(
      "No projects yet.",
    );
  });

  it("shows an error state and no fabricated data when a stored record is invalid", async () => {
    const { repository } = makeSetup();
    const project = makeProject("Broken");
    const invalid = {
      ...project,
      elements: [{ ...project.elements[0], type: "triangle" }],
    };
    await repository.put(invalid as Project);
    render(<ProjectList repository={repository} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toBeInTheDocument();
    expect(screen.queryByText("Broken")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry loading projects" })).toBeInTheDocument();
  });

  it("does not mutate persisted project data while listing", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Untouched");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    await screen.findByText("Untouched");
    await waitFor(async () => {
      expect(await verify.get(project.id)).toEqual(project);
    });
  });
});

describe("ProjectList — create", () => {
  it("offers a create action in the empty state that persists a valid project and opens the editor", async () => {
    const { repository, verify } = makeSetup();
    render(<ProjectList repository={repository} />);

    const emptyState = await screen.findByTestId("projects-empty");
    fireEvent.click(
      within(emptyState).getByRole("button", {
        name: "Create your first project",
      }),
    );

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledTimes(1);
    });
    const pushedUrl = pushMock.mock.calls[0][0] as string;
    expect(pushedUrl).toMatch(/^\/editor\?id=/);
    const createdId = pushedUrl.split("id=")[1];

    const stored = await verify.get(createdId);
    expect(stored).not.toBeNull();
    expect(stored?.name).toBe("Untitled project");
    expect(await verify.list()).toHaveLength(1);
  });

  it("offers a visible create action alongside existing projects", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Existing");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Create project" }));

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledTimes(1);
    });
    const createdId = (pushMock.mock.calls[0][0] as string).split("id=")[1];
    expect(createdId).not.toBe(project.id);
    expect(await verify.list()).toHaveLength(2);
    expect(await verify.get(createdId)).not.toBeNull();
  });

  it("does not navigate and surfaces an error when creation fails", async () => {
    const { repository } = makeSetup();
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("quota exceeded")),
    };
    render(<ProjectList repository={failing} />);

    const emptyState = await screen.findByTestId("projects-empty");
    fireEvent.click(
      within(emptyState).getByRole("button", {
        name: "Create your first project",
      }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Failed to create project");
    expect(alert).toHaveTextContent("quota exceeded");
    expect(pushMock).not.toHaveBeenCalled();
  });
});

describe("ProjectList — rename", () => {
  it("renames a project and persists the new name", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Original name");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename Original name" }));
    const input = screen.getByLabelText("Project name");
    expect(input).toHaveValue("Original name");
    fireEvent.change(input, { target: { value: "Renamed project" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name for Original name" }));

    expect(await screen.findByText("Renamed project")).toBeInTheDocument();
    await waitFor(async () => {
      const stored = await verify.get(project.id);
      expect(stored?.name).toBe("Renamed project");
    });
  });

  it("does not persist an empty or whitespace-only name", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Keep name");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename Keep name" }));
    fireEvent.change(screen.getByLabelText("Project name"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name for Keep name" }));

    await screen.findByText("Keep name");
    expect((await verify.get(project.id))?.name).toBe("Keep name");
  });

  it("can cancel renaming", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Cancel me");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename Cancel me" }));
    fireEvent.change(screen.getByLabelText("Project name"), {
      target: { value: "Changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel renaming Cancel me" }));

    expect(screen.queryByLabelText("Project name")).toBeNull();
    expect((await verify.get(project.id))?.name).toBe("Cancel me");
  });
});

describe("ProjectList — duplicate", () => {
  it("duplicates a project with a new id, name, and timestamps", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Master");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Duplicate Master" }));

    expect(await screen.findByText("Master copy")).toBeInTheDocument();
    const listed = await verify.list();
    expect(listed).toHaveLength(2);
    const copy = listed.find((p) => p.id !== project.id);
    expect(copy).toBeDefined();
    expect(copy?.name).toBe("Master copy");
    expect(copy?.elements).toEqual(project.elements);
    expect(copy?.createdAt).not.toBe(project.createdAt);
  });
});

describe("ProjectList — delete", () => {
  it("deletes a project and removes it from the list and repository", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Doomed");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Doomed" }));

    expect(await screen.findByTestId("projects-empty")).toBeInTheDocument();
    expect(await verify.get(project.id)).toBeNull();
  });

  it("handles deleting the current editor project gracefully", async () => {
    const { repository } = makeSetup();
    const project = makeProject("Currently open");
    await seed(repository, [project]);
    // The editor's persistent store currently holds this project.
    useProjectStore.setState({ project });
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Currently open" }));

    await screen.findByTestId("projects-empty");
    // The stale document is replaced, not left pointing at deleted data.
    expect(useProjectStore.getState().project.id).not.toBe(project.id);
    expect(useProjectStore.getState().project.name).toBe("Untitled project");
  });

  it("leaves the editor store alone when deleting an unrelated project", async () => {
    const { repository } = makeSetup();
    const current = makeProject("Current");
    useProjectStore.setState({ project: current });
    const other = makeProject("Other");
    await seed(repository, [other]);
    render(<ProjectList repository={repository} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Other" }));

    await screen.findByTestId("projects-empty");
    expect(useProjectStore.getState().project.id).toBe(current.id);
  });
});

describe("ProjectList — accessibility", () => {
  it("labels every action with the project name", async () => {
    const { repository } = makeSetup();
    const project = makeProject("Accessible");
    await seed(repository, [project]);
    render(<ProjectList repository={repository} />);

    const list = await screen.findByRole("list");
    const item = within(list).getByRole("listitem");
    for (const name of [
      `Open ${project.name}`,
      `Rename ${project.name}`,
      `Duplicate ${project.name}`,
      `Export ${project.name} as JSON`,
      `Delete ${project.name}`,
    ]) {
      expect(within(item).getByRole(name.startsWith("Open") ? "link" : "button", { name })).toBeInTheDocument();
    }
  });
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ProjectList — async error handling & concurrency guards", () => {
  it("keeps the existing project list visible when creation fails and supports dismissal", async () => {
    const { repository } = makeSetup();
    const existing = makeProject("Keep visible");
    await seed(repository, [existing]);
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("disk full")),
    };
    render(<ProjectList repository={failing} />);

    expect(await screen.findByText("Keep visible")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to create project");
    expect(alert).toHaveTextContent("disk full");
    expect(screen.getByText("Keep visible")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));
    expect(screen.queryByTestId("projects-action-error")).toBeNull();
  });

  it("handles rename failure by keeping the form open, preserving input, and re-enabling controls", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Original");
    await seed(repository, [project]);
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("write blocked")),
    };
    render(<ProjectList repository={failing} />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename Original" }));
    const input = screen.getByLabelText("Project name");
    fireEvent.change(input, { target: { value: "Attempted name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name for Original" }));

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to rename project");
    expect(alert).toHaveTextContent("write blocked");

    // Form stays open with entered text and controls re-enabled.
    expect(screen.getByLabelText("Project name")).toHaveValue("Attempted name");
    expect(
      screen.getByRole("button", { name: "Save name for Original" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Cancel renaming Original" }),
    ).not.toBeDisabled();
    expect((await verify.get(project.id))?.name).toBe("Original");
  });

  it("handles duplicate failure without adding a copy and re-enables controls", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Source");
    await seed(repository, [project]);
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("copy failed")),
    };
    render(<ProjectList repository={failing} />);

    fireEvent.click(await screen.findByRole("button", { name: "Duplicate Source" }));

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to duplicate project");
    expect(alert).toHaveTextContent("copy failed");
    expect(await verify.list()).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Duplicate Source" }),
    ).not.toBeDisabled();
  });

  it("handles delete failure without touching projectStore or removing the item", async () => {
    const { repository, verify } = makeSetup();
    const project = makeProject("Protected");
    await seed(repository, [project]);
    useProjectStore.setState({ project });
    const failing: ProjectRepository = {
      ...repository,
      delete: () => Promise.reject(new Error("delete denied")),
    };
    render(<ProjectList repository={failing} />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Protected" }));

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to delete project");
    expect(alert).toHaveTextContent("delete denied");
    expect(screen.getByText("Protected")).toBeInTheDocument();
    expect(useProjectStore.getState().project.id).toBe(project.id);
    expect(await verify.get(project.id)).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete Protected" }),
    ).not.toBeDisabled();
  });

  it("guards against rapid repeated clicks per project while allowing independent rows", async () => {
    const { repository } = makeSetup();
    const alpha = makeProject("Alpha");
    const beta = makeProject("Beta");
    await seed(repository, [alpha, beta]);

    const pendingAlpha = deferred<void>();
    const putSpy = vi.fn(async (p: Project) => {
      if (p.name === "Alpha copy") {
        await pendingAlpha.promise;
      }
      return repository.put(p);
    });
    const tracked: ProjectRepository = { ...repository, put: putSpy };
    render(<ProjectList repository={tracked} />);

    const dupAlpha = await screen.findByRole("button", {
      name: "Duplicate Alpha",
    });
    const dupBeta = screen.getByRole("button", { name: "Duplicate Beta" });

    // Rapid double click on Alpha before re-render.
    fireEvent.click(dupAlpha);
    fireEvent.click(dupAlpha);

    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(dupAlpha).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete Alpha" })).toBeDisabled();
    // Unrelated row Beta remains enabled and actionable.
    expect(dupBeta).not.toBeDisabled();
    fireEvent.click(dupBeta);
    await screen.findByText("Beta copy");

    pendingAlpha.resolve();
    expect(await screen.findByText("Alpha copy")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Duplicate Alpha" }),
    ).not.toBeDisabled();
  });

  it("clears a prior actionError when a subsequent action starts", async () => {
    const { repository } = makeSetup();
    const project = makeProject("Recover");
    await seed(repository, [project]);
    let failNext = true;
    const flaky: ProjectRepository = {
      ...repository,
      put: (p) =>
        failNext
          ? Promise.reject(new Error("temporary failure"))
          : repository.put(p),
    };
    render(<ProjectList repository={flaky} />);

    fireEvent.click(await screen.findByRole("button", { name: "Duplicate Recover" }));
    expect(await screen.findByTestId("projects-action-error")).toBeInTheDocument();

    failNext = false;
    fireEvent.click(screen.getByRole("button", { name: "Duplicate Recover" }));
    expect(await screen.findByText("Recover copy")).toBeInTheDocument();
    expect(screen.queryByTestId("projects-action-error")).toBeNull();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ProjectList — JSON export and import", () => {
  function makeJsonFile(content: string, name = "project.json"): File {
    return new File([content], name, { type: "application/json" });
  }

  function makeRichProject(name: string): Project {
    return createProject({
      name,
      elements: [
        createElement("rect", {
          name: "Box",
          keyframes: [
            createKeyframe("x", 0, 10, "linear"),
            createKeyframe("x", 2000, 300, "ease-in-out"),
          ],
        }),
        createElement("text", { name: "Label", text: "Hello" }),
      ],
    });
  }

  it("exports the complete project JSON with sanitized filename and MIME type without mutating it", async () => {
    const { repository } = makeSetup();
    const project = makeRichProject("My / Cool Project!");
    const snapshot = structuredClone(project);
    await seed(repository, [project]);
    const downloadSpy = vi
      .spyOn(exportActions, "downloadTextFile")
      .mockImplementation(() => {});

    render(<ProjectList repository={repository} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: `Export ${project.name} as JSON`,
      }),
    );

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const [filename, content, mimeType] = downloadSpy.mock.calls[0];
    expect(filename).toBe("my-cool-project.json");
    expect(mimeType).toBe("application/json");
    expect(JSON.parse(content)).toEqual(snapshot);
    expect(project).toEqual(snapshot);
  });

  it("imports a valid JSON file preserving its non-colliding id and shows Open link", async () => {
    const { repository, verify } = makeSetup();
    const project = makeRichProject("Imported Hero");
    render(<ProjectList repository={repository} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeJsonFile(serializeProjectJson(project))] },
    });

    expect(await screen.findByText("Imported Hero")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open Imported Hero" }),
    ).toHaveAttribute("href", `/editor?id=${project.id}`);
    expect(JSON.stringify(await verify.get(project.id))).toBe(
      JSON.stringify(project),
    );
    expect(input.value).toBe("");
  });

  it("supports export then import round-trip preserving full project data", async () => {
    const sourceSetup = makeSetup();
    const project = makeRichProject("Round Trip");
    await seed(sourceSetup.repository, [project]);
    let exportedText = "";
    vi.spyOn(exportActions, "downloadTextFile").mockImplementation(
      (_filename, text) => {
        exportedText = text;
      },
    );

    const { unmount } = render(<ProjectList repository={sourceSetup.repository} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Export Round Trip as JSON" }),
    );
    unmount();

    const targetSetup = makeSetup();
    render(<ProjectList repository={targetSetup.repository} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeJsonFile(exportedText, "round-trip.json")] },
    });

    expect(await screen.findByText("Round Trip")).toBeInTheDocument();
    expect(JSON.stringify(await targetSetup.verify.get(project.id))).toBe(
      JSON.stringify(project),
    );
  });

  it("rejects malformed JSON with an alert, performs no write, clears input, and resets busy state", async () => {
    const { repository, verify } = makeSetup();
    const putSpy = vi.spyOn(repository, "put");
    render(<ProjectList repository={repository} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeJsonFile("{ invalid json", "broken.json")] },
    });

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to import project");
    expect(alert).toHaveTextContent(/Invalid JSON file/);
    expect(putSpy).not.toHaveBeenCalled();
    expect(await verify.list()).toHaveLength(0);
    expect(input.value).toBe("");
    expect(
      screen.getByRole("button", { name: "Import project JSON" }),
    ).not.toBeDisabled();
  });

  it("rejects structurally invalid project JSON without writing to storage", async () => {
    const { repository, verify } = makeSetup();
    const putSpy = vi.spyOn(repository, "put");
    render(<ProjectList repository={repository} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [makeJsonFile(JSON.stringify({ id: "", name: "Bad" }))],
      },
    });

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to import project");
    expect(alert).toHaveTextContent(/Invalid project/);
    expect(putSpy).not.toHaveBeenCalled();
    expect(await verify.list()).toHaveLength(0);
  });

  it("resolves id collision by minting a fresh UUID and allows importing the same file twice", async () => {
    const { repository, verify } = makeSetup();
    const project = makeRichProject("Colliding");
    await seed(repository, [project]);
    const serialized = serializeProjectJson(project);

    render(<ProjectList repository={repository} />);
    await screen.findByText("Colliding");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeJsonFile(serialized, "colliding.json")] },
    });

    await waitFor(async () => {
      expect(await verify.list()).toHaveLength(2);
    });
    expect(input.value).toBe("");

    // Selecting the exact same file again triggers a second collision-safe import.
    fireEvent.change(input, {
      target: { files: [makeJsonFile(serialized, "colliding.json")] },
    });

    await waitFor(async () => {
      expect(await verify.list()).toHaveLength(3);
    });
    const all = await verify.list();
    expect(new Set(all.map((p) => p.id)).size).toBe(3);
    expect(JSON.stringify(await verify.get(project.id))).toBe(
      JSON.stringify(project),
    );
  });

  it("handles cancelled file selection gracefully", async () => {
    const { repository } = makeSetup();
    const putSpy = vi.spyOn(repository, "put");
    render(<ProjectList repository={repository} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [] } });

    expect(putSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("projects-action-error")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Import project JSON" }),
    ).not.toBeDisabled();
  });

  it("handles repository write failure during import without losing existing projects", async () => {
    const { repository } = makeSetup();
    const existing = makeRichProject("Existing Safe");
    await seed(repository, [existing]);
    const failing: ProjectRepository = {
      ...repository,
      put: () => Promise.reject(new Error("storage unavailable")),
    };
    render(<ProjectList repository={failing} />);
    await screen.findByText("Existing Safe");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [makeJsonFile(serializeProjectJson(makeRichProject("Incoming")))],
      },
    });

    const alert = await screen.findByTestId("projects-action-error");
    expect(alert).toHaveTextContent("Failed to import project");
    expect(alert).toHaveTextContent("storage unavailable");
    expect(screen.getByText("Existing Safe")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import project JSON" }),
    ).not.toBeDisabled();
  });

  it("disables Import JSON while an import is in flight and re-enables on completion", async () => {
    const { repository } = makeSetup();
    const pendingPut = deferred<void>();
    const tracked: ProjectRepository = {
      ...repository,
      put: async (p) => {
        await pendingPut.promise;
        return repository.put(p);
      },
    };
    render(<ProjectList repository={tracked} />);
    await screen.findByTestId("projects-empty");

    const input = screen.getByTestId("import-json-input") as HTMLInputElement;
    const importBtn = screen.getByRole("button", {
      name: "Import project JSON",
    });
    fireEvent.change(input, {
      target: {
        files: [makeJsonFile(serializeProjectJson(makeRichProject("Slow")))],
      },
    });

    await waitFor(() => {
      expect(importBtn).toBeDisabled();
    });
    expect(importBtn).toHaveTextContent("Importing");

    pendingPut.resolve();
    expect(await screen.findByText("Slow")).toBeInTheDocument();
    expect(importBtn).not.toBeDisabled();
    expect(importBtn).toHaveTextContent("Import JSON");
  });
});
