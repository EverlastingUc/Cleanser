import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  COMMENT_MARKER,
  upsertCleanserPullRequestComment,
} = require("../scripts/pr-comment.cjs");

function createGitHubClient(comments = []) {
  const calls = { listed: [], created: [], updated: [] };
  const github = {
    rest: {
      issues: {
        listComments: async () => ({ data: comments }),
        updateComment: async (parameters) => {
          calls.updated.push(parameters);
          return { data: { id: parameters.comment_id } };
        },
        createComment: async (parameters) => {
          calls.created.push(parameters);
          return { data: { id: 420 } };
        },
      },
    },
    paginate: async (method, parameters) => {
      assert.equal(method, github.rest.issues.listComments);
      calls.listed.push(parameters);
      return comments;
    },
  };
  return { github, calls };
}

test("PR report publishing creates one bot comment without touching user comments", async () => {
  const { github, calls } = createGitHubClient([
    {
      id: 1,
      user: { login: "contributor" },
      body: `${COMMENT_MARKER}\nUser-authored text`,
    },
    {
      id: 2,
      user: { login: "github-actions[bot]" },
      body: "A different bot comment.",
    },
  ]);
  const result = await upsertCleanserPullRequestComment({
    github,
    owner: "everlasting",
    repo: "cleanser",
    issueNumber: 12,
    markdown: "# Cleanser report\n\nNo findings.",
  });

  assert.deepEqual(result, { commentId: 420, updated: false });
  assert.equal(calls.created.length, 1);
  assert.equal(calls.updated.length, 0);
  assert.equal(calls.created[0].issue_number, 12);
  assert.equal(
    calls.created[0].body,
    `${COMMENT_MARKER}\n# Cleanser report\n\nNo findings.`,
  );
  assert.equal(calls.listed[0].per_page, 100);
});

test("PR report publishing updates its existing bot comment instead of duplicating it", async () => {
  const { github, calls } = createGitHubClient([
    {
      id: 9,
      user: { login: "github-actions[bot]" },
      body: `${COMMENT_MARKER}\nOld report`,
    },
  ]);
  const result = await upsertCleanserPullRequestComment({
    github,
    owner: "everlasting",
    repo: "cleanser",
    issueNumber: 21,
    markdown: "# Updated report",
  });

  assert.deepEqual(result, { commentId: 9, updated: true });
  assert.equal(calls.updated.length, 1);
  assert.equal(calls.created.length, 0);
  assert.equal(calls.updated[0].comment_id, 9);
  assert.equal(calls.updated[0].body, `${COMMENT_MARKER}\n# Updated report`);
});

test("PR report publishing rejects empty and oversized reports before API calls", async () => {
  const { github, calls } = createGitHubClient();
  const argumentsBase = {
    github,
    owner: "everlasting",
    repo: "cleanser",
    issueNumber: 3,
  };
  await assert.rejects(
    upsertCleanserPullRequestComment({ ...argumentsBase, markdown: "  " }),
    /must not be empty/,
  );
  await assert.rejects(
    upsertCleanserPullRequestComment({
      ...argumentsBase,
      markdown: "x".repeat(60000),
    }),
    /60,000 characters/,
  );
  assert.equal(calls.listed.length, 0);
});

test("identical bot reports are no-ops and multiple managed copies fail closed", async () => {
  const existing = {
    id: 42,
    user: { login: "github-actions[bot]" },
    body: COMMENT_MARKER + "\nReport",
  };
  const comments = [
    existing,
    { ...existing, id: 43, body: "Quoted " + existing.body },
  ];
  const { github, calls } = createGitHubClient(comments);
  const sync = () =>
    upsertCleanserPullRequestComment({
      github,
      owner: "org",
      repo: "app",
      issueNumber: 9,
      markdown: "Report",
    });
  assert.equal((await sync()).unchanged, true);
  comments.push({ ...existing, id: 44 });
  await assert.rejects(sync(), /Multiple/);
  assert.deepEqual([calls.created.length, calls.updated.length], [0, 0]);
});
