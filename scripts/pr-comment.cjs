"use strict";

const COMMENT_MARKER = "<!-- cleanser-pr-report -->";
const BOT_LOGIN = "github-actions[bot]";
const MAX_COMMENT_LENGTH = 60000;

async function upsertCleanserPullRequestComment({
  github,
  owner,
  repo,
  issueNumber,
  markdown,
} = {}) {
  if (
    !github ||
    typeof github.paginate !== "function" ||
    typeof github.rest?.issues?.listComments !== "function" ||
    typeof github.rest?.issues?.updateComment !== "function" ||
    typeof github.rest?.issues?.createComment !== "function"
  ) {
    throw new TypeError("A GitHub client with issue comment APIs is required.");
  }
  if (
    typeof owner !== "string" ||
    owner.length === 0 ||
    typeof repo !== "string" ||
    repo.length === 0 ||
    !Number.isSafeInteger(issueNumber) ||
    issueNumber < 1
  ) {
    throw new TypeError(
      "A repository owner, name, and pull request number are required.",
    );
  }
  if (typeof markdown !== "string" || markdown.trim().length === 0) {
    throw new TypeError("The Cleanser pull request report must not be empty.");
  }

  const body = `${COMMENT_MARKER}\n${markdown.trim()}`;
  if (body.length > MAX_COMMENT_LENGTH) {
    throw new RangeError(
      "The Cleanser pull request report exceeds 60,000 characters.",
    );
  }

  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  if (!Array.isArray(comments)) {
    throw new TypeError("GitHub returned an invalid issue-comment collection.");
  }
  const matching = comments.filter(
    (comment) =>
      comment.user?.login === BOT_LOGIN &&
      typeof comment.body === "string" &&
      comment.body.startsWith(COMMENT_MARKER + "\n"),
  );

  if (matching.length > 1)
    throw new Error(
      "Multiple bot-owned Cleanser reports. Resolve duplicates before publishing.",
    );
  const [existing] = matching;
  if (existing) {
    if (existing.body === body)
      return { commentId: existing.id, updated: false, unchanged: true };
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    });
    return { commentId: existing.id, updated: true };
  }

  const response = await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body,
  });
  return { commentId: response.data.id, updated: false };
}

module.exports = { COMMENT_MARKER, upsertCleanserPullRequestComment };
