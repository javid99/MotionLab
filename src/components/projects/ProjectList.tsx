"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createProjectRepository,
  type ProjectRepository,
} from "@/persistence/projectRepository";
import { importProjectFromJson } from "@/persistence/projectImport";
import { createProject } from "@/project/defaults";
import { serializeProjectJson } from "@/project/json";
import { createId } from "@/lib/id";
import type { Project } from "@/project/model";
import { useProjectStore } from "@/editor/projectStore";
import {
  downloadTextFile,
  jsonDownloadFilename,
} from "@/components/editor/exportActions";

/**
 * Landing project list (T14): open/rename/duplicate/delete projects through
 * the existing repository (reads are runtime-validated there — untrusted
 * records surface as an error state, never as fabricated data). Deleting the
 * project currently held by the editor's store resets the store so deleted
 * data cannot resurface ("deleting current project handled gracefully").
 * Creation persists a fresh project immediately, then opens the editor with
 * its id, so saving in the editor can never overwrite an unrelated project.
 */

const defaultRepository = createProjectRepository();

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      reject(new Error("Could not read file", { cause: reader.error }));
    };
    reader.readAsText(file);
  });
}

interface ProjectListProps {
  /** Test injection point; defaults to the real IndexedDB repository. */
  repository?: ProjectRepository;
}

export default function ProjectList({ repository: repositoryProp }: ProjectListProps = {}) {
  const repository = repositoryProp ?? defaultRepository;
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [actionError, setActionError] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const busyIdsRef = useRef<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  function beginProjectAction(id: string): boolean {
    if (busyIdsRef.current.has(id)) {
      return false;
    }
    busyIdsRef.current.add(id);
    setBusyIds(new Set(busyIdsRef.current));
    return true;
  }

  function endProjectAction(id: string): void {
    busyIdsRef.current.delete(id);
    setBusyIds(new Set(busyIdsRef.current));
  }

  const load = useCallback(async (): Promise<void> => {
    try {
      const list = await repository.list();
      setProjects(list);
      setError(null);
    } catch (cause) {
      setProjects([]);
      setError({
        title: "Failed to load projects",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    }
  }, [repository]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await repository.list();
        if (!cancelled) {
          setProjects(list);
          setError(null);
        }
      } catch (cause) {
        if (!cancelled) {
          setProjects([]);
          setError({
            title: "Failed to load projects",
            message: cause instanceof Error ? cause.message : "Unknown error",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repository]);

  async function createProjectAndOpen(): Promise<void> {
    if (creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setActionError(null);
    const project = createProject();
    try {
      await repository.put(project);
      router.push(`/editor?id=${project.id}`);
    } catch (cause) {
      setActionError({
        title: "Failed to create project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function commitRename(project: Project): Promise<void> {
    const name = renameValue.trim();
    if (!name || name === project.name) {
      setRenamingId(null);
      return;
    }
    if (!beginProjectAction(project.id)) {
      return;
    }
    setActionError(null);
    try {
      await repository.put({
        ...project,
        name,
        updatedAt: new Date().toISOString(),
      });
      setRenamingId(null);
      await load();
    } catch (cause) {
      setActionError({
        title: "Failed to rename project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    } finally {
      endProjectAction(project.id);
    }
  }

  async function duplicate(project: Project): Promise<void> {
    if (!beginProjectAction(project.id)) {
      return;
    }
    setActionError(null);
    const now = new Date().toISOString();
    try {
      await repository.put({
        ...structuredClone(project),
        id: createId(),
        name: `${project.name} copy`,
        createdAt: now,
        updatedAt: now,
      });
      await load();
    } catch (cause) {
      setActionError({
        title: "Failed to duplicate project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    } finally {
      endProjectAction(project.id);
    }
  }

  function exportJson(project: Project): void {
    setActionError(null);
    try {
      downloadTextFile(
        jsonDownloadFilename(project.name),
        serializeProjectJson(project),
        "application/json",
      );
    } catch (cause) {
      setActionError({
        title: "Failed to export project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    }
  }

  async function handleImportFile(
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || importingRef.current) {
      return;
    }
    importingRef.current = true;
    setImporting(true);
    setActionError(null);
    try {
      const text = await readFileText(file);
      await importProjectFromJson(text, repository);
      await load();
    } catch (cause) {
      setActionError({
        title: "Failed to import project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  }

  async function remove(project: Project): Promise<void> {
    if (!beginProjectAction(project.id)) {
      return;
    }
    setActionError(null);
    try {
      await repository.delete(project.id);
      if (useProjectStore.getState().project.id === project.id) {
        useProjectStore.setState({ project: createProject() });
      }
      await load();
    } catch (cause) {
      setActionError({
        title: "Failed to delete project",
        message: cause instanceof Error ? cause.message : "Unknown error",
      });
    } finally {
      endProjectAction(project.id);
    }
  }

  return (
    <main
      aria-label="Projects"
      className="mx-auto w-full max-w-2xl px-6 py-10"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-neutral-100">
            MotionLab
          </h1>
          <p className="mt-1 text-xs text-neutral-500">
            Your motion design projects
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Import project JSON file"
            data-testid="import-json-input"
            className="hidden"
            onChange={(event) => {
              void handleImportFile(event);
            }}
          />
          <button
            type="button"
            aria-label="Import project JSON"
            disabled={importing}
            onClick={() => {
              fileInputRef.current?.click();
            }}
            className="rounded-md border border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            {importing ? "Importing\u2026" : "Import JSON"}
          </button>
          <button
            type="button"
            aria-label="Create project"
            onClick={() => {
              void createProjectAndOpen();
            }}
            disabled={creating}
            className="rounded-md bg-sky-500/90 px-3 py-1.5 text-xs font-medium text-neutral-950 hover:bg-sky-400 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            New project
          </button>
        </div>
      </div>

      {error === null && actionError !== null ? (
        <div
          role="alert"
          data-testid="projects-action-error"
          className="mt-6 flex items-start justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/30 p-4"
        >
          <div>
            <p className="text-sm text-red-300">{actionError.title}</p>
            <p className="mt-1 text-xs text-red-400/80">{actionError.message}</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setActionError(null)}
            className="rounded-md border border-neutral-700 px-2 py-1 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {error !== null ? (
        <div
          role="alert"
          data-testid="projects-error"
          className="mt-6 rounded-lg border border-red-900/60 bg-red-950/30 p-4"
        >
          <p className="text-sm text-red-300">{error.title}</p>
          <p className="mt-1 text-xs text-red-400/80">{error.message}</p>
          <button
            type="button"
            aria-label="Retry loading projects"
            onClick={() => {
              void load();
            }}
            className="mt-3 rounded-md border border-neutral-700 px-2.5 py-1 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Retry
          </button>
        </div>
      ) : projects === null ? (
        <p className="mt-6 text-sm text-neutral-400" data-testid="projects-loading">
          Loading projects&hellip;
        </p>
      ) : projects.length === 0 ? (
        <div
          data-testid="projects-empty"
          className="mt-6 rounded-lg border border-neutral-800 bg-neutral-900 p-6 text-center"
        >
          <p className="text-sm text-neutral-400">No projects yet.</p>
          <p className="mt-1 text-xs text-neutral-500">
            Create your first project to start animating.
          </p>
          <button
            type="button"
            onClick={() => {
              void createProjectAndOpen();
            }}
            disabled={creating}
            className="mt-4 rounded-md bg-sky-500/90 px-3 py-1.5 text-xs font-medium text-neutral-950 hover:bg-sky-400 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            Create your first project
          </button>
        </div>
      ) : (
        <ul className="mt-6 space-y-2">
          {projects.map((project) => {
            const isBusy = busyIds.has(project.id);
            return (
            <li
              key={project.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-neutral-800 bg-neutral-900 px-4 py-3"
            >
              {renamingId === project.id ? (
                <form
                  className="flex flex-1 flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void commitRename(project);
                  }}
                >
                  <input
                    aria-label="Project name"
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    disabled={isBusy}
                    autoFocus
                    className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-sm text-neutral-100 disabled:opacity-60 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label={`Save name for ${project.name}`}
                    disabled={isBusy}
                    className="rounded-md bg-sky-500/90 px-2.5 py-1 text-xs font-medium text-neutral-950 hover:bg-sky-400 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Save name
                  </button>
                  <button
                    type="button"
                    aria-label={`Cancel renaming ${project.name}`}
                    disabled={isBusy}
                    onClick={() => setRenamingId(null)}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-neutral-300 hover:bg-neutral-800 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-neutral-100">
                      {project.name}
                    </p>
                    <p className="text-xs text-neutral-500">
                      {project.elements.length}{" "}
                      {project.elements.length === 1 ? "element" : "elements"}
                    </p>
                  </div>
                  <Link
                    href={`/editor?id=${project.id}`}
                    aria-label={`Open ${project.name}`}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-neutral-800 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Open
                  </Link>
                  <button
                    type="button"
                    aria-label={`Rename ${project.name}`}
                    disabled={isBusy}
                    onClick={() => {
                      setRenamingId(project.id);
                      setRenameValue(project.name);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    aria-label={`Duplicate ${project.name}`}
                    disabled={isBusy}
                    onClick={() => {
                      void duplicate(project);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    aria-label={`Export ${project.name} as JSON`}
                    disabled={isBusy}
                    onClick={() => {
                      exportJson(project);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${project.name}`}
                    disabled={isBusy}
                    onClick={() => {
                      void remove(project);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-red-400 hover:bg-red-950/40 disabled:opacity-60 focus:outline-none focus-visible:ring-1 focus-visible:ring-red-400"
                  >
                    Delete
                  </button>
                </>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
