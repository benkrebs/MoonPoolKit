import { z } from "zod";
import type { GitHubClient } from "./github.ts";

const PROJECT_FIELDS = `
fragment P on ProjectV2 {
  id number title url closed
  fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
}`;

const ProjectNode = z.looseObject({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  closed: z.boolean(),
  fields: z.looseObject({
    nodes: z.array(
      z
        .looseObject({
          id: z.string().optional(),
          name: z.string().optional(),
          options: z.array(z.looseObject({ id: z.string(), name: z.string() })).optional(),
        })
        .nullable(),
    ),
  }),
});
type ProjectNode = z.infer<typeof ProjectNode>;

const ProjectList = z.looseObject({ nodes: z.array(ProjectNode.nullable()) });

export interface ProjectSettings {
  enabled: boolean;
  owner?: string;
  number?: number;
  statusField: string;
  statusValue: string;
}

export interface BacklogTarget {
  projectId: string;
  title: string;
  url: string;
  number: number;
  /** Missing when the project has no matching single-select field/option → item is added without status. */
  status?: { fieldId: string; optionId: string; optionName: string };
  warnings: string[];
}

/** Picks the status option: exact (case-insensitive) match first, then "contains" (e.g. "📋 Backlog"). */
export function pickStatus(
  project: ProjectNode,
  fieldName: string,
  value: string,
): { status?: BacklogTarget["status"]; warning?: string } {
  const field = project.fields.nodes.find((f) => f?.name?.toLowerCase() === fieldName.toLowerCase());
  if (!field?.id || !field.options) {
    return { warning: `Project "${project.title}" has no single-select field "${fieldName}" – items are added without status.` };
  }
  const want = value.toLowerCase();
  const option =
    field.options.find((o) => o.name.toLowerCase() === want) ??
    field.options.find((o) => o.name.toLowerCase().includes(want));
  if (!option) {
    return {
      warning: `Field "${field.name}" in project "${project.title}" has no option "${value}" (available: ${field.options.map((o) => o.name).join(", ")}).`,
    };
  }
  return { status: { fieldId: field.id, optionId: option.id, optionName: option.name } };
}

const toTarget = (p: ProjectNode, settings: ProjectSettings, warnings: string[]): BacklogTarget => {
  const { status, warning } = pickStatus(p, settings.statusField, settings.statusValue);
  return { projectId: p.id, title: p.title, url: p.url, number: p.number, status, warnings: warning ? [...warnings, warning] : warnings };
};

/**
 * Finds the GitHub project (v2) for the repository:
 * 1. explicit owner + number from the config,
 * 2. the single open project linked to the repository,
 * 3. an owner project whose title equals the repository name.
 * Returns null when there is no project (issues are then only created in the repo).
 */
export async function resolveBacklog(gh: GitHubClient, settings: ProjectSettings): Promise<BacklogTarget | null> {
  if (!settings.enabled) return null;

  if (settings.owner && settings.number) {
    const data = await gh.graphql(
      z.looseObject({
        repositoryOwner: z.looseObject({ projectV2: ProjectNode.nullish() }).nullable(),
      }),
      `query($owner: String!, $number: Int!) {
        repositoryOwner(login: $owner) {
          ... on User { projectV2(number: $number) { ...P } }
          ... on Organization { projectV2(number: $number) { ...P } }
        }
      } ${PROJECT_FIELDS}`,
      { owner: settings.owner, number: settings.number },
    );
    const p = data.repositoryOwner?.projectV2;
    if (!p) throw new Error(`GitHub project ${settings.owner}#${settings.number} not found or not accessible (token needs the "project" scope).`);
    return toTarget(p, settings, []);
  }

  const linked = await gh.graphql(
    z.looseObject({ repository: z.looseObject({ projectsV2: ProjectList }) }),
    `query($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) { projectsV2(first: 20) { nodes { ...P } } }
    } ${PROJECT_FIELDS}`,
    { owner: gh.owner, name: gh.repo },
  );
  const open = linked.repository.projectsV2.nodes.filter((p): p is ProjectNode => !!p && !p.closed);
  if (open.length === 1) return toTarget(open[0]!, settings, []);
  if (open.length > 1) {
    const byName = open.find((p) => p.title.toLowerCase() === gh.repo.toLowerCase());
    if (byName) return toTarget(byName, settings, []);
    const first = open[0]!;
    return toTarget(first, settings, [
      `Repository is linked to ${open.length} projects (${open.map((p) => `#${p.number} ${p.title}`).join(", ")}); using #${first.number}. Set github.project.owner/number to choose explicitly.`,
    ]);
  }

  const owned = await gh.graphql(
    z.looseObject({ repositoryOwner: z.looseObject({ projectsV2: ProjectList.optional() }).nullable() }),
    `query($owner: String!) {
      repositoryOwner(login: $owner) {
        ... on User { projectsV2(first: 50) { nodes { ...P } } }
        ... on Organization { projectsV2(first: 50) { nodes { ...P } } }
      }
    } ${PROJECT_FIELDS}`,
    { owner: gh.owner },
  );
  const match = owned.repositoryOwner?.projectsV2?.nodes.find(
    (p): p is ProjectNode => !!p && !p.closed && p.title.toLowerCase() === gh.repo.toLowerCase(),
  );
  return match ? toTarget(match, settings, []) : null;
}

/** Adds the issue to the project (idempotent) and moves it into the backlog column. */
export async function addToBacklog(gh: GitHubClient, target: BacklogTarget, issueNodeId: string): Promise<void> {
  const added = await gh.graphql(
    z.looseObject({ addProjectV2ItemById: z.looseObject({ item: z.looseObject({ id: z.string() }) }) }),
    `mutation($project: ID!, $content: ID!) {
      addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
    }`,
    { project: target.projectId, content: issueNodeId },
  );
  if (!target.status) return;
  await gh.graphql(
    z.unknown(),
    `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
      updateProjectV2ItemFieldValue(input: {
        projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option }
      }) { projectV2Item { id } }
    }`,
    {
      project: target.projectId,
      item: added.addProjectV2ItemById.item.id,
      field: target.status.fieldId,
      option: target.status.optionId,
    },
  );
}
