import { invoke } from "@liveagent/app/shims/tauriCore";
import type { WorkspaceProject } from "./settings";
import type { AdditionalProjectRoot } from "./tools/additionalProjectRoots";

export type WorkspaceRootAccess = "read" | "write";
export type WorkspaceRootGrantState = "active" | "missing" | "changed";

export type WorkspaceRootGrant = {
  id: string;
  projectId: string;
  projectPathKey: string;
  alias: string;
  displayPath: string;
  canonicalPath: string;
  access: WorkspaceRootAccess;
  state: WorkspaceRootGrantState;
  createdAt: number;
  updatedAt: number;
};

export type WorkspaceRootGrantDraft = {
  id?: string;
  alias: string;
  displayPath: string;
  access: WorkspaceRootAccess;
};

function commandArgs(project: Pick<WorkspaceProject, "id" | "path">) {
  return {
    projectId: project.id,
    projectPath: project.path,
  };
}

export async function listWorkspaceRootGrants(project: Pick<WorkspaceProject, "id" | "path">) {
  return invoke<WorkspaceRootGrant[]>("workspace_root_grants_list", commandArgs(project));
}

export async function listActiveProjectRoots(
  project: WorkspaceProject,
): Promise<AdditionalProjectRoot[]> {
  try {
    return (await listWorkspaceRootGrants(project))
      .filter((grant) => grant.state === "active")
      .map((grant) => ({
        id: grant.id,
        alias: grant.alias,
        path: grant.canonicalPath,
        access: grant.access,
      }));
  } catch (error) {
    // Fail closed: unavailable or stale grants must not widen this turn's
    // structured file-tool capability.
    console.warn("Failed to load workspace root grants", error);
    return [];
  }
}

export async function applyWorkspaceRootGrants(
  project: Pick<WorkspaceProject, "id" | "path">,
  grants: readonly WorkspaceRootGrantDraft[],
) {
  return invoke<WorkspaceRootGrant[]>("workspace_root_grants_apply", {
    ...commandArgs(project),
    grants,
  });
}

export async function revokeWorkspaceRootGrants(project: Pick<WorkspaceProject, "id">) {
  await invoke("workspace_root_grants_revoke", {
    projectId: project.id,
  });
}
