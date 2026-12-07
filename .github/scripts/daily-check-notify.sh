#!/usr/bin/env bash
# Keeps one GitHub issue in step with the daily YouTube check:
#   failed  -> open the issue (assigned to the owner), or comment on the open one
#   passed  -> comment and close the open issue, if there is one
# Assigning and @-mentioning the owner is what makes GitHub email them.
#
# Needs: GH_TOKEN (issues: write), GITHUB_REPOSITORY, CHECK_CODE, RUN_URL, OWNER.
set -euo pipefail

TITLE='Daily YouTube check is failing'
SUMMARY_FILE='live-check-output/summary.md'
today=$(date -u +%Y-%m-%d)

case "${CHECK_CODE:-}" in
  0) status=pass ;;
  1) status='broken: YouTube changed something the extension relies on, or the extension misbehaved' ;;
  2) status='blocked: YouTube refused the check runner, so nothing could be checked (not an extension bug)' ;;
  3) status='error: the check itself crashed' ;;
  *) status='error: the check did not run to the end' ;;
esac

# The open issue this workflow opened earlier, if any.
issue=$(gh api -X GET "repos/$GITHUB_REPOSITORY/issues" -f state=open -f per_page=100 \
  --jq "[.[] | select(.pull_request == null and .user.login == \"github-actions[bot]\" and .title == \"$TITLE\")][0].number // empty")

if [ "$status" = pass ]; then
  if [ -n "$issue" ]; then
    gh api "repos/$GITHUB_REPOSITORY/issues/$issue/comments" \
      -f body="@$OWNER The daily YouTube check passed again on $today, so this issue is closed. Run: $RUN_URL" > /dev/null
    gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/$issue" -f state=closed -f state_reason=completed > /dev/null
    echo "Closed issue #$issue."
  else
    echo "Check passed; no open issue."
  fi
  exit 0
fi

if [ -f "$SUMMARY_FILE" ]; then
  summary=$(cat "$SUMMARY_FILE")
else
  summary='The check wrote no summary. See the run log.'
fi

body=$(cat <<EOF
@$OWNER The daily YouTube check failed on $today.

**Result:** $status

$summary

Run, log and screenshots (under Artifacts): $RUN_URL

_Posted by the "Daily YouTube check" workflow (.github/workflows/daily-youtube-check.yml). It comments here on every failing day and closes this issue when the check passes again._
EOF
)

if [ -n "$issue" ]; then
  jq -n --arg body "$body" '{body: $body}' | gh api "repos/$GITHUB_REPOSITORY/issues/$issue/comments" --input - > /dev/null
  echo "Commented on issue #$issue."
else
  issue=$(jq -n --arg title "$TITLE" --arg body "$body" --arg owner "$OWNER" '{title: $title, body: $body, assignees: [$owner]}' \
    | gh api "repos/$GITHUB_REPOSITORY/issues" --input - --jq .number)
  echo "Opened issue #$issue."
fi
