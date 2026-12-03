import { startFakeServer, type FakeServer } from '@strukt/providers/testing';
import { readFileSync } from 'node:fs';

interface FixtureIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  estimate: number | null;
  priority?: number;
  priorityLabel?: string;
  updatedAt: string;
  stateId: string;
  team: string;
  parent: string | null;
  labels: string[];
  description: string;
  project?: { id: string; name: string };
  comments: { id: string; body: string; createdAt: string; user: { name: string } }[];
  assigned: boolean;
  /** Someone else it is assigned to, when not you. */
  assigneeId?: string | null;
}
interface Fixture {
  viewer: { id: string; name: string; email: string };
  teams: Record<
    string,
    { key: string; states: { id: string; name: string; type: string; position: number }[] }
  >;
  issues: FixtureIssue[];
  relations: { type: string; from: string; to: string }[];
}

export const API_KEY = 'lin_api_fixtureKey000000000000000000000000';

const load = (): Fixture =>
  JSON.parse(readFileSync(new URL('./fixtures/linear.json', import.meta.url), 'utf8')) as Fixture;

export interface FakeLinear extends FakeServer {
  state: Fixture;
  /** Operation names in the order they arrived. */
  operations: string[];
}

/**
 * A fake api.linear.app/graphql built from the recorded fixtures. It answers Strukt's named
 * operations, pages by `first`/`after` and applies moves and comments to its own copy.
 */
export async function startFakeLinear(
  options: {
    ignoreMoves?: boolean;
    /** An OAuth access token it also takes, as a bearer token. */ bearer?: string;
    /** Field changes are refused, as for a key without permission on the team. */
    refuseUpdates?: boolean;
  } = {},
): Promise<FakeLinear> {
  const state = load();
  const operations: string[] = [];
  const byKey = (id: string) => state.issues.find((i) => i.identifier === id || i.id === id);
  const stateOf = (i: FixtureIssue) => {
    const s = state.teams[i.team]!.states.find((x) => x.id === i.stateId)!;
    return { id: s.id, name: s.name, type: s.type };
  };
  const members = [
    { ...state.viewer, displayName: 'dev', active: true },
    { id: 'usr-2', name: 'Sam Rivera', displayName: 'sam', email: 'sam@example.invalid', active: true },
    {
      id: 'usr-3',
      name: 'Former Teammate',
      displayName: 'former',
      email: 'former@example.invalid',
      active: false,
    },
  ];
  const assigneeOf = (i: FixtureIssue) => {
    const id = i.assigned ? state.viewer.id : (i.assigneeId ?? null);
    const m = members.find((x) => x.id === id);
    return m ? { id: m.id, name: m.name, displayName: m.displayName, email: m.email } : null;
  };
  const LABELS = ['No priority', 'Urgent', 'High', 'Medium', 'Low'];
  const refOf = (i: FixtureIssue) => ({ identifier: i.identifier, title: i.title, url: i.url });
  const node = (i: FixtureIssue) => ({
    id: i.id,
    identifier: i.identifier,
    title: i.title,
    url: i.url,
    estimate: i.estimate,
    priority: i.priority ?? 0,
    priorityLabel: i.priorityLabel ?? 'No priority',
    updatedAt: i.updatedAt,
    state: stateOf(i),
    team: { id: i.team, key: state.teams[i.team]!.key },
    parent: i.parent ? refOf(byKey(i.parent)!) : null,
    labels: { nodes: i.labels.map((name) => ({ name })) },
    inverseRelations: {
      nodes: state.relations
        .filter((r) => r.to === i.identifier)
        .map((r) => ({ type: r.type, issue: refOf(byKey(r.from)!) })),
    },
  });

  const server = await startFakeServer((req) => {
    const auth = req.headers.authorization;
    if (auth !== API_KEY && !(options.bearer && auth === `Bearer ${options.bearer}`))
      return {
        status: 200,
        body: {
          errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }],
        },
      };
    const { operationName, variables } = req.body as {
      operationName: string;
      variables: Record<string, unknown>;
    };
    operations.push(operationName);
    switch (operationName) {
      case 'Viewer':
        return { body: { data: { viewer: state.viewer } } };
      case 'Mentions':
        // A mention, a comment mention, an assignment, and a status change the inbox leaves out.
        return {
          body: {
            data: {
              notifications: {
                nodes: [
                  {
                    id: 'n1',
                    category: 'mentions',
                    createdAt: '2026-12-01T09:00:00.000Z',
                    actor: { name: 'Maya' },
                    issue: {
                      identifier: 'HBR-12',
                      title: 'Yearly price',
                      url: 'https://linear.app/t/issue/HBR-12',
                    },
                    comment: {
                      body: 'Can you\n check this?',
                      url: 'https://linear.app/t/issue/HBR-12#comment-1',
                    },
                  },
                  {
                    id: 'n2',
                    category: 'assignments',
                    createdAt: '2026-12-01T10:00:00.000Z',
                    actor: null,
                    issue: {
                      identifier: 'HBR-14',
                      title: 'Rate limits',
                      url: 'https://linear.app/t/issue/HBR-14',
                    },
                    comment: null,
                  },
                  {
                    id: 'n3',
                    category: 'statusChanges',
                    createdAt: '2026-12-01T11:00:00.000Z',
                    issue: { identifier: 'HBR-15', title: 'x', url: 'https://linear.app/t/issue/HBR-15' },
                  },
                  { id: 'n4', category: 'mentions', createdAt: '2026-12-01T12:00:00.000Z', issue: null },
                ],
              },
            },
          },
        };
      case 'AssignedIssues': {
        const all = state.issues.filter((i) => i.assigned);
        const start = variables.after ? Number(variables.after) : 0;
        const first = Number(variables.first);
        const page = all.slice(start, start + first);
        const next = start + first;
        return {
          body: {
            data: {
              viewer: {
                assignedIssues: {
                  nodes: page.map(node),
                  pageInfo: {
                    hasNextPage: next < all.length,
                    endCursor: next < all.length ? String(next) : null,
                  },
                },
              },
            },
          },
        };
      }
      case 'Issue': {
        const i = byKey(String(variables.id));
        if (!i) return { body: { data: null, errors: [{ message: 'Entity not found: Issue' }] } };
        return {
          body: {
            data: {
              issue: {
                ...node(i),
                description: i.description,
                assignee: assigneeOf(i),
                project: i.project ?? null,
                comments: { nodes: i.comments },
                children: { nodes: state.issues.filter((c) => c.parent === i.identifier).map(refOf) },
              },
            },
          },
        };
      }
      case 'TeamStates': {
        const team = state.teams[String(variables.teamId)];
        return { body: { data: { team: team ? { states: { nodes: team.states } } : null } } };
      }
      case 'UpdateIssueState': {
        const i = byKey(String(variables.id));
        if (!i) return { body: { data: null, errors: [{ message: 'Entity not found: Issue' }] } };
        if (!options.ignoreMoves) {
          i.stateId = String(variables.stateId);
          i.updatedAt = new Date().toISOString();
        }
        return { body: { data: { issueUpdate: { success: true } } } };
      }
      case 'UpdateIssue': {
        const i = byKey(String(variables.id));
        if (!i) return { body: { data: null, errors: [{ message: 'Entity not found: Issue' }] } };
        if (options.refuseUpdates)
          return {
            body: {
              data: null,
              errors: [
                {
                  message: 'You do not have permission to update this issue',
                  extensions: { code: 'FORBIDDEN' },
                },
              ],
            },
          };
        const input = variables.input as { priority?: number; title?: string; assigneeId?: string | null };
        if ('assigneeId' in input && input.assigneeId !== null) {
          const m = members.find((x) => x.id === input.assigneeId);
          if (!m)
            return {
              body: {
                data: null,
                errors: [{ message: 'Entity not found: User - Could not find referenced User.' }],
              },
            };
        }
        if (input.priority !== undefined) {
          i.priority = input.priority;
          i.priorityLabel = LABELS[input.priority]!;
        }
        if (input.title !== undefined) i.title = input.title;
        if ('assigneeId' in input) {
          i.assigned = input.assigneeId === state.viewer.id;
          i.assigneeId = input.assigneeId ?? null;
        }
        i.updatedAt = new Date().toISOString();
        return { body: { data: { issueUpdate: { success: true } } } };
      }
      case 'TeamMembers': {
        const team = state.teams[String(variables.teamId)];
        return {
          body: {
            data: {
              viewer: { id: state.viewer.id },
              team: team ? { members: { nodes: members } } : null,
            },
          },
        };
      }
      case 'CreateComment': {
        const i = byKey(String(variables.issueId))!;
        i.comments.push({
          id: `c-${i.comments.length + 100}`,
          body: String(variables.body),
          createdAt: new Date().toISOString(),
          user: { name: state.viewer.name },
        });
        return { body: { data: { commentCreate: { success: true } } } };
      }
      case 'DeleteComment': {
        for (const i of state.issues) {
          const at = i.comments.findIndex((c) => c.id === String(variables.id));
          if (at >= 0) {
            i.comments.splice(at, 1);
            return { body: { data: { commentDelete: { success: true } } } };
          }
        }
        return { body: { data: null, errors: [{ message: 'Entity not found: Comment' }] } };
      }
      case 'Teams': {
        const labels = [...new Set(state.issues.flatMap((i) => i.labels))].sort();
        return {
          body: {
            data: {
              teams: {
                nodes: Object.entries(state.teams).map(([id, t]) => ({
                  id,
                  name: `Team ${t.key}`,
                  key: t.key,
                  labels: { nodes: labels.map((name) => ({ id: `lbl-${name}`, name })) },
                })),
              },
            },
          },
        };
      }
      case 'CreateIssue': {
        const team = state.teams[String(variables.teamId)];
        if (!team) return { body: { data: null, errors: [{ message: 'Entity not found: Team' }] } };
        const number = state.issues.filter((i) => i.team === String(variables.teamId)).length + 100;
        const identifier = `${team.key}-${number}`;
        const ids = (variables.labelIds as string[] | undefined) ?? [];
        state.issues.push({
          id: `new-${identifier}`,
          identifier,
          title: String(variables.title),
          url: `https://linear.app/fixture/issue/${identifier}`,
          estimate: null,
          updatedAt: new Date().toISOString(),
          stateId: team.states[0]!.id,
          team: String(variables.teamId),
          parent: null,
          labels: ids.map((l) => l.replace(/^lbl-/, '')),
          description: String(variables.description ?? ''),
          comments: [],
          assigned: false,
        });
        return {
          body: {
            data: {
              issueCreate: {
                success: true,
                issue: {
                  identifier,
                  title: String(variables.title),
                  url: `https://linear.app/fixture/issue/${identifier}`,
                },
              },
            },
          },
        };
      }
      default:
        return { status: 400, body: { errors: [{ message: `Unknown operation ${operationName}` }] } };
    }
  });
  return Object.assign(server, { state, operations });
}
