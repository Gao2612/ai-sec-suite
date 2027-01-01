#!/usr/bin/env bash
# Called by action.yml. Inputs arrive as environment variables, so nothing in them is run as shell code.
set -euo pipefail

format="${INPUT_FORMAT:-json}"
args=(--format "$format" --output "${INPUT_OUTPUT:-ai-sec-suite.$format}" --timeout "$INPUT_TIMEOUT")
add() { if [ -n "$2" ]; then args+=("$1" "$2"); fi; }
add --layers "$INPUT_LAYERS"
add --ingest-cmd "$INPUT_INGEST_CMD"
add --ingest-adapter "$INPUT_INGEST_ADAPTER"
add --agent-cmd "$INPUT_AGENT_CMD"
add --agent-adapter "$INPUT_AGENT_ADAPTER"
add --fail-under "$INPUT_FAIL_UNDER"
add --compare "${INPUT_COMPARE:-}"
add --fail-on-new "${INPUT_FAIL_ON_NEW:-}"
if [ "${INPUT_SINGLE_TURN:-false}" = "true" ]; then args+=(--single-turn); fi
# One path per line.
while IFS= read -r line || [ -n "$line" ]; do
  add --exclude "$line"
done <<< "$INPUT_EXCLUDE"
if [ -n "$INPUT_TARGET" ]; then
  args+=("$INPUT_TARGET")
fi

node "$CLI" "${args[@]}"
